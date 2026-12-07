import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/demo/demo_data.dart';
import 'package:medicopter_patient/demo/demo_repositories.dart';
import 'package:medicopter_patient/demo/demo_scenario_notifier.dart';
import 'package:medicopter_patient/demo/demo_tracking_simulator.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/screens/tracking/live_tracking_screen.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/state/providers.dart';
import 'package:medicopter_patient/widgets/map_markers.dart';

import 'test_fakes.dart';

void main() {
  group('AppConfig Demo Mode safeguards', () {
    test('disabled by default when PATIENT_APP_MODE is unset', () {
      final config = AppConfig.fromEnvironment();
      expect(config.isDemoMode, isFalse);
      expect(
        AppConfig.resolveDemoMode(rawMode: 'production', isDebugBuild: true),
        isFalse,
      );
      expect(
        AppConfig.resolveDemoMode(rawMode: '', isDebugBuild: true),
        isFalse,
      );
    });

    test('activates in debug mode only when explicitly set to demo', () {
      expect(
        AppConfig.resolveDemoMode(rawMode: 'demo', isDebugBuild: true),
        isTrue,
      );
      expect(
        AppConfig.resolveDemoMode(rawMode: ' DEMO ', isDebugBuild: true),
        isTrue,
      );
    });

    test('never activates in release mode even if rawMode is demo', () {
      expect(
        AppConfig.resolveDemoMode(rawMode: 'demo', isDebugBuild: false),
        isFalse,
      );
    });
  });

  group('Demo Auth & Zero Backend / Socket.IO isolation', () {
    test(
      'DemoAuthGateway refuses Firebase OTP calls and issues no ID token',
      () async {
        final demoAuth = DemoAuthGateway();
        addTearDown(demoAuth.dispose);

        expect(demoAuth.isConfigured, isTrue);
        expect(await demoAuth.getIdToken(), isNull);
        expect(
          () => demoAuth.verifyPhoneNumber(
            phoneE164: '+919999999999',
            onAutoVerified: () {},
            onCodeSent: (_, _) {},
            onVerificationFailed: (_) {},
            onAutoRetrievalTimeout: (_) {},
          ),
          throwsUnsupportedError,
        );
        expect(
          () =>
              demoAuth.verifyOtpCode(verificationId: 'vid', smsCode: '123456'),
          throwsUnsupportedError,
        );
      },
    );
  });

  group('Full Demo Mode End-to-End UI & Zero Network Verification', () {
    testWidgets(
      'Demo Mode skips login, isolates network/Firebase/Socket.IO, and exercises all screens & scenarios',
      (tester) async {
        final adapter = MockHttpAdapter((_) async {
          return const MockResponse(
            statusCode: 500,
            body: <String, dynamic>{'ok': false},
          );
        });
        final dio = Dio(BaseOptions(baseUrl: 'https://example.invalid'))
          ..httpClientAdapter = adapter;

        const demoConfig = AppConfig(
          apiBaseUrl: 'https://example.invalid',
          isDemoMode: true,
        );
        final sim = DemoTrackingSocketClient();

        final container = ProviderContainer(
          overrides: [
            appConfigProvider.overrideWithValue(demoConfig),
            firebaseConfiguredProvider.overrideWithValue(false),
            securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
            demoTrackingSimulatorProvider.overrideWithValue(sim),
            patientApiServiceProvider.overrideWith(
              (ref) => PatientApiService(
                config: demoConfig,
                authGateway: ref.watch(authGatewayProvider),
                dio: dio,
              ),
            ),
            mapTileProviderProvider.overrideWithValue(TestTileProvider()),
          ],
        );

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: const MedicopterPatientApp(),
          ),
        );
        await tester.pumpAndSettle();

        // 1. Lands directly on Home (Phone Login & OTP skipped), shows DEMO MODE & sample delivery
        expect(find.text('Patient Sign In'), findsNothing);
        expect(find.text('Hello, MEDICOPTER Demo Patient'), findsOneWidget);
        expect(find.text('DEMO MODE'), findsOneWidget);
        expect(find.text('DEMO-2026-001'), findsOneWidget);
        expect(find.text('Medical Supply Delivery'), findsOneWidget);
        expect(
          find.textContaining('Demo Medical Center (DEMO)', findRichText: true),
          findsWidgets,
        );
        expect(
          container.read(trackingSocketClientProvider),
          isA<DemoTrackingSocketClient>(),
        );

        // 2. Live Tracking -> LIVE state renders simulated drone & destination without real Socket.IO
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.byType(FlutterMap), findsOneWidget);
        expect(find.byType(DroneMapMarker), findsOneWidget);
        expect(find.byType(DestinationMapMarker), findsOneWidget);
        expect(find.text('LIVE'), findsOneWidget);
        expect(find.textContaining('DEMO DATA'), findsOneWidget);

        // 3. Delivery Details from Home / Live Tracking
        await tester.tap(find.text('View Delivery Details'));
        await tester.pumpAndSettle();
        expect(find.text('Medical Supply Package (DEMO Data)'), findsOneWidget);
        await tester.scrollUntilVisible(find.text('Delivery Timeline'), 200);
        expect(find.text('Delivery Timeline'), findsOneWidget);
        expect(find.text('DEMO DATA'), findsOneWidget);

        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.pageBack();
        await tester.pumpAndSettle();

        // 4. Delivery History + Pagination
        await tester.tap(find.text('History'));
        await tester.pumpAndSettle();
        expect(find.text('DEMO-2026-002'), findsOneWidget);
        await tester.scrollUntilVisible(
          find.text('Load Older Deliveries'),
          300,
        );
        await tester.tap(find.text('Load Older Deliveries'));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(find.text('DEMO-2026-022'), 300);
        expect(find.text('DEMO-2026-022'), findsOneWidget);

        // 5. Notifications & Mark all read
        await tester.tap(find.text('Updates'));
        await tester.pumpAndSettle();
        expect(find.textContaining('DEMO-2026-001'), findsWidgets);
        await tester.tap(find.text('Mark all read'));
        await tester.pumpAndSettle();
        expect(find.text('Mark all read'), findsNothing);

        // 6. Profile & Demo Scenario Switching: STALE -> OFFLINE -> NO GPS -> EMPTY -> HISTORY ERROR
        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        expect(find.text('MEDICOPTER Demo Patient'), findsOneWidget);
        expect(find.text('DEMO (+91 ••••••0000)'), findsOneWidget);
        await tester.scrollUntilVisible(
          find.byType(DropdownButtonFormField<DemoScenario>),
          250,
        );
        await tester.ensureVisible(
          find.byType(DropdownButtonFormField<DemoScenario>),
        );
        await tester.pumpAndSettle();
        expect(find.text('Demo Scenarios'), findsOneWidget);

        // Verify STALE scenario via Profile dropdown
        await tester.tap(find.byType(DropdownButtonFormField<DemoScenario>));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Stale Location (DEMO)').last);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.text('STALE'), findsOneWidget);
        expect(find.textContaining('Location may be outdated'), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();

        // Verify OFFLINE scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.offline);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.text('OFFLINE'), findsOneWidget);
        expect(
          find.textContaining('Drone connection unavailable'),
          findsOneWidget,
        );
        await tester.pageBack();
        await tester.pumpAndSettle();

        // Verify NO GPS scenario (no (0,0) marker, empty GPS screen)
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.noGps);
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.byType(FlutterMap), findsNothing);
        expect(find.byType(DroneMapMarker), findsNothing);
        expect(find.text('GPS location not available yet'), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();

        // Verify EMPTY active delivery scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.empty);
        await tester.pumpAndSettle();
        expect(find.text('No active medical delivery'), findsOneWidget);

        // Verify HISTORY ERROR scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.historyError);
        await tester.pumpAndSettle();
        await tester.tap(find.text('History'));
        await tester.pumpAndSettle();
        expect(find.textContaining('Simulated history error'), findsOneWidget);

        // 7. Reset Demo returns cleanly to DEMO-2026-001
        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(find.text('Reset Demo'), 200);
        await tester.tap(find.text('Reset Demo'));
        await tester.pumpAndSettle();
        expect(container.read(demoScenarioProvider), DemoScenario.live);

        // 8. Exit Demo Mode leaves cleanly to Login without real API or Firebase calls
        await tester.scrollUntilVisible(find.text('Exit Demo'), 200);
        await tester.tap(find.text('Exit Demo'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, 'Exit Demo'));
        await tester.pumpAndSettle();

        expect(find.text('Patient Sign In'), findsOneWidget);
        expect(find.text('Resume Demo Mode'), findsOneWidget);

        // Zero real HTTP calls occurred throughout the entire Demo journey
        expect(adapter.recordedRequests, isEmpty);

        // Even simulated data never builds a valid marker at (0,0)
        final zeroDelivery = Delivery.fromJson(<String, dynamic>{
          'deliveryId': 'DEMO-ZERO',
          'status': 'in_transit',
          'title': 'Test',
          'destination': <String, dynamic>{
            'name': 'Center',
            'lat': 0,
            'lng': 0,
          },
          'tracking': <String, dynamic>{
            'available': true,
            'state': 'LIVE',
            'lat': 0,
            'lng': 0,
          },
        });
        expect(zeroDelivery.tracking.hasValidCoordinates, isFalse);
        expect(zeroDelivery.destination.hasValidCoordinates, isFalse);

        await tester.pumpWidget(const SizedBox.shrink());
        container.dispose();
      },
    );

    testWidgets(
      'Compact 360dp portrait phone with 1.25x text scale renders cleanly without overflow',
      (tester) async {
        tester.view.physicalSize = const Size(360, 760);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        const demoConfig = AppConfig(
          apiBaseUrl: 'https://example.invalid',
          isDemoMode: true,
        );
        final sim = DemoTrackingSocketClient();

        final container = ProviderContainer(
          overrides: [
            appConfigProvider.overrideWithValue(demoConfig),
            firebaseConfiguredProvider.overrideWithValue(false),
            securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
            demoTrackingSimulatorProvider.overrideWithValue(sim),
            mapTileProviderProvider.overrideWithValue(TestTileProvider()),
          ],
        );

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MediaQuery(
              data: const MediaQueryData(
                size: Size(360, 760),
                textScaler: TextScaler.linear(1.25),
              ),
              child: const MedicopterPatientApp(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('MEDICOPTER'), findsOneWidget);
        await tester.ensureVisible(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.text('Track Delivery'), findsOneWidget);

        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'LiveTrackingScreen layout',
        );
        expect(find.byType(FlutterMap), findsOneWidget);

        await tester.tap(find.text('View Delivery Details'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'DeliveryDetailsScreen layout',
        );
        expect(find.text('Package & Destination'), findsOneWidget);

        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.pageBack();
        await tester.pumpAndSettle();

        await tester.tap(find.text('History'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'DeliveryHistoryScreen layout',
        );
        expect(find.text('Delivery History'), findsOneWidget);

        await tester.tap(find.text('Updates'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'NotificationsScreen layout',
        );
        expect(find.text('Delivery Updates'), findsOneWidget);

        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'ProfileHelpScreen layout',
        );
        expect(find.text('Patient Information'), findsOneWidget);

        await tester.pumpWidget(const SizedBox.shrink());
        await sim.disconnect();
        sim.dispose();
        container.dispose();
      },
    );
  });
}
