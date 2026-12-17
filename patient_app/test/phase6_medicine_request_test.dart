import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/demo/demo_repositories.dart';
import 'package:medicopter_patient/models/medicine_request.dart';
import 'package:medicopter_patient/models/patient_notification.dart';
import 'package:medicopter_patient/screens/tracking/live_tracking_screen.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/medicine_requests_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';
import 'package:medicopter_patient/state/providers.dart';

import 'test_fakes.dart';

ProviderContainer _buildPhase6Container({
  required FakeTrackingSocketClient socketClient,
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
}) {
  return buildTestPatientContainer(
    socketClient: socketClient,
    apiHandler: apiHandler,
  );
}

Map<String, dynamic> _signedInMeResponse() {
  return const <String, dynamic>{
    'ok': true,
    'patient': <String, dynamic>{
      'patientId': 'PAT-600',
      'displayName': 'Ananya Sen',
      'phoneNumberMasked': '+91 ••••••5500',
      'languagePref': 'en',
    },
  };
}

Map<String, dynamic> _sampleMedicineRequestJson({
  String requestId = 'REQ-20261206-ABC123',
  String medicineName = 'Paracetamol',
  String? strength = '500 mg',
  String medicineForm = 'tablet',
  int quantity = 2,
  String quantityUnit = 'strips',
  String? instructions = 'Please seal properly.',
  String deliveryAddress = '12 Lake View Road, Block B',
  String locality = 'Arera Colony',
  String pinCode = '462016',
  String? landmark = 'Near City Pharmacy',
  String status = 'pending_review',
}) {
  return <String, dynamic>{
    'requestId': requestId,
    'medicineName': medicineName,
    'strength': strength,
    'medicineForm': medicineForm,
    'quantity': quantity,
    'quantityUnit': quantityUnit,
    'instructions': instructions,
    'deliveryAddress': deliveryAddress,
    'locality': locality,
    'pinCode': pinCode,
    'landmark': landmark,
    'status': status,
    'timeline': <Map<String, dynamic>>[
      <String, dynamic>{
        'status': 'pending_review',
        'message': 'Medicine request submitted and awaiting review.',
        'timestamp': '2026-12-06T01:00:00Z',
      },
      if (status != 'pending_review')
        <String, dynamic>{
          'status': status,
          'message': 'Status updated to $status.',
          'timestamp': '2026-12-06T01:15:00Z',
        },
    ],
    'createdAt': '2026-12-06T01:00:00Z',
    'updatedAt': '2026-12-06T01:00:00Z',
  };
}

void main() {
  testWidgets(
    'Center PLUS renders cleanly, opens Request Medicine without changing selected tab',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();

      final container = _buildPhase6Container(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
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
              'requests': <dynamic>[],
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

      // Verify all 5 bottom navigation items + center PLUS >= 48dp touch target
      expect(find.text('Home'), findsOneWidget);
      expect(find.text('Track'), findsOneWidget);
      expect(find.text('Request'), findsOneWidget);
      expect(find.text('My Requests'), findsOneWidget);
      expect(find.text('Profile'), findsOneWidget);

      final plusFinder = find.byKey(
        const Key('center-request-medicine-button'),
      );
      expect(plusFinder, findsOneWidget);
      final plusSize = tester.getSize(plusFinder);
      expect(plusSize.width, greaterThanOrEqualTo(48));
      expect(plusSize.height, greaterThanOrEqualTo(48));

      // Verify exact center horizontal alignment relative to bottom bar
      final plusRect = tester.getRect(plusFinder);
      final screenWidth =
          tester.view.physicalSize.width / tester.view.devicePixelRatio;
      expect(plusRect.center.dx, closeTo(screenWidth / 2, 16));

      // Select Track tab, then tap center PLUS -> returns to Track when backed out
      await tester.tap(find.text('Track'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(AppBar, 'Track Delivery'), findsOneWidget);

      await tester.tap(plusFinder);
      await tester.pumpAndSettle();
      expect(find.text('Request Medicine'), findsOneWidget);
      expect(find.text('Tell us which medicine you need.'), findsOneWidget);

      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.widgetWithText(AppBar, 'Track Delivery'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Form validation, dropdowns, loading state, authenticated POST, Confirmation, My Requests & Details',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      final submitCompleter = Completer<MockResponse>();
      var postCalls = 0;
      Map<String, dynamic>? capturedPostBody;
      String? capturedAuthHeader;
      final savedRequests = <Map<String, dynamic>>[];

      final container = _buildPhase6Container(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          }
          if (opts.path == '/api/patient/notifications') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'unreadCount': savedRequests.length,
                'notifications': <Map<String, dynamic>>[
                  for (final r in savedRequests)
                    <String, dynamic>{
                      'notificationId': 'NTF-SUB-${r['requestId']}',
                      'title': 'Medicine Request Submitted',
                      'message': 'Request submitted.',
                      'severity': 'info',
                      'requestId': r['requestId'],
                      'deliveryId': null,
                      'isRead': false,
                      'timestamp': '2026-12-06T01:00:00Z',
                    },
                ],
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
          if (opts.path == '/api/patient/medicine-requests' &&
              opts.method.toUpperCase() == 'POST') {
            postCalls += 1;
            capturedAuthHeader = opts.headers['Authorization'] as String?;
            capturedPostBody = Map<String, dynamic>.from(opts.data as Map);
            return submitCompleter.future;
          }
          if (opts.path == '/api/patient/medicine-requests' &&
              opts.method.toUpperCase() == 'GET') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'count': savedRequests.length,
                'total': savedRequests.length,
                'page': 1,
                'limit': 20,
                'requests': savedRequests,
              },
            );
          }
          if (opts.path.startsWith('/api/patient/medicine-requests/REQ-')) {
            final reqId = opts.path.split('/').last;
            final hit = savedRequests.cast<Map<String, dynamic>?>().firstWhere(
              (r) => r?['requestId'] == reqId,
              orElse: () => null,
            );
            if (hit == null) {
              return const MockResponse(
                statusCode: 404,
                body: <String, dynamic>{
                  'ok': false,
                  'code': 'MEDICINE_REQUEST_NOT_FOUND',
                },
              );
            }
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true, 'request': hit},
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

      // Open Request Medicine via center PLUS
      await tester.tap(find.byKey(const Key('center-request-medicine-button')));
      await tester.pumpAndSettle();

      // Submit button disabled initially when required fields missing
      final submitBtnFinder = find.byKey(
        const Key('btn-submit-medicine-request'),
      );
      await tester.ensureVisible(submitBtnFinder);
      expect(tester.widget<FilledButton>(submitBtnFinder).onPressed, isNull);

      // Quantity and PIN validation checks
      await tester.enterText(
        find.byKey(const Key('field-medicine-name')),
        'Azithromycin Cough Mix',
      );
      await tester.enterText(find.byKey(const Key('field-strength')), '200 mg');

      // Select Syrup form & Bottles unit
      await tester.ensureVisible(find.byKey(const Key('field-medicine-form')));
      await tester.tap(find.byKey(const Key('field-medicine-form')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Syrup').last);
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('field-quantity')), '0');
      await tester.pump();
      expect(
        find.text('Enter a whole number between 1 and 1000.'),
        findsOneWidget,
      );

      await tester.enterText(find.byKey(const Key('field-quantity')), '2');
      await tester.tap(find.byKey(const Key('field-quantity-unit')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Bottles').last);
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('field-instructions')),
        'Keep upright in cool bag.',
      );
      await tester.enterText(
        find.byKey(const Key('field-delivery-address')),
        'Plot 45, Gulmohar Colony',
      );
      await tester.enterText(
        find.byKey(const Key('field-locality')),
        'Gulmohar',
      );
      await tester.enterText(find.byKey(const Key('field-pin-code')), '012345');
      await tester.pump();
      expect(
        find.text('Enter a valid 6-digit Indian PIN code (e.g. 462016).'),
        findsOneWidget,
      );
      expect(tester.widget<FilledButton>(submitBtnFinder).onPressed, isNull);

      await tester.enterText(find.byKey(const Key('field-pin-code')), '462039');
      await tester.enterText(
        find.byKey(const Key('field-landmark')),
        'Opposite Community Clinic',
      );
      await tester.pump();

      // Valid -> Review card & safety notice visible, button enabled
      await tester.ensureVisible(submitBtnFinder);
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Medicine requests are subject to review'),
        findsOneWidget,
      );
      expect(tester.widget<FilledButton>(submitBtnFinder).onPressed, isNotNull);

      // Tap Submit -> enters loading state and blocks duplicate submission
      await tester.tap(submitBtnFinder);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));
      expect(postCalls, 1);
      expect(capturedAuthHeader, startsWith('Bearer '));
      expect(capturedPostBody?['medicineForm'], 'syrup');
      expect(capturedPostBody?['quantity'], 2);
      expect(capturedPostBody?['quantityUnit'], 'bottles');
      expect(capturedPostBody?['pinCode'], '462039');
      expect(
        find.descendant(
          of: submitBtnFinder,
          matching: find.byType(CircularProgressIndicator),
        ),
        findsOneWidget,
      );

      // Complete submission -> opens Confirmation screen + creates notification
      final serverCreated = _sampleMedicineRequestJson(
        requestId: 'REQ-20261206-9988AA',
        medicineName: 'Azithromycin Cough Mix',
        strength: '200 mg',
        medicineForm: 'syrup',
        quantity: 2,
        quantityUnit: 'bottles',
        instructions: 'Keep upright in cool bag.',
        deliveryAddress: 'Plot 45, Gulmohar Colony',
        locality: 'Gulmohar',
        pinCode: '462039',
        landmark: 'Opposite Community Clinic',
        status: 'pending_review',
      );
      savedRequests.add(serverCreated);
      submitCompleter.complete(
        MockResponse(
          statusCode: 201,
          body: <String, dynamic>{'ok': true, 'request': serverCreated},
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.text('Your medicine request has been submitted successfully.'),
        findsOneWidget,
      );
      expect(
        find.textContaining(
          'Submission does not mean that the medicine has been approved',
        ),
        findsOneWidget,
      );
      expect(find.text('REQ-20261206-9988AA'), findsOneWidget);
      expect(find.text('Pending Review'), findsOneWidget);

      final notifs = container.read(notificationsProvider).items;
      expect(
        notifs.where((n) => n.title == 'Medicine Request Submitted').length,
        1,
      );
      expect(
        notifs
            .firstWhere((n) => n.title == 'Medicine Request Submitted')
            .requestId,
        'REQ-20261206-9988AA',
      );
      expect(
        notifs
            .firstWhere((n) => n.title == 'Medicine Request Submitted')
            .deliveryId,
        isNull,
      );

      // Tap View My Requests -> renders request list
      await tester.ensureVisible(find.text('View My Requests'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('View My Requests'));
      await tester.pumpAndSettle();

      expect(find.text('My Medicine Requests'), findsOneWidget);
      expect(find.text('Azithromycin Cough Mix'), findsOneWidget);
      expect(
        find.textContaining('2 Bottles', findRichText: true),
        findsOneWidget,
      );

      // Tap card -> opens Request Details screen
      await tester.tap(find.text('Azithromycin Cough Mix'));
      await tester.pumpAndSettle();

      expect(find.text('Request Details'), findsOneWidget);
      expect(find.text('Syrup'), findsOneWidget);
      expect(find.text('Keep upright in cool bag.'), findsOneWidget);
      await tester.ensureVisible(find.text('462039'));
      await tester.pumpAndSettle();
      expect(find.text('Plot 45, Gulmohar Colony'), findsOneWidget);
      expect(find.text('Opposite Community Clinic'), findsOneWidget);
      expect(find.text('462039'), findsOneWidget);

      // Navigate back to My Requests -> Home -> Notifications bell -> Request Details (not Delivery Details 404)
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Home'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('home-notifications-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Medicine Request Submitted'));
      await tester.pumpAndSettle();
      expect(find.text('Request Details'), findsOneWidget);
      expect(find.text('Azithromycin Cough Mix'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'My Medicine Requests handles empty and server error/retry states cleanly',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      var shouldFailRequests = true;
      final reqItem = _sampleMedicineRequestJson(
        requestId: 'REQ-20261206-RETRY1',
        medicineName: 'Metformin',
        status: 'approved',
      );

      final container = _buildPhase6Container(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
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
            if (shouldFailRequests) {
              return const MockResponse(
                statusCode: 503,
                body: <String, dynamic>{
                  'ok': false,
                  'code': 'SERVICE_UNAVAILABLE',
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
                'requests': <dynamic>[],
              },
            );
          }
          if (opts.path ==
              '/api/patient/medicine-requests/${reqItem['requestId']}') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true, 'request': reqItem},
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

      // Open My Medicine Requests from Home screen entry point
      await tester.ensureVisible(find.text('View All'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('View All'));
      await tester.pumpAndSettle();

      expect(find.text('Retry'), findsOneWidget);

      // Recover cleanly to empty state on Retry
      shouldFailRequests = false;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.text('No medicine requests yet'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  testWidgets(
    'Demo Mode stores requests locally with DEMO IDs and zero backend/Firebase requests',
    (tester) async {
      var networkCalls = 0;
      const demoConfig = AppConfig(
        apiBaseUrl: 'https://example.invalid',
        isDemoMode: true,
      );
      final demoDio = Dio(BaseOptions(baseUrl: 'https://example.invalid'));
      demoDio.httpClientAdapter = MockHttpAdapter((_) async {
        networkCalls += 1;
        return const MockResponse(statusCode: 500, body: <String, dynamic>{});
      });

      final demoContainer = ProviderContainer(
        overrides: [
          appConfigProvider.overrideWithValue(demoConfig),
          tokenStorageProvider.overrideWithValue(DemoTokenStorage()),
          securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
          patientApiServiceProvider.overrideWith(
            (ref) => PatientApiService(
              config: demoConfig,
              sessionManager: ref.watch(sessionManagerProvider),
              httpClientAdapter: demoDio.httpClientAdapter,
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

      await tester.tap(find.byKey(const Key('center-request-medicine-button')));
      await tester.pumpAndSettle();
      expect(find.text('DEMO DATA'), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('field-medicine-name')),
        'Demo ORS Sachets',
      );
      await tester.enterText(find.byKey(const Key('field-quantity')), '5');
      await tester.enterText(
        find.byKey(const Key('field-delivery-address')),
        '44 Demo Enclave Street',
      );
      await tester.enterText(
        find.byKey(const Key('field-locality')),
        'Demo Ward',
      );
      await tester.enterText(find.byKey(const Key('field-pin-code')), '462016');
      await tester.pump();

      final submitBtn = find.byKey(const Key('btn-submit-medicine-request'));
      await tester.ensureVisible(submitBtn);
      await tester.pumpAndSettle();
      await tester.tap(submitBtn);
      await tester.pumpAndSettle();

      expect(find.text('DEMO DATA'), findsOneWidget);
      expect(find.textContaining('DEMO-REQ-'), findsOneWidget);
      expect(networkCalls, 0);

      await tester.ensureVisible(find.text('View My Requests'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('View My Requests'));
      await tester.pumpAndSettle();

      expect(find.text('Demo ORS Sachets'), findsOneWidget);
      expect(find.text('DEMO DATA'), findsOneWidget);

      // Demo status scenario chip switches sample request status cleanly without backend calls
      await tester.tap(find.text('Under Review'));
      await tester.pumpAndSettle();
      expect(find.text('Under Review'), findsWidgets);
      expect(networkCalls, 0);

      await tester.pumpWidget(const SizedBox.shrink());
      demoContainer.dispose();
    },
  );

  testWidgets(
    'Patient receives medicine-request:updated live, updates list/detail, deduplicates notification & syncs on reconnect',
    (tester) async {
      final socketClient = FakeTrackingSocketClient();
      var serverStatus = 'pending_review';
      var serverNote = 'Medicine request submitted and awaiting review.';

      Map<String, dynamic> currentReqPayload() {
        return <String, dynamic>{
          ..._sampleMedicineRequestJson(
            requestId: 'REQ-20261206-LIVE01',
            medicineName: 'Amoxicillin',
            status: serverStatus,
          ),
          'updatedAt': serverStatus == 'pending_review'
              ? '2026-12-06T01:00:00Z'
              : serverStatus == 'approved'
              ? '2026-12-06T01:20:00Z'
              : '2026-12-06T01:30:00Z',
          'timeline': <Map<String, dynamic>>[
            <String, dynamic>{
              'status': 'pending_review',
              'message': 'Medicine request submitted and awaiting review.',
              'timestamp': '2026-12-06T01:00:00Z',
            },
            if (serverStatus != 'pending_review')
              <String, dynamic>{
                'status': serverStatus,
                'message': serverNote,
                'timestamp': '2026-12-06T01:20:00Z',
              },
          ],
        };
      }

      final container = _buildPhase6Container(
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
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
                'requests': <Map<String, dynamic>>[currentReqPayload()],
              },
            );
          }
          if (opts.path ==
              '/api/patient/medicine-requests/REQ-20261206-LIVE01') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'request': currentReqPayload(),
              },
            );
          }
          if (opts.path ==
              '/api/patient/medicine-requests/REQ-20261206-OTHER9') {
            return const MockResponse(
              statusCode: 404,
              body: <String, dynamic>{
                'ok': false,
                'code': 'MEDICINE_REQUEST_NOT_FOUND',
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

      await tester.ensureVisible(find.text('View All'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('View All'));
      await tester.pumpAndSettle();
      expect(find.text('Pending Review'), findsOneWidget);

      // Push live Socket.IO 'medicine-request:updated' -> 'approved'
      serverStatus = 'approved';
      serverNote = 'Pharmacy approved request for preparation.';
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(currentReqPayload()),
        ),
      );
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'notification:new',
          notification: PatientNotificationItem(
            id: 'NTF-APPR-1',
            title: 'Request Approved',
            message: 'Request approved for preparation.',
            timestamp: DateTime.now(),
            severity: PatientNotificationSeverity.success,
            requestId: 'REQ-20261206-LIVE01',
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Approved'), findsOneWidget);

      // Re-emitting same notificationId must NOT create a duplicate notification
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'notification:new',
          notification: PatientNotificationItem(
            id: 'NTF-APPR-1',
            title: 'Request Approved',
            message: 'Request approved for preparation.',
            timestamp: DateTime.now(),
            severity: PatientNotificationSeverity.success,
            requestId: 'REQ-20261206-LIVE01',
          ),
        ),
      );
      await tester.drag(find.text('Amoxicillin'), const Offset(0, 300));
      await tester.pumpAndSettle();
      final approvedNotifs = container
          .read(notificationsProvider)
          .items
          .where((n) => n.title == 'Request Approved')
          .toList();
      expect(approvedNotifs.length, 1);

      // Open Request Details -> live Socket update to 'fulfilled' updates Detail view automatically
      await tester.tap(find.text('Amoxicillin'));
      await tester.pumpAndSettle();
      expect(find.text('Approved'), findsWidgets);

      serverStatus = 'fulfilled';
      serverNote = 'Request completed and handed over to dispatch.';
      socketClient.emitEvent(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(<String, dynamic>{
            ...currentReqPayload(),
            'timeline': <Map<String, dynamic>>[
              <String, dynamic>{
                'status': 'pending_review',
                'message': 'Medicine request submitted and awaiting review.',
                'timestamp': '2026-12-06T01:00:00Z',
              },
              <String, dynamic>{
                'status': 'approved',
                'message': 'Pharmacy approved request for preparation.',
                'timestamp': '2026-12-06T01:20:00Z',
              },
              <String, dynamic>{
                'status': 'fulfilled',
                'message': 'Request completed and handed over to dispatch.',
                'timestamp': '2026-12-06T01:30:00Z',
              },
            ],
          }),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Fulfilled'), findsWidgets);

      // Simulate socket drop -> missed server transition -> reconnect recovers latest via REST fallback
      socketClient.emitStatus(SocketConnectionStatus.reconnecting);
      await tester.pump();
      serverStatus = 'cancelled';
      serverNote = 'Missed update recovered on reconnect.';
      socketClient.emitStatus(SocketConnectionStatus.connected);
      await tester.pumpAndSettle();
      expect(find.text('Cancelled'), findsWidgets);

      // Unowned request lookup throws 404 without leaking other patient's data
      final unownedFuture = container
          .read(medicineRequestRepositoryProvider)
          .getRequestById('REQ-20261206-OTHER9');
      final unownedExpectation = expectLater(unownedFuture, throwsException);
      await tester.pumpAndSettle();
      await unownedExpectation;

      await tester.pumpWidget(const SizedBox.shrink());
      socketClient.dispose();
      container.dispose();
    },
  );

  group('Phase 2: Medicine Request <-> Delivery Assignment Integration', () {
    test(
      'parses nullable deliveryId and preserves compatibility when omitted',
      () {
        final withoutDelivery = MedicineRequest.fromJson(
          _sampleMedicineRequestJson(status: 'approved'),
        );
        expect(withoutDelivery.deliveryId, isNull);

        final withDelivery = MedicineRequest.fromJson(<String, dynamic>{
          ..._sampleMedicineRequestJson(status: 'approved'),
          'deliveryId': 'DEL-20261209-AA11BB',
        });
        expect(withDelivery.deliveryId, 'DEL-20261209-AA11BB');

        final cleared = withDelivery.copyWith(clearDeliveryId: true);
        expect(cleared.deliveryId, isNull);
      },
    );

    testWidgets(
      'RequestDetailsScreen shows waiting state cleanly, updates via Socket.IO on delivery assignment, and navigates to DeliveryDetailsScreen via Track Delivery',
      (tester) async {
        final socketClient = FakeTrackingSocketClient();

        String? serverDeliveryId;
        String serverReqStatus = 'approved';
        String serverDelStatus = 'assigned';
        var deliveryFetchCount = 0;

        Map<String, dynamic> reqPayload() => <String, dynamic>{
          ..._sampleMedicineRequestJson(
            requestId: 'REQ-20261209-DEL001',
            medicineName: 'Epinephrine Injection',
            status: serverReqStatus,
          ),
          'deliveryId': serverDeliveryId,
          'updatedAt': '2026-12-09T02:00:00Z',
        };

        final container = _buildPhase6Container(
          socketClient: socketClient,
          apiHandler: (options) async {
            if (options.path == '/api/patient/auth/me') {
              return MockResponse(statusCode: 200, body: _signedInMeResponse());
            }
            if (options.path == '/api/patient/deliveries/current') {
              if (serverDeliveryId == null) {
                return const MockResponse(
                  statusCode: 200,
                  body: <String, dynamic>{
                    'ok': true,
                    'hasActiveDelivery': false,
                    'delivery': null,
                  },
                );
              }
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'hasActiveDelivery': true,
                  'delivery': <String, dynamic>{
                    ...sampleDeliveryJson(status: serverDelStatus),
                    'deliveryId': serverDeliveryId,
                    'medicineRequestId': 'REQ-20261209-DEL001',
                  },
                },
              );
            }
            if (options.path == '/api/patient/medicine-requests') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'total': 1,
                  'page': 1,
                  'limit': 20,
                  'requests': <Map<String, dynamic>>[reqPayload()],
                },
              );
            }
            if (options.path ==
                '/api/patient/medicine-requests/REQ-20261209-DEL001') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{'ok': true, 'request': reqPayload()},
              );
            }
            if (options.path == '/api/patient/deliveries/DEL-20261209-TRK999') {
              deliveryFetchCount += 1;
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'delivery': <String, dynamic>{
                    ...sampleDeliveryJson(status: serverDelStatus),
                    'deliveryId': 'DEL-20261209-TRK999',
                    'medicineRequestId': 'REQ-20261209-DEL001',
                  },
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

        await tester.ensureVisible(find.text('View All'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('View All'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Epinephrine Injection'));
        await tester.pumpAndSettle();

        // Initially un-assigned -> shows waiting message and no Track Delivery CTA
        expect(find.text('Awaiting delivery assignment'), findsOneWidget);
        expect(find.text('Track Delivery'), findsNothing);

        // Operator assigns delivery -> Socket.IO emits updated request with deliveryId
        serverDeliveryId = 'DEL-20261209-TRK999';
        serverDelStatus = 'assigned';
        socketClient.emitEvent(
          TrackingSocketEvent(
            type: 'medicine_request_updated',
            medicineRequest: MedicineRequest.fromJson(reqPayload()),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('DEL-20261209-TRK999'), findsOneWidget);
        expect(find.text('Assigned'), findsOneWidget);
        expect(find.text('Track Delivery'), findsOneWidget);

        // Tap Track Delivery -> navigates to DeliveryDetailsScreen
        await tester.tap(find.text('Track Delivery'));
        await tester.pumpAndSettle();

        expect(deliveryFetchCount, greaterThanOrEqualTo(1));
        expect(find.text('Delivery Details'), findsOneWidget);
        expect(find.textContaining('DEL-20261209-TRK999'), findsWidgets);
        expect(find.textContaining('REQ-20261209-DEL001'), findsOneWidget);
        expect(find.text('Track on Live Map'), findsOneWidget);

        await tester.pumpWidget(const SizedBox.shrink());
        socketClient.dispose();
        container.dispose();
      },
    );

    test(
      'submitRequest refuses false ok=false or empty requestId responses without fake success',
      () async {
        final socketClient = FakeTrackingSocketClient();
        var mode = 'ok_false';
        final container = _buildPhase6Container(
          socketClient: socketClient,
          apiHandler: (opts) async {
            if (opts.path == '/api/patient/medicine-requests' &&
                opts.method.toUpperCase() == 'POST') {
              if (mode == 'ok_false') {
                return const MockResponse(
                  statusCode: 200,
                  body: <String, dynamic>{
                    'ok': false,
                    'code': 'PERSISTENCE_FAILED',
                    'error': 'Simulated backend persistence failure.',
                  },
                );
              }
              return MockResponse(
                statusCode: 201,
                body: <String, dynamic>{
                  'ok': true,
                  'request': <String, dynamic>{
                    ..._sampleMedicineRequestJson(requestId: ''),
                  },
                },
              );
            }
            return MockResponse(statusCode: 200, body: _signedInMeResponse());
          },
        );

        final notifier = container.read(medicineRequestsProvider.notifier);
        const input = CreateMedicineRequestInput(
          medicineName: 'Paracetamol',
          medicineForm: MedicineForm.tablet,
          quantity: 1,
          quantityUnit: QuantityUnit.strips,
          deliveryAddress: '12 Lake View Road',
          locality: 'Arera Colony',
          pinCode: '462016',
        );

        final res1 = await notifier.submitRequest(input);
        expect(res1, isNull);
        expect(
          container.read(medicineRequestsProvider).submitError,
          'Simulated backend persistence failure.',
        );
        expect(
          container.read(medicineRequestsProvider).lastSubmittedRequest,
          isNull,
        );

        mode = 'empty_id';
        final res2 = await notifier.submitRequest(input);
        expect(res2, isNull);
        expect(
          container.read(medicineRequestsProvider).submitError,
          'Server did not return a valid medicine request ID.',
        );
        expect(
          container.read(medicineRequestsProvider).lastSubmittedRequest,
          isNull,
        );

        socketClient.dispose();
        container.dispose();
      },
    );
  });
}
