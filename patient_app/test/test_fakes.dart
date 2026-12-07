import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/painting.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/services/auth_gateway.dart';
import 'package:medicopter_patient/services/secure_prefs_service.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';

class FakeAuthGateway implements AuthGateway {
  FakeAuthGateway({
    this.configured = true,
    AuthSessionUser? initialUser,
    this.token = 'fake-firebase-id-token',
    this.refreshedToken = 'refreshed-firebase-id-token',
  }) : _currentUser = initialUser;

  final bool configured;
  AuthSessionUser? _currentUser;
  String? token;
  String? refreshedToken;
  int forceRefreshCount = 0;
  int signOutCount = 0;
  String? lastPhoneRequested;
  String? expectedOtp = '123456';
  AuthVerificationFailure? nextOtpSendFailure;
  AuthVerificationFailure? nextOtpVerifyFailure;

  final StreamController<AuthSessionUser?> _authCtrl =
      StreamController<AuthSessionUser?>.broadcast();

  @override
  bool get isConfigured => configured;

  @override
  AuthSessionUser? get currentUser => _currentUser;

  @override
  Stream<AuthSessionUser?> authStateChanges() => _authCtrl.stream;

  void setSignedInUser(AuthSessionUser? user) {
    _currentUser = user;
    _authCtrl.add(user);
  }

  @override
  Future<String?> getIdToken({bool forceRefresh = false}) async {
    if (_currentUser == null) return null;
    if (forceRefresh) {
      forceRefreshCount += 1;
      token = refreshedToken;
    }
    return token;
  }

  @override
  Future<void> verifyPhoneNumber({
    required String phoneE164,
    int? forceResendingToken,
    required void Function() onAutoVerified,
    required void Function(String verificationId, int? resendToken) onCodeSent,
    required void Function(AuthVerificationFailure error) onVerificationFailed,
    required void Function(String verificationId) onAutoRetrievalTimeout,
  }) async {
    lastPhoneRequested = phoneE164;
    if (nextOtpSendFailure != null) {
      onVerificationFailed(nextOtpSendFailure!);
      return;
    }
    onCodeSent('fake-verification-id', 99);
  }

  @override
  Future<void> verifyOtpCode({
    required String verificationId,
    required String smsCode,
  }) async {
    if (nextOtpVerifyFailure != null) {
      throw nextOtpVerifyFailure!;
    }
    if (smsCode != expectedOtp) {
      throw const AuthVerificationFailure(
        code: 'invalid-verification-code',
        message:
            'The OTP code entered is incorrect. Please check and try again.',
      );
    }
    setSignedInUser(const AuthSessionUser(id: 'opaque-patient-session'));
  }

  @override
  Future<void> signOut() async {
    signOutCount += 1;
    setSignedInUser(null);
  }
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
