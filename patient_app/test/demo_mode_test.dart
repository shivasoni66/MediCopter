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
      'DemoPatientAuthRepository stays strictly local and manages DemoAuthSessionManager',
      () async {
        final demoSession = DemoAuthSessionManager(initiallySignedIn: true);
        final bundle = buildTestPatientBundle(
          apiHandler: (_) async =>
              const MockResponse(statusCode: 500, body: <String, dynamic>{}),
          isDemoMode: true,
        );
        final demoAuth = DemoPatientAuthRepository(
          demoSession: demoSession,
          apiService: bundle.api,
          sessionManager: bundle.sessionManager,
          prefsService: bundle.prefs,
        );

        expect(await demoAuth.hasStoredSession(), isTrue);
        final prof = await demoAuth.fetchCurrentProfile();
        expect(prof.displayName, DemoDataFactory.demoPatient.displayName);

        await demoAuth.logout();
        expect(await demoAuth.hasStoredSession(), isFalse);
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

        const demoConfig = AppConfig(
          apiBaseUrl: 'https://example.invalid',
          isDemoMode: true,
        );
        final sim = DemoTrackingSocketClient();

        final container = ProviderContainer(
          overrides: [
            appConfigProvider.overrideWithValue(demoConfig),
            tokenStorageProvider.overrideWithValue(DemoTokenStorage()),
            securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
            demoTrackingSimulatorProvider.overrideWithValue(sim),
            patientApiServiceProvider.overrideWith(
              (ref) => PatientApiService(
                config: demoConfig,
                sessionManager: ref.watch(sessionManagerProvider),
                httpClientAdapter: adapter,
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

        // 1. Lands directly on Home (Demo Mode), shows Demo Mode Active & sample delivery
        expect(find.text('Sign in to your account'), findsNothing);
        expect(find.text('Welcome, MEDICOPTER Demo Patient'), findsOneWidget);
        expect(find.textContaining('Demo Mode Active'), findsOneWidget);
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
        await tester.ensureVisible(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.byType(FlutterMap), findsOneWidget);
        expect(find.byType(DroneMapMarker), findsOneWidget);
        expect(find.byType(DestinationMapMarker), findsOneWidget);
        expect(find.text('Demo Stream'), findsOneWidget);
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

        // 4. Delivery History (via My Requests) + Pagination
        await tester.tap(find.text('My Requests'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('my-requests-history-button')));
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

        // 5. Notifications (via Home AppBar bell) & Mark all read
        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('home-notifications-button')));
        await tester.pumpAndSettle();
        expect(find.textContaining('DEMO-2026-001'), findsWidgets);
        await tester.tap(find.text('Mark all read'));
        await tester.pumpAndSettle();
        expect(find.text('Mark all read'), findsNothing);
        await tester.pageBack();
        await tester.pumpAndSettle();

        // 6. Profile & Demo Scenario Switching: STALE -> OFFLINE -> NO GPS -> EMPTY -> HISTORY ERROR
        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        expect(find.text('MEDICOPTER Demo Patient'), findsOneWidget);
        await tester.scrollUntilVisible(
          find.text('Stale Location (DEMO)'),
          250,
        );
        await tester.ensureVisible(find.text('Stale Location (DEMO)'));
        await tester.pumpAndSettle();
        expect(find.text('Development Demo Controls'), findsOneWidget);

        // Verify STALE scenario via Profile ChoiceChip
        await tester.tap(find.text('Stale Location (DEMO)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.text('Location not updated recently'), findsOneWidget);
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();

        // Verify OFFLINE scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.offline);
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.text('Reconnecting...'), findsWidgets);
        expect(
          find.textContaining('Drone location is currently unavailable'),
          findsOneWidget,
        );
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();

        // Verify NO GPS scenario (no (0,0) marker, empty GPS screen)
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.noGps);
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();
        expect(find.byType(FlutterMap), findsNothing);
        expect(find.byType(DroneMapMarker), findsNothing);
        expect(
          find.text('Drone location is currently unavailable'),
          findsOneWidget,
        );
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();

        // Verify EMPTY active delivery scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.empty);
        await tester.pumpAndSettle();
        await tester.drag(find.byType(ListView), const Offset(0, 350));
        await tester.pumpAndSettle();
        expect(find.text('No active drone delivery'), findsOneWidget);

        // Verify HISTORY ERROR scenario
        await container
            .read(demoScenarioProvider.notifier)
            .setScenario(DemoScenario.historyError);
        await tester.pumpAndSettle();
        await tester.tap(find.text('My Requests'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('my-requests-history-button')));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(
          find.textContaining('Simulated history error'),
          -400,
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('Simulated history error'), findsOneWidget);
        await tester.pageBack();
        await tester.pumpAndSettle();

        // 7. Reset Demo returns cleanly to DEMO-2026-001
        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(find.text('Reset Demo Data'), 200);
        await tester.ensureVisible(find.text('Reset Demo Data'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Reset Demo Data'));
        await tester.pumpAndSettle();
        expect(container.read(demoScenarioProvider), DemoScenario.live);

        // 8. Sign Out leaves cleanly to Login without real API calls
        await tester.scrollUntilVisible(find.text('Sign Out'), 200);
        await tester.ensureVisible(find.text('Sign Out'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Sign Out'));
        await tester.pumpAndSettle();
        await tester.tap(
          find.descendant(
            of: find.byType(AlertDialog),
            matching: find.widgetWithText(FilledButton, 'Sign Out'),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Sign in to your account'), findsOneWidget);
        expect(find.text('Enter Demo Mode'), findsOneWidget);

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
            tokenStorageProvider.overrideWithValue(DemoTokenStorage()),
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
        await tester.scrollUntilVisible(find.text('Track Delivery'), 120);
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

        await tester.tap(find.text('My Requests'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'MyRequestsScreen layout',
        );
        await tester.tap(find.byKey(const Key('my-requests-history-button')));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'DeliveryHistoryScreen layout',
        );
        expect(find.text('History'), findsWidgets);

        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('home-notifications-button')));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'NotificationsScreen layout',
        );
        expect(find.text('Updates'), findsWidgets);
        await tester.pageBack();
        await tester.pumpAndSettle();

        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        expect(
          tester.takeException(),
          isNull,
          reason: 'ProfileHelpScreen layout',
        );
        expect(find.text('Patient Account'), findsOneWidget);

        await tester.pumpWidget(const SizedBox.shrink());
        await sim.disconnect();
        sim.dispose();
        container.dispose();
      },
    );
  });
}
