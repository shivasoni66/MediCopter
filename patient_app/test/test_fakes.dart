import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/painting.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/screens/tracking/live_tracking_screen.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/services/patient_session_manager.dart';
import 'package:medicopter_patient/services/secure_prefs_service.dart';
import 'package:medicopter_patient/services/token_storage.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/providers.dart';

String buildTestJwt({
  String sub = 'PAT-101',
  Duration ttl = const Duration(minutes: 15),
  String type = 'patient_access',
}) {
  final nowSec = DateTime.now().toUtc().millisecondsSinceEpoch ~/ 1000;
  String encodeMap(Map<String, dynamic> m) => base64Url
      .encode(utf8.encode(jsonEncode(m)))
      .replaceAll('=', '');

  final hdr = encodeMap(<String, dynamic>{'alg': 'HS256', 'typ': 'JWT'});
  final body = encodeMap(<String, dynamic>{
    'iss': 'medicopter-backend',
    'aud': 'medicopter-patient-app',
    'sub': sub,
    'patientId': sub,
    'sid': 'SES-TEST-01',
    'type': type,
    'iat': nowSec,
    'exp': nowSec + ttl.inSeconds,
  });
  return '$hdr.$body.testsignature';
}

StoredAuthTokens buildTestTokens({
  String patientId = 'PAT-101',
  Duration accessTtl = const Duration(minutes: 15),
  Duration refreshTtl = const Duration(days: 30),
  String? accessToken,
  String? refreshToken,
}) {
  final now = DateTime.now().toUtc();
  return StoredAuthTokens(
    accessToken: accessToken ?? buildTestJwt(sub: patientId, ttl: accessTtl),
    refreshToken:
        refreshToken ??
        buildTestJwt(
          sub: patientId,
          ttl: refreshTtl,
          type: 'patient_refresh',
        ),
    accessTokenExpiresAt: now.add(accessTtl),
    refreshTokenExpiresAt: now.add(refreshTtl),
  );
}

class FakeTokenStorage implements TokenStorage {
  FakeTokenStorage({StoredAuthTokens? initialTokens})
    : storedTokens = initialTokens;

  StoredAuthTokens? storedTokens;
  int saveCount = 0;
  int clearCount = 0;

  @override
  Future<void> saveTokens(StoredAuthTokens tokens) async {
    saveCount += 1;
    storedTokens = tokens;
  }

  @override
  Future<StoredAuthTokens?> readTokens() async => storedTokens;

  @override
  Future<String?> readAccessToken() async => storedTokens?.accessToken;

  @override
  Future<String?> readRefreshToken() async => storedTokens?.refreshToken;

  @override
  Future<void> clearTokens() async {
    clearCount += 1;
    storedTokens = null;
  }
}

class TestPatientApiBundle {
  TestPatientApiBundle({
    required this.api,
    required this.sessionManager,
    required this.tokenStorage,
    required this.prefs,
    required this.socketClient,
  });

  final PatientApiService api;
  final PatientSessionManager sessionManager;
  final FakeTokenStorage tokenStorage;
  final FakeSecurePrefsService prefs;
  final FakeTrackingSocketClient socketClient;
}

TestPatientApiBundle buildTestPatientBundle({
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
  HttpClientAdapter? adapterOverride,
  StoredAuthTokens? initialTokens,
  FakeTokenStorage? tokenStorage,
  FakeSecurePrefsService? prefs,
  FakeTrackingSocketClient? socketClient,
  bool isDemoMode = false,
  Duration transientRetryDelay = Duration.zero,
}) {
  final config = AppConfig(
    apiBaseUrl: 'https://example.invalid',
    isDemoMode: isDemoMode,
  );
  final storage =
      tokenStorage ?? FakeTokenStorage(initialTokens: initialTokens);
  final sessionManager = PatientSessionManager(tokenStorage: storage);
  final resolvedPrefs = prefs ?? FakeSecurePrefsService();
  final resolvedSocket = socketClient ?? FakeTrackingSocketClient();
  final adapter = adapterOverride ?? MockHttpAdapter(apiHandler);

  final api = PatientApiService(
    config: config,
    sessionManager: sessionManager,
    httpClientAdapter: adapter,
    transientRetryDelay: transientRetryDelay,
  );

  return TestPatientApiBundle(
    api: api,
    sessionManager: sessionManager,
    tokenStorage: storage,
    prefs: resolvedPrefs,
    socketClient: resolvedSocket,
  );
}

ProviderContainer buildTestPatientContainer({
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
  HttpClientAdapter? adapterOverride,
  bool signedIn = true,
  StoredAuthTokens? initialTokens,
  FakeTokenStorage? tokenStorage,
  FakeSecurePrefsService? prefs,
  FakeTrackingSocketClient? socketClient,
  AppConfig? configOverride,
}) {
  final effectiveTokens =
      initialTokens ?? (signedIn ? buildTestTokens() : null);
  final storage =
      tokenStorage ?? FakeTokenStorage(initialTokens: effectiveTokens);
  final resolvedPrefs = prefs ?? FakeSecurePrefsService();
  final resolvedSocket = socketClient ?? FakeTrackingSocketClient();
  final config =
      configOverride ?? const AppConfig(apiBaseUrl: 'https://example.invalid');
  final adapter = adapterOverride ?? MockHttpAdapter(apiHandler);

  return ProviderContainer(
    overrides: [
      appConfigProvider.overrideWithValue(config),
      tokenStorageProvider.overrideWithValue(storage),
      patientApiServiceProvider.overrideWith(
        (ref) => PatientApiService(
          config: config,
          sessionManager: ref.watch(sessionManagerProvider),
          httpClientAdapter: adapter,
          transientRetryDelay: Duration.zero,
        ),
      ),
      securePrefsProvider.overrideWithValue(resolvedPrefs),
      trackingSocketClientProvider.overrideWithValue(resolvedSocket),
      mapTileProviderProvider.overrideWithValue(TestTileProvider()),
    ],
  );
}

class FakeSecurePrefsService extends SecurePrefsService {
  String? storedLang;
  bool cleared = false;

  @override
  Future<String?> readLanguagePreference() async => storedLang;

  @override
  Future<void> writeLanguagePreference(String lang) async {
    storedLang = lang;
  }

  @override
  Future<void> clearAll() async {
    cleared = true;
    storedLang = null;
  }
}

class FakeTrackingSocketClient implements TrackingSocketClient {
  final StreamController<SocketConnectionStatus> _statusCtrl =
      StreamController<SocketConnectionStatus>.broadcast();
  final StreamController<TrackingSocketEvent> _eventCtrl =
      StreamController<TrackingSocketEvent>.broadcast();

  SocketConnectionStatus _status = SocketConnectionStatus.disconnected;
  int connectCalls = 0;
  int disconnectCalls = 0;
  int requestCurrentCalls = 0;
  final List<String> subscribedDeliveryIds = <String>[];

  @override
  Stream<SocketConnectionStatus> get connectionStatusStream =>
      _statusCtrl.stream;

  @override
  Stream<TrackingSocketEvent> get deliveryEventsStream => _eventCtrl.stream;

  @override
  SocketConnectionStatus get currentStatus => _status;

  @override
  Future<void> connect() async {
    connectCalls += 1;
    _status = SocketConnectionStatus.connected;
    _statusCtrl.add(_status);
  }

  @override
  void requestCurrentDelivery() {
    requestCurrentCalls += 1;
  }

  @override
  void subscribeToDelivery(String deliveryId) {
    subscribedDeliveryIds.add(deliveryId);
  }

  void emitEvent(TrackingSocketEvent event) {
    _eventCtrl.add(event);
  }

  void emitStatus(SocketConnectionStatus next) {
    _status = next;
    _statusCtrl.add(next);
  }

  @override
  Future<void> disconnect() async {
    disconnectCalls += 1;
    _status = SocketConnectionStatus.disconnected;
    _statusCtrl.add(_status);
  }

  @override
  void dispose() {
    _statusCtrl.close();
    _eventCtrl.close();
  }
}

class MockHttpAdapter implements HttpClientAdapter {
  MockHttpAdapter(this.handler);

  final Future<MockResponse> Function(RequestOptions options) handler;
  final List<RequestOptions> recordedRequests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    recordedRequests.add(options);
    final res = await handler(options);
    final bytes = utf8.encode(jsonEncode(res.body));
    return ResponseBody.fromBytes(
      bytes,
      res.statusCode,
      headers: const <String, List<String>>{
        Headers.contentTypeHeader: <String>['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class MockResponse {
  const MockResponse({required this.statusCode, required this.body});

  final int statusCode;
  final Object body;
}

/// 1x1 transparent PNG bytes so FlutterMap TileLayer renders cleanly in tests
/// without performing network requests.
final Uint8List kTransparentPng = Uint8List.fromList(const <int>[
  0x89,
  0x50,
  0x4E,
  0x47,
  0x0D,
  0x0A,
  0x1A,
  0x0A,
  0x00,
  0x00,
  0x00,
  0x0D,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x01,
  0x08,
  0x06,
  0x00,
  0x00,
  0x00,
  0x1F,
  0x15,
  0xC4,
  0x89,
  0x00,
  0x00,
  0x00,
  0x0A,
  0x49,
  0x44,
  0x41,
  0x54,
  0x78,
  0x9C,
  0x63,
  0x00,
  0x01,
  0x00,
  0x00,
  0x05,
  0x00,
  0x01,
  0x0D,
  0x0A,
  0x2D,
  0xB4,
  0x00,
  0x00,
  0x00,
  0x00,
  0x49,
  0x45,
  0x4E,
  0x44,
  0xAE,
  0x42,
  0x60,
  0x82,
]);

class TestTileProvider extends TileProvider {
  @override
  ImageProvider<Object> getImage(
    TileCoordinates coordinates,
    TileLayer options,
  ) {
    return MemoryImage(kTransparentPng);
  }
}

Map<String, dynamic> sampleDeliveryJson({
  String deliveryId = 'DEL-2026-001',
  String status = 'in_transit',
  String title = 'Emergency Insulin Supply',
  String trackingState = 'LIVE',
  bool trackingAvailable = true,
  double? lat = 28.6200,
  double? lng = 77.2150,
  double? destLat = 28.6139,
  double? destLng = 77.2090,
  String? trackingUpdatedAt = '2026-12-05T10:30:00Z',
}) {
  return <String, dynamic>{
    'deliveryId': deliveryId,
    'status': status,
    'title': title,
    'payloadSummary': 'Insulin vials (cold chain pack)',
    'destination': <String, dynamic>{
      'name': 'AIIMS Emergency Gate 2',
      'lat': destLat,
      'lng': destLng,
    },
    'assignedAt': '2026-12-05T10:00:00Z',
    'dispatchedAt': '2026-12-05T10:15:00Z',
    'completedAt': status == 'completed' ? '2026-12-05T10:45:00Z' : null,
    'cancelledAt': null,
    'updatedAt': '2026-12-05T10:30:00Z',
    'tracking': <String, dynamic>{
      'available': trackingAvailable,
      'state': trackingState,
      'lat': lat,
      'lng': lng,
      'heading': 95,
      'updatedAt': trackingUpdatedAt,
    },
    'timeline': <Map<String, dynamic>>[
      <String, dynamic>{
        'status': 'assigned',
        'message': 'Delivery assigned to medical team.',
        'timestamp': '2026-12-05T10:00:00Z',
      },
      <String, dynamic>{
        'status': status,
        'message': 'Medicopter is en route to AIIMS Emergency Gate 2.',
        'timestamp': '2026-12-05T10:20:00Z',
      },
    ],
  };
}

Delivery sampleDelivery({
  String deliveryId = 'DEL-2026-001',
  String status = 'in_transit',
  String trackingState = 'LIVE',
  bool trackingAvailable = true,
  double? lat = 28.6200,
  double? lng = 77.2150,
}) {
  return Delivery.fromJson(
    sampleDeliveryJson(
      deliveryId: deliveryId,
      status: status,
      trackingState: trackingState,
      trackingAvailable: trackingAvailable,
      lat: lat,
      lng: lng,
    ),
  );
}
