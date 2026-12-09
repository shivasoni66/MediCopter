import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/errors/app_exception.dart';
import '../models/delivery.dart';
import '../repositories/delivery_repository.dart';
import '../services/tracking_socket_service.dart';
import 'auth_notifier.dart';
import 'medicine_requests_notifier.dart';
import 'notifications_notifier.dart';
import 'providers.dart';

class DeliveryState {
  const DeliveryState({
    this.currentDelivery,
    this.hasLoadedCurrent = false,
    this.isLoadingCurrent = false,
    this.currentError,
    this.socketStatus = SocketConnectionStatus.disconnected,
    this.lastSyncedAt,
    this.history = const <Delivery>[],
    this.historyTotal = 0,
    this.historyPage = 1,
    this.hasMoreHistory = false,
    this.isLoadingHistory = false,
    this.isLoadingMoreHistory = false,
    this.historyError,
  });

  final Delivery? currentDelivery;
  final bool hasLoadedCurrent;
  final bool isLoadingCurrent;
  final String? currentError;
  final SocketConnectionStatus socketStatus;
  final DateTime? lastSyncedAt;

  final List<Delivery> history;
  final int historyTotal;
  final int historyPage;
  final bool hasMoreHistory;
  final bool isLoadingHistory;
  final bool isLoadingMoreHistory;
  final String? historyError;

  DeliveryState copyWith({
    Delivery? currentDelivery,
    bool clearCurrentDelivery = false,
    bool? hasLoadedCurrent,
    bool? isLoadingCurrent,
    String? currentError,
    bool clearCurrentError = false,
    SocketConnectionStatus? socketStatus,
    DateTime? lastSyncedAt,
    List<Delivery>? history,
    int? historyTotal,
    int? historyPage,
    bool? hasMoreHistory,
    bool? isLoadingHistory,
    bool? isLoadingMoreHistory,
    String? historyError,
    bool clearHistoryError = false,
  }) {
    return DeliveryState(
      currentDelivery: clearCurrentDelivery
          ? null
          : (currentDelivery ?? this.currentDelivery),
      hasLoadedCurrent: hasLoadedCurrent ?? this.hasLoadedCurrent,
      isLoadingCurrent: isLoadingCurrent ?? this.isLoadingCurrent,
      currentError: clearCurrentError
          ? null
          : (currentError ?? this.currentError),
      socketStatus: socketStatus ?? this.socketStatus,
      lastSyncedAt: lastSyncedAt ?? this.lastSyncedAt,
      history: history ?? this.history,
      historyTotal: historyTotal ?? this.historyTotal,
      historyPage: historyPage ?? this.historyPage,
      hasMoreHistory: hasMoreHistory ?? this.hasMoreHistory,
      isLoadingHistory: isLoadingHistory ?? this.isLoadingHistory,
      isLoadingMoreHistory: isLoadingMoreHistory ?? this.isLoadingMoreHistory,
      historyError: clearHistoryError
          ? null
          : (historyError ?? this.historyError),
    );
  }
}

class DeliveryNotifier extends Notifier<DeliveryState> {
  static const Duration _fallbackPollInterval = Duration(seconds: 15);

  DeliveryRepository get _repo => ref.read(deliveryRepositoryProvider);

  StreamSubscription<SocketConnectionStatus>? _statusSub;
  StreamSubscription<TrackingSocketEvent>? _eventSub;
  Timer? _fallbackTimer;
  Future<void>? _startFuture;
  bool _sessionStarted = false;
  int _sessionGeneration = 0;
  final Set<String> _recentlyTerminatedIds = <String>{};

  @override
  DeliveryState build() {
    ref.onDispose(_teardownListeners);
    return const DeliveryState();
  }

  Future<void> startSession() {
    if (_startFuture != null) {
      return _startFuture!;
    }
    if (_sessionStarted) {
      return Future<void>.value();
    }
    final future = _runStartSession();
    _startFuture = future;
    return future;
  }

  Future<void> _runStartSession() async {
    _sessionStarted = true;
    _sessionGeneration += 1;
    final generation = _sessionGeneration;

    _statusSub = _repo.socketStatusStream.listen((status) async {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      final prevStatus = state.socketStatus;
      state = state.copyWith(socketStatus: status);

      if (status == SocketConnectionStatus.connected &&
          prevStatus != SocketConnectionStatus.connected) {
        final activeId = state.currentDelivery?.deliveryId;
        if (activeId != null && activeId.isNotEmpty) {
          _repo.subscribeToDelivery(activeId);
        }
        if (state.hasLoadedCurrent && !state.isLoadingCurrent) {
          await refreshCurrentDelivery(silent: true);
          if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
            return;
          }
          if (!ref.read(isDemoModeProvider) &&
              ref.read(medicineRequestsProvider).hasLoaded) {
            await ref
                .read(medicineRequestsProvider.notifier)
                .refreshRequests(silent: true);
          }
        }
      } else if (status == SocketConnectionStatus.authError) {
        final ok = await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        if (ok && ref.mounted && _sessionStarted && generation == _sessionGeneration) {
          await _repo.connectRealtime();
        }
      }
    });

    _eventSub = _repo.deliveryEventsStream.listen((evt) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      if (evt.type == 'current' && evt.hasActiveDelivery == false) {
        state = state.copyWith(
          clearCurrentDelivery: true,
          hasLoadedCurrent: true,
          clearCurrentError: true,
          lastSyncedAt: DateTime.now(),
        );
        return;
      }

      final delivery = evt.delivery;
      if (delivery == null) return;

      final previous = state.currentDelivery;
      ref
          .read(notificationsProvider.notifier)
          .observeDeliveryUpdate(previous, delivery);
      if (!ref.read(isDemoModeProvider) &&
          (previous == null ||
              previous.deliveryId != delivery.deliveryId ||
              previous.status != delivery.status)) {
        ref
            .read(notificationsProvider.notifier)
            .refreshNotifications(silent: true);
      }

      if (delivery.isActive) {
        _recentlyTerminatedIds.remove(delivery.deliveryId);
        final merged = _reconcileActiveDelivery(
          state.currentDelivery,
          delivery,
        );
        if (previous?.deliveryId != merged.deliveryId) {
          _repo.subscribeToDelivery(merged.deliveryId);
        }
        state = state.copyWith(
          currentDelivery: merged,
          hasLoadedCurrent: true,
          clearCurrentError: true,
          lastSyncedAt: DateTime.now(),
        );
      } else {
        if (delivery.deliveryId.isNotEmpty) {
          _recentlyTerminatedIds.add(delivery.deliveryId);
        }
        state = state.copyWith(
          clearCurrentDelivery: true,
          hasLoadedCurrent: true,
          clearCurrentError: true,
          lastSyncedAt: DateTime.now(),
        );
        refreshHistory(silent: true);
      }
    });

    _fallbackTimer = Timer.periodic(_fallbackPollInterval, (_) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) {
        return;
      }
      if (state.socketStatus != SocketConnectionStatus.connected) {
        refreshCurrentDelivery(silent: true);
      }
    });

    try {
      await Future.wait<void>(<Future<void>>[
        refreshCurrentDelivery(),
        refreshHistory(),
        _repo.connectRealtime(),
      ]);
    } finally {
      if (generation == _sessionGeneration) {
        _startFuture = null;
      }
    }
  }

  Future<void> refreshCurrentDelivery({bool silent = false}) async {
    final generation = _sessionGeneration;
    if (!silent) {
      state = state.copyWith(isLoadingCurrent: true, clearCurrentError: true);
    }

    try {
      final delivery = await _repo.getCurrentDelivery();
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      if (delivery != null &&
          _recentlyTerminatedIds.contains(delivery.deliveryId)) {
        state = state.copyWith(
          hasLoadedCurrent: true,
          isLoadingCurrent: false,
          clearCurrentError: true,
        );
        return;
      }
      final nextDelivery =
          delivery != null && delivery.isActive && !ref.read(isDemoModeProvider)
          ? _reconcileActiveDelivery(state.currentDelivery, delivery)
          : delivery;
      if (nextDelivery != null &&
          !identical(nextDelivery, state.currentDelivery)) {
        ref
            .read(notificationsProvider.notifier)
            .observeDeliveryUpdate(state.currentDelivery, nextDelivery);
      }
      if (nextDelivery != null &&
          nextDelivery.isActive &&
          state.currentDelivery?.deliveryId != nextDelivery.deliveryId &&
          state.socketStatus == SocketConnectionStatus.connected) {
        _repo.subscribeToDelivery(nextDelivery.deliveryId);
      }
      state = state.copyWith(
        currentDelivery: nextDelivery,
        clearCurrentDelivery: nextDelivery == null,
        hasLoadedCurrent: true,
        isLoadingCurrent: false,
        clearCurrentError: true,
        lastSyncedAt: DateTime.now(),
      );
    } on AppException catch (e) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      if (e.requiresSignOut) {
        state = state.copyWith(
          hasLoadedCurrent: true,
          isLoadingCurrent: false,
          currentError: e.message,
        );
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      state = state.copyWith(
        hasLoadedCurrent: true,
        isLoadingCurrent: false,
        currentError: e.message,
      );
    } catch (_) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      state = state.copyWith(
        hasLoadedCurrent: true,
        isLoadingCurrent: false,
        currentError:
            'Unable to update delivery tracking right now. Pull down to retry.',
      );
    }
  }

  Future<void> refreshHistory({bool silent = false}) async {
    final generation = _sessionGeneration;
    if (!silent) {
      state = state.copyWith(isLoadingHistory: true, clearHistoryError: true);
    }

    try {
      final page = await _repo.getDeliveryHistory(page: 1, limit: 20);
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      state = state.copyWith(
        history: page.deliveries,
        historyTotal: page.total,
        historyPage: page.page,
        hasMoreHistory: page.hasMore,
        isLoadingHistory: false,
        clearHistoryError: true,
      );
    } on AppException catch (e) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      if (e.requiresSignOut) {
        state = state.copyWith(
          isLoadingHistory: false,
          historyError: e.message,
        );
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      state = state.copyWith(isLoadingHistory: false, historyError: e.message);
    } catch (_) {
      if (!ref.mounted || !_sessionStarted || generation != _sessionGeneration) return;
      state = state.copyWith(
        isLoadingHistory: false,
        historyError: 'Could not load past deliveries. Please retry.',
      );
    }
  }

  Future<void> loadMoreHistory() async {
    if (state.isLoadingMoreHistory || !state.hasMoreHistory) return;
    final generation = _sessionGeneration;
    state = state.copyWith(isLoadingMoreHistory: true);

    try {
      final nextPage = state.historyPage + 1;
      final res = await _repo.getDeliveryHistory(page: nextPage, limit: 20);
      if (!_sessionStarted || generation != _sessionGeneration) return;
      final seenIds = state.history.map((d) => d.deliveryId).toSet();
      state = state.copyWith(
        history: <Delivery>[
          ...state.history,
          ...res.deliveries.where((d) => !seenIds.contains(d.deliveryId)),
        ],
        historyTotal: res.total,
        historyPage: res.page,
        hasMoreHistory: res.hasMore,
        isLoadingMoreHistory: false,
      );
    } on AppException catch (e) {
      if (!_sessionStarted || generation != _sessionGeneration) return;
      if (e.requiresSignOut) {
        state = state.copyWith(
          isLoadingMoreHistory: false,
          historyError: e.message,
        );
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      state = state.copyWith(
        isLoadingMoreHistory: false,
        historyError: e.message,
      );
    } catch (_) {
      state = state.copyWith(
        isLoadingMoreHistory: false,
        historyError: 'Could not load more deliveries.',
      );
    }
  }

  Future<void> handleAppResumed() async {
    if (!_sessionStarted) return;
    if (ref.read(authProvider).status == AuthStatus.backendOffline) {
      await ref.read(authProvider.notifier).authorizeExistingSession();
    }
    if (state.socketStatus != SocketConnectionStatus.connected) {
      await _repo.connectRealtime();
    } else {
      _repo.requestRealtimeCurrent();
    }
    await refreshCurrentDelivery(silent: true);
    if (!ref.read(isDemoModeProvider) &&
        ref.read(medicineRequestsProvider).hasLoaded) {
      await ref
          .read(medicineRequestsProvider.notifier)
          .refreshRequests(silent: true);
    }
  }

  Future<void> reconnectRealtime() async {
    if (state.socketStatus != SocketConnectionStatus.connected) {
      await _repo.connectRealtime();
    } else {
      _repo.requestRealtimeCurrent();
    }
    await refreshCurrentDelivery(silent: true);
  }

  Delivery _reconcileActiveDelivery(Delivery? existing, Delivery incoming) {
    if (existing == null ||
        existing.deliveryId != incoming.deliveryId ||
        !existing.isActive) {
      return incoming;
    }

    const rank = <String, int>{
      'assigned': 1,
      'approved': 2,
      'dispatched': 3,
      'in_transit': 4,
      'arrived': 5,
    };
    final existingRank = rank[existing.status] ?? 0;
    final incomingRank = rank[incoming.status] ?? 0;
    if (incomingRank < existingRank) {
      return existing;
    }
    if (incomingRank > existingRank) {
      return incoming;
    }

    final existingTrackAt = existing.tracking.updatedAt;
    final incomingTrackAt = incoming.tracking.updatedAt;
    if (existingTrackAt != null &&
        incomingTrackAt != null &&
        incomingTrackAt.isBefore(existingTrackAt)) {
      return existing;
    }

    final existingUpdatedAt = existing.updatedAt;
    final incomingUpdatedAt = incoming.updatedAt;
    if (existingUpdatedAt != null &&
        incomingUpdatedAt != null &&
        incomingUpdatedAt.isBefore(existingUpdatedAt) &&
        incomingTrackAt == null &&
        existingTrackAt != null) {
      return existing;
    }

    return incoming;
  }

  Future<void> resetSession() async {
    _sessionStarted = false;
    _sessionGeneration += 1;
    _recentlyTerminatedIds.clear();
    _teardownListeners();
    await _repo.disconnectRealtime();
    state = const DeliveryState();
  }

  void _teardownListeners() {
    _sessionStarted = false;
    _sessionGeneration += 1;
    _startFuture = null;
    _fallbackTimer?.cancel();
    _fallbackTimer = null;
    _statusSub?.cancel();
    _statusSub = null;
    _eventSub?.cancel();
    _eventSub = null;
  }
}

final deliveryProvider = NotifierProvider<DeliveryNotifier, DeliveryState>(
  DeliveryNotifier.new,
);
