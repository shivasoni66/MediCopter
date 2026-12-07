import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/app_config.dart';
import '../demo/demo_medicine_requests.dart';
import '../demo/demo_repositories.dart';
import '../demo/demo_tracking_simulator.dart';
import '../repositories/delivery_repository.dart';
import '../repositories/medicine_request_repository.dart';
import '../repositories/patient_auth_repository.dart';
import '../services/auth_gateway.dart';
import '../services/patient_api_service.dart';
import '../services/secure_prefs_service.dart';
import '../services/tracking_socket_service.dart';

final appConfigProvider = Provider<AppConfig>((ref) {
  return AppConfig.fromEnvironment();
});

final isDemoModeProvider = Provider<bool>((ref) {
  return ref.watch(appConfigProvider).isDemoMode;
});

final firebaseConfiguredProvider = Provider<bool>((ref) => false);

final demoTrackingSimulatorProvider = Provider<DemoTrackingSocketClient?>((
  ref,
) {
  final isDemo = ref.watch(isDemoModeProvider);
  if (!isDemo) return null;
  final simulator = DemoTrackingSocketClient();
  ref.onDispose(simulator.dispose);
  return simulator;
});

final authGatewayProvider = Provider<AuthGateway>((ref) {
  if (ref.watch(isDemoModeProvider)) {
    final demoAuth = DemoAuthGateway();
    ref.onDispose(demoAuth.dispose);
    return demoAuth;
  }
  final configured = ref.watch(firebaseConfiguredProvider);
  return FirebaseAuthGateway(firebaseConfigured: configured);
});

final securePrefsProvider = Provider<SecurePrefsService>((ref) {
  return SecurePrefsService();
});

final patientApiServiceProvider = Provider<PatientApiService>((ref) {
  return PatientApiService(
    config: ref.watch(appConfigProvider),
    authGateway: ref.watch(authGatewayProvider),
  );
});

final trackingSocketClientProvider = Provider<TrackingSocketClient>((ref) {
  final demoSim = ref.watch(demoTrackingSimulatorProvider);
  if (demoSim != null) {
    return demoSim;
  }
  final client = SocketIoPatientClient(
    config: ref.watch(appConfigProvider),
    getIdToken: ({bool forceRefresh = false}) =>
        ref.read(authGatewayProvider).getIdToken(forceRefresh: forceRefresh),
  );
  ref.onDispose(client.dispose);
  return client;
});

final patientAuthRepositoryProvider = Provider<PatientAuthRepository>((ref) {
  if (ref.watch(isDemoModeProvider)) {
    final gateway = ref.watch(authGatewayProvider);
    if (gateway is DemoAuthGateway) {
      return DemoPatientAuthRepository(
        demoAuthGateway: gateway,
        apiService: ref.watch(patientApiServiceProvider),
        securePrefs: ref.watch(securePrefsProvider),
      );
    }
  }
  return PatientAuthRepository(
    authGateway: ref.watch(authGatewayProvider),
    apiService: ref.watch(patientApiServiceProvider),
    securePrefs: ref.watch(securePrefsProvider),
  );
});

final deliveryRepositoryProvider = Provider<DeliveryRepository>((ref) {
  final demoSim = ref.watch(demoTrackingSimulatorProvider);
  if (demoSim != null) {
    return DemoDeliveryRepository(
      demoSocketClient: demoSim,
      apiService: ref.watch(patientApiServiceProvider),
    );
  }
  return DeliveryRepository(
    apiService: ref.watch(patientApiServiceProvider),
    socketClient: ref.watch(trackingSocketClientProvider),
  );
});

final medicineRequestRepositoryProvider = Provider<MedicineRequestRepository>((
  ref,
) {
  if (ref.watch(isDemoModeProvider)) {
    return DemoMedicineRequestRepository(
      apiService: ref.watch(patientApiServiceProvider),
    );
  }
  return MedicineRequestRepository(
    apiService: ref.watch(patientApiServiceProvider),
  );
});
