import '../core/errors/app_exception.dart';
import '../models/delivery.dart';
import '../models/patient_profile.dart';
import '../repositories/delivery_repository.dart';
import '../repositories/patient_auth_repository.dart';
import '../repositories/patient_notification_repository.dart';
import '../services/patient_api_service.dart';
import '../services/patient_session_manager.dart';
import '../services/secure_prefs_service.dart';
import '../services/token_storage.dart';
import '../services/tracking_socket_service.dart';
import 'demo_data.dart';
import 'demo_tracking_simulator.dart';

class DemoAuthSessionManager {
  DemoAuthSessionManager({bool initiallySignedIn = true})
    : _signedIn = initiallySignedIn;

  bool _signedIn;

  bool get isSignedIn => _signedIn;

  void resumeLocalDemoSession() {
    _signedIn = true;
  }

  void signOut() {
    _signedIn = false;
  }
}

/// Local-only PatientAuthRepository used exclusively when Development Demo Mode is active.
class DemoPatientAuthRepository extends PatientAuthRepository {
  DemoPatientAuthRepository({
    required DemoAuthSessionManager demoSession,
    required PatientApiService apiService,
    required PatientSessionManager sessionManager,
    required SecurePrefsService prefsService,
  }) : _demoSession = demoSession,
       super(
         apiService: apiService,
         sessionManager: sessionManager,
         prefsService: prefsService,
       );

  final DemoAuthSessionManager _demoSession;

  @override
  Future<bool> hasStoredSession() async => _demoSession.isSignedIn;

  @override
  Future<PatientProfile> register({
    required String name,
    required String email,
    required String password,
    String languagePref = 'en',
  }) async {
    _demoSession.resumeLocalDemoSession();
    return PatientProfile(
      patientId: DemoDataFactory.demoPatient.patientId,
      displayName: name.trim().isEmpty
          ? DemoDataFactory.demoPatient.displayName
          : name.trim(),
      email: email.trim().toLowerCase(),
      role: 'patient',
      languagePref: languagePref,
    );
  }

  @override
  Future<PatientProfile> login({
    required String email,
    required String password,
  }) async {
    _demoSession.resumeLocalDemoSession();
    return PatientProfile(
      patientId: DemoDataFactory.demoPatient.patientId,
      displayName: DemoDataFactory.demoPatient.displayName,
      email: email.trim().isEmpty
          ? DemoDataFactory.demoPatient.email
          : email.trim().toLowerCase(),
      role: 'patient',
      languagePref: DemoDataFactory.demoPatient.languagePref,
    );
  }

  @override
  Future<PasswordResetStatusResult> getPasswordResetStatus() async {
    return const PasswordResetStatusResult(enabled: false, provider: 'demo');
  }

  @override
  Future<PasswordResetRequestResult> requestPasswordReset({
    required String email,
  }) async {
    throw const AppException(
      code: 'EMAIL_PROVIDER_UNCONFIGURED',
      statusCode: 503,
      message: 'Password reset requires email delivery configuration on the server.',
    );
  }

  @override
  Future<void> resetPassword({
    required String token,
    required String newPassword,
  }) async {
    throw const AppException(
      code: 'EMAIL_PROVIDER_UNCONFIGURED',
      statusCode: 503,
      message: 'Password reset requires email delivery configuration on the server.',
    );
  }

  @override
  Future<PatientProfile> fetchCurrentProfile() async {
    _demoSession.resumeLocalDemoSession();
    return DemoDataFactory.demoPatient;
  }

  @override
  Future<void> logout() async {
    _demoSession.signOut();
  }

  @override
  Future<void> logoutAllSessions() async {
    _demoSession.signOut();
  }
}

class DemoDeliveryRepository extends DeliveryRepository {
  DemoDeliveryRepository({
    required DemoTrackingSocketClient demoSocketClient,
    required PatientApiService apiService,
  }) : _demoSocketClient = demoSocketClient,
       _history = List<Delivery>.of(DemoDataFactory.buildHistoryDeliveries()),
       super(apiService: apiService, socketClient: demoSocketClient);

  final DemoTrackingSocketClient _demoSocketClient;
  final List<Delivery> _history;

  @override
  Stream<SocketConnectionStatus> get socketStatusStream =>
      _demoSocketClient.connectionStatusStream;

  @override
  Stream<TrackingSocketEvent> get deliveryEventsStream =>
      _demoSocketClient.deliveryEventsStream;

  @override
  SocketConnectionStatus get socketStatus => _demoSocketClient.currentStatus;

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
        message:
            'Simulated history error (DEMO scenario). Pull or tap Retry to recover.',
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

class DemoTokenStorage implements TokenStorage {
  StoredAuthTokens? _tokens;

  @override
  Future<void> clearTokens() async {
    _tokens = null;
  }

  @override
  Future<String?> readAccessToken() async => _tokens?.accessToken;

  @override
  Future<String?> readRefreshToken() async => _tokens?.refreshToken;

  @override
  Future<StoredAuthTokens?> readTokens() async => _tokens;

  @override
  Future<void> saveTokens(StoredAuthTokens tokens) async {
    _tokens = tokens;
  }
}

class DemoNotificationRepository extends PatientNotificationRepository {
  DemoNotificationRepository({
    required PatientApiService apiService,
    required TrackingSocketClient socketClient,
  }) : super(apiService: apiService, socketClient: socketClient);

  @override
  Future<NotificationListResult> getNotifications({int limit = 50}) async {
    return const NotificationListResult(
      notifications: [],
      unreadCount: 0,
    );
  }

  @override
  Future<int> markAllNotificationsRead() async => 0;

  @override
  Future<int> markNotificationRead(String notificationId) async => 0;
}
