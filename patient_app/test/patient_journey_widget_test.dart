import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/screens/tracking/live_tracking_screen.dart';
import 'package:medicopter_patient/services/auth_gateway.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/state/providers.dart';
import 'package:medicopter_patient/widgets/map_markers.dart';

import 'test_fakes.dart';

ProviderContainer _buildTestAppContainer({
  required FakeAuthGateway authGateway,
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
  FakeTrackingSocketClient? socketClient,
  bool firebaseConfigured = true,
}) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.invalid'));
  dio.httpClientAdapter = MockHttpAdapter(apiHandler);

  final api = PatientApiService(
    config: const AppConfig(apiBaseUrl: 'https://example.invalid'),
    authGateway: authGateway,
    dio: dio,
  );

  return ProviderContainer(
    overrides: [
      firebaseConfiguredProvider.overrideWithValue(firebaseConfigured),
      authGatewayProvider.overrideWithValue(authGateway),
      patientApiServiceProvider.overrideWithValue(api),
      securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
      trackingSocketClientProvider.overrideWithValue(
        socketClient ?? FakeTrackingSocketClient(),
      ),
      mapTileProviderProvider.overrideWithValue(TestTileProvider()),
    ],
  );
}

void main() {
  testWidgets(
    'Unconfigured Firebase displays friendly non-crashing login notice',
    (tester) async {
      final container = _buildTestAppContainer(
        firebaseConfigured: false,
        authGateway: FakeAuthGateway(configured: false),
        apiHandler: (_) async =>
            const MockResponse(statusCode: 404, body: <String, dynamic>{}),
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Patient Sign In'), findsOneWidget);
      expect(
        find.textContaining('Phone verification is not configured'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'Phone login -> OTP -> Home with active delivery -> Live Map -> Details -> Logout',
    (tester) async {
      final authGateway = FakeAuthGateway();
      final socketClient = FakeTrackingSocketClient();

      final container = _buildTestAppContainer(
        authGateway: authGateway,
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-101',
                  'displayName': 'Aarav Sharma',
                  'phoneNumberMasked': '+91 ••••••3210',
                  'languagePref': 'en',
                },
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(),
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/history') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 1,
                'total': 2,
                'page': 1,
                'limit': 20,
                'deliveries': <Map<String, dynamic>>[
                  sampleDeliveryJson(
                    deliveryId: 'DEL-2026-000',
                    status: 'completed',
                    trackingState: 'OFFLINE',
                    trackingAvailable: false,
                  ),
                ],
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/DEL-2026-001') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'delivery': sampleDeliveryJson(),
              },
            );
          }
          return const MockResponse(statusCode: 404, body: <String, dynamic>{});
        },
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      // Enter mobile number and send OTP
      await tester.enterText(find.byType(TextFormField).first, '9876543210');
      await tester.tap(find.text('Send OTP'));
      await tester.pumpAndSettle();

      expect(authGateway.lastPhoneRequested, '+919876543210');
      expect(find.text('Enter Verification Code'), findsOneWidget);

      // Enter 6-digit OTP and sign in
      await tester.enterText(find.byType(TextFormField).first, '123456');
      await tester.tap(find.text('Verify OTP'));
      await tester.pumpAndSettle();

      // Home screen renders patient name and active delivery
      expect(find.text('Hello, Aarav Sharma'), findsOneWidget);
      expect(find.text('Emergency Insulin Supply'), findsOneWidget);
      expect(find.text('Track Delivery'), findsOneWidget);

      // Navigate to Live Tracking screen
      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();

      expect(find.byType(FlutterMap), findsOneWidget);
      expect(find.byType(DroneMapMarker), findsOneWidget);
      expect(find.byType(DestinationMapMarker), findsOneWidget);
      expect(find.text('LIVE'), findsOneWidget);
      expect(find.textContaining('ETA'), findsNothing);
      expect(find.textContaining('Altitude'), findsNothing);

      // Open Delivery Details
      await tester.tap(find.text('View Delivery Details'));
      await tester.pumpAndSettle();

      expect(find.text('Insulin vials (cold chain pack)'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Delivery Timeline'), 200);
      expect(find.text('Delivery Timeline'), findsOneWidget);

      // Navigate back to Home, then Profile & Sign Out
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.pageBack();
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profile'));
      await tester.pumpAndSettle();

      expect(find.text('Aarav Sharma'), findsOneWidget);
      expect(find.text('+91 ••••••3210'), findsOneWidget);

      await tester.scrollUntilVisible(find.text('Sign Out'), 200);
      await tester.tap(find.text('Sign Out'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Sign Out'));
      await tester.pumpAndSettle();

      expect(find.text('Patient Sign In'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets('Patient with no active delivery sees exact calm empty state', (
    tester,
  ) async {
    final container = _buildTestAppContainer(
      authGateway: FakeAuthGateway(
        initialUser: const AuthSessionUser(id: 'u-empty'),
      ),
      apiHandler: (opts) async {
        if (opts.path == '/api/patient/auth/me') {
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'patient': <String, dynamic>{
                'patientId': 'PAT-202',
                'displayName': 'Kavya Rao',
                'phoneNumberMasked': '+91 ••••••9999',
                'languagePref': 'en',
              },
            },
          );
        }
        if (opts.path == '/api/patient/deliveries/current') {
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'hasActiveDelivery': false,
              'delivery': null,
            },
          );
        }
        return const MockResponse(
          statusCode: 200,
          body: <String, dynamic>{
            'ok': true,
            'count': 0,
            'total': 0,
            'page': 1,
            'limit': 20,
            'deliveries': <dynamic>[],
          },
        );
      },
    );

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MedicopterPatientApp(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Hello, Kavya Rao'), findsOneWidget);
    expect(find.text('No active medical delivery'), findsOneWidget);
    expect(
      find.text(
        'Your delivery tracking details will appear here once a delivery is assigned to you.',
      ),
      findsOneWidget,
    );

    await tester.pumpWidget(const SizedBox.shrink());
    container.dispose();
  });

  testWidgets(
    'STALE tracking shows stale warning banner and omits LIVE badge',
    (tester) async {
      final container = _buildTestAppContainer(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-stale'),
        ),
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-303',
                  'displayName': 'Rohan Gupta',
                  'phoneNumberMasked': '+91 ••••••7777',
                  'languagePref': 'en',
                },
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(
                  trackingState: 'STALE',
                  trackingAvailable: false,
                ),
              },
            );
          }
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'count': 0,
              'total': 0,
              'page': 1,
              'limit': 20,
              'deliveries': <dynamic>[],
            },
          );
        },
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();

      expect(find.text('STALE'), findsOneWidget);
      expect(find.text('LIVE'), findsNothing);
      expect(find.textContaining('Location may be outdated'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'Missing GPS coordinates shows safe unavailable state without (0,0) marker',
    (tester) async {
      final container = _buildTestAppContainer(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-nogps'),
        ),
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-404',
                  'displayName': 'Neha Kapoor',
                  'phoneNumberMasked': '+91 ••••••5555',
                  'languagePref': 'en',
                },
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(
                  trackingState: 'OFFLINE',
                  trackingAvailable: false,
                  lat: 0.0,
                  lng: 0.0,
                  destLat: null,
                  destLng: null,
                ),
              },
            );
          }
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'count': 0,
              'total': 0,
              'page': 1,
              'limit': 20,
              'deliveries': <dynamic>[],
            },
          );
        },
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();

      expect(find.byType(FlutterMap), findsNothing);
      expect(find.byType(DroneMapMarker), findsNothing);
      expect(find.text('GPS location not available yet'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'History pagination, Updates feed + Mark all read, and OFFLINE map banner work cleanly',
    (tester) async {
      final container = _buildTestAppContainer(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-hist'),
        ),
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-505',
                  'displayName': 'Vikram Mehta',
                  'phoneNumberMasked': '+91 ••••••2222',
                  'languagePref': 'hi',
                },
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(
                  trackingState: 'OFFLINE',
                  trackingAvailable: false,
                ),
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/history') {
            final page = opts.queryParameters['page'] ?? 1;
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 1,
                'total': 25,
                'page': page,
                'limit': 20,
                'deliveries': <Map<String, dynamic>>[
                  sampleDeliveryJson(
                    deliveryId: 'DEL-HIST-$page',
                    title: 'Past Consignment Page $page',
                    status: 'completed',
                    trackingState: 'OFFLINE',
                    trackingAvailable: false,
                  ),
                ],
              },
            );
          }
          return const MockResponse(
            statusCode: 404,
            body: <String, dynamic>{
              'ok': false,
              'code': 'DELIVERY_NOT_FOUND',
              'error': 'Delivery not found',
            },
          );
        },
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      // Open Live Tracking with OFFLINE state and valid coordinates
      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();
      expect(find.text('OFFLINE'), findsOneWidget);
      expect(
        find.textContaining('Drone connection unavailable'),
        findsOneWidget,
      );
      await tester.pageBack();
      await tester.pumpAndSettle();

      // Open History tab & load page 2
      await tester.tap(find.text('History'));
      await tester.pumpAndSettle();
      expect(find.text('Past Consignment Page 1'), findsOneWidget);

      await tester.scrollUntilVisible(find.text('Load Older Deliveries'), 200);
      await tester.tap(find.text('Load Older Deliveries'));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Past Consignment Page 2'),
        200,
      );
      expect(find.text('Past Consignment Page 2'), findsOneWidget);

      // Open Updates tab & Mark all read
      await tester.tap(find.text('Updates'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Delivery In Transit'), findsOneWidget);
      await tester.tap(find.text('Mark all read'));
      await tester.pumpAndSettle();
      expect(find.text('Mark all read'), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );
}
