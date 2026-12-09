import 'package:dio/dio.dart';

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
    if (err.type == DioExceptionType.connectionTimeout ||
        err.type == DioExceptionType.sendTimeout ||
        err.type == DioExceptionType.receiveTimeout) {
      return const AppException(
        code: 'NETWORK_TIMEOUT',
        message: 'MEDICOPTER server is taking longer than usual to respond. Please check your internet connection and retry.',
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
        message: 'Unable to reach the MEDICOPTER server. Check mobile data or Wi-Fi and try again.',
        isTransientNetwork: true,
      );
    }

    final statusCode = err.response?.statusCode;
    final data = err.response?.data;
    String? serverCode;
    if (data is Map) {
      final rawCode = data['code'];
      if (rawCode is String && rawCode.trim().isNotEmpty) {
        serverCode = rawCode.trim();
      }
    }

    return AppException.fromServerCode(
      code: serverCode ?? 'HTTP_${statusCode ?? 0}',
      statusCode: statusCode,
    );
  }

  factory AppException.fromServerCode({required String code, int? statusCode}) {
    switch (code) {
      case 'PATIENT_NOT_ENROLLED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 403,
          requiresSignOut: true,
          message: 'This phone number is not enrolled for a MEDICOPTER delivery. Please contact your medical coordinator to register your number.',
        );
      case 'PATIENT_SUSPENDED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 403,
          requiresSignOut: true,
          message: 'Your patient access is currently suspended. Please contact MEDICOPTER support for assistance.',
        );
      case 'PATIENT_UID_MISMATCH':
      case 'PATIENT_UID_CONFLICT':
        return AppException(
          code: code,
          statusCode: statusCode ?? 403,
          requiresSignOut: true,
          message: 'This patient account is linked to another verification session. Please contact support to verify your identity.',
        );
      case 'PATIENT_TOKEN_EXPIRED':
      case 'PATIENT_TOKEN_REVOKED':
      case 'PATIENT_AUTH_INVALID':
      case 'PATIENT_AUTH_REQUIRED':
      case 'PATIENT_PHONE_UNVERIFIED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 401,
          requiresSignOut: true,
          message: 'Your session has expired. Please sign in again.',
        );
      case 'DEVICE_TOKEN_FORBIDDEN':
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
      case 'PATIENT_AUTH_UNCONFIGURED':
        return AppException(
          code: code,
          statusCode: statusCode ?? 503,
          isTransientNetwork: true,
          message: 'Patient sign-in is temporarily unavailable on the server. Please try again later.',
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
        final transient = statusCode == null || statusCode >= 500;
        return AppException(
          code: code,
          statusCode: statusCode,
          isTransientNetwork: transient,
          message: transient
              ? 'MEDICOPTER service is temporarily unavailable. Please retry shortly.'
              : 'Unable to complete your request. Please try again.',
        );
    }
  }
}
