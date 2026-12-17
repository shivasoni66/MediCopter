import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../config/app_config.dart';
import '../core/errors/app_exception.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';
import '../models/patient_notification.dart';
import '../models/patient_profile.dart';
import 'auth_interceptor.dart';
import 'patient_session_manager.dart';
import 'token_storage.dart';

class PasswordResetStatusResult {
  const PasswordResetStatusResult({
    required this.enabled,
    required this.provider,
  });

  final bool enabled;
  final String provider;

  factory PasswordResetStatusResult.fromJson(Map<String, dynamic> json) {
    return PasswordResetStatusResult(
      enabled: json['enabled'] == true,
      provider: (json['provider'] as String? ?? 'disabled').trim(),
    );
  }
}

class PasswordResetRequestResult {
  const PasswordResetRequestResult({
    required this.message,
    this.expiresInSec,
  });

  final String message;
  final int? expiresInSec;

  factory PasswordResetRequestResult.fromJson(Map<String, dynamic> json) {
    return PasswordResetRequestResult(
      message:
          (json['message'] as String? ??
                  'If an active account exists for that email, reset instructions have been sent.')
              .trim(),
      expiresInSec: (json['expiresInSec'] as num?)?.toInt(),
    );
  }
}

class PatientAuthSessionResult {
  const PatientAuthSessionResult({
    required this.profile,
    required this.tokens,
  });

  final PatientProfile profile;
  final StoredAuthTokens tokens;

  factory PatientAuthSessionResult.fromJson(Map<String, dynamic> json) {
    final rawPatient = json['patient'];
    final rawTokens = json['tokens'];
    if (rawPatient is! Map<String, dynamic> ||
        rawTokens is! Map<String, dynamic>) {
      throw const AppException(
        code: 'INVALID_RESPONSE',
        message: 'Unexpected authentication payload returned by MEDICOPTER.',
      );
    }
    return PatientAuthSessionResult(
      profile: PatientProfile.fromJson(rawPatient),
      tokens: StoredAuthTokens.fromJson(rawTokens),
    );
  }
}

class NotificationListResult {
  const NotificationListResult({
    required this.notifications,
    required this.unreadCount,
  });

  final List<PatientNotificationItem> notifications;
  final int unreadCount;
}

class PatientApiService {
  PatientApiService({
    required AppConfig config,
    required PatientSessionManager sessionManager,
    Dio? dio,
    Dio? authDio,
    HttpClientAdapter? httpClientAdapter,
    this.transientRetryDelay = const Duration(milliseconds: 350),
  }) : _sessionManager = sessionManager {
    final baseOptions = BaseOptions(
      baseUrl: config.apiBaseUrl,
      connectTimeout: const Duration(seconds: 12),
      receiveTimeout: const Duration(seconds: 15),
      sendTimeout: const Duration(seconds: 12),
      headers: const <String, dynamic>{
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    );

    _authDio = authDio ?? Dio(baseOptions);
    _dio = dio ?? Dio(baseOptions);

    if (httpClientAdapter != null) {
      _authDio.httpClientAdapter = httpClientAdapter;
      _dio.httpClientAdapter = httpClientAdapter;
    }

    _sessionManager.configureRefreshHandler((refreshToken) async {
      final session = await refreshTokens(refreshToken);
      return AuthRefreshResult(
        tokens: session.tokens,
        profile: session.profile,
      );
    });

    _dio.interceptors.add(
      AuthInterceptor(
        sessionManager: _sessionManager,
        retryDio: _authDio,
      ),
    );
  }

  final PatientSessionManager _sessionManager;
  final Duration transientRetryDelay;
  late final Dio _dio;
  late final Dio _authDio;

  bool _shouldRetryTransientGet(DioException e) {
    if (e.type == DioExceptionType.connectionError ||
        e.type == DioExceptionType.connectionTimeout ||
        e.type == DioExceptionType.receiveTimeout) {
      return true;
    }
    final status = e.response?.statusCode;
    return status == 502 || status == 503 || status == 504;
  }

  Future<Response<T>> _getWithRetry<T>(
    String path, {
    Map<String, dynamic>? queryParameters,
  }) async {
    try {
      return await _dio.get<T>(path, queryParameters: queryParameters);
    } on DioException catch (e) {
      if (!_shouldRetryTransientGet(e)) rethrow;
      if (transientRetryDelay > Duration.zero) {
        await Future<void>.delayed(transientRetryDelay);
      }
      return _dio.get<T>(path, queryParameters: queryParameters);
    }
  }

  Future<PatientAuthSessionResult> register({
    required String name,
    required String email,
    required String password,
    String languagePref = 'en',
  }) async {
    try {
      final response = await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/register',
        data: <String, dynamic>{
          'name': name.trim(),
          'email': email.trim().toLowerCase(),
          'password': password,
          'languagePref': languagePref,
        },
      );
      return PatientAuthSessionResult.fromJson(_requireMap(response.data));
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<PatientAuthSessionResult> login({
    required String email,
    required String password,
  }) async {
    try {
      final response = await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/login',
        data: <String, dynamic>{
          'email': email.trim().toLowerCase(),
          'password': password,
        },
      );
      return PatientAuthSessionResult.fromJson(_requireMap(response.data));
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<PasswordResetStatusResult> fetchPasswordResetStatus() async {
    try {
      final response = await _authDio.get<Map<String, dynamic>>(
        '/api/patient/auth/password-reset-status',
      );
      return PasswordResetStatusResult.fromJson(_requireMap(response.data));
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<PasswordResetRequestResult> requestPasswordReset({
    required String email,
  }) async {
    try {
      final response = await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/forgot-password',
        data: <String, dynamic>{
          'email': email.trim().toLowerCase(),
        },
      );
      return PasswordResetRequestResult.fromJson(_requireMap(response.data));
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<void> resetPassword({
    required String token,
    required String newPassword,
  }) async {
    try {
      await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/reset-password',
        data: <String, dynamic>{
          'token': token.trim(),
          'newPassword': newPassword,
        },
      );
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<PatientAuthSessionResult> refreshTokens(String refreshToken) async {
    try {
      final response = await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/refresh',
        data: <String, dynamic>{'refreshToken': refreshToken},
      );
      return PatientAuthSessionResult.fromJson(_requireMap(response.data));
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<void> logout({String? refreshToken, String? accessToken}) async {
    try {
      final headers = <String, dynamic>{};
      if (accessToken != null && accessToken.isNotEmpty) {
        headers['Authorization'] = 'Bearer $accessToken';
      }
      await _authDio.post<Map<String, dynamic>>(
        '/api/patient/auth/logout',
        data: <String, dynamic>{
          if (refreshToken != null && refreshToken.isNotEmpty)
            'refreshToken': refreshToken,
        },
        options: Options(headers: headers),
      );
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<void> logoutAll() async {
    try {
      await _dio.post<Map<String, dynamic>>('/api/patient/auth/logout-all');
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<PatientProfile> fetchMe() async {
    try {
      final response = await _getWithRetry<dynamic>('/api/patient/auth/me');
      final data = _requireMap(response.data);
      final rawPatient = data['patient'];
      if (rawPatient is! Map<String, dynamic>) {
        throw const AppException(
          code: 'INVALID_RESPONSE',
          message: 'Unexpected profile response format from MEDICOPTER.',
        );
      }
      return PatientProfile.fromJson(rawPatient);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<Delivery?> fetchCurrentDelivery() async {
    try {
      final response = await _getWithRetry<dynamic>(
        '/api/patient/deliveries/current',
      );
      final data = _requireMap(response.data);
      final hasActive = data['hasActiveDelivery'] == true;
      final rawDelivery = data['delivery'];
      if (!hasActive || rawDelivery == null) {
        return null;
      }
      if (rawDelivery is! Map<String, dynamic>) {
        throw const AppException(
          code: 'INVALID_RESPONSE',
          message: 'Unexpected active delivery payload from MEDICOPTER.',
        );
      }
      return Delivery.fromJson(rawDelivery);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<DeliveryHistoryPage> fetchDeliveryHistory({
    int page = 1,
    int limit = 20,
  }) async {
    try {
      final response = await _getWithRetry<dynamic>(
        '/api/patient/deliveries/history',
        queryParameters: <String, dynamic>{'page': page, 'limit': limit},
      );
      final data = _requireMap(response.data);
      return DeliveryHistoryPage.fromJson(data);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<Delivery> fetchDeliveryById(String deliveryId) async {
    try {
      final cleanId = deliveryId.trim();
      final response = await _getWithRetry<dynamic>(
        '/api/patient/deliveries/$cleanId',
      );
      final data = _requireMap(response.data);
      final rawDelivery = data['delivery'];
      if (rawDelivery is! Map<String, dynamic>) {
        throw const AppException(
          code: 'INVALID_RESPONSE',
          message: 'Unexpected delivery detail payload from MEDICOPTER.',
        );
      }
      return Delivery.fromJson(rawDelivery);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<MedicineRequest> submitMedicineRequest(
    CreateMedicineRequestInput input,
  ) async {
    final payload = input.toJson();
    final apiHost = Uri.tryParse(_dio.options.baseUrl)?.host ?? 'unknown';
    if (kDebugMode) {
      debugPrint(
        '[MedicopterApi] POST /api/patient/medicine-requests '
        '(host=$apiHost payloadKeys=${payload.keys.join(",")} '
        'form=${payload["medicineForm"]} unit=${payload["quantityUnit"]})',
      );
    }
    try {
      final response = await _dio.post<Map<String, dynamic>>(
        '/api/patient/medicine-requests',
        data: payload,
      );
      final authHeader = response.requestOptions.headers['Authorization'];
      final hasJwt = authHeader is String && authHeader.startsWith('Bearer ');
      final data = _requireMap(response.data);
      if (data['ok'] != true) {
        if (kDebugMode) {
          debugPrint(
            '[MedicopterApi] POST /api/patient/medicine-requests '
            'unexpected ok=${data["ok"]} status=${response.statusCode} hasJwt=$hasJwt',
          );
        }
        throw AppException(
          code: (data['code'] as String?)?.trim().isNotEmpty == true
              ? (data['code'] as String).trim()
              : 'INVALID_RESPONSE',
          statusCode: response.statusCode,
          message:
              (data['error'] as String?)?.trim().isNotEmpty == true
              ? (data['error'] as String).trim()
              : 'MEDICOPTER could not confirm saving your medicine request.',
        );
      }
      final rawReq = data['request'];
      if (rawReq is! Map<String, dynamic>) {
        throw AppException(
          code: 'INVALID_RESPONSE',
          statusCode: response.statusCode,
          message: 'Unexpected medicine request response from MEDICOPTER.',
        );
      }
      final created = MedicineRequest.fromJson(rawReq);
      if (created.requestId.trim().isEmpty) {
        throw AppException(
          code: 'INVALID_RESPONSE',
          statusCode: response.statusCode,
          message: 'Server did not return a valid medicine request ID.',
        );
      }
      if (kDebugMode) {
        debugPrint(
          '[MedicopterApi] POST /api/patient/medicine-requests '
          'status=${response.statusCode} hasJwt=$hasJwt ok=true '
          'requestId=${created.requestId} requestStatus=${created.status}',
        );
      }
      return created;
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<MedicineRequestPage> fetchMedicineRequests({
    int page = 1,
    int limit = 20,
  }) async {
    try {
      final response = await _getWithRetry<dynamic>(
        '/api/patient/medicine-requests',
        queryParameters: <String, dynamic>{'page': page, 'limit': limit},
      );
      final data = _requireMap(response.data);
      return MedicineRequestPage.fromJson(data);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<MedicineRequest> fetchMedicineRequestById(String requestId) async {
    try {
      final cleanId = requestId.trim();
      final response = await _getWithRetry<dynamic>(
        '/api/patient/medicine-requests/$cleanId',
      );
      final data = _requireMap(response.data);
      final rawReq = data['request'];
      if (rawReq is! Map<String, dynamic>) {
        throw const AppException(
          code: 'INVALID_RESPONSE',
          message: 'Unexpected medicine request detail payload from MEDICOPTER.',
        );
      }
      return MedicineRequest.fromJson(rawReq);
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<NotificationListResult> fetchNotifications({int limit = 50}) async {
    try {
      final response = await _getWithRetry<dynamic>(
        '/api/patient/notifications',
        queryParameters: <String, dynamic>{'limit': limit},
      );
      final data = _requireMap(response.data);
      final rawList = data['notifications'];
      final items = <PatientNotificationItem>[
        if (rawList is List)
          for (final entry in rawList)
            if (entry is Map<String, dynamic>)
              PatientNotificationItem.fromJson(entry),
      ];
      final unread = (data['unreadCount'] as num?)?.toInt() ??
          items.where((item) => !item.isRead).length;
      return NotificationListResult(
        notifications: items,
        unreadCount: unread,
      );
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<int> markNotificationRead(String notificationId) async {
    try {
      final cleanId = notificationId.trim();
      final response = await _dio.patch<Map<String, dynamic>>(
        '/api/patient/notifications/$cleanId/read',
      );
      final data = _requireMap(response.data);
      return (data['unreadCount'] as num?)?.toInt() ?? 0;
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Future<int> markAllNotificationsRead() async {
    try {
      final response = await _dio.patch<Map<String, dynamic>>(
        '/api/patient/notifications/read-all',
      );
      final data = _requireMap(response.data);
      return (data['unreadCount'] as num?)?.toInt() ?? 0;
    } on DioException catch (e) {
      throw AppException.fromDioException(e);
    }
  }

  Map<String, dynamic> _requireMap(dynamic data) {
    if (data is Map<String, dynamic>) return data;
    throw const AppException(
      code: 'INVALID_RESPONSE',
      statusCode: 502,
      isTransientNetwork: true,
      message: 'An unexpected server error occurred. Please try again later.',
    );
  }
}
