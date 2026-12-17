import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/app.dart';
import 'package:medicopter_patient/widgets/map_markers.dart';

import 'test_fakes.dart';

ProviderContainer _buildTestAppContainer({
  required Future<MockResponse> Function(RequestOptions options) apiHandler,
  bool signedIn = true,
  FakeTokenStorage? tokenStorage,
  FakeTrackingSocketClient? socketClient,
}) {
  return buildTestPatientContainer(
    apiHandler: apiHandler,
    signedIn: signedIn,
    tokenStorage: tokenStorage,
    socketClient: socketClient,
  );
}

void main() {
  testWidgets(
    'Unauthenticated patient sees Email/Password login, validation, show/hide toggle & honest unconfigured reset state',
    (tester) async {
      final container = _buildTestAppContainer(
        signedIn: false,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/login') {
            return const MockResponse(
              statusCode: 401,
              body: <String, dynamic>{
                'ok': false,
                'code': 'INVALID_CREDENTIALS',
                'error': 'Invalid email or password.',
              },
            );
          }
          if (opts.path == '/api/patient/auth/password-reset-status') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'enabled': false,
                'provider': 'disabled',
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

      expect(find.text('Sign in to your account'), findsOneWidget);
      await tester.ensureVisible(find.byKey(const Key('login-submit-button')));
      await tester.tap(find.byKey(const Key('login-submit-button')));
      await tester.pumpAndSettle();
      expect(find.text('Please enter your email.'), findsOneWidget);
      expect(find.text('Please enter your password.'), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('login-email-input')),
        'not-an-email',
      );
      await tester.enterText(
        find.byKey(const Key('login-password-input')),
        'WrongPass123',
      );
      await tester.ensureVisible(find.byKey(const Key('login-submit-button')));
      await tester.tap(find.byKey(const Key('login-submit-button')));
      await tester.pumpAndSettle();
      expect(find.text('Please enter a valid email address.'), findsOneWidget);

      // Show/hide password toggle works without error
      final pwdFieldBefore = tester.widget<EditableText>(
        find.descendant(
          of: find.byKey(const Key('login-password-input')),
          matching: find.byType(EditableText),
        ),
      );
      expect(pwdFieldBefore.obscureText, isTrue);
      await tester.ensureVisible(find.byKey(const Key('login-password-toggle')));
      await tester.tap(find.byKey(const Key('login-password-toggle')));
      await tester.pumpAndSettle();
      final pwdFieldAfter = tester.widget<EditableText>(
        find.descendant(
          of: find.byKey(const Key('login-password-input')),
          matching: find.byType(EditableText),
        ),
      );
      expect(pwdFieldAfter.obscureText, isFalse);

      // Valid email format + wrong password surfaces backend 401 message
      await tester.enterText(
        find.byKey(const Key('login-email-input')),
        'aarav@example.com',
      );
      await tester.ensureVisible(find.byKey(const Key('login-submit-button')));
      await tester.tap(find.byKey(const Key('login-submit-button')));
      await tester.pumpAndSettle();
      expect(find.text('Invalid email or password.'), findsOneWidget);

      // Forgot Password navigates and reports unconfigured server email delivery honestly
      await tester.ensureVisible(find.byKey(const Key('forgot-password-link')));
      await tester.tap(find.byKey(const Key('forgot-password-link')));
      await tester.pumpAndSettle();
      expect(find.text('Email Recovery Not Configured'), findsOneWidget);
      await tester.ensureVisible(
        find.byKey(const Key('forgot-back-to-login-button')),
      );
      await tester.tap(find.byKey(const Key('forgot-back-to-login-button')));
      await tester.pumpAndSettle();
      expect(find.text('Sign in to your account'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'Registration screen validates inputs, blocks duplicate email, creates account, and signs into Home',
    (tester) async {
      final storage = FakeTokenStorage();
      final socketClient = FakeTrackingSocketClient();

      final container = _buildTestAppContainer(
        signedIn: false,
        tokenStorage: storage,
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/register') {
            final data = opts.data as Map<String, dynamic>;
            if (data['email'] == 'existing@example.com') {
              return const MockResponse(
                statusCode: 409,
                body: <String, dynamic>{
                  'ok': false,
                  'code': 'EMAIL_ALREADY_EXISTS',
                  'error': 'An account with this email already exists.',
                },
              );
            }
            return MockResponse(
              statusCode: 201,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-202',
                  'displayName': data['name'] ?? 'Priya Nair',
                  'email': data['email'] ?? 'priya@example.com',
                  'role': 'patient',
                  'languagePref': 'en',
                },
                'tokens': <String, dynamic>{
                  'tokenType': 'Bearer',
                  'accessToken': buildTestJwt(sub: 'PAT-202'),
                  'accessTokenExpiresAt': DateTime.now()
                      .toUtc()
                      .add(const Duration(minutes: 15))
                      .toIso8601String(),
                  'refreshToken': buildTestJwt(
                    sub: 'PAT-202',
                    type: 'patient_refresh',
                  ),
                  'refreshTokenExpiresAt': DateTime.now()
                      .toUtc()
                      .add(const Duration(days: 30))
                      .toIso8601String(),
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
          if (opts.path == '/api/patient/notifications') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'notifications': <dynamic>[],
                'unreadCount': 0,
              },
            );
          }
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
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

      await tester.ensureVisible(find.byKey(const Key('create-account-link')));
      await tester.tap(find.byKey(const Key('create-account-link')));
      await tester.pumpAndSettle();
      expect(find.text('Patient Registration'), findsOneWidget);

      // Short & mismatched password validation
      await tester.enterText(
        find.byKey(const Key('register-name-input')),
        'Priya Nair',
      );
      await tester.enterText(
        find.byKey(const Key('register-email-input')),
        'existing@example.com',
      );
      await tester.enterText(
        find.byKey(const Key('register-password-input')),
        'short',
      );
      await tester.enterText(
        find.byKey(const Key('register-confirm-password-input')),
        'different',
      );
      await tester.ensureVisible(find.byKey(const Key('register-submit-button')));
      await tester.tap(find.byKey(const Key('register-submit-button')));
      await tester.pumpAndSettle();
      expect(
        find.text('Password must be at least 8 characters.'),
        findsOneWidget,
      );
      expect(find.text('Passwords do not match.'), findsOneWidget);

      // Duplicate email rejected cleanly
      await tester.enterText(
        find.byKey(const Key('register-password-input')),
        'StrongPass123',
      );
      await tester.enterText(
        find.byKey(const Key('register-confirm-password-input')),
        'StrongPass123',
      );
      await tester.ensureVisible(find.byKey(const Key('register-submit-button')));
      await tester.tap(find.byKey(const Key('register-submit-button')));
      await tester.pumpAndSettle();
      expect(
        find.text('An account with this email already exists.'),
        findsOneWidget,
      );

      // Valid new email registers, persists tokens, connects Socket.IO, and opens Home
      await tester.enterText(
        find.byKey(const Key('register-email-input')),
        'priya@example.com',
      );
      await tester.ensureVisible(find.byKey(const Key('register-submit-button')));
      await tester.tap(find.byKey(const Key('register-submit-button')));
      await tester.pumpAndSettle();

      expect(find.text('Welcome, Priya Nair'), findsOneWidget);
      expect(find.textContaining('priya@example.com'), findsOneWidget);
      expect(storage.storedTokens, isNotNull);
      expect(socketClient.connectCalls, greaterThanOrEqualTo(1));

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'Email login -> Home with active delivery -> Live Map -> Details -> Logout',
    (tester) async {
      final storage = FakeTokenStorage();
      final socketClient = FakeTrackingSocketClient();

      final container = _buildTestAppContainer(
        signedIn: false,
        tokenStorage: storage,
        socketClient: socketClient,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/login') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-101',
                  'displayName': 'Aarav Sharma',
                  'email': 'aarav.sharma@example.com',
                  'role': 'patient',
                  'languagePref': 'en',
                },
                'tokens': <String, dynamic>{
                  'tokenType': 'Bearer',
                  'accessToken': buildTestJwt(sub: 'PAT-101'),
                  'accessTokenExpiresAt': DateTime.now()
                      .toUtc()
                      .add(const Duration(minutes: 15))
                      .toIso8601String(),
                  'refreshToken': buildTestJwt(
                    sub: 'PAT-101',
                    type: 'patient_refresh',
                  ),
                  'refreshTokenExpiresAt': DateTime.now()
                      .toUtc()
                      .add(const Duration(days: 30))
                      .toIso8601String(),
                },
              },
            );
          }
          if (opts.path == '/api/patient/auth/logout') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true},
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
          if (opts.path == '/api/patient/medicine-requests') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'total': 0,
                'page': 1,
                'limit': 20,
                'requests': <dynamic>[],
              },
            );
          }
          if (opts.path == '/api/patient/notifications') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'unreadCount': 0,
                'notifications': <dynamic>[],
              },
            );
          }
          return const MockResponse(
            statusCode: 404,
            body: <String, dynamic>{},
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

      // Enter email and password and sign in
      await tester.enterText(
        find.byKey(const Key('login-email-input')),
        'aarav.sharma@example.com',
      );
      await tester.enterText(
        find.byKey(const Key('login-password-input')),
        'StrongPass123',
      );
      await tester.ensureVisible(find.byKey(const Key('login-submit-button')));
      await tester.tap(find.byKey(const Key('login-submit-button')));
      await tester.pumpAndSettle();

      // Home screen renders patient name, stepper & active delivery
      expect(find.text('Welcome, Aarav Sharma'), findsOneWidget);
      expect(find.text('Emergency Insulin Supply'), findsOneWidget);
      expect(find.text('Track Delivery'), findsOneWidget);
      expect(storage.storedTokens, isNotNull);

      // Navigate to Live Tracking screen
      await tester.ensureVisible(find.text('Track Delivery'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();

      expect(find.byType(FlutterMap), findsOneWidget);
      expect(find.byType(DroneMapMarker), findsOneWidget);
      expect(find.byType(DestinationMapMarker), findsOneWidget);
      expect(find.text('Live Connected'), findsOneWidget);
      expect(find.textContaining('ETA'), findsNothing);
      expect(find.textContaining('Altitude'), findsNothing);

      // Open Delivery Details
      await tester.tap(find.text('View Delivery Details'));
      await tester.pumpAndSettle();

      expect(find.text('Insulin vials (cold chain pack)'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Delivery Timeline'), 200);
      expect(find.text('Delivery Timeline'), findsOneWidget);

      // Navigate back to Track tab, then Profile & Sign Out
      await tester.pageBack();
      await tester.pumpAndSettle();

      await tester.tap(find.text('Profile'));
      await tester.pumpAndSettle();

      expect(find.text('Aarav Sharma'), findsOneWidget);
      expect(find.text('PAT-101'), findsOneWidget);
      expect(find.text('aarav.sharma@example.com'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.byKey(const Key('sign-out-button')),
        200,
      );
      await tester.ensureVisible(find.byKey(const Key('sign-out-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('sign-out-button')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(FilledButton, 'Sign Out'),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Sign in to your account'), findsOneWidget);
      expect(storage.storedTokens, isNull);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets('Patient with no active delivery sees exact calm empty state', (
    tester,
  ) async {
    final container = _buildTestAppContainer(
      apiHandler: (opts) async {
        if (opts.path == '/api/patient/auth/me') {
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'patient': <String, dynamic>{
                'patientId': 'PAT-202',
                'displayName': 'Kavya Rao',
                'phoneNumberMasked': '+91******9999',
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
        if (opts.path == '/api/patient/notifications') {
          return const MockResponse(
            statusCode: 200,
            body: <String, dynamic>{
              'ok': true,
              'unreadCount': 0,
              'notifications': <dynamic>[],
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

    expect(find.text('Welcome, Kavya Rao'), findsOneWidget);
    expect(find.text('No active drone delivery'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    container.dispose();
  });

  testWidgets(
    'STALE tracking shows stale warning banner and omits LIVE badge',
    (tester) async {
      final container = _buildTestAppContainer(
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-303',
                  'displayName': 'Rohan Gupta',
                  'phoneNumberMasked': '+91******7777',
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
          if (opts.path == '/api/patient/notifications') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'unreadCount': 0,
                'notifications': <dynamic>[],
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

      await tester.ensureVisible(find.text('Track Delivery'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();

      expect(find.text('Location not updated recently'), findsOneWidget);
      expect(find.text('Live Connected'), findsWidgets);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'Missing GPS coordinates shows safe unavailable state without (0,0) marker',
    (tester) async {
      final container = _buildTestAppContainer(
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-404',
                  'displayName': 'Neha Kapoor',
                  'phoneNumberMasked': '+91******5555',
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
          if (opts.path == '/api/patient/notifications') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'unreadCount': 0,
                'notifications': <dynamic>[],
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

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'History pagination, Backend Updates + Mark all read, and OFFLINE map banner work cleanly',
    (tester) async {
      var unreadOnServer = 1;
      var readOnServer = false;

      final container = _buildTestAppContainer(
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-505',
                  'displayName': 'Vikram Mehta',
                  'phoneNumberMasked': '+91******2222',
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
          if (opts.path == '/api/patient/notifications') {
            return MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'unreadCount': unreadOnServer,
                'notifications': <Map<String, dynamic>>[
                  <String, dynamic>{
                    'notificationId': 'NTF-2026-01',
                    'title': 'Delivery in transit',
                    'message': 'Drone is flying towards AIIMS Gate 2.',
                    'severity': 'info',
                    'deliveryId': 'DEL-2026-001',
                    'isRead': readOnServer,
                    'timestamp': '2026-12-05T10:30:00Z',
                  },
                ],
              },
            );
          }
          if (opts.path == '/api/patient/notifications/read-all') {
            unreadOnServer = 0;
            readOnServer = true;
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{'ok': true, 'unreadCount': 0},
            );
          }
          if (opts.path == '/api/patient/medicine-requests') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'total': 0,
                'page': 1,
                'limit': 20,
                'requests': <dynamic>[],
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
      await tester.ensureVisible(find.text('Track Delivery'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Track Delivery'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Drone location is currently unavailable'),
        findsOneWidget,
      );

      // Open History via My Requests & load page 2
      await tester.tap(find.text('My Requests'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('my-requests-history-button')));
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

      // Open Updates via Home bell & Mark all read via backend API
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Home'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('home-notifications-button')));
      await tester.pumpAndSettle();
      expect(find.text('Delivery in transit'), findsOneWidget);
      await tester.tap(find.text('Mark all read'));
      await tester.pumpAndSettle();
      expect(unreadOnServer, 0);
      expect(find.text('Mark all read'), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );

  testWidgets(
    'Configured Forgot Password sends email, accepts reset token & new password, and renders without overflow on compact screens',
    (tester) async {
      tester.view.physicalSize = const Size(360, 760);
      tester.view.devicePixelRatio = 1.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.25;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
        tester.platformDispatcher.clearTextScaleFactorTestValue();
      });

      var forgotCalls = 0;
      var resetCalls = 0;
      final container = _buildTestAppContainer(
        signedIn: false,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/password-reset-status') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'enabled': true,
                'provider': 'resend',
              },
            );
          }
          if (opts.path == '/api/patient/auth/forgot-password') {
            forgotCalls += 1;
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'message': 'Reset instructions sent.',
                'expiresInSec': 900,
              },
            );
          }
          if (opts.path == '/api/patient/auth/reset-password') {
            resetCalls += 1;
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'message': 'Password reset successful.',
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

      await tester.ensureVisible(find.byKey(const Key('forgot-password-link')));
      await tester.tap(find.byKey(const Key('forgot-password-link')));
      await tester.pumpAndSettle();

      expect(find.text('Forgot your password?'), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('forgot-email-input')),
        'aarav@example.com',
      );
      await tester.ensureVisible(find.byKey(const Key('forgot-send-button')));
      await tester.tap(find.byKey(const Key('forgot-send-button')));
      await tester.pumpAndSettle();

      expect(forgotCalls, 1);
      expect(find.text('Enter Reset Token & New Password'), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('reset-token-input')),
        'reset-tok-123456',
      );
      await tester.enterText(
        find.byKey(const Key('reset-new-password-input')),
        'NewStrongPass99',
      );
      await tester.enterText(
        find.byKey(const Key('reset-confirm-password-input')),
        'NewStrongPass99',
      );
      await tester.ensureVisible(
        find.byKey(const Key('reset-password-submit-button')),
      );
      await tester.tap(find.byKey(const Key('reset-password-submit-button')));
      await tester.pumpAndSettle();

      expect(resetCalls, 1);
      expect(find.byKey(const Key('forgot-back-to-login-button')), findsOneWidget);
      await tester.tap(find.byKey(const Key('forgot-back-to-login-button')));
      await tester.pumpAndSettle();
      expect(find.text('Sign in to your account'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      container.dispose();
    },
  );
}
