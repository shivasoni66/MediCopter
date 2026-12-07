import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';

import '../core/errors/app_exception.dart';
import '../models/delivery.dart';
import '../models/patient_profile.dart';
import '../repositories/delivery_repository.dart';
import '../repositories/patient_auth_repository.dart';
import '../services/auth_gateway.dart';
import '../services/secure_prefs_service.dart';
import 'demo_data.dart';
import 'demo_tracking_simulator.dart';

/// Local-only AuthGateway used when Development Demo Mode is active.
/// Never invokes Firebase Phone Authentication or emits Firebase ID tokens.
class DemoAuthGateway implements AuthGateway {
  DemoAuthGateway({bool initiallySignedIn = true})
    : _signedIn = initiallySignedIn;

  bool _signedIn;
  final StreamController<AuthSessionUser?> _ctrl =
      StreamController<AuthSessionUser?>.broadcast();

  @override
  bool get isConfigured => true;

  @override
  AuthSessionUser? get currentUser =>
      _signedIn ? const AuthSessionUser(id: 'demo-local-session') : null;

  @override
  Stream<AuthSessionUser?> authStateChanges() => _ctrl.stream;

  @override
  Future<String?> getIdToken({bool forceRefresh = false}) async {
    // Demo Mode never issues or transmits a Firebase ID token.
    return null;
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
    throw UnsupportedError('Firebase OTP cannot be called in Demo Mode.');
  }

  @override
  Future<void> verifyOtpCode({
    required String verificationId,
    required String smsCode,
  }) async {
    throw UnsupportedError(
      'Firebase OTP verification is disabled in Demo Mode.',
    );
  }

  void resumeLocalDemoSession() {
    _signedIn = true;
    if (!_ctrl.isClosed) {
      _ctrl.add(currentUser);
    }
  }

  @override
  Future<void> signOut() async {
    _signedIn = false;
    if (Firebase.apps.isNotEmpty && FirebaseAuth.instance.currentUser != null) {
      await FirebaseAuth.instance.signOut();
    }
    if (!_ctrl.isClosed) {
      _ctrl.add(null);
    }
  }

  void dispose() {
    _ctrl.close();
  }
}

class DemoPatientAuthRepository extends PatientAuthRepository {
  DemoPatientAuthRepository({
    required DemoAuthGateway demoAuthGateway,
    required super.apiService,
    required super.securePrefs,
  }) : _demoAuthGateway = demoAuthGateway,
       _securePrefs = securePrefs,
       super(authGateway: demoAuthGateway);

  final DemoAuthGateway _demoAuthGateway;
  final SecurePrefsService _securePrefs;

  @override
  Future<PatientProfile> verifyPatientWithBackend() async {
    const profile = DemoDataFactory.demoPatient;
    await _securePrefs.writeLanguagePreference(profile.languagePref);
    return profile;
  }

  void resumeDemoSession() {
    _demoAuthGateway.resumeLocalDemoSession();
  }

  @override
  Future<void> signOut() async {
    await _demoAuthGateway.signOut();
    await _securePrefs.clearAll();
  }
}

class DemoDeliveryRepository extends DeliveryRepository {
  DemoDeliveryRepository({
    required DemoTrackingSocketClient demoSocketClient,
    required super.apiService,
  }) : _demoSocketClient = demoSocketClient,
       super(socketClient: demoSocketClient);

  final DemoTrackingSocketClient _demoSocketClient;
  final List<Delivery> _history = DemoDataFactory.buildHistoryDeliveries();

  @override
  Future<Delivery?> getCurrentDelivery() async {
    return _demoSocketClient.currentSimulatedDelivery;
  }

  @override
  Future<DeliveryHistoryPage> getDeliveryHistory({
    int page = 1,
    int limit = 20,
  }) async {
    if (_demoSocketClient.scenario == DemoScenario.historyError) {
      throw const AppException(
        code: 'DEMO_HISTORY_ERROR',
        message: 'Simulated history error (DEMO scenario). Tap Retry or switch scenario.',
      );
    }
    if (_demoSocketClient.scenario == DemoScenario.empty) {
      return DeliveryHistoryPage(
        total: 0,
        page: page,
        limit: limit,
        deliveries: const <Delivery>[],
      );
    }

    final safePage = page < 1 ? 1 : page;
    final safeLimit = limit < 1 ? 20 : limit;
    final start = (safePage - 1) * safeLimit;
    if (start >= _history.length) {
      return DeliveryHistoryPage(
        total: _history.length,
        page: safePage,
        limit: safeLimit,
        deliveries: const <Delivery>[],
      );
    }
    final end = (start + safeLimit) > _history.length
        ? _history.length
        : (start + safeLimit);
    return DeliveryHistoryPage(
      total: _history.length,
      page: safePage,
      limit: safeLimit,
      deliveries: _history.sublist(start, end),
    );
  }

  @override
  Future<Delivery> getDeliveryById(String deliveryId) async {
    final clean = deliveryId.trim();
    final active = _demoSocketClient.currentSimulatedDelivery;
    if (active != null && active.deliveryId == clean) {
      return active;
    }
    for (final item in _history) {
      if (item.deliveryId == clean) {
        return item;
      }
    }
    throw const AppException(
      code: 'DELIVERY_NOT_FOUND',
      statusCode: 404,
      message: 'Demo delivery record was not found.',
    );
  }
}
