import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/errors/app_exception.dart';
import '../core/utils/formatters.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';
import '../models/patient_notification.dart';
import '../repositories/patient_notification_repository.dart';
import '../services/tracking_socket_service.dart';
import 'providers.dart';

class NotificationsState {
  const NotificationsState({
    this.items = const <PatientNotificationItem>[],
    this.unreadCount = 0,
    this.isLoading = false,
    this.isUpdating = false,
    this.hasLoaded = false,
    this.errorMessage,
  });

  final List<PatientNotificationItem> items;
  final int unreadCount;
  final bool isLoading;
  final bool isUpdating;
  final bool hasLoaded;
  final String? errorMessage;

  NotificationsState copyWith({
    List<PatientNotificationItem>? items,
    int? unreadCount,
    bool? isLoading,
    bool? isUpdating,
    bool? hasLoaded,
    String? errorMessage,
    bool clearError = false,
  }) {
    return NotificationsState(
      items: items ?? this.items,
      unreadCount: unreadCount ?? this.unreadCount,
      isLoading: isLoading ?? this.isLoading,
      isUpdating: isUpdating ?? this.isUpdating,
      hasLoaded: hasLoaded ?? this.hasLoaded,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
    );
  }
}

class NotificationsNotifier extends Notifier<NotificationsState> {
  final Set<String> _seenTransitionKeys = <String>{};
  StreamSubscription<TrackingSocketEvent>? _socketSub;
  Future<void>? _startFuture;
  bool _sessionStarted = false;
  int _sessionGeneration = 0;

  @override
  NotificationsState build() {
    ref.onDispose(() {
      _sessionStarted = false;
      _sessionGeneration += 1;
      _startFuture = null;
      _socketSub?.cancel();
      _socketSub = null;
    });
    return const NotificationsState();
  }

  PatientNotificationRepository get _repo =>
      ref.read(patientNotificationRepositoryProvider);

  Future<void> startSession() {
    if (_startFuture != null) return _startFuture!;
    if (_sessionStarted) return Future<void>.value();
    final future = _runStartSession();
    _startFuture = future;
    return future;
  }

  Future<void> _runStartSession() async {
    _sessionStarted = true;
    final generation = ++_sessionGeneration;

    _socketSub?.cancel();
    _socketSub = _repo.socketEventsStream.listen((evt) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      if (evt.type == 'notification:new' && evt.notification != null) {
        _prependOrReplace(evt.notification!);
      }
    });

    try {
      if (ref.read(isDemoModeProvider)) {
        state = state.copyWith(hasLoaded: true, isLoading: false);
        return;
      }

      await refreshNotifications();
    } finally {
      if (generation == _sessionGeneration) {
        _startFuture = null;
      }
    }
  }

  Future<void> refreshNotifications({bool silent = false}) async {
    if (!ref.mounted) return;
    if (ref.read(isDemoModeProvider)) {
      state = state.copyWith(hasLoaded: true, isLoading: false, clearError: true);
      return;
    }

    final generation = _sessionGeneration;
    if (!silent) {
      state = state.copyWith(isLoading: true, clearError: true);
    }

    try {
      final res = await _repo.getNotifications(limit: 50);
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      state = state.copyWith(
        items: res.notifications,
        unreadCount: res.unreadCount,
        isLoading: false,
        hasLoaded: true,
        clearError: true,
      );
    } on AppException catch (e) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      state = state.copyWith(
        isLoading: false,
        hasLoaded: true,
        errorMessage: e.message,
      );
    } catch (_) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      state = state.copyWith(
        isLoading: false,
        hasLoaded: true,
        errorMessage: 'Unable to load notifications right now.',
      );
    }
  }

  void observeDeliveryUpdate(Delivery? previous, Delivery incoming) {
    // Real backend mode persists notifications server-side & emits notification:new.
    if (!ref.read(isDemoModeProvider)) return;

    final statusChanged =
        previous == null ||
        previous.deliveryId != incoming.deliveryId ||
        previous.status != incoming.status;
    if (!statusChanged) return;

    final key = 'del:${incoming.deliveryId}:${incoming.status}';
    if (!_seenTransitionKeys.add(key)) return;

    final now = DateTime.now();
    late final String title;
    late final String body;
    late final PatientNotificationSeverity severity;

    switch (incoming.status) {
      case 'assigned':
      case 'approved':
        title = 'Delivery assigned';
        body =
            'Your medicine delivery (${incoming.payloadSummary}) is scheduled and awaiting dispatch.';
        severity = PatientNotificationSeverity.info;
        break;
      case 'dispatched':
        title = 'Drone dispatched';
        body = 'MEDICOPTER has dispatched ${incoming.deliveryId}.';
        severity = PatientNotificationSeverity.info;
        break;
      case 'in_transit':
        title = 'In transit';
        body =
            'Delivery ${incoming.deliveryId} is airborne and heading toward ${incoming.destination.name}.';
        severity = PatientNotificationSeverity.info;
        break;
      case 'arrived':
        title = 'Drone arriving';
        body =
            'MEDICOPTER has arrived at ${incoming.destination.name}. Stand clear during release.';
        severity = PatientNotificationSeverity.success;
        break;
      case 'completed':
        title = 'Delivered';
        body =
            'Delivery ${incoming.deliveryId} (${incoming.payloadSummary}) is complete.';
        severity = PatientNotificationSeverity.success;
        break;
      case 'cancelled':
        title = 'Delivery cancelled';
        body = 'Delivery ${incoming.deliveryId} was cancelled.';
        severity = PatientNotificationSeverity.warning;
        break;
      default:
        title = 'Delivery update';
        body =
            'Delivery ${incoming.deliveryId} status: ${deliveryStatusLabel(incoming.status)}.';
        severity = PatientNotificationSeverity.info;
        break;
    }

    _prependOrReplace(
      PatientNotificationItem(
        id: 'local-$key',
        title: title,
        message: body,
        timestamp: now,
        severity: severity,
        deliveryId: incoming.deliveryId,
      ),
    );
  }

  void observeMedicineRequestSubmitted(MedicineRequest request) {
    if (!ref.read(isDemoModeProvider)) return;
    final key = 'req:${request.requestId}:submitted';
    if (!_seenTransitionKeys.add(key)) return;
    _prependOrReplace(
      PatientNotificationItem(
        id: 'local-$key',
        title: 'Medicine request submitted',
        message:
            'Request ${request.requestId} for ${request.medicineHeading} was received for operator review.',
        timestamp: request.createdAt ?? DateTime.now(),
        severity: PatientNotificationSeverity.info,
        requestId: request.requestId,
      ),
    );
  }

  void observeMedicineRequestStatusUpdate(
    MedicineRequest? previous,
    MedicineRequest incoming, {
    bool fromRealtime = true,
  }) {
    if (!ref.read(isDemoModeProvider)) return;
    final statusChanged =
        previous == null ||
        previous.requestId != incoming.requestId ||
        previous.status != incoming.status ||
        previous.deliveryId != incoming.deliveryId;
    if (!statusChanged) return;
    if (previous == null &&
        !fromRealtime &&
        incoming.status == 'pending_review') {
      return;
    }

    final key =
        'req:${incoming.requestId}:${incoming.status}:${incoming.deliveryId ?? 'none'}';
    if (!_seenTransitionKeys.add(key)) return;

    late final String title;
    late final String body;
    late final PatientNotificationSeverity severity;

    switch (incoming.status) {
      case 'under_review':
        title = 'Medicine request under review';
        body =
            'Your request (${incoming.requestId}) for ${incoming.medicineName} is being reviewed by our team.';
        severity = PatientNotificationSeverity.info;
        break;
      case 'approved':
        if (incoming.deliveryId != null && incoming.deliveryId!.trim().isNotEmpty) {
          title = 'Delivery assigned to request';
          body =
              'Delivery ${incoming.deliveryId} was assigned for your approved ${incoming.medicineName} request.';
          severity = PatientNotificationSeverity.success;
        } else {
          title = 'Medicine request approved';
          body =
              'Request ${incoming.requestId} (${incoming.medicineName}) is approved for delivery assignment.';
          severity = PatientNotificationSeverity.success;
        }
        break;
      case 'rejected':
        title = 'Medicine request declined';
        body =
            'Request ${incoming.requestId} (${incoming.medicineName}) could not be approved.';
        severity = PatientNotificationSeverity.alert;
        break;
      case 'cancelled':
        title = 'Medicine request cancelled';
        body = 'Request ${incoming.requestId} was cancelled.';
        severity = PatientNotificationSeverity.warning;
        break;
      case 'fulfilled':
        title = 'Medicine request fulfilled';
        body =
            'Your request (${incoming.requestId}) for ${incoming.medicineName} has been delivered and completed.';
        severity = PatientNotificationSeverity.success;
        break;
      default:
        return;
    }

    _prependOrReplace(
      PatientNotificationItem(
        id: 'local-$key',
        title: title,
        message: body,
        timestamp: incoming.updatedAt ?? DateTime.now(),
        severity: severity,
        deliveryId: incoming.deliveryId,
        requestId: incoming.requestId,
      ),
    );
  }

  Future<void> markAsRead(String id) async {
    if (ref.read(isDemoModeProvider)) {
      final updated = state.items
          .map(
            (n) => n.id == id ? n.copyWith(isRead: true, readAt: DateTime.now()) : n,
          )
          .toList(growable: false);
      state = state.copyWith(
        items: updated,
        unreadCount: updated.where((n) => !n.isRead).length,
      );
      return;
    }

    if (state.isUpdating) return;
    state = state.copyWith(isUpdating: true, clearError: true);
    try {
      final unreadCount = await _repo.markNotificationRead(id);
      final updated = state.items
          .map(
            (n) => n.id == id ? n.copyWith(isRead: true, readAt: DateTime.now()) : n,
          )
          .toList(growable: false);
      state = state.copyWith(
        items: updated,
        unreadCount: unreadCount,
        isUpdating: false,
        clearError: true,
      );
    } on AppException catch (e) {
      state = state.copyWith(isUpdating: false, errorMessage: e.message);
    } catch (_) {
      state = state.copyWith(
        isUpdating: false,
        errorMessage: 'Failed to update notification read status.',
      );
    }
  }

  Future<void> markAllRead() async {
    if (ref.read(isDemoModeProvider)) {
      final updated = state.items
          .map((n) => n.copyWith(isRead: true, readAt: DateTime.now()))
          .toList(growable: false);
      state = state.copyWith(items: updated, unreadCount: 0);
      return;
    }

    if (state.isUpdating) return;
    state = state.copyWith(isUpdating: true, clearError: true);
    try {
      final unreadCount = await _repo.markAllNotificationsRead();
      final updated = state.items
          .map((n) => n.copyWith(isRead: true, readAt: DateTime.now()))
          .toList(growable: false);
      state = state.copyWith(
        items: updated,
        unreadCount: unreadCount,
        isUpdating: false,
        clearError: true,
      );
    } on AppException catch (e) {
      state = state.copyWith(isUpdating: false, errorMessage: e.message);
    } catch (_) {
      state = state.copyWith(
        isUpdating: false,
        errorMessage: 'Failed to mark notifications as read.',
      );
    }
  }

  void _prependOrReplace(PatientNotificationItem item) {
    final existingIdx = state.items.indexWhere((n) => n.id == item.id);
    if (existingIdx >= 0) {
      final next = List<PatientNotificationItem>.of(state.items);
      next[existingIdx] = item;
      state = state.copyWith(
        items: next,
        unreadCount: next.where((n) => !n.isRead).length,
      );
      return;
    }

    final next = <PatientNotificationItem>[item, ...state.items];
    final trimmed = next.length > 50 ? next.sublist(0, 50) : next;
    state = state.copyWith(
      items: trimmed,
      unreadCount: trimmed.where((n) => !n.isRead).length,
    );
  }

  void resetSession() {
    _sessionStarted = false;
    _sessionGeneration += 1;
    _socketSub?.cancel();
    _socketSub = null;
    _seenTransitionKeys.clear();
    state = const NotificationsState();
  }

  void clear() {
    resetSession();
  }
}

final notificationsProvider =
    NotifierProvider<NotificationsNotifier, NotificationsState>(
      NotificationsNotifier.new,
    );

final unreadNotificationsCountProvider = Provider<int>((ref) {
  return ref.watch(notificationsProvider).unreadCount;
});
