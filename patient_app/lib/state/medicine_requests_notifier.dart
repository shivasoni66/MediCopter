import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/errors/app_exception.dart';
import '../models/medicine_request.dart';
import '../repositories/medicine_request_repository.dart';
import 'auth_notifier.dart';
import 'notifications_notifier.dart';
import 'providers.dart';

class MedicineRequestsState {
  const MedicineRequestsState({
    this.requests = const <MedicineRequest>[],
    this.total = 0,
    this.page = 1,
    this.hasMore = false,
    this.hasLoaded = false,
    this.isLoading = false,
    this.isLoadingMore = false,
    this.isSubmitting = false,
    this.errorMessage,
    this.submitError,
    this.lastSubmittedRequest,
  });

  final List<MedicineRequest> requests;
  final int total;
  final int page;
  final bool hasMore;
  final bool hasLoaded;
  final bool isLoading;
  final bool isLoadingMore;
  final bool isSubmitting;
  final String? errorMessage;
  final String? submitError;
  final MedicineRequest? lastSubmittedRequest;

  MedicineRequestsState copyWith({
    List<MedicineRequest>? requests,
    int? total,
    int? page,
    bool? hasMore,
    bool? hasLoaded,
    bool? isLoading,
    bool? isLoadingMore,
    bool? isSubmitting,
    String? errorMessage,
    bool clearError = false,
    String? submitError,
    bool clearSubmitError = false,
    MedicineRequest? lastSubmittedRequest,
    bool clearLastSubmitted = false,
  }) {
    return MedicineRequestsState(
      requests: requests ?? this.requests,
      total: total ?? this.total,
      page: page ?? this.page,
      hasMore: hasMore ?? this.hasMore,
      hasLoaded: hasLoaded ?? this.hasLoaded,
      isLoading: isLoading ?? this.isLoading,
      isLoadingMore: isLoadingMore ?? this.isLoadingMore,
      isSubmitting: isSubmitting ?? this.isSubmitting,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      submitError: clearSubmitError ? null : (submitError ?? this.submitError),
      lastSubmittedRequest: clearLastSubmitted
          ? null
          : (lastSubmittedRequest ?? this.lastSubmittedRequest),
    );
  }
}

class MedicineRequestsNotifier extends Notifier<MedicineRequestsState> {
  MedicineRequestRepository get _repo =>
      ref.read(medicineRequestRepositoryProvider);

  StreamSubscription<dynamic>? _realtimeSub;
  int _sessionGeneration = 0;

  @override
  MedicineRequestsState build() {
    _realtimeSub?.cancel();
    _realtimeSub = ref
        .read(trackingSocketClientProvider)
        .deliveryEventsStream
        .listen((evt) {
          if (evt.type == 'medicine_request_updated' &&
              evt.medicineRequest != null) {
            _handleRealtimeRequestUpdate(evt.medicineRequest!);
          }
        });
    ref.onDispose(() {
      _sessionGeneration += 1;
      _realtimeSub?.cancel();
      _realtimeSub = null;
    });
    return const MedicineRequestsState();
  }

  void _handleRealtimeRequestUpdate(MedicineRequest incoming) {
    final existingIdx = state.requests.indexWhere(
      (item) => item.requestId == incoming.requestId,
    );
    final previous = existingIdx >= 0 ? state.requests[existingIdx] : null;
    if (previous != null &&
        !MedicineRequest.isIncomingFresher(previous, incoming)) {
      return;
    }

    final updatedList = existingIdx >= 0
        ? <MedicineRequest>[
            for (var i = 0; i < state.requests.length; i++)
              i == existingIdx ? incoming : state.requests[i],
          ]
        : <MedicineRequest>[incoming, ...state.requests];

    final updatedLast =
        state.lastSubmittedRequest?.requestId == incoming.requestId
        ? incoming
        : state.lastSubmittedRequest;

    state = state.copyWith(
      requests: updatedList,
      total: existingIdx >= 0 ? state.total : (state.total + 1),
      lastSubmittedRequest: updatedLast,
    );

    ref
        .read(notificationsProvider.notifier)
        .observeMedicineRequestStatusUpdate(
          previous,
          incoming,
          fromRealtime: true,
        );
  }

  Future<void> startSession() => refreshRequests();

  Future<void> refreshRequests({bool silent = false}) async {
    final generation = _sessionGeneration;
    if (!silent) {
      state = state.copyWith(isLoading: true, clearError: true);
    }

    try {
      final page = await _repo.getMyRequests(page: 1, limit: 20);
      if (!ref.mounted || generation != _sessionGeneration) return;

      // Capture state after the await so real-time updates that landed while
      // the GET was in flight are preserved rather than clobbered.
      final currentById = <String, MedicineRequest>{
        for (final item in state.requests) item.requestId: item,
      };
      final reconciled = <MedicineRequest>[
        for (final item in page.requests)
          if (currentById[item.requestId] != null &&
              !MedicineRequest.isIncomingFresher(
                currentById[item.requestId]!,
                item,
              ))
            currentById[item.requestId]!
          else
            item,
      ];
      for (final item in reconciled) {
        ref
            .read(notificationsProvider.notifier)
            .observeMedicineRequestStatusUpdate(
              currentById[item.requestId],
              item,
              fromRealtime: false,
            );
      }
      final refreshedLast = state.lastSubmittedRequest == null
          ? null
          : reconciled.cast<MedicineRequest?>().firstWhere(
              (r) => r?.requestId == state.lastSubmittedRequest?.requestId,
              orElse: () => state.lastSubmittedRequest,
            );
      state = state.copyWith(
        requests: reconciled,
        total: page.total,
        page: page.page,
        hasMore: page.hasMore,
        hasLoaded: true,
        isLoading: false,
        clearError: true,
        lastSubmittedRequest: refreshedLast,
      );
    } on AppException catch (e) {
      if (!ref.mounted || generation != _sessionGeneration) return;
      if (e.requiresSignOut) {
        state = state.copyWith(
          hasLoaded: true,
          isLoading: false,
          errorMessage: e.message,
        );
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      state = state.copyWith(
        hasLoaded: true,
        isLoading: false,
        errorMessage: e.message,
      );
    } catch (_) {
      if (!ref.mounted || generation != _sessionGeneration) return;
      state = state.copyWith(
        hasLoaded: true,
        isLoading: false,
        errorMessage: 'Unable to load your medicine requests right now.',
      );
    }
  }

  Future<void> loadMoreRequests() async {
    if (state.isLoadingMore || !state.hasMore) return;
    final generation = _sessionGeneration;
    state = state.copyWith(isLoadingMore: true);

    try {
      final nextPage = state.page + 1;
      final page = await _repo.getMyRequests(page: nextPage, limit: 20);
      if (generation != _sessionGeneration) return;
      final existingIds = state.requests.map((r) => r.requestId).toSet();
      final combined = <MedicineRequest>[
        ...state.requests,
        ...page.requests.where((r) => !existingIds.contains(r.requestId)),
      ];
      state = state.copyWith(
        requests: combined,
        total: page.total,
        page: page.page,
        hasMore: page.hasMore,
        isLoadingMore: false,
      );
    } on AppException catch (e) {
      if (generation != _sessionGeneration) return;
      if (e.requiresSignOut) {
        state = state.copyWith(isLoadingMore: false, errorMessage: e.message);
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      state = state.copyWith(isLoadingMore: false, errorMessage: e.message);
    } catch (_) {
      if (generation != _sessionGeneration) return;
      state = state.copyWith(
        isLoadingMore: false,
        errorMessage: 'Could not load older medicine requests.',
      );
    }
  }

  Future<MedicineRequest?> submitRequest(
    CreateMedicineRequestInput input,
  ) async {
    if (state.isSubmitting) return null;
    final generation = _sessionGeneration;
    state = state.copyWith(isSubmitting: true, clearSubmitError: true);

    try {
      final isDemo = ref.read(isDemoModeProvider);
      final created = await _repo.submitRequest(input);
      if (!ref.mounted || generation != _sessionGeneration) return null;
      if (kDebugMode) {
        debugPrint(
          '[MedicineRequests] Submit succeeded (demo=$isDemo '
          'requestId=${created.requestId} status=${created.status})',
        );
      }
      final updatedList = <MedicineRequest>[
        created,
        ...state.requests.where((item) => item.requestId != created.requestId),
      ];
      state = state.copyWith(
        requests: updatedList,
        total: state.total + 1,
        hasLoaded: true,
        isSubmitting: false,
        clearSubmitError: true,
        lastSubmittedRequest: created,
      );
      ref
          .read(notificationsProvider.notifier)
          .observeMedicineRequestSubmitted(created);
      if (!ref.read(isDemoModeProvider)) {
        ref
            .read(notificationsProvider.notifier)
            .refreshNotifications(silent: true);
      }
      return created;
    } on AppException catch (e) {
      if (kDebugMode) {
        debugPrint(
          '[MedicineRequests] Submit failed: code=${e.code} status=${e.statusCode ?? "none"}',
        );
      }
      if (!ref.mounted || generation != _sessionGeneration) return null;
      if (e.requiresSignOut) {
        state = state.copyWith(isSubmitting: false, submitError: e.message);
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return null;
      }
      state = state.copyWith(isSubmitting: false, submitError: e.message);
      return null;
    } catch (_) {
      if (!ref.mounted || generation != _sessionGeneration) return null;
      state = state.copyWith(
        isSubmitting: false,
        submitError: 'Unable to submit your medicine request. Please retry.',
      );
      return null;
    }
  }

  void clearSubmitError() {
    if (state.submitError == null) return;
    state = state.copyWith(clearSubmitError: true);
  }

  void resetSession() {
    _sessionGeneration += 1;
    state = const MedicineRequestsState();
  }
}

final medicineRequestsProvider =
    NotifierProvider<MedicineRequestsNotifier, MedicineRequestsState>(
      MedicineRequestsNotifier.new,
    );
