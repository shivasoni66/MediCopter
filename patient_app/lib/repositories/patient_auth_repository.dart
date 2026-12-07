import '../models/patient_profile.dart';
import '../services/auth_gateway.dart';
import '../services/patient_api_service.dart';
import '../services/secure_prefs_service.dart';

class PatientAuthRepository {
  PatientAuthRepository({
    required this._authGateway,
    required this._apiService,
    required this._securePrefs,
  });

  final AuthGateway _authGateway;
  final PatientApiService _apiService;
  final SecurePrefsService _securePrefs;

  bool get isFirebaseConfigured => _authGateway.isConfigured;

  AuthSessionUser? get currentFirebaseUser => _authGateway.currentUser;

  Future<PatientProfile> verifyPatientWithBackend() async {
    final profile = await _apiService.fetchMe();
    await _securePrefs.writeLanguagePreference(profile.languagePref);
    return profile;
  }

  Future<void> requestOtp({
    required String phoneE164,
    int? forceResendingToken,
    required void Function() onAutoVerified,
    required void Function(String verificationId, int? resendToken) onCodeSent,
    required void Function(AuthVerificationFailure error) onVerificationFailed,
    required void Function(String verificationId) onAutoRetrievalTimeout,
  }) {
    return _authGateway.verifyPhoneNumber(
      phoneE164: phoneE164,
      forceResendingToken: forceResendingToken,
      onAutoVerified: onAutoVerified,
      onCodeSent: onCodeSent,
      onVerificationFailed: onVerificationFailed,
      onAutoRetrievalTimeout: onAutoRetrievalTimeout,
    );
  }

  Future<PatientProfile> submitOtpAndAuthorize({
    required String verificationId,
    required String smsCode,
  }) async {
    await _authGateway.verifyOtpCode(
      verificationId: verificationId,
      smsCode: smsCode,
    );
    return verifyPatientWithBackend();
  }

  Future<void> signOut() async {
    await _authGateway.signOut();
    await _securePrefs.clearAll();
  }
}
