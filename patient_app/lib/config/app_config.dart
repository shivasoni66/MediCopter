import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

class AppConfig {
  const AppConfig({
    required this.apiBaseUrl,
    this.firebaseApiKey = '',
    this.firebaseAppId = '',
    this.firebaseMessagingSenderId = '',
    this.firebaseProjectId = '',
    this.isDemoMode = false,
  });

  static const String defaultApiBaseUrl =
      'https://medicopter-backend.onrender.com';

  static const String rawPatientAppMode = String.fromEnvironment(
    'PATIENT_APP_MODE',
    defaultValue: 'production',
  );

  final String apiBaseUrl;
  final String firebaseApiKey;
  final String firebaseAppId;
  final String firebaseMessagingSenderId;
  final String firebaseProjectId;

  /// Only activates when running in Flutter debug builds (`kDebugMode`) AND
  /// `--dart-define=PATIENT_APP_MODE=demo` is explicitly provided.
  final bool isDemoMode;

  static bool resolveDemoMode({
    required String rawMode,
    bool isDebugBuild = kDebugMode,
  }) {
    if (!isDebugBuild) return false;
    return rawMode.trim().toLowerCase() == 'demo';
  }

  factory AppConfig.fromEnvironment() {
    const rawUrl = String.fromEnvironment(
      'API_BASE_URL',
      defaultValue: defaultApiBaseUrl,
    );
    return AppConfig(
      apiBaseUrl: sanitizeBaseUrl(rawUrl, isReleaseBuild: kReleaseMode),
      firebaseApiKey: const String.fromEnvironment('FIREBASE_API_KEY'),
      firebaseAppId: const String.fromEnvironment('FIREBASE_APP_ID'),
      firebaseMessagingSenderId: const String.fromEnvironment(
        'FIREBASE_MESSAGING_SENDER_ID',
      ),
      firebaseProjectId: const String.fromEnvironment('FIREBASE_PROJECT_ID'),
      isDemoMode: resolveDemoMode(rawMode: rawPatientAppMode),
    );
  }

  static bool _isPrivateOrLocalHost(String host) {
    final h = host.trim().toLowerCase();
    if (h == 'localhost' ||
        h == '::1' ||
        h.endsWith('.local') ||
        h.startsWith('127.') ||
        h == '10.0.2.2' ||
        h.startsWith('10.') ||
        h.startsWith('192.168.') ||
        h == '0.0.0.0') {
      return true;
    }
    final m = RegExp(r'^172\.(\d+)\.').firstMatch(h);
    if (m != null) {
      final second = int.tryParse(m.group(1) ?? '');
      if (second != null && second >= 16 && second <= 31) return true;
    }
    return false;
  }

  static String sanitizeBaseUrl(
    String raw, {
    bool isReleaseBuild = kReleaseMode,
  }) {
    var trimmed = raw.trim();
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.substring(0, trimmed.length - 1);
    }
    if (trimmed.isEmpty) {
      return defaultApiBaseUrl;
    }
    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      return defaultApiBaseUrl;
    }
    final scheme = uri.scheme.toLowerCase();
    final host = uri.host.toLowerCase();
    if (isReleaseBuild) {
      if (scheme != 'https' || _isPrivateOrLocalHost(host)) {
        return defaultApiBaseUrl;
      }
      return trimmed;
    }
    final isLocalHost =
        host == 'localhost' || host == '127.0.0.1' || host == '10.0.2.2';
    if (scheme != 'https' && !(scheme == 'http' && isLocalHost)) {
      return defaultApiBaseUrl;
    }
    return trimmed;
  }

  String get patientSocketNamespaceUrl => '$apiBaseUrl/patient';

  bool get hasExplicitFirebaseOptions =>
      firebaseApiKey.isNotEmpty &&
      firebaseAppId.isNotEmpty &&
      firebaseMessagingSenderId.isNotEmpty &&
      firebaseProjectId.isNotEmpty;

  FirebaseOptions? toFirebaseOptions() {
    if (!hasExplicitFirebaseOptions) return null;
    return FirebaseOptions(
      apiKey: firebaseApiKey,
      appId: firebaseAppId,
      messagingSenderId: firebaseMessagingSenderId,
      projectId: firebaseProjectId,
    );
  }
}
