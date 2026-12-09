import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/errors/app_exception.dart';
import '../demo/demo_repositories.dart';
import '../models/patient_profile.dart';
import '../repositories/patient_auth_repository.dart';
import '../services/auth_gateway.dart';
import 'delivery_notifier.dart';
import 'medicine_requests_notifier.dart';
import 'notifications_notifier.dart';
import 'providers.dart';

enum AuthStatus {
  initial,
  checking,
  unauthenticated,
  authenticated,
  backendOffline,
  denied,
}

class AuthState {
  const AuthState({
    this.status = AuthStatus.initial,
    this.profile,
    this.errorMessage,
    this.errorCode,
    this.isSendingOtp = false,
    this.isVerifyingOtp = false,
    this.pendingPhoneE164,
    this.verificationId,
    this.resendToken,
    this.firebaseAvailable = true,
  });

  final AuthStatus status;
  final PatientProfile? profile;
  final String? errorMessage;
  final String? errorCode;
  final bool isSendingOtp;
  final bool isVerifyingOtp;
  final String? pendingPhoneE164;
  final String? verificationId;
  final int? resendToken;
  final bool firebaseAvailable;

  bool get isSignedIn =>
      status == AuthStatus.authenticated || status == AuthStatus.backendOffline;

  AuthState copyWith({
    AuthStatus? status,
    PatientProfile? profile,
    bool clearProfile = false,
    String? errorMessage,
    bool clearError = false,
    String? errorCode,
    bool? isSendingOtp,
    bool? isVerifyingOtp,
    String? pendingPhoneE164,
    String? verificationId,
    int? resendToken,
    bool clearOtpSession = false,
    bool? firebaseAvailable,
  }) {
    return AuthState(
      status: status ?? this.status,
      profile: clearProfile ? null : (profile ?? this.profile),
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      errorCode: clearError ? null : (errorCode ?? this.errorCode),
      isSendingOtp: isSendingOtp ?? this.isSendingOtp,
      isVerifyingOtp: isVerifyingOtp ?? this.isVerifyingOtp,
      pendingPhoneE164: clearOtpSession
          ? null
          : (pendingPhoneE164 ?? this.pendingPhoneE164),
      verificationId: clearOtpSession
          ? null
          : (verificationId ?? this.verificationId),
      resendToken: clearOtpSession ? null : (resendToken ?? this.resendToken),
      firebaseAvailable: firebaseAvailable ?? this.firebaseAvailable,
    );
  }
}

class AuthNotifier extends Notifier<AuthState> {
  PatientAuthRepository get _repo => ref.read(patientAuthRepositoryProvider);
  bool get _isDemoMode => ref.read(isDemoModeProvider);

  Future<bool>? _inFlightAuthorize;
  bool _isSigningOut = false;

  @override
  AuthState build() {
    return AuthState(
      status: AuthStatus.initial,
      firebaseAvailable: ref.read(authGatewayProvider).isConfigured,
    );
  }

  Future<void> bootstrapSession() async {
    state = state.copyWith(
      status: AuthStatus.checking,
      clearProfile: true,
      clearError: true,
      clearOtpSession: true,
      firebaseAvailable: _repo.isFirebaseConfigured,
    );

    if (_isDemoMode) {
      if (_repo.currentFirebaseUser == null) {
        state = state.copyWith(status: AuthStatus.unauthenticated);
        return;
      }
      final profile = await _repo.verifyPatientWithBackend();
      state = state.copyWith(
        status: AuthStatus.authenticated,
        profile: profile,
        clearError: true,
        clearOtpSession: true,
      );
      return;
    }

    if (!_repo.isFirebaseConfigured) {
      state = state.copyWith(
        status: AuthStatus.unauthenticated,
        firebaseAvailable: false,
      );
      return;
    }

    final user = _repo.currentFirebaseUser;
    if (user == null) {
      state = state.copyWith(status: AuthStatus.unauthenticated);
      return;
    }

    await authorizeExistingFirebaseSession(isSplashBootstrap: true);
  }

  Future<bool> authorizeExistingFirebaseSession({
    bool isSplashBootstrap = false,
  }) async {
    final inFlight = _inFlightAuthorize;
    if (inFlight != null) return inFlight;

    final future = _executeAuthorizeExistingFirebaseSession(
      isSplashBootstrap: isSplashBootstrap,
    );
    _inFlightAuthorize = future;
    try {
      return await future;
    } finally {
      if (identical(_inFlightAuthorize, future)) {
        _inFlightAuthorize = null;
      }
    }
  }

  Future<bool> _executeAuthorizeExistingFirebaseSession({
    bool isSplashBootstrap = false,
  }) async {
    try {
      final profileFuture = _repo.verifyPatientWithBackend();
      final profile = isSplashBootstrap
          ? await profileFuture.timeout(const Duration(seconds: 7))
          : await profileFuture;

      state = state.copyWith(
        status: AuthStatus.authenticated,
        profile: profile,
        clearError: true,
        clearOtpSession: true,
        isVerifyingOtp: false,
      );
      return true;
    } on TimeoutException {
      state = state.copyWith(
        status: AuthStatus.backendOffline,
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'MEDICOPTER server is taking longer to wake up. You can retry connecting below.',
        isVerifyingOtp: false,
      );
      return false;
    } on AppException catch (e) {
      if (e.requiresSignOut) {
        await _clearSignedOutSession(e);
        return false;
      }

      state = state.copyWith(
        status: AuthStatus.backendOffline,
        errorCode: e.code,
        errorMessage: e.message,
        isVerifyingOtp: false,
      );
      return false;
    } catch (_) {
      state = state.copyWith(
        status: AuthStatus.backendOffline,
        errorCode: 'UNKNOWN_ERROR',
        errorMessage: 'Unable to reach MEDICOPTER server right now.',
        isVerifyingOtp: false,
      );
      return false;
    }
  }

  Future<bool> requestOtp(String phoneE164, {bool isResend = false}) async {
    if (state.isSendingOtp) return false;

    state = state.copyWith(
      isSendingOtp: true,
      pendingPhoneE164: phoneE164,
      clearError: true,
    );

    final completer = Completer<bool>();

    try {
      await _repo.requestOtp(
        phoneE164: phoneE164,
        forceResendingToken: isResend ? state.resendToken : null,
        onAutoVerified: () async {
          final ok = await authorizeExistingFirebaseSession();
          state = state.copyWith(isSendingOtp: false);
          if (!completer.isCompleted) completer.complete(ok);
        },
        onCodeSent: (String verificationId, int? resendToken) {
          state = state.copyWith(
            isSendingOtp: false,
            verificationId: verificationId,
            resendToken: resendToken,
            clearError: true,
          );
          if (!completer.isCompleted) completer.complete(true);
        },
        onVerificationFailed: (AuthVerificationFailure error) {
          state = state.copyWith(
            isSendingOtp: false,
            errorCode: error.code,
            errorMessage: error.message,
          );
          if (!completer.isCompleted) completer.complete(false);
        },
        onAutoRetrievalTimeout: (String verificationId) {
          state = state.copyWith(verificationId: verificationId);
        },
      );
    } catch (_) {
      state = state.copyWith(
        isSendingOtp: false,
        errorCode: 'OTP_SEND_FAILED',
        errorMessage: 'Unable to send verification code. Please try again.',
      );
      if (!completer.isCompleted) completer.complete(false);
    }

    return completer.future.timeout(
      const Duration(seconds: 65),
      onTimeout: () {
        state = state.copyWith(
          isSendingOtp: false,
          errorCode: 'OTP_TIMEOUT',
          errorMessage: 'OTP request timed out. Please try again.',
        );
        return false;
      },
    );
  }

  Future<bool> verifyOtpAndSignIn(String smsCode) async {
    if (state.isVerifyingOtp) return false;

    final verId = state.verificationId;
    if (verId == null || verId.isEmpty) {
      state = state.copyWith(
        errorCode: 'SESSION_EXPIRED',
        errorMessage: 'Verification session expired. Please request a new OTP.',
      );
      return false;
    }

    state = state.copyWith(isVerifyingOtp: true, clearError: true);

    try {
      final profile = await _repo.submitOtpAndAuthorize(
        verificationId: verId,
        smsCode: smsCode,
      );
      state = state.copyWith(
        status: AuthStatus.authenticated,
        profile: profile,
        isVerifyingOtp: false,
        clearOtpSession: true,
        clearError: true,
      );
      return true;
    } on AuthVerificationFailure catch (e) {
      state = state.copyWith(
        isVerifyingOtp: false,
        errorCode: e.code,
        errorMessage: e.message,
      );
      return false;
    } on AppException catch (e) {
      if (e.requiresSignOut) {
        await _clearSignedOutSession(e);
      } else {
        state = state.copyWith(
          status: AuthStatus.backendOffline,
          isVerifyingOtp: false,
          errorCode: e.code,
          errorMessage: e.message,
        );
      }
      return false;
    } catch (_) {
      state = state.copyWith(
        isVerifyingOtp: false,
        errorCode: 'UNKNOWN_ERROR',
        errorMessage: 'Sign-in could not be completed. Please try again.',
      );
      return false;
    }
  }

  void clearError() {
    state = state.copyWith(clearError: true);
  }

  Future<void> resumeDemoSession() async {
    if (!_isDemoMode) return;
    final repo = _repo;
    if (repo is DemoPatientAuthRepository) {
      repo.resumeDemoSession();
    }
    final profile = await repo.verifyPatientWithBackend();
    state = state.copyWith(
      status: AuthStatus.authenticated,
      profile: profile,
      clearError: true,
      clearOtpSession: true,
    );
  }

  Future<void> _clearSignedOutSession(AppException e) async {
    try {
      await ref.read(deliveryProvider.notifier).resetSession();
      ref.read(medicineRequestsProvider.notifier).resetSession();
      ref.read(notificationsProvider.notifier).clear();
      await _repo.signOut();
    } catch (_) {
      // Ensure local state always resets even if cleanup encounters a transient error
    }
    final isDenied =
        e.code == 'PATIENT_NOT_ENROLLED' ||
        e.code == 'PATIENT_SUSPENDED' ||
        e.code == 'PATIENT_UID_MISMATCH' ||
        e.code == 'PATIENT_UID_CONFLICT';
    state = state.copyWith(
      status: isDenied ? AuthStatus.denied : AuthStatus.unauthenticated,
      clearProfile: true,
      clearOtpSession: true,
      isVerifyingOtp: false,
      errorCode: e.code,
      errorMessage: e.message,
    );
  }

  Future<void> signOut() async {
    if (_isSigningOut) return;
    _isSigningOut = true;
    try {
      await ref.read(deliveryProvider.notifier).resetSession();
      ref.read(medicineRequestsProvider.notifier).resetSession();
      ref.read(notificationsProvider.notifier).clear();
      await _repo.signOut();
    } catch (_) {
      // Ensure local auth state clears cleanly
    } finally {
      _isSigningOut = false;
      state = AuthState(
        status: AuthStatus.unauthenticated,
        firebaseAvailable: _repo.isFirebaseConfigured,
      );
    }
  }
}

final authProvider = NotifierProvider<AuthNotifier, AuthState>(
  AuthNotifier.new,
);
