import 'dart:async';

import '../core/errors/app_exception.dart';
import '../models/patient_profile.dart';
import 'token_storage.dart';

class AuthRefreshResult {
  const AuthRefreshResult({
    required this.tokens,
    this.profile,
  });

  final StoredAuthTokens tokens;
  final PatientProfile? profile;
}

typedef RefreshTokensCallback =
    Future<AuthRefreshResult> Function(String refreshToken);

/// Coordinates stored JWT lifecycle and ensures only one token refresh request
/// executes in flight across concurrent REST and Socket.IO callers.
class PatientSessionManager {
  PatientSessionManager({
    required TokenStorage tokenStorage,
    this.onSessionInvalidated,
  }) : _tokenStorage = tokenStorage;

  final TokenStorage _tokenStorage;
  final void Function(String? reason)? onSessionInvalidated;

  RefreshTokensCallback? _refreshCallback;
  StoredAuthTokens? _cachedTokens;
  Completer<String?>? _activeRefreshCompleter;
  Completer<StoredAuthTokens?>? _inFlightLoad;
  bool _hasLoadedFromStorage = false;

  void configureRefreshHandler(RefreshTokensCallback handler) {
    _refreshCallback = handler;
  }

  Future<StoredAuthTokens?> getStoredTokens() async {
    if (_cachedTokens != null) return _cachedTokens;
    if (_hasLoadedFromStorage) return null;
    final existingLoad = _inFlightLoad;
    if (existingLoad != null) {
      return existingLoad.future;
    }

    final completer = Completer<StoredAuthTokens?>();
    _inFlightLoad = completer;
    try {
      final loaded = await _tokenStorage.readTokens();
      if (identical(_inFlightLoad, completer)) {
        _cachedTokens = loaded;
        _hasLoadedFromStorage = true;
      }
      final result = _cachedTokens;
      completer.complete(result);
      return result;
    } catch (e, st) {
      completer.completeError(e, st);
      rethrow;
    } finally {
      if (identical(_inFlightLoad, completer)) {
        _inFlightLoad = null;
      }
    }
  }

  Future<void> saveSessionTokens(StoredAuthTokens tokens) async {
    _inFlightLoad = null;
    _hasLoadedFromStorage = true;
    _cachedTokens = tokens;
    await _tokenStorage.saveTokens(tokens);
  }

  Future<void> clearSession({bool notify = false, String? reason}) async {
    _inFlightLoad = null;
    _hasLoadedFromStorage = true;
    _cachedTokens = null;
    await _tokenStorage.clearTokens();
    if (notify) {
      onSessionInvalidated?.call(reason);
    }
  }

  Future<String?> getValidAccessToken() async {
    final tokens = await getStoredTokens();
    if (tokens == null || !tokens.hasValidPair) return null;
    if (!tokens.isAccessExpired()) {
      return tokens.accessToken;
    }
    return refreshAccessToken(failedAccessToken: tokens.accessToken);
  }

  /// Single-flight refresh lock: simultaneous callers share one refresh Future.
  Future<String?> refreshAccessToken({String? failedAccessToken}) async {
    final existing = _activeRefreshCompleter;
    if (existing != null) {
      return existing.future;
    }

    final current = await getStoredTokens();
    if (current == null || !current.hasValidPair) {
      return null;
    }

    // Another concurrent caller may have already rotated tokens just before this call.
    if (failedAccessToken != null &&
        failedAccessToken.isNotEmpty &&
        current.accessToken != failedAccessToken &&
        !current.isAccessExpired()) {
      return current.accessToken;
    }

    if (current.isRefreshExpired()) {
      await clearSession(
        notify: true,
        reason: 'Your session has expired. Please sign in again.',
      );
      return null;
    }

    final handler = _refreshCallback;
    if (handler == null) {
      return null;
    }

    final completer = Completer<String?>();
    _activeRefreshCompleter = completer;

    () async {
      try {
        final refreshed = await handler(current.refreshToken);
        await saveSessionTokens(refreshed.tokens);
        completer.complete(refreshed.tokens.accessToken);
      } on AppException catch (e) {
        if (e.requiresSignOut) {
          await clearSession(notify: true, reason: e.message);
          completer.complete(null);
        } else {
          completer.completeError(e);
        }
      } catch (e, st) {
        completer.completeError(e, st);
      } finally {
        if (identical(_activeRefreshCompleter, completer)) {
          _activeRefreshCompleter = null;
        }
      }
    }();

    return completer.future;
  }
}
