import 'package:dio/dio.dart';

import 'patient_session_manager.dart';

/// Attaches the current JWT access token to protected patient endpoints and
/// performs at most one single-flight refresh + retry on HTTP 401.
class AuthInterceptor extends Interceptor {
  AuthInterceptor({
    required PatientSessionManager sessionManager,
    required Dio retryDio,
  }) : _sessionManager = sessionManager,
       _retryDio = retryDio;

  static const String _retriedExtraKey = '_medicopterRetriedAfterRefresh';
  static const String _usedAccessTokenExtraKey = '_medicopterUsedAccessToken';

  final PatientSessionManager _sessionManager;
  final Dio _retryDio;

  static bool _isPublicAuthPath(String path) {
    return path.endsWith('/api/patient/auth/register') ||
        path.endsWith('/api/patient/auth/login') ||
        path.endsWith('/api/patient/auth/password-reset-status') ||
        path.endsWith('/api/patient/auth/forgot-password') ||
        path.endsWith('/api/patient/auth/reset-password') ||
        path.endsWith('/api/patient/auth/refresh');
  }

  static bool _isNonRecoverable401(dynamic data) {
    if (data is! Map) return false;
    final code = (data['code'] as String? ?? '').trim();
    return code == 'PATIENT_NOT_REGISTERED' ||
        code == 'PATIENT_SUSPENDED' ||
        code == 'DEVICE_TOKEN_FORBIDDEN' ||
        code == 'CAMERA_TOKEN_FORBIDDEN' ||
        code == 'OPERATOR_TOKEN_FORBIDDEN';
  }

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    if (_isPublicAuthPath(options.path)) {
      handler.next(options);
      return;
    }

    try {
      final token = await _sessionManager.getValidAccessToken();
      if (token != null && token.isNotEmpty) {
        options.headers['Authorization'] = 'Bearer $token';
        options.extra[_usedAccessTokenExtraKey] = token;
      }
      handler.next(options);
    } catch (err) {
      if (err is DioException) {
        handler.reject(err);
        return;
      }
      handler.next(options);
    }
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final response = err.response;
    final options = err.requestOptions;

    final alreadyRetried = options.extra[_retriedExtraKey] == true;
    final statusCode = response?.statusCode;

    if (statusCode != 401 ||
        alreadyRetried ||
        _isPublicAuthPath(options.path) ||
        _isNonRecoverable401(response?.data)) {
      handler.next(err);
      return;
    }

    final usedToken = options.extra[_usedAccessTokenExtraKey] as String?;
    try {
      final refreshedToken = await _sessionManager.refreshAccessToken(
        failedAccessToken: usedToken,
      );
      if (refreshedToken == null || refreshedToken.isEmpty) {
        handler.next(err);
        return;
      }

      final retryHeaders = Map<String, dynamic>.from(options.headers);
      retryHeaders['Authorization'] = 'Bearer $refreshedToken';

      final retryExtra = Map<String, dynamic>.from(options.extra);
      retryExtra[_retriedExtraKey] = true;
      retryExtra[_usedAccessTokenExtraKey] = refreshedToken;

      final retryOptions = options.copyWith(
        headers: retryHeaders,
        extra: retryExtra,
      );

      final retryResponse = await _retryDio.fetch<dynamic>(retryOptions);
      handler.resolve(retryResponse);
    } on DioException catch (retryErr) {
      handler.next(retryErr);
    } catch (_) {
      handler.next(err);
    }
  }
}
