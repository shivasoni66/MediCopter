import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

class AppException implements Exception {
  const AppException({
    required this.message,
    this.code = 'UNKNOWN_ERROR',
    this.statusCode,
    this.requiresSignOut = false,
    this.isTransientNetwork = false,
  });

  final String message;
  final String code;
  final int? statusCode;
  final bool requiresSignOut;
  final bool isTransientNetwork;

  @override
  String toString() => 'AppException($code, status=$statusCode): $message';

  factory AppException.fromDioException(DioException err) {
    final req = err.requestOptions;
    final uri = req.uri;
    final statusCode = err.response?.statusCode;
    final data = err.response?.data;
    String? serverCode;
    String? serverMessage;
    if (data is Map) {
      final rawCode = data['code'];
      if (rawCode is String && rawCode.trim().isNotEmpty) {
        serverCode = rawCode.trim();
      }
      final rawMsg = data['error'] ?? data['message'];
      if (rawMsg is String && rawMsg.trim().isNotEmpty) {
        serverMessage = rawMsg.trim();
      }
    }

    if (kDebugMode) {
      debugPrint(
        '[MedicopterApi] ${req.method} ${req.path} (host=${uri.host}) '
        'failed: dioType=${err.type.name} status=${statusCode ?? "none"} '
        'code=${serverCode ?? "none"}',
      );
    }

    if (err.type == DioExceptionType.connectionTimeout ||
        err.type == DioExceptionType.sendTimeout ||
        err.type == DioExceptionType.receiveTimeout) {
      return const AppException(
        code: 'NETWORK_TIMEOUT',
        message:
            'The request timed out while contacting the MEDICOPTER server. Please check your internet connection and try again.',
        isTransientNetwork: true,
      );
    }

    if (err.type == DioExceptionType.badCertificate) {
      return const AppException(
        code: 'NETWORK_TLS_ERROR',
        message: 'Could not verify a secure connection to MEDICOPTER server.',
        isTransientNetwork: true,
      );
    }

    if (err.type == DioExceptionType.cancel) {
      return const AppException(
        code: 'REQUEST_CANCELLED',
        message: 'Request was cancelled.',
        isTransientNetwork: true,
      );
    }

    if (err.type == DioExceptionType.connectionError) {
      return const AppException(
        code: 'NETWORK_UNAVAILABLE',
        message:
            'Unable to connect to the MEDICOPTER server. Check mobile data or Wi-Fi and try again.',
        isTransientNetwork: true,
      );
    }

    return AppException.fromServerCode(
      code: serverCode ?? 'HTTP_${statusCode ?? 0}',
      statusCode: statusCode,
      serverMessage: serverMessage,
    );
  }

  factory AppException.fromServerCode({
    required String code,
    int? statusCode,
    String? serverMessage,
  }) {
    switch (code) {
      case 'NAME_REQUIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message: serverMessage ?? 'Please enter your full name.',
        );
      case 'EMAIL_REQUIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message: serverMessage ?? 'Please enter your email address.',
        );
      case 'INVALID_EMAIL':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message: serverMessage ?? 'Please enter a valid email address.',
        );
      case 'PASSWORD_REQUIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message: serverMessage ?? 'Please enter your password.',
        );
      case 'WEAK_PASSWORD':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message:
              serverMessage ?? 'Password must be at least 8 characters long.',
        );
      case 'PASSWORD_TOO_LONG':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message: serverMessage ?? 'Password must not exceed 128 characters.',
        );
      case 'EMAIL_ALREADY_EXISTS':
        return AppException(
          code: code,
          statusCode: statusCode ?? 409,
          message:
              serverMessage ??
              'An account with this email is already registered. Please sign in instead.',
        );
      case 'INVALID_CREDENTIALS':
        return AppException(
          code: code,
          statusCode: statusCode ?? 401,
          message: serverMessage ?? 'Invalid email or password.',
        );
      case 'RESET_TOKEN_REQUIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message:
              serverMessage ?? 'Please enter the reset token from your email.',
        );
      case 'RESET_TOKEN_INVALID_OR_EXPIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 400,
          message:
              serverMessage ??
              'That password reset token is invalid or has expired.',
        );
      case 'LOGIN_RATE_LIMITED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 429,
          isTransientNetwork: true,
          message:
              serverMessage ??
              'Too many sign-in attempts. Please wait a few minutes and try again.',
        );
      case 'EMAIL_PROVIDER_UNCONFIGURED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 503,
          message:
              serverMessage ??
              'Password reset requires email delivery configuration on the server.',
        );
      case 'EMAIL_DELIVERY_FAILED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 502,
          isTransientNetwork: true,
          message:
              serverMessage ??
              'Unable to send password reset email right now. Please try again shortly.',
        );
      case 'PATIENT_NOT_REGISTERED':
      case 'PATIENT_NOT_ENROLLED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 403,
          requiresSignOut: true,
          message:
              serverMessage ??
              'This account is not registered as an active MEDICOPTER patient.',
        );
      case 'PATIENT_SUSPENDED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 403,
          requiresSignOut: true,
          message:
              serverMessage ??
              'Your patient account has been suspended. Please contact the clinic administrator.',
        );
      case 'SESSION_REVOKED':
      case 'SESSION_NOT_FOUND':
      case 'REFRESH_TOKEN_REUSED':
      case 'REFRESH_TOKEN_EXPIRED':
      case 'REFRESH_TOKEN_INVALID':
      case 'REFRESH_TOKEN_CONFLICT':
      case 'PATIENT_TOKEN_EXPIRED':
      case 'PATIENT_TOKEN_REVOKED':
      case 'PATIENT_AUTH_INVALID':
      case 'PATIENT_AUTH_REQUIRED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 401,
          requiresSignOut: true,
          message:
              serverMessage ??
              'Your session has expired. Please sign in again.',
        );
      case 'DEVICE_TOKEN_FORBIDDEN':
      case 'CAMERA_TOKEN_FORBIDDEN':
      case 'OPERATOR_TOKEN_FORBIDDEN':
        return AppException(
          code: code,
          statusCode: statusCode ?? 401,
          requiresSignOut: true,
          message: 'Invalid credential type for patient access.',
        );
      case 'DELIVERY_NOT_FOUND':
        return AppException(
          code: code,
          statusCode: statusCode ?? 404,
          message: 'This delivery could not be found or is no longer accessible to your account.',
        );
      case 'NOTIFICATION_NOT_FOUND':
        return AppException(
          code: code,
          statusCode: statusCode ?? 404,
          message: 'That notification is no longer available.',
        );
      case 'PATIENT_AUTH_UNCONFIGURED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 503,
          isTransientNetwork: true,
          message:
              'Patient account service is temporarily unavailable on the server. Please try again later.',
        );
      case 'DB_UNAVAILABLE':
        return AppException(
          code: code,
          statusCode: statusCode ?? 503,
          isTransientNetwork: true,
          message: 'MEDICOPTER database is temporarily unavailable. Please retry in a moment.',
        );
      case 'RATE_LIMITED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 429,
          isTransientNetwork: true,
          message:
              'Too many requests. Please wait a moment before trying again.',
        );
      default:
        final isServiceUnavailable =
            statusCode == 502 || statusCode == 503 || statusCode == 504;
        final isServerError = statusCode == null || statusCode >= 500;
        final isValidationError = statusCode == 400 || statusCode == 422;
        return AppException(
          code: code,
          statusCode: statusCode,
          isTransientNetwork: isServerError,
          message:
              serverMessage ??
              (isServiceUnavailable
                  ? 'MEDICOPTER server is temporarily unavailable. Please retry shortly.'
                  : isServerError
                  ? 'An unexpected server error occurred. Please try again later.'
                  : isValidationError
                  ? 'Please check your entered information and try again.'
                  : 'Unable to complete your request. Please try again.'),
        );
    }
  }
}
