import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class StoredAuthTokens {
  const StoredAuthTokens({
    required this.accessToken,
    required this.refreshToken,
    this.accessTokenExpiresAt,
    this.refreshTokenExpiresAt,
  });

  final String accessToken;
  final String refreshToken;
  final DateTime? accessTokenExpiresAt;
  final DateTime? refreshTokenExpiresAt;

  bool get hasValidPair =>
      accessToken.trim().isNotEmpty && refreshToken.trim().isNotEmpty;

  bool isAccessExpired({Duration buffer = const Duration(seconds: 30)}) {
    final exp = accessTokenExpiresAt ?? _extractJwtExp(accessToken);
    if (exp == null) return false;
    return !exp.isAfter(DateTime.now().toUtc().add(buffer));
  }

  bool isRefreshExpired() {
    final exp = refreshTokenExpiresAt ?? _extractJwtExp(refreshToken);
    if (exp == null) return false;
    return !exp.isAfter(DateTime.now().toUtc());
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
    'accessToken': accessToken,
    'refreshToken': refreshToken,
    if (accessTokenExpiresAt != null)
      'accessTokenExpiresAt': accessTokenExpiresAt!.toUtc().toIso8601String(),
    if (refreshTokenExpiresAt != null)
      'refreshTokenExpiresAt': refreshTokenExpiresAt!.toUtc().toIso8601String(),
  };

  factory StoredAuthTokens.fromJson(Map<String, dynamic> json) {
    DateTime? parseIso(dynamic raw) {
      if (raw is! String || raw.trim().isEmpty) return null;
      return DateTime.tryParse(raw.trim())?.toUtc();
    }

    return StoredAuthTokens(
      accessToken: (json['accessToken'] as String? ?? '').trim(),
      refreshToken: (json['refreshToken'] as String? ?? '').trim(),
      accessTokenExpiresAt: parseIso(json['accessTokenExpiresAt']),
      refreshTokenExpiresAt: parseIso(json['refreshTokenExpiresAt']),
    );
  }

  static DateTime? _extractJwtExp(String jwt) {
    final parts = jwt.split('.');
    if (parts.length != 3) return null;
    try {
      final normalized = base64Url.normalize(parts[1]);
      final decoded = utf8.decode(base64Url.decode(normalized));
      final payload = jsonDecode(decoded);
      if (payload is Map<String, dynamic> && payload['exp'] is num) {
        final expSec = (payload['exp'] as num).toInt();
        return DateTime.fromMillisecondsSinceEpoch(
          expSec * 1000,
          isUtc: true,
        );
      }
    } catch (_) {
      return null;
    }
    return null;
  }
}

abstract class TokenStorage {
  Future<void> saveTokens(StoredAuthTokens tokens);

  Future<StoredAuthTokens?> readTokens();

  Future<String?> readAccessToken();

  Future<String?> readRefreshToken();

  Future<void> clearTokens();
}

/// Encrypted hardware/keychain-backed token storage using flutter_secure_storage.
/// Tokens are never stored in SharedPreferences or unencrypted plain files.
class SecureTokenStorage implements TokenStorage {
  SecureTokenStorage({FlutterSecureStorage? storage})
    : _storage =
          storage ??
          const FlutterSecureStorage(
            aOptions: AndroidOptions(),
            iOptions: IOSOptions(
              accessibility: KeychainAccessibility.first_unlock_this_device,
            ),
          );

  static const String _tokensStorageKey = 'medicopter_patient_jwt_tokens_v1';

  final FlutterSecureStorage _storage;

  @override
  Future<void> saveTokens(StoredAuthTokens tokens) async {
    await _storage.write(
      key: _tokensStorageKey,
      value: jsonEncode(tokens.toJson()),
    );
  }

  @override
  Future<StoredAuthTokens?> readTokens() async {
    final raw = await _storage.read(key: _tokensStorageKey);
    if (raw == null || raw.trim().isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      final tokens = StoredAuthTokens.fromJson(decoded);
      return tokens.hasValidPair ? tokens : null;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<String?> readAccessToken() async {
    final tokens = await readTokens();
    return tokens?.accessToken;
  }

  @override
  Future<String?> readRefreshToken() async {
    final tokens = await readTokens();
    return tokens?.refreshToken;
  }

  @override
  Future<void> clearTokens() async {
    await _storage.delete(key: _tokensStorageKey);
  }
}
