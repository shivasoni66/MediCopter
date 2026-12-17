import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/services/token_storage.dart';
import 'package:medicopter_patient/state/auth_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';
import 'package:medicopter_patient/widgets/delivery_progress_stepper.dart';

import 'test_fakes.dart';

void main() {
  group('JWT Refresh Failure, Logout-All, History Tabs & Notifications API', () {
    testWidgets(
      'refresh failure on expired access token clears tokens and redirects to Login',
      (tester) async {
        final storage = FakeTokenStorage(
          initialTokens: StoredAuthTokens(
            accessToken: buildTestJwt(
              sub: 'PAT-EXP',
              ttl: const Duration(minutes: -5),
            ),
            refreshToken: buildTestJwt(
              sub: 'PAT-EXP',
              ttl: const Duration(days: 5),
              type: 'patient_refresh',
            ),
            accessTokenExpiresAt: DateTime.now().toUtc().subtract(
              const Duration(minutes: 5),
            ),
            refreshTokenExpiresAt: DateTime.now().toUtc().add(
              const Duration(days: 5),
            ),
          ),
        );

        final container = buildTestPatientContainer(
          tokenStorage: storage,
          apiHandler: (opts) async {
            if (opts.path == '/api/patient/auth/refresh') {
              return const MockResponse(
                statusCode: 401,
                body: <String, dynamic>{
                  'ok': false,
                  'code': 'REFRESH_TOKEN_REUSED',
                  'error': 'Refresh token reuse detected. Sign in again.',
                },
              );
            }
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true},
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

        expect(container.read(authProvider).status, AuthStatus.unauthenticated);
        expect(storage.storedTokens, isNull);
        expect(find.text('Sign in to your account'), findsOneWidget);
        expect(
          find.textContaining('Refresh token reuse detected'),
          findsOneWidget,
        );

        await tester.pumpWidget(const SizedBox.shrink());
        container.dispose();
      },
    );

    testWidgets(
      'Notifications single mark-read, mark-all-read error handling, HistoryDeliveries+Requests tabs, Stepper & Logout All',
      (tester) async {
        final storage = FakeTokenStorage(
          initialTokens: buildTestTokens(patientId: 'PAT-900'),
        );
        var markAllFails = true;
        var logoutAllCalls = 0;
        final notifReadState = <String, bool>{
          'NTF-1': false,
          'NTF-2': false,
        };

        final container = buildTestPatientContainer(
          tokenStorage: storage,
          apiHandler: (opts) async {
            if (opts.path == '/api/patient/auth/me') {
              return const MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'patient': <String, dynamic>{
                    'patientId': 'PAT-900',
                    'displayName': 'Siddharth Verma',
                    'email': 'siddharth@example.com',
                    'role': 'patient',
                    'languagePref': 'en',
                  },
                },
              );
            }
            if (opts.path == '/api/patient/auth/logout-all') {
              logoutAllCalls += 1;
              return const MockResponse(
                statusCode: 200,
                body: <String, dynamic>{'ok': true, 'revokedCount': 2},
              );
            }
            if (opts.path == '/api/patient/deliveries/current') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'hasActiveDelivery': true,
                  'delivery': sampleDeliveryJson(
                    deliveryId: 'DEL-900',
                    status: 'in_transit',
                  ),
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
                      deliveryId: 'DEL-PAST-900',
                      title: 'Completed Insulin Drop',
                      status: 'completed',
                      trackingState: 'OFFLINE',
                      trackingAvailable: false,
                    ),
                  ],
                },
              );
            }
            if (opts.path == '/api/patient/medicine-requests') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'total': 1,
                  'page': 1,
                  'limit': 20,
                  'requests': <Map<String, dynamic>>[
                    <String, dynamic>{
                      'requestId': 'REQ-PAST-900',
                      'medicineName': 'Dolo 650',
                      'strength': '650 mg',
                      'medicineForm': 'tablet',
                      'quantity': 1,
                      'quantityUnit': 'strips',
                      'deliveryAddress': '50 Park Street',
                      'locality': 'Arera',
                      'pinCode': '462016',
                      'status': 'rejected',
                      'deliveryId': null,
                      'timeline': <dynamic>[],
                      'createdAt': '2026-12-08T10:00:00Z',
                      'updatedAt': '2026-12-08T12:00:00Z',
                    },
                  ],
                },
              );
            }
            if (opts.path == '/api/patient/notifications') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'unreadCount': notifReadState.values.where((v) => !v).length,
                  'notifications': <Map<String, dynamic>>[
                    <String, dynamic>{
                      'notificationId': 'NTF-1',
                      'title': 'Delivery in transit',
                      'message': 'Medical drone en route.',
                      'severity': 'info',
                      'deliveryId': 'DEL-900',
                      'isRead': notifReadState['NTF-1'],
                      'timestamp': '2026-12-09T09:00:00Z',
                    },
                    <String, dynamic>{
                      'notificationId': 'NTF-2',
                      'title': 'Request declined',
                      'message': 'Prescription missing dosage.',
                      'severity': 'alert',
                      'requestId': 'REQ-PAST-900',
                      'isRead': notifReadState['NTF-2'],
                      'timestamp': '2026-12-08T12:00:00Z',
                    },
                  ],
                },
              );
            }
            if (opts.path == '/api/patient/notifications/read-all') {
              if (markAllFails) {
                return const MockResponse(
                  statusCode: 500,
                  body: <String, dynamic>{
                    'ok': false,
                    'code': 'INTERNAL_ERROR',
                    'error': 'Temporary DB outage',
                  },
                );
              }
              notifReadState.updateAll((_, _) => true);
              return const MockResponse(
                statusCode: 200,
                body: <String, dynamic>{'ok': true, 'unreadCount': 0},
              );
            }
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true},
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

        // Home displays Progress Stepper + unread notification pill
        expect(find.byType(DeliveryProgressStepper), findsOneWidget);
        expect(find.text('2 new'), findsOneWidget);

        // History screen (via My Requests -> History) shows BOTH completed delivery AND rejected medicine request
        await tester.tap(find.text('My Requests'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('my-requests-history-button')));
        await tester.pumpAndSettle();
        expect(find.text('Completed Insulin Drop'), findsOneWidget);
        expect(find.text('Dolo 650'), findsOneWidget);

        await tester.tap(find.text('Requests'));
        await tester.pumpAndSettle();
        expect(find.text('Completed Insulin Drop'), findsNothing);
        expect(find.text('Dolo 650'), findsOneWidget);

        // Notifications (via Home AppBar bell): server failure keeps unread state and displays error visibly
        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.tap(find.text('Home'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('home-notifications-button')));
        await tester.pumpAndSettle();
        expect(find.text('2 unread notifications'), findsOneWidget);

        await tester.tap(find.text('Mark all read'));
        await tester.pumpAndSettle();
        expect(find.text('Temporary DB outage'), findsOneWidget);
        expect(container.read(notificationsProvider).unreadCount, 2);

        // Retry mark-all-read cleanly after transient error recovers
        markAllFails = false;
        await tester.tap(find.text('Mark all read'));
        await tester.pumpAndSettle();
        expect(container.read(notificationsProvider).unreadCount, 0);
        expect(find.text('All caught up'), findsOneWidget);

        // Return from Notifications to shell, then Profile -> Sign Out From All Devices revokes all sessions
        await tester.pageBack();
        await tester.pumpAndSettle();
        await tester.tap(find.text('Profile'));
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(
          find.byKey(const Key('sign-out-all-button')),
          200,
        );
        await tester.tap(find.byKey(const Key('sign-out-all-button')));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, 'Revoke All Sessions'));
        await tester.pumpAndSettle();

        expect(logoutAllCalls, 1);
        expect(storage.storedTokens, isNull);
        expect(find.text('Sign in to your account'), findsOneWidget);

        await tester.pumpWidget(const SizedBox.shrink());
        container.dispose();
      },
    );
  });
}
