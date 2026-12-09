import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';

class AuthSessionUser {
  const AuthSessionUser({required this.id});

  // Opaque local presence marker; UI never displays raw Firebase UID.
  final String id;
}

class AuthVerificationFailure implements Exception {
  const AuthVerificationFailure({required this.code, required this.message});

  final String code;
  final String message;

  @override
  String toString() => 'AuthVerificationFailure($code): $message';
}

abstract class AuthGateway {
  bool get isConfigured;

  AuthSessionUser? get currentUser;

  Stream<AuthSessionUser?> authStateChanges();

  Future<String?> getIdToken({bool forceRefresh = false});

  Future<void> verifyPhoneNumber({
    required String phoneE164,
    int? forceResendingToken,
    required void Function() onAutoVerified,
    required void Function(String verificationId, int? resendToken) onCodeSent,
    required void Function(AuthVerificationFailure error) onVerificationFailed,
    required void Function(String verificationId) onAutoRetrievalTimeout,
  });

  Future<void> verifyOtpCode({
    required String verificationId,
    required String smsCode,
  });

  Future<void> signOut();
}

class FirebaseAuthGateway implements AuthGateway {
  FirebaseAuthGateway({required this.firebaseConfigured, FirebaseAuth? auth})
    : _authOverride = auth;

  final bool firebaseConfigured;
  final FirebaseAuth? _authOverride;

  FirebaseAuth? get _auth {
    if (!firebaseConfigured) return null;
    if (_authOverride != null) return _authOverride;
    if (Firebase.apps.isEmpty) return null;
    return FirebaseAuth.instance;
  }

  @override
  bool get isConfigured => _auth != null;

  @override
  AuthSessionUser? get currentUser {
    final user = _auth?.currentUser;
    if (user == null) return null;
    return AuthSessionUser(id: user.uid);
  }

  @override
  Stream<AuthSessionUser?> authStateChanges() {
    final auth = _auth;
    if (auth == null) {
      return Stream<AuthSessionUser?>.value(null);
    }
    return auth.authStateChanges().map(
      (user) => user == null ? null : AuthSessionUser(id: user.uid),
    );
  }

  @override
  Future<String?> getIdToken({bool forceRefresh = false}) async {
    final user = _auth?.currentUser;
    if (user == null) return null;
    try {
      return await user.getIdToken(forceRefresh);
    } on FirebaseAuthException catch (e) {
      throw _mapFirebaseAuthException(e);
    } catch (_) {
      throw const AuthVerificationFailure(
        code: 'token-refresh-failed',
        message: 'Could not refresh your sign-in session. Please try again.',
      );
    }
  }

  @override
  Future<void> verifyPhoneNumber({
    required String phoneE164,
    int? forceResendingToken,
    required void Function() onAutoVerified,
    required void Function(String verificationId, int? resendToken) onCodeSent,
    required void Function(AuthVerificationFailure error) onVerificationFailed,
    required void Function(String verificationId) onAutoRetrievalTimeout,
  }) async {
    final auth = _auth;
    if (auth == null) {
      onVerificationFailed(
        const AuthVerificationFailure(
          code: 'FIREBASE_NOT_CONFIGURED',
          message: 'Firebase Phone Authentication is not configured in this build yet.',
        ),
      );
      return;
    }

    await auth.verifyPhoneNumber(
      phoneNumber: phoneE164,
      forceResendingToken: forceResendingToken,
      timeout: const Duration(seconds: 60),
      verificationCompleted: (PhoneAuthCredential credential) async {
        try {
          await auth.signInWithCredential(credential);
          onAutoVerified();
        } on FirebaseAuthException catch (e) {
          onVerificationFailed(_mapFirebaseAuthException(e));
        } catch (_) {
          onVerificationFailed(
            const AuthVerificationFailure(
              code: 'AUTO_VERIFY_FAILED',
              message: 'Automatic verification failed. Please enter the OTP manually.',
            ),
          );
        }
      },
      verificationFailed: (FirebaseAuthException e) {
        onVerificationFailed(_mapFirebaseAuthException(e));
      },
      codeSent: onCodeSent,
      codeAutoRetrievalTimeout: onAutoRetrievalTimeout,
    );
  }

  @override
  Future<void> verifyOtpCode({
    required String verificationId,
    required String smsCode,
  }) async {
    final auth = _auth;
    if (auth == null) {
      throw const AuthVerificationFailure(
        code: 'FIREBASE_NOT_CONFIGURED',
        message: 'Firebase Phone Authentication is not configured.',
      );
    }
    try {
      final credential = PhoneAuthProvider.credential(
        verificationId: verificationId,
        smsCode: smsCode.trim(),
      );
      await auth.signInWithCredential(credential);
    } on FirebaseAuthException catch (e) {
      throw _mapFirebaseAuthException(e);
    } catch (_) {
      throw const AuthVerificationFailure(
        code: 'verification-failed',
        message:
            'OTP verification failed. Please check the code and try again.',
      );
    }
  }

  @override
  Future<void> signOut() async {
    final auth = _auth;
    if (auth != null) {
      await auth.signOut();
    }
  }

  static AuthVerificationFailure _mapFirebaseAuthException(
    FirebaseAuthException e,
  ) {
    switch (e.code) {
      case 'invalid-phone-number':
        return const AuthVerificationFailure(
          code: 'invalid-phone-number',
          message: 'Please enter a valid 10-digit mobile number.',
        );
      case 'too-many-requests':
        return const AuthVerificationFailure(
          code: 'too-many-requests',
          message:
              'Too many OTP attempts. Please wait a few minutes and try again.',
        );
      case 'invalid-verification-code':
        return const AuthVerificationFailure(
          code: 'invalid-verification-code',
          message: 'The 6-digit OTP is incorrect. Please check and try again.',
        );
      case 'session-expired':
      case 'invalid-verification-id':
        return AuthVerificationFailure(
          code: e.code,
          message: 'The OTP session has expired. Please tap Resend OTP to get a new code.',
        );
      case 'app-not-authorized':
      case 'missing-client-identifier':
        return AuthVerificationFailure(
          code: e.code,
          message: 'App verification could not be authorized on this device. Check Play Services and Firebase SHA configuration.',
        );
      case 'network-request-failed':
        return const AuthVerificationFailure(
          code: 'network-request-failed',
          message: 'Network unavailable. Check your internet connection and try again.',
        );
      case 'quota-exceeded':
        return const AuthVerificationFailure(
          code: 'quota-exceeded',
          message: 'OTP verification quota reached temporarily. Please try again later.',
        );
      default:
        return AuthVerificationFailure(
          code: e.code,
          message:
              'Phone verification could not be completed. Please try again.',
        );
    }
  }
}
