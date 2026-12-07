import 'package:dio/dio.dart';

import '../config/app_config.dart';
import '../core/errors/app_exception.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';
import '../models/patient_profile.dart';
import 'auth_gateway.dart';

class PatientApiService {
  PatientApiService({
    required AppConfig config,
    required this._authGateway,
    Dio? dio,
  }) : _dio =
           dio ??
           Dio(
             BaseOptions(
               baseUrl: config.apiBaseUrl,
               connectTimeout: const Duration(seconds: 20),
               receiveTimeout: const Duration(seconds: 20),
               sendTimeout: const Duration(seconds: 15),
               headers: const <String, dynamic>{
                 'Accept': 'application/json',
                 'Content-Type': 'application/json',
               },
             ),
           );

  final AuthGateway _authGateway;
  final Dio _dio;

  Future<Map<String, dynamic>> _sendAuthorizedJson(
    String path, {
    required Future<Response<dynamic>> Function(String token) perform,
  }) async {
    Future<Response<dynamic>> execute({required bool forceRefresh}) async {
      String? token;
      try {
        token = await _authGateway.getIdToken(forceRefresh: forceRefresh);
      } catch (_) {
        throw const AppException(
          code: 'PATIENT_AUTH_INVALID',
          statusCode: 401,
          requiresSignOut: true,
          message: 'Your sign-in session expired; please sign in again.',
        );
      }
      if (token == null || token.isEmpty) {
        throw const AppException(
          code: 'PATIENT_AUTH_REQUIRED',
          statusCode: 401,
          requiresSignOut: true,
          message: 'Please sign in to access your delivery details.',
        );
      }

      return perform(token);
    }

    try {
      final res = await execute(forceRefresh: false);
      return _ensureJsonMap(res.data);
    } on DioException catch (e) {
      if (e.response?.statusCode == 401) {
        final serverCode = _extractErrorCode(e.response?.data);
        if (serverCode == 'PATIENT_TOKEN_EXPIRED') {
          try {
            final retried = await execute(forceRefresh: true);
            return _ensureJsonMap(retried.data);
          } on DioException catch (retryErr) {
            throw AppException.fromDioException(retryErr);
          }
        }
      }
      throw AppException.fromDioException(e);
    }
  }

  Future<Map<String, dynamic>> _getAuthorizedJson(
    String path, {
    Map<String, dynamic>? queryParameters,
  }) {
    return _sendAuthorizedJson(
      path,
      perform: (token) => _dio.get<dynamic>(
        path,
        queryParameters: queryParameters,
        options: Options(
          headers: <String, dynamic>{'Authorization': 'Bearer $token'},
        ),
      ),
    );
  }

  Future<Map<String, dynamic>> _postAuthorizedJson(
    String path, {
    required Map<String, dynamic> data,
  }) {
    return _sendAuthorizedJson(
      path,
      perform: (token) => _dio.post<dynamic>(
        path,
        data: data,
        options: Options(
          headers: <String, dynamic>{'Authorization': 'Bearer $token'},
        ),
      ),
    );
  }

  static Map<String, dynamic> _ensureJsonMap(dynamic raw) {
    if (raw is Map<String, dynamic>) return raw;
    if (raw is Map) return Map<String, dynamic>.from(raw);
    throw const AppException(
      code: 'INVALID_RESPONSE',
      message: 'Unexpected response received from MEDICOPTER server.',
    );
  }

  static String? _extractErrorCode(dynamic raw) {
    if (raw is Map && raw['code'] is String) {
      return (raw['code'] as String).trim();
    }
    return null;
  }

  Future<PatientProfile> fetchMe() async {
    final json = await _getAuthorizedJson('/api/patient/auth/me');
    final patientRaw = json['patient'];
    if (patientRaw is! Map) {
      throw const AppException(
        code: 'INVALID_RESPONSE',
        message: 'Patient profile payload missing from server response.',
      );
    }
    return PatientProfile.fromJson(Map<String, dynamic>.from(patientRaw));
  }

  Future<Delivery?> fetchCurrentDelivery() async {
    final json = await _getAuthorizedJson('/api/patient/deliveries/current');
    if (json['hasActiveDelivery'] != true || json['delivery'] is! Map) {
      return null;
    }
    return Delivery.fromJson(
      Map<String, dynamic>.from(json['delivery'] as Map),
    );
  }

  Future<DeliveryHistoryPage> fetchDeliveryHistory({
    int page = 1,
    int limit = 20,
  }) async {
    final json = await _getAuthorizedJson(
      '/api/patient/deliveries/history',
      queryParameters: <String, dynamic>{'page': page, 'limit': limit},
    );
    return DeliveryHistoryPage.fromJson(json);
  }

  Future<Delivery> fetchDeliveryById(String deliveryId) async {
    final cleanId = Uri.encodeComponent(deliveryId.trim());
    final json = await _getAuthorizedJson('/api/patient/deliveries/$cleanId');
    final deliveryRaw = json['delivery'];
    if (deliveryRaw is! Map) {
      throw const AppException(
        code: 'DELIVERY_NOT_FOUND',
        statusCode: 404,
        message: 'Delivery not found.',
      );
    }
    return Delivery.fromJson(Map<String, dynamic>.from(deliveryRaw));
  }

  Future<MedicineRequest> submitMedicineRequest(
    CreateMedicineRequestInput input,
  ) async {
    final json = await _postAuthorizedJson(
      '/api/patient/medicine-requests',
      data: input.toJson(),
    );
    final reqRaw = json['request'];
    if (reqRaw is! Map) {
      throw const AppException(
        code: 'INVALID_RESPONSE',
        message: 'Submitted request details missing from server response.',
      );
    }
    return MedicineRequest.fromJson(Map<String, dynamic>.from(reqRaw));
  }

  Future<MedicineRequestPage> fetchMedicineRequests({
    int page = 1,
    int limit = 20,
  }) async {
    final json = await _getAuthorizedJson(
      '/api/patient/medicine-requests',
      queryParameters: <String, dynamic>{'page': page, 'limit': limit},
    );
    return MedicineRequestPage.fromJson(json);
  }

  Future<MedicineRequest> fetchMedicineRequestById(String requestId) async {
    final cleanId = Uri.encodeComponent(requestId.trim());
    final json = await _getAuthorizedJson(
      '/api/patient/medicine-requests/$cleanId',
    );
    final reqRaw = json['request'];
    if (reqRaw is! Map) {
      throw const AppException(
        code: 'MEDICINE_REQUEST_NOT_FOUND',
        statusCode: 404,
        message: 'Medicine request not found.',
      );
    }
    return MedicineRequest.fromJson(Map<String, dynamic>.from(reqRaw));
  }
}
