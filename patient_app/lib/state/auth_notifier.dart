import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../services/patient_api_service.dart';

import '../core/errors/app_exception.dart';
import '../demo/demo_data.dart';
import '../models/patient_profile.dart';
import '../repositories/patient_auth_repository.dart';
import 'delivery_notifier.dart';
import 'medicine_requests_notifier.dart';
import 'notifications_notifier.dart';
import 'providers.dart';

enum AuthStatus {
  initial,
  checking,
  unauthenticated,
  submitting,
  authenticated,
  backendOffline,
}

class AuthState {
  const AuthState({
    this.status = AuthStatus.initial,
    this.profile,
    this.errorMessage,
    this.isBusy = false,
  });

  final AuthStatus status;
  final PatientProfile? profile;
  final String? errorMessage;
  final bool isBusy;

  bool get isSignedIn => status == AuthStatus.authenticated;

  String get emailDisplay {
    if (profile != null && profile!.emailDisplay.trim().isNotEmpty) {
      return profile!.emailDisplay;
    }
    return '';
  }

  AuthState copyWith({
    AuthStatus? status,
    PatientProfile? profile,
    String? errorMessage,
    bool? isBusy,
    bool clearError = false,
    bool clearProfile = false,
  }) {
    return AuthState(
      status: status ?? this.status,
      profile: clearProfile ? null : (profile ?? this.profile),
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      isBusy: isBusy ?? this.isBusy,
    );
  }
}

class AuthNotifier extends Notifier<AuthState> {
  static final RegExp _emailRegex = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  int _sessionGeneration = 0;
  Completer<bool>? _inFlightAuthorize;
  bool _signingOut = false;

  @override
  AuthState build() {
    ref.onDispose(() {
      _sessionGeneration += 1;
    });
    return const AuthState();
  }

  PatientAuthRepository get _repo => ref.read(patientAuthRepositoryProvider);

  bool get _isDemoMode => ref.read(isDemoModeProvider);

  Future<void> bootstrapSession() async {
    if (state.status == AuthStatus.checking) return;
    final generation = _sessionGeneration;

    if (_isDemoMode) {
      state = state.copyWith(
        status: AuthStatus.checking,
        isBusy: true,
        clearError: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 120));
      if (generation != _sessionGeneration) return;
      final signedIn = await _repo.hasStoredSession();
      if (!signedIn) {
        state = state.copyWith(
          status: AuthStatus.unauthenticated,
          isBusy: false,
          clearProfile: true,
        );
        return;
      }
      final profile = await _repo.fetchCurrentProfile();
      if (generation != _sessionGeneration) return;
      _onAuthenticated(profile);
      return;
    }

    state = state.copyWith(
      status: AuthStatus.checking,
      isBusy: true,
      clearError: true,
    );

    final hasTokens = await _repo.hasStoredSession();
    if (generation != _sessionGeneration) return;
    if (!hasTokens) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        isBusy: false,
        clearProfile: true,
      );
      return;
    }

    await authorizeExistingSession();
  }

  Future<bool> authorizeExistingSession() async {
    final existing = _inFlightAuthorize;
    if (existing != null) {
      return existing.future;
    }

    final completer = Completer<bool>();
    _inFlightAuthorize = completer;

    () async {
      final generation = _sessionGeneration;

      if (_isDemoMode) {
        _onAuthenticated(DemoDataFactory.demoPatient);
        completer.complete(true);
        if (identical(_inFlightAuthorize, completer)) _inFlightAuthorize = null;
        return;
      }

      try {
        final token = await _repo.getValidAccessToken();
        if (!ref.mounted || generation != _sessionGeneration) {
          completer.complete(false);
          return;
        }

        if (token == null || token.trim().isEmpty) {
          await _clearLocalSessionState(
            message: 'Your session expired. Please sign in again.',
          );
          completer.complete(false);
          return;
        }

        final profile = await _repo.fetchCurrentProfile();
        if (!ref.mounted || generation != _sessionGeneration) {
          completer.complete(false);
          return;
        }
        _onAuthenticated(profile);
        completer.complete(true);
      } on AppException catch (e) {
        if (!ref.mounted || generation != _sessionGeneration) {
          completer.complete(false);
          return;
        }
        if (e.requiresSignOut) {
          await _clearLocalSessionState(message: e.message);
          completer.complete(false);
          return;
        }

        state = state.copyWith(
          status: AuthStatus.backendOffline,
          errorMessage: e.message,
          isBusy: false,
        );
        completer.complete(false);
      } catch (_) {
        if (generation != _sessionGeneration) {
          completer.complete(false);
          return;
        }
        state = state.copyWith(
          status: AuthStatus.backendOffline,
          errorMessage:
              'Could not verify your session with the MEDICOPTER server right now.',
          isBusy: false,
        );
        completer.complete(false);
      } finally {
        if (identical(_inFlightAuthorize, completer)) {
          _inFlightAuthorize = null;
        }
      }
    }();

    return completer.future;
  }

  Future<bool> loginWithEmail({
    required String email,
    required String password,
  }) async {
    if (state.isBusy) return false;
    final cleanEmail = email.trim().toLowerCase();

    if (cleanEmail.isEmpty) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter your email address.',
      );
      return false;
    }
    if (!_emailRegex.hasMatch(cleanEmail)) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter a valid email address.',
      );
      return false;
    }
    if (password.isEmpty) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter your password.',
      );
      return false;
    }

    if (_isDemoMode) {
      final generation = ++_sessionGeneration;
      state = state.copyWith(
        status: AuthStatus.submitting,
        isBusy: true,
        clearError: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 120));
      if (generation != _sessionGeneration) return false;
      final profile = await _repo.login(
        email: cleanEmail,
        password: password,
      );
      _onAuthenticated(profile);
      return true;
    }

    final generation = _sessionGeneration;
    state = state.copyWith(
      status: AuthStatus.submitting,
      isBusy: true,
      clearError: true,
    );

    try {
      final profile = await _repo.login(
        email: cleanEmail,
        password: password,
      );
      if (generation != _sessionGeneration) return false;
      _onAuthenticated(profile);
      return true;
    } on AppException catch (e) {
      if (generation != _sessionGeneration) return false;
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: e.message,
        isBusy: false,
      );
      return false;
    } catch (e) {
      if (kDebugMode) {
        debugPrint('[AuthNotifier] loginWithEmail unexpected error (${e.runtimeType})');
      }
      if (generation != _sessionGeneration) return false;
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'An unexpected error occurred while signing in. Please try again.',
        isBusy: false,
      );
      return false;
    }
  }

  Future<bool> registerWithEmail({
    required String name,
    required String email,
    required String password,
    String languagePref = 'en',
  }) async {
    if (state.isBusy) return false;
    final cleanName = name.trim();
    final cleanEmail = email.trim().toLowerCase();

    if (cleanName.isEmpty) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter your full name.',
      );
      return false;
    }
    if (cleanEmail.isEmpty) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter your email address.',
      );
      return false;
    }
    if (!_emailRegex.hasMatch(cleanEmail)) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Please enter a valid email address.',
      );
      return false;
    }
    if (password.length < 8) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'Password must be at least 8 characters long.',
      );
      return false;
    }

    if (_isDemoMode) {
      final generation = ++_sessionGeneration;
      state = state.copyWith(
        status: AuthStatus.submitting,
        isBusy: true,
        clearError: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 120));
      if (generation != _sessionGeneration) return false;
      final profile = await _repo.register(
        name: cleanName,
        email: cleanEmail,
        password: password,
        languagePref: languagePref,
      );
      _onAuthenticated(profile);
      return true;
    }

    final generation = _sessionGeneration;
    state = state.copyWith(
      status: AuthStatus.submitting,
      isBusy: true,
      clearError: true,
    );

    try {
      final profile = await _repo.register(
        name: cleanName,
        email: cleanEmail,
        password: password,
        languagePref: languagePref,
      );
      if (generation != _sessionGeneration) return false;
      _onAuthenticated(profile);
      return true;
    } on AppException catch (e) {
      if (generation != _sessionGeneration) return false;
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: e.message,
        isBusy: false,
      );
      return false;
    } catch (e) {
      if (kDebugMode) {
        debugPrint('[AuthNotifier] registerWithEmail unexpected error (${e.runtimeType})');
      }
      if (generation != _sessionGeneration) return false;
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        errorMessage: 'An unexpected error occurred while creating your account. Please try again.',
        isBusy: false,
      );
      return false;
    }
  }

  Future<PasswordResetStatusResult> fetchPasswordResetStatus() {
    return _repo.getPasswordResetStatus();
  }

  Future<PasswordResetRequestResult> requestPasswordReset({
    required String email,
  }) {
    return _repo.requestPasswordReset(email: email);
  }

  Future<void> resetPassword({
    required String token,
    required String newPassword,
  }) {
    return _repo.resetPassword(token: token, newPassword: newPassword);
  }

  Future<void> enterDemoModeSession() async {
    if (!_isDemoMode) return;
    final profile = await _repo.fetchCurrentProfile();
    _onAuthenticated(profile);
  }

  void clearError() {
    if (state.errorMessage == null) return;
    state = state.copyWith(clearError: true);
  }

  Future<void> signOut({String? message}) async {
    if (_signingOut) return;
    _signingOut = true;
    try {
      _sessionGeneration += 1;
      await ref.read(deliveryProvider.notifier).resetSession();
      ref.read(medicineRequestsProvider.notifier).resetSession();
      ref.read(notificationsProvider.notifier).resetSession();
      await _repo.logout();
      state = AuthState(
        status: AuthStatus.unauthenticated,
        errorMessage: message,
      );
    } finally {
      _signingOut = false;
    }
  }

  Future<void> signOutAllSessions() async {
    if (_isDemoMode) {
      await signOut();
      return;
    }

    state = state.copyWith(isBusy: true, clearError: true);
    try {
      await _repo.logoutAllSessions();
      _sessionGeneration += 1;
      await ref.read(deliveryProvider.notifier).resetSession();
      ref.read(medicineRequestsProvider.notifier).resetSession();
      ref.read(notificationsProvider.notifier).resetSession();
      state = const AuthState(
        status: AuthStatus.unauthenticated,
      );
    } on AppException catch (e) {
      state = state.copyWith(isBusy: false, errorMessage: e.message);
      rethrow;
    } catch (_) {
      const err = AppException(
        code: 'LOGOUT_ALL_FAILED',
        message: 'Could not revoke all sessions right now. Please try again.',
      );
      state = state.copyWith(isBusy: false, errorMessage: err.message);
      throw err;
    }
  }

  Future<void> handleSessionExpiredFromInterceptor(String? reason) async {
    if (state.status == AuthStatus.unauthenticated) return;
    await _clearLocalSessionState(
      message: reason ?? 'Your session expired. Please sign in again.',
    );
  }

  void _onAuthenticated(PatientProfile profile) {
    state = state.copyWith(
      status: AuthStatus.authenticated,
      profile: profile,
      isBusy: false,
      clearError: true,
    );
    ref.read(deliveryProvider.notifier).startSession();
    ref.read(medicineRequestsProvider.notifier).startSession();
    ref.read(notificationsProvider.notifier).startSession();
  }

  Future<void> _clearLocalSessionState({String? message}) async {
    _sessionGeneration += 1;
    await ref.read(deliveryProvider.notifier).resetSession();
    ref.read(medicineRequestsProvider.notifier).resetSession();
    ref.read(notificationsProvider.notifier).resetSession();
    await _repo.clearLocalSession();
    state = AuthState(
      status: AuthStatus.unauthenticated,
      errorMessage: message,
    );
  }
}

typedef PatientAuthNotifier = AuthNotifier;

final authProvider = NotifierProvider<AuthNotifier, AuthState>(
  AuthNotifier.new,
);

/// Canonical alias matching PatientAuthProvider naming convention.
final patientAuthProvider = authProvider;
