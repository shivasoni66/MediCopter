import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class SecurePrefsService {
  SecurePrefsService({FlutterSecureStorage? storage})
    : _storage =
          storage ?? const FlutterSecureStorage(aOptions: AndroidOptions());

  static const String _langPrefKey = 'medicopter_patient_lang_pref';

  final FlutterSecureStorage _storage;

  Future<String?> readLanguagePreference() async {
    try {
      return await _storage.read(key: _langPrefKey);
    } catch (_) {
      return null;
    }
  }

  Future<void> writeLanguagePreference(String lang) async {
    try {
      final clean = lang == 'hi' ? 'hi' : 'en';
      await _storage.write(key: _langPrefKey, value: clean);
    } catch (_) {
      // Ignore secure keystore transient errors for non-critical UI preference
    }
  }

  Future<void> clearAll() async {
    try {
      await _storage.deleteAll();
    } catch (_) {
      // Best-effort cleanup on logout
    }
  }
}
