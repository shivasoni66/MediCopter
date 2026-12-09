import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/app_config.dart';
import '../demo/demo_medicine_requests.dart';
import '../demo/demo_repositories.dart';
import '../demo/demo_tracking_simulator.dart';
import '../repositories/delivery_repository.dart';
import '../repositories/medicine_request_repository.dart';
import '../repositories/patient_auth_repository.dart';
import '../repositories/patient_notification_repository.dart';
import '../services/patient_api_service.dart';
import '../services/patient_session_manager.dart';
import '../services/secure_prefs_service.dart';
import '../services/token_storage.dart';
import '../services/tracking_socket_service.dart';
import 'auth_notifier.dart';

final appConfigProvider = Provider<AppConfig>((ref) {
  return AppConfig.fromEnvironment();
});

final isDemoModeProvider = Provider<bool>((ref) {
  return ref.watch(appConfigProvider).isDemoMode;
});

final securePrefsServiceProvider = Provider<SecurePrefsService>((ref) {
  return SecurePrefsService();
});

final securePrefsProvider = securePrefsServiceProvider;

final tokenStorageProvider = Provider<TokenStorage>((ref) {
  if (ref.watch(isDemoModeProvider)) {
    return DemoTokenStorage();
  }
  return SecureTokenStorage();
});

final sessionInvalidatedCallbackProvider =
    Provider<void Function(String? reason)?>((ref) => null);

final sessionManagerProvider = Provider<PatientSessionManager>((ref) {
  final storage = ref.watch(tokenStorageProvider);
  final onInvalidated = ref.watch(sessionInvalidatedCallbackProvider);
  return PatientSessionManager(
    tokenStorage: storage,
    onSessionInvalidated:
        onInvalidated ??
        (reason) {
          ref
              .read(authProvider.notifier)
              .handleSessionExpiredFromInterceptor(reason);
        },
  );
});

final demoAuthSessionManagerProvider = Provider<DemoAuthSessionManager>((ref) {
  return DemoAuthSessionManager(initiallySignedIn: true);
});

final patientApiServiceProvider = Provider<PatientApiService>((ref) {
  final config = ref.watch(appConfigProvider);
  final sessionManager = ref.watch(sessionManagerProvider);
  return PatientApiService(
    config: config,
    sessionManager: sessionManager,
  );
});

final patientAuthRepositoryProvider = Provider<PatientAuthRepository>((ref) {
  final apiService = ref.watch(patientApiServiceProvider);
  final sessionManager = ref.watch(sessionManagerProvider);
  final prefsService = ref.watch(securePrefsServiceProvider);
  if (ref.watch(isDemoModeProvider)) {
    return DemoPatientAuthRepository(
      demoSession: ref.watch(demoAuthSessionManagerProvider),
      apiService: apiService,
      sessionManager: sessionManager,
      prefsService: prefsService,
    );
  }
  return PatientAuthRepository(
    apiService: apiService,
    sessionManager: sessionManager,
    prefsService: prefsService,
  );
});

final demoTrackingSimulatorProvider = Provider<DemoTrackingSocketClient?>((ref) {
  if (!ref.watch(isDemoModeProvider)) return null;
  final simulator = DemoTrackingSocketClient();
  ref.onDispose(simulator.dispose);
  return simulator;
});

final trackingSocketClientProvider = Provider<TrackingSocketClient>((ref) {
  final demoSimulator = ref.watch(demoTrackingSimulatorProvider);
  if (demoSimulator != null) {
    return demoSimulator;
  }
  final config = ref.watch(appConfigProvider);
  final authRepo = ref.watch(patientAuthRepositoryProvider);
  final client = TrackingSocketService(
    config: config,
    getAccessToken: ({bool forceRefresh = false}) =>
        authRepo.getValidAccessToken(forceRefresh: forceRefresh),
  );
  ref.onDispose(client.dispose);
  return client;
});

final deliveryRepositoryProvider = Provider<DeliveryRepository>((ref) {
  final demoSimulator = ref.watch(demoTrackingSimulatorProvider);
  final apiService = ref.watch(patientApiServiceProvider);
  if (demoSimulator != null) {
    return DemoDeliveryRepository(
      demoSocketClient: demoSimulator,
      apiService: apiService,
    );
  }
  final socketClient = ref.watch(trackingSocketClientProvider);
  return DeliveryRepository(
    apiService: apiService,
    socketClient: socketClient,
  );
});

final medicineRequestRepositoryProvider = Provider<MedicineRequestRepository>(
  (ref) {
    final apiService = ref.watch(patientApiServiceProvider);
    if (ref.watch(isDemoModeProvider)) {
      return DemoMedicineRequestRepository(apiService: apiService);
    }
    return MedicineRequestRepository(apiService: apiService);
  },
);

final patientNotificationRepositoryProvider =
    Provider<PatientNotificationRepository>((ref) {
      final apiService = ref.watch(patientApiServiceProvider);
      final socketClient = ref.watch(trackingSocketClientProvider);
      if (ref.watch(isDemoModeProvider)) {
        return DemoNotificationRepository(
          apiService: apiService,
          socketClient: socketClient,
        );
      }
      return PatientNotificationRepository(
        apiService: apiService,
        socketClient: socketClient,
      );
    });
