import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/screens/tracking/live_tracking_screen.dart';
import 'package:medicopter_patient/services/auth_gateway.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/auth_notifier.dart';
import 'package:medicopter_patient/state/delivery_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';
import 'package:medicopter_patient/state/providers.dart';
import 'package:medicopter_patient/widgets/map_markers.dart';

import 'test_fakes.dart';

ProviderContainer _buildPhase5Container({
  required FakeAuthGateway authGateway,
  required FakeTrackingSocketClient socketClient,
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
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
      firebaseConfiguredProvider.overrideWithValue(true),
      authGatewayProvider.overrideWithValue(authGateway),
      patientApiServiceProvider.overrideWithValue(api),
      securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
      trackingSocketClientProvider.overrideWithValue(socketClient),
      mapTileProviderProvider.overrideWithValue(TestTileProvider()),
    ],
  );
}

Map<String, dynamic> _signedInMeResponse() {
  return const <String, dynamic>{
    'ok': true,
    'patient': <String, dynamic>{
      'patientId': 'PAT-500',
      'displayName': 'Priya Verma',
      'phoneNumberMasked': '+91 ••••••4411',
      'languagePref': 'en',
    },
  };
}

void main() {
  testWidgets(
    'Socket reconnect, authorized delivery:subscribe & non-duplicate refresh',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      var currentApiCalls = 0;

      final container = _buildPhase5Container(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-p5-sub'),
        ),
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            currentApiCalls += 1;
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(deliveryId: 'DEL-P5-1'),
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

      expect(socketClient.connectCalls, 1);
      expect(socketClient.subscribedDeliveryIds, contains('DEL-P5-1'));
      final baselineCurrentCalls = currentApiCalls;

      // Healthy live socket: reconnectRealtime() reuses socket without duplicate connect()
      final healthyReconnect = container
          .read(deliveryProvider.notifier)
          .reconnectRealtime();
      await tester.pumpAndSettle();
      await healthyReconnect;
      expect(socketClient.connectCalls, 1);
      expect(socketClient.requestCurrentCalls, greaterThanOrEqualTo(1));
      expect(currentApiCalls, baselineCurrentCalls + 1);

      // Dropped socket: reconnectRealtime() reconnects and refreshes delivery cleanly
      socketClient.emitStatus(SocketConnectionStatus.reconnecting);
      await tester.pump();
      final droppedReconnect = container
          .read(deliveryProvider.notifier)
          .reconnectRealtime();
      await tester.pumpAndSettle();
      await droppedReconnect;
      expect(socketClient.connectCalls, 2);

      // Sign out stops real-time subscription and clears patient state
      final signOutFuture = container.read(authProvider.notifier).signOut();
      await tester.pumpAndSettle();
      await signOutFuture;
      expect(socketClient.disconnectCalls, greaterThanOrEqualTo(1));
      expect(container.read(deliveryProvider).currentDelivery, isNull);
      expect(container.read(deliveryProvider).history, isEmpty);
      expect(container.read(notificationsProvider), isEmpty);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Live GPS update interpolates drone marker smoothly and preserves manual pan',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();

      final container = _buildPhase5Container(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-p5-map'),
        ),
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(
                  deliveryId: 'DEL-P5-MAP',
                  lat: 28.6200,
                  lng: 77.2150,
                  trackingUpdatedAt: '2026-12-05T10:30:00Z',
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

      Marker findDroneMarker() {
        final layers = tester.widgetList<MarkerLayer>(find.byType(MarkerLayer));
        for (final layer in layers) {
          for (final marker in layer.markers) {
            if (marker.child is DroneMapMarker) {
              return marker;
            }
          }
        }
        fail('Drone marker not found');
      }

      expect(findDroneMarker().point.latitude, closeTo(28.6200, 0.0001));
      expect(findDroneMarker().point.longitude, closeTo(77.2150, 0.0001));
      expect(find.byType(DestinationMapMarker), findsOneWidget);

      // Push live Socket.IO GPS event without manual refresh
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(
            sampleDeliveryJson(
              deliveryId: 'DEL-P5-MAP',
              lat: 28.6240,
              lng: 77.2210,
              trackingUpdatedAt: '2026-12-05T10:30:10Z',
            ),
          ),
        ),
      );

      await tester.pump();
      // Early frame starts near previous GPS position during smooth 450ms glide
      final earlyPoint = findDroneMarker().point;
      expect(earlyPoint.latitude, lessThan(28.6240));

      // Finish 450ms interpolation to exact real GPS fix and updated timestamp
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      final settledPoint = findDroneMarker().point;
      expect(settledPoint.latitude, closeTo(28.6240, 0.0001));
      expect(settledPoint.longitude, closeTo(77.2210, 0.0001));
      expect(
        container.read(deliveryProvider).currentDelivery?.tracking.updatedAt,
        DateTime.parse('2026-12-05T10:30:10Z'),
      );

      // LIVE -> STALE -> OFFLINE -> LIVE transitions update UI cleanly
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(
            sampleDeliveryJson(
              deliveryId: 'DEL-P5-MAP',
              trackingState: 'STALE',
              trackingAvailable: false,
              lat: 28.6240,
              lng: 77.2210,
              trackingUpdatedAt: '2026-12-05T10:30:12Z',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('STALE'), findsOneWidget);

      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(
            sampleDeliveryJson(
              deliveryId: 'DEL-P5-MAP',
              trackingState: 'OFFLINE',
              trackingAvailable: false,
              lat: 28.6240,
              lng: 77.2210,
              trackingUpdatedAt: '2026-12-05T10:30:15Z',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('OFFLINE'), findsOneWidget);

      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(
            sampleDeliveryJson(
              deliveryId: 'DEL-P5-MAP',
              trackingState: 'LIVE',
              trackingAvailable: true,
              lat: 28.6240,
              lng: 77.2210,
              trackingUpdatedAt: '2026-12-05T10:30:18Z',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('LIVE'), findsOneWidget);

      // Manual map drag stops auto-follow while marker continues updating live
      await tester.drag(find.byType(FlutterMap), const Offset(35, 25));
      await tester.pumpAndSettle();
      final mapWidgetAfterPan = tester.widget<FlutterMap>(
        find.byType(FlutterMap),
      );
      final cameraBeforeSecondFix = mapWidgetAfterPan.mapController!.camera;

      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(
            sampleDeliveryJson(
              deliveryId: 'DEL-P5-MAP',
              lat: 28.6300,
              lng: 77.2290,
              trackingUpdatedAt: '2026-12-05T10:30:20Z',
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();

      expect(findDroneMarker().point.latitude, closeTo(28.6300, 0.0001));
      final cameraAfterSecondFix = tester
          .widget<FlutterMap>(find.byType(FlutterMap))
          .mapController!
          .camera;
      expect(
        cameraAfterSecondFix.center.latitude,
        closeTo(cameraBeforeSecondFix.center.latitude, 0.0001),
      );

      // AppBar refresh calls reconnectRealtime without errors
      await tester.tap(find.byTooltip('Refresh tracking'));
      await tester.pumpAndSettle();
      expect(socketClient.requestCurrentCalls, greaterThanOrEqualTo(1));

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Delayed older REST snapshot does not overwrite newer Socket.IO update',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      Completer<MockResponse>? delayedRefreshCompleter;
      var currentCallCount = 0;

      final container = _buildPhase5Container(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-p5-order'),
        ),
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            currentCallCount += 1;
            if (currentCallCount >= 2 && delayedRefreshCompleter != null) {
              return delayedRefreshCompleter.future;
            }
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(
                  deliveryId: 'DEL-P5-ORD',
                  status: 'dispatched',
                  lat: 28.6200,
                  lng: 77.2150,
                  trackingUpdatedAt: '2026-12-05T10:30:00Z',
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

      // Start an in-flight REST refresh before a newer Socket.IO push completes
      delayedRefreshCompleter = Completer<MockResponse>();
      final refreshFuture = container
          .read(deliveryProvider.notifier)
          .refreshCurrentDelivery();

      // Newer Socket.IO arrived + updated coordinates arrive first
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'status',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-P5-ORD',
              status: 'arrived',
              lat: 28.6145,
              lng: 77.2095,
              trackingUpdatedAt: '2026-12-05T10:35:00Z',
            ),
            'updatedAt': '2026-12-05T10:35:00Z',
          }),
        ),
      );
      await tester.pump();

      expect(
        container.read(deliveryProvider).currentDelivery?.status,
        'arrived',
      );

      // Now the older REST response resolves with stale dispatched status & old timestamp
      delayedRefreshCompleter.complete(
        MockResponse(
          statusCode: 200,
          body: <String, dynamic>{
            'ok': true,
            'hasActiveDelivery': true,
            'delivery': <String, dynamic>{
              ...sampleDeliveryJson(
                deliveryId: 'DEL-P5-ORD',
                status: 'dispatched',
                lat: 28.6190,
                lng: 77.2140,
                trackingUpdatedAt: '2026-12-05T10:25:00Z',
              ),
              'updatedAt': '2026-12-05T10:25:00Z',
            },
          },
        ),
      );
      await tester.pumpAndSettle();
      await refreshFuture;

      // Newer Socket.IO state MUST remain intact
      final active = container.read(deliveryProvider).currentDelivery!;
      expect(active.status, 'arrived');
      expect(active.tracking.lat, closeTo(28.6145, 0.0001));

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Lifecycle resume syncs live patient app and is ignored in Demo Mode',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      var liveCurrentCalls = 0;

      final liveContainer = _buildPhase5Container(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-p5-life'),
        ),
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            liveCurrentCalls += 1;
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': sampleDeliveryJson(deliveryId: 'DEL-P5-LIFE'),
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
          container: liveContainer,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      final initialCalls = liveCurrentCalls;
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(liveCurrentCalls, greaterThan(initialCalls));

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      liveContainer.dispose();

      // Demo Mode must NEVER hit backend REST/Socket endpoints on lifecycle resume
      var demoBackendCalls = 0;
      const demoConfig = AppConfig(
        apiBaseUrl: 'https://example.invalid',
        isDemoMode: true,
      );
      final demoDio = Dio(BaseOptions(baseUrl: 'https://example.invalid'));
      demoDio.httpClientAdapter = MockHttpAdapter((_) async {
        demoBackendCalls += 1;
        return const MockResponse(statusCode: 500, body: <String, dynamic>{});
      });

      final demoContainer = ProviderContainer(
        overrides: [
          appConfigProvider.overrideWithValue(demoConfig),
          firebaseConfiguredProvider.overrideWithValue(false),
          securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
          patientApiServiceProvider.overrideWith(
            (ref) => PatientApiService(
              config: demoConfig,
              authGateway: ref.watch(authGatewayProvider),
              dio: demoDio,
            ),
          ),
          mapTileProviderProvider.overrideWithValue(TestTileProvider()),
        ],
      );

      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: demoContainer,
          child: const MedicopterPatientApp(),
        ),
      );
      await tester.pumpAndSettle();

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(demoBackendCalls, 0);

      // Disposing demo container automatically disposes DemoTrackingSocketClient timer
      await tester.pumpWidget(const SizedBox.shrink());
      demoContainer.dispose();
    },
  );

  testWidgets(
    'Status lifecycle progression and offline notification deduplication',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      var completedArchive = false;

      final container = _buildPhase5Container(
        authGateway: FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u-p5-notifs'),
        ),
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': !completedArchive,
                'delivery': completedArchive
                    ? null
                    : sampleDeliveryJson(
                        deliveryId: 'DEL-P5-STAT',
                        status: 'assigned',
                        trackingState: 'LIVE',
                        trackingAvailable: true,
                        lat: 28.6200,
                        lng: 77.2150,
                        trackingUpdatedAt: '2026-12-05T10:00:00Z',
                      ),
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/history' &&
              completedArchive) {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 1,
                'total': 1,
                'page': 1,
                'limit': 20,
                'deliveries': <Map<String, dynamic>>[
                  sampleDeliveryJson(
                    deliveryId: 'DEL-P5-STAT',
                    status: 'completed',
                    trackingState: 'OFFLINE',
                    trackingAvailable: false,
                    lat: null,
                    lng: null,
                    trackingUpdatedAt: '2026-12-05T10:45:00Z',
                  ),
                ],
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

      // Emit repeated OFFLINE tracking updates -> alert must be deduplicated cleanly
      for (final ts in ['2026-12-05T10:01:00Z', '2026-12-05T10:02:00Z']) {
        socketClient.emitEvent(
          TrackingSocketEvent(
            type: 'tracking',
            delivery: Delivery.fromJson(<String, dynamic>{
              ...sampleDeliveryJson(
                deliveryId: 'DEL-P5-STAT',
                status: 'assigned',
                trackingState: 'OFFLINE',
                trackingAvailable: false,
                lat: null,
                lng: null,
                trackingUpdatedAt: ts,
              ),
              'updatedAt': ts,
            }),
          ),
        );
        await tester.pump();
      }

      final offlineNotifs = container
          .read(notificationsProvider)
          .where((n) => n.title == 'Drone Tracking Unavailable')
          .toList();
      expect(offlineNotifs.length, 1);

      // Step through full operator lifecycle
      final lifecycle = <String>[
        'approved',
        'dispatched',
        'in_transit',
        'arrived',
      ];
      for (var i = 0; i < lifecycle.length; i++) {
        final nextStatus = lifecycle[i];
        final ts = '2026-12-05T10:1$i:00Z';
        socketClient.emitEvent(
          TrackingSocketEvent(
            type: 'status',
            delivery: Delivery.fromJson(<String, dynamic>{
              ...sampleDeliveryJson(
                deliveryId: 'DEL-P5-STAT',
                status: nextStatus,
                trackingState: 'LIVE',
                trackingAvailable: true,
                lat: 28.6200 + i * 0.001,
                lng: 77.2150 + i * 0.001,
                trackingUpdatedAt: ts,
              ),
              'updatedAt': ts,
            }),
          ),
        );
        await tester.pumpAndSettle();
        expect(
          container.read(deliveryProvider).currentDelivery?.status,
          nextStatus,
        );
      }

      // Duplicate 'arrived' status push must not create duplicate notification
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'status',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-P5-STAT',
              status: 'arrived',
              trackingState: 'LIVE',
              trackingAvailable: true,
              lat: 28.6230,
              lng: 77.2180,
              trackingUpdatedAt: '2026-12-05T10:20:00Z',
            ),
            'updatedAt': '2026-12-05T10:20:00Z',
          }),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        container
            .read(notificationsProvider)
            .where((n) => n.title == 'Delivery Arrived')
            .length,
        1,
      );

      // Completion clears active delivery and archives to history
      completedArchive = true;
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'status',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-P5-STAT',
              status: 'completed',
              trackingState: 'OFFLINE',
              trackingAvailable: false,
              lat: null,
              lng: null,
              trackingUpdatedAt: '2026-12-05T10:45:00Z',
            ),
            'updatedAt': '2026-12-05T10:45:00Z',
          }),
        ),
      );
      await tester.pumpAndSettle();

      expect(container.read(deliveryProvider).currentDelivery, isNull);
      expect(
        container.read(deliveryProvider).history.first.status,
        'completed',
      );

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );
}
