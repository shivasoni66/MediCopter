import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/models/medicine_request.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/widgets/map_markers.dart';

import 'test_fakes.dart';

Map<String, dynamic> _patientMePayload() {
  return const <String, dynamic>{
    'ok': true,
    'patient': <String, dynamic>{
      'patientId': 'PAT-TRK-01',
      'displayName': 'Riya Sen',
      'email': 'riya.sen@example.com',
      'phoneNumberMasked': '+91 ••••••9012',
      'languagePref': 'en',
    },
  };
}

Map<String, dynamic> _requestJson({
  required String requestId,
  required String medicineName,
  required String status,
  String? deliveryId,
  String updatedAt = '2026-12-06T09:10:00Z',
}) {
  return <String, dynamic>{
    'requestId': requestId,
    'medicineName': medicineName,
    'strength': '500 mg',
    'form': 'tablet',
    'quantity': 1,
    'quantityUnit': 'box',
    'instructions': 'Handle carefully.',
    'deliveryAddress': '14 Lakeview Colony',
    'locality': 'Arera Colony',
    'pinCode': '462016',
    'landmark': 'Near City Hospital',
    'status': status,
    'deliveryId': deliveryId,
    'createdAt': '2026-12-06T09:00:00Z',
    'updatedAt': updatedAt,
    'timeline': <Map<String, dynamic>>[
      <String, dynamic>{
        'status': status,
        'message': 'Request update: $status',
        'timestamp': updatedAt,
      },
    ],
  };
}

void main() {
  testWidgets(
    'Bottom navigation replaces History with Track and keeps History inside My Requests',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      final container = buildTestPatientContainer(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _patientMePayload());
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
          if (opts.path == '/api/patient/deliveries/history') {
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
                    deliveryId: 'DEL-PAST-99',
                    status: 'completed',
                    title: 'Past Cold-Chain Delivery',
                  ),
                ],
              },
            );
          }
          if (opts.path == '/api/patient/medicine-requests') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 0,
                'total': 0,
                'page': 1,
                'limit': 20,
                'requests': <dynamic>[],
              },
            );
          }
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

      // Exact 5 bottom navigation items
      expect(find.text('Home'), findsOneWidget);
      expect(find.text('Track'), findsOneWidget);
      expect(find.text('Request'), findsOneWidget);
      expect(find.text('My Requests'), findsOneWidget);
      expect(find.text('Profile'), findsOneWidget);
      expect(find.text('History'), findsNothing);
      expect(find.text('Updates'), findsNothing);

      // Track tab -> Empty state when no active request or delivery exists
      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();
      expect(find.text('No active delivery'), findsOneWidget);
      expect(
        find.text(
          'Your live delivery location will appear here once your medicine request is assigned.',
        ),
        findsOneWidget,
      );

      // Navigate from empty Track CTA -> My Requests -> Open History -> Past delivery shown
      await tester.tap(find.text('My Requests').first);
      await tester.pumpAndSettle();
      expect(find.text('My Medicine Requests'), findsOneWidget);
      expect(find.text('Past Requests & Delivery History'), findsOneWidget);

      await tester.tap(find.byKey(const Key('open-past-history-tile')));
      await tester.pumpAndSettle();
      expect(find.text('Past Cold-Chain Delivery'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Profile'));
      await tester.pumpAndSettle();
      expect(find.text('Patient Account'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.byKey(const Key('profile-notifications-tile')),
        200,
      );
      await tester.ensureVisible(
        find.byKey(const Key('profile-notifications-tile')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('profile-notifications-tile')));
      await tester.pumpAndSettle();
      expect(find.text('Updates'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Unassigned request shows request status in Track without fake drone marker',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      final container = buildTestPatientContainer(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _patientMePayload());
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
          if (opts.path == '/api/patient/medicine-requests') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 1,
                'total': 1,
                'page': 1,
                'limit': 20,
                'requests': <Map<String, dynamic>>[
                  _requestJson(
                    requestId: 'REQ-UNASSIGNED-1',
                    medicineName: 'Amoxicillin',
                    status: 'pending_review',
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
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();

      expect(find.text('REQ-UNASSIGNED-1'), findsOneWidget);
      expect(find.text('Request Submitted'), findsWidgets);
      expect(find.byType(FlutterMap), findsNothing);
      expect(find.byType(DroneMapMarker), findsNothing);

      // Update request status live via Socket.IO -> Preparing Medicine -> Request Accepted
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(
            _requestJson(
              requestId: 'REQ-UNASSIGNED-1',
              medicineName: 'Amoxicillin',
              status: 'approved',
              updatedAt: '2026-12-06T09:15:00Z',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Request Accepted'), findsWidgets);
      expect(find.byType(DroneMapMarker), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Live GPS updates move drone, build trail route, support map controls, disconnect recovery, stale/unavailable GPS & completion',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();

      final assignedJson = <String, dynamic>{
        ...sampleDeliveryJson(
          deliveryId: 'DEL-TRACK-01',
          status: 'dispatched',
          title: 'Emergency Insulin Supply',
          lat: 28.6220,
          lng: 77.2170,
          destLat: 28.6139,
          destLng: 77.2090,
          trackingUpdatedAt: '2026-12-06T10:00:00Z',
        ),
        'medicineRequestId': 'REQ-LINKED-01',
        'droneName': 'MEDICOPTER-Alpha',
      };

      final container = buildTestPatientContainer(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _patientMePayload());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': assignedJson,
              },
            );
          }
          if (opts.path == '/api/patient/medicine-requests') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 1,
                'total': 1,
                'page': 1,
                'limit': 20,
                'requests': <Map<String, dynamic>>[
                  _requestJson(
                    requestId: 'REQ-LINKED-01',
                    medicineName: 'Insulin',
                    status: 'approved',
                    deliveryId: 'DEL-TRACK-01',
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
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();

      expect(find.byType(FlutterMap), findsOneWidget);
      expect(find.text('REQ-LINKED-01'), findsOneWidget);
      expect(find.text('Delivery Started'), findsOneWidget);
      expect(find.text('Drone: MEDICOPTER-Alpha'), findsOneWidget);
      expect(find.text('Live Connected'), findsOneWidget);
      expect(find.byType(DroneMapMarker), findsOneWidget);
      expect(find.byType(DestinationMapMarker), findsOneWidget);
      expect(find.byType(PolylineLayer), findsNothing);

      // Push second real GPS update -> builds real trail (>= 2 points), renders StartMapMarker & PolylineLayer
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-TRACK-01',
              status: 'in_transit',
              lat: 28.6185,
              lng: 77.2135,
              destLat: 28.6139,
              destLng: 77.2090,
              trackingUpdatedAt: '2026-12-06T10:00:08Z',
            ),
            'medicineRequestId': 'REQ-LINKED-01',
            'droneName': 'MEDICOPTER-Alpha',
          }),
        ),
      );
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();

      expect(find.text('In Transit'), findsOneWidget);
      expect(find.text('Route Active'), findsOneWidget);
      expect(find.byType(StartMapMarker), findsOneWidget);
      expect(find.byType(PolylineLayer), findsOneWidget);

      // Exercise map zoom, fit-route and recenter controls
      await tester.tap(find.byKey(const Key('map-zoom-in-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('map-zoom-out-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('map-fit-route-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('map-recenter-button')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);

      // Socket.IO disconnects -> shows 'Reconnecting...' banner & reconnect recovers
      socketClient.emitStatus(SocketConnectionStatus.disconnected);
      await tester.pumpAndSettle();
      expect(find.text('Reconnecting...'), findsWidgets);

      socketClient.emitStatus(SocketConnectionStatus.connected);
      await tester.pumpAndSettle();
      expect(find.text('Live Connected'), findsOneWidget);

      // Stale GPS -> shows 'Location not updated recently'
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-TRACK-01',
              status: 'in_transit',
              trackingState: 'STALE',
              trackingAvailable: false,
              lat: 28.6185,
              lng: 77.2135,
              destLat: 28.6139,
              destLng: 77.2090,
              trackingUpdatedAt: '2026-12-06T10:00:12Z',
            ),
            'medicineRequestId': 'REQ-LINKED-01',
          }),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Location not updated recently'), findsOneWidget);

      // Unavailable GPS -> shows clear unavailable message & omits drone marker
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-TRACK-01',
              status: 'in_transit',
              trackingState: 'OFFLINE',
              trackingAvailable: false,
              lat: null,
              lng: null,
              destLat: 28.6139,
              destLng: 77.2090,
              trackingUpdatedAt: '2026-12-06T10:00:14Z',
            ),
            'medicineRequestId': 'REQ-LINKED-01',
          }),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('Drone location is currently unavailable'),
        findsOneWidget,
      );
      expect(find.byType(DroneMapMarker), findsNothing);

      // Delivery completes -> stops live tracking, shows 'Delivery Completed', allows dismiss
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'status',
          delivery: Delivery.fromJson(<String, dynamic>{
            ...sampleDeliveryJson(
              deliveryId: 'DEL-TRACK-01',
              status: 'completed',
              trackingState: 'OFFLINE',
              trackingAvailable: false,
              lat: null,
              lng: null,
              destLat: 28.6139,
              destLng: 77.2090,
              trackingUpdatedAt: '2026-12-06T10:05:00Z',
            ),
            'medicineRequestId': 'REQ-LINKED-01',
          }),
        ),
      );
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(
            _requestJson(
              requestId: 'REQ-LINKED-01',
              medicineName: 'Insulin',
              status: 'fulfilled',
              deliveryId: 'DEL-TRACK-01',
              updatedAt: '2026-12-06T10:05:00Z',
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Delivery Completed'), findsOneWidget);
      expect(find.text('Delivered'), findsOneWidget);
      expect(find.byType(DroneMapMarker), findsNothing);

      await tester.tap(find.byKey(const Key('track-dismiss-completed-button')));
      await tester.pumpAndSettle();
      expect(find.text('Delivery Completed'), findsNothing);
      expect(find.text('No active delivery'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Multiple active requests show selector and switch tracked delivery cleanly',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();

      final del1Json = <String, dynamic>{
        ...sampleDeliveryJson(
          deliveryId: 'DEL-MULTI-1',
          status: 'in_transit',
          title: 'Request 1 Dispatch',
          lat: 28.6250,
          lng: 77.2200,
          destLat: 28.6139,
          destLng: 77.2090,
        ),
        'medicineRequestId': 'REQ-MULTI-1',
      };
      final del2Json = <String, dynamic>{
        ...sampleDeliveryJson(
          deliveryId: 'DEL-MULTI-2',
          status: 'assigned',
          title: 'Request 2 Dispatch',
          lat: 28.6400,
          lng: 77.2400,
          destLat: 28.6350,
          destLng: 77.2350,
        ),
        'medicineRequestId': 'REQ-MULTI-2',
      };

      final container = buildTestPatientContainer(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _patientMePayload());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': del1Json,
              },
            );
          }
          if (opts.path == '/api/patient/deliveries/DEL-MULTI-2') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'delivery': del2Json,
              },
            );
          }
          if (opts.path == '/api/patient/medicine-requests') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 2,
                'total': 2,
                'page': 1,
                'limit': 20,
                'requests': <Map<String, dynamic>>[
                  _requestJson(
                    requestId: 'REQ-MULTI-1',
                    medicineName: 'Insulin Pens',
                    status: 'approved',
                    deliveryId: 'DEL-MULTI-1',
                  ),
                  _requestJson(
                    requestId: 'REQ-MULTI-2',
                    medicineName: 'ORS Packets',
                    status: 'approved',
                    deliveryId: 'DEL-MULTI-2',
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
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();

      expect(
        find.byKey(const Key('track-selector-req:REQ-MULTI-1')),
        findsOneWidget,
      );
      expect(
        find.byKey(const Key('track-selector-req:REQ-MULTI-2')),
        findsOneWidget,
      );
      expect(find.text('REQ-MULTI-1'), findsOneWidget);
      expect(find.text('In Transit'), findsOneWidget);

      await tester.tap(find.byKey(const Key('track-selector-req:REQ-MULTI-2')));
      await tester.pumpAndSettle();

      expect(find.text('REQ-MULTI-2'), findsOneWidget);
      expect(find.text('Drone Assigned'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Track screen and bottom nav render cleanly on compact 360x760 mobile at 1.25x text scale',
    (tester) async {
      tester.view.physicalSize = const Size(360, 760);
      tester.view.devicePixelRatio = 1.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.25;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
        tester.platformDispatcher.clearTextScaleFactorTestValue();
      });

      final socketClient = FakeTrackingSocketClient();
      final container = buildTestPatientContainer(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _patientMePayload());
          }
          if (opts.path == '/api/patient/deliveries/current') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'hasActiveDelivery': true,
                'delivery': <String, dynamic>{
                  ...sampleDeliveryJson(
                    deliveryId: 'DEL-MOBILE-1',
                    status: 'in_transit',
                    lat: 28.6220,
                    lng: 77.2170,
                    destLat: 28.6139,
                    destLng: 77.2090,
                  ),
                  'medicineRequestId': 'REQ-MOBILE-1',
                  'droneName': 'MEDICOPTER-01',
                  'routePoints': <Map<String, dynamic>>[
                    <String, dynamic>{'lat': 28.6250, 'lng': 77.2200},
                    <String, dynamic>{'lat': 28.6220, 'lng': 77.2170},
                  ],
                },
              },
            );
          }
          if (opts.path == '/api/patient/medicine-requests') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': 2,
                'total': 2,
                'page': 1,
                'limit': 20,
                'requests': <Map<String, dynamic>>[
                  _requestJson(
                    requestId: 'REQ-MOBILE-1',
                    medicineName: 'Cold-Chain Insulin Vial Pack',
                    status: 'approved',
                    deliveryId: 'DEL-MOBILE-1',
                  ),
                  _requestJson(
                    requestId: 'REQ-MOBILE-2',
                    medicineName: 'Paracetamol Syrup',
                    status: 'under_review',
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
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.byType(FlutterMap), findsOneWidget);
      expect(find.byType(PolylineLayer), findsOneWidget);
      expect(find.text('Drone: MEDICOPTER-01'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );
}
