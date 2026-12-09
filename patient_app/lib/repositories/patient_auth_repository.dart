import '../models/patient_profile.dart';
import '../services/patient_api_service.dart';
import '../services/patient_session_manager.dart';
import '../services/secure_prefs_service.dart';

class PatientAuthRepository {
  PatientAuthRepository({
    required PatientApiService apiService,
    required PatientSessionManager sessionManager,
    required SecurePrefsService prefsService,
  }) : _apiService = apiService,
       _sessionManager = sessionManager,
       _prefsService = prefsService;

  final PatientApiService _apiService;
  final PatientSessionManager _sessionManager;
  final SecurePrefsService _prefsService;

  Future<bool> hasStoredSession() async {
    final tokens = await _sessionManager.getStoredTokens();
    return tokens != null && tokens.hasValidPair;
  }

  Future<String?> getValidAccessToken({bool forceRefresh = false}) async {
    if (forceRefresh) {
      return _sessionManager.refreshAccessToken();
    }
    return _sessionManager.getValidAccessToken();
  }

  Future<PatientProfile> register({
    required String name,
    required String email,
    required String password,
    String languagePref = 'en',
  }) async {
    final res = await _apiService.register(
      name: name,
      email: email,
      password: password,
      languagePref: languagePref,
    );
    await _sessionManager.saveSessionTokens(res.tokens);
    await _prefsService.writeLanguagePreference(res.profile.languagePref);
    return res.profile;
  }

  Future<PatientProfile> login({
    required String email,
    required String password,
  }) async {
    final res = await _apiService.login(
      email: email,
      password: password,
    );
    await _sessionManager.saveSessionTokens(res.tokens);
    await _prefsService.writeLanguagePreference(res.profile.languagePref);
    return res.profile;
  }

  Future<PasswordResetStatusResult> getPasswordResetStatus() {
    return _apiService.fetchPasswordResetStatus();
  }

  Future<PasswordResetRequestResult> requestPasswordReset({
    required String email,
  }) {
    return _apiService.requestPasswordReset(email: email);
  }

  Future<void> resetPassword({
    required String token,
    required String newPassword,
  }) {
    return _apiService.resetPassword(
      token: token,
      newPassword: newPassword,
    );
  }

  Future<PatientProfile> fetchCurrentProfile() {
    return _apiService.fetchMe();
  }

  Future<void> logout() async {
    final tokens = await _sessionManager.getStoredTokens();
    try {
      await _apiService.logout(
        refreshToken: tokens?.refreshToken,
        accessToken: tokens?.accessToken,
      );
    } catch (_) {
      // Best-effort server revoke; local secure credentials are still cleared
    }
    await clearLocalSession();
  }

  Future<void> logoutAllSessions() async {
    await _apiService.logoutAll();
    await clearLocalSession();
  }

  Future<void> clearLocalSession() async {
    await _sessionManager.clearSession();
    await _prefsService.clearAll();
  }
}
