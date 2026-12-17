import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/core/errors/app_exception.dart';
import 'package:medicopter_patient/models/patient_notification.dart';
import 'package:medicopter_patient/services/token_storage.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/auth_notifier.dart';
import 'package:medicopter_patient/state/delivery_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';

import 'test_fakes.dart';

void main() {
  group('PatientApiService + AuthInterceptor + Single-Flight Refresh', () {
    test(
      'refreshes expired access token on 401 once via single-flight lock and retries request',
      () async {
        final expiredTok = buildTestJwt(
          sub: 'PAT-10',
          ttl: const Duration(minutes: -5),
        );
        final freshTok = buildTestJwt(
          sub: 'PAT-10',
          ttl: const Duration(minutes: 15),
        );
        final newRefreshTok = buildTestJwt(
          sub: 'PAT-10',
          ttl: const Duration(days: 30),
          type: 'patient_refresh',
        );

        var meCalls = 0;
        var refreshCalls = 0;

        final bundle = buildTestPatientBundle(
          initialTokens: StoredAuthTokens(
            accessToken: expiredTok,
            refreshToken: buildTestJwt(
              sub: 'PAT-10',
              ttl: const Duration(days: 30),
              type: 'patient_refresh',
            ),
            accessTokenExpiresAt: DateTime.now().toUtc().add(
              const Duration(minutes: 10),
            ), // Force request to go through 401 retry path
            refreshTokenExpiresAt: DateTime.now().toUtc().add(
              const Duration(days: 30),
            ),
          ),
          apiHandler: (opts) async {
            if (opts.path == '/api/patient/auth/refresh') {
              refreshCalls += 1;
              await Future<void>.delayed(const Duration(milliseconds: 15));
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'patient': <String, dynamic>{
                    'patientId': 'PAT-10',
                    'displayName': 'Riya Verma',
                    'email': 'riya@example.com',
                    'role': 'patient',
                    'languagePref': 'en',
                  },
                  'tokens': <String, dynamic>{
                    'tokenType': 'Bearer',
                    'accessToken': freshTok,
                    'accessTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(minutes: 15))
                        .toIso8601String(),
                    'refreshToken': newRefreshTok,
                    'refreshTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(days: 30))
                        .toIso8601String(),
                  },
                },
              );
            }
            if (opts.path == '/api/patient/auth/me') {
              meCalls += 1;
              if (opts.headers['Authorization'] == 'Bearer $expiredTok') {
                return const MockResponse(
                  statusCode: 401,
                  body: <String, dynamic>{
                    'ok': false,
                    'code': 'PATIENT_TOKEN_EXPIRED',
                    'error': 'Token expired',
                  },
                );
              }
              return const MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'patient': <String, dynamic>{
                    'patientId': 'PAT-10',
                    'displayName': 'Riya Verma',
                    'email': 'riya@example.com',
                    'role': 'patient',
                    'languagePref': 'en',
                  },
                },
              );
            }
            return const MockResponse(
              statusCode: 404,
              body: <String, dynamic>{},
            );
          },
        );

        // Fire two concurrent authenticated calls: refresh runs ONCE, both succeed
        final results = await Future.wait<dynamic>(<Future<dynamic>>[
          bundle.api.fetchMe(),
          bundle.api.fetchMe(),
        ]);

        expect(refreshCalls, 1);
        expect(meCalls, 4); // 2 x initial 401 + 2 x retried 200
        expect(results[0].displayName, 'Riya Verma');
        expect(results[1].displayName, 'Riya Verma');
        expect(
          (await bundle.tokenStorage.readTokens())?.refreshToken,
          newRefreshTok,
        );
      },
    );

    test(
      'surfaces 403 PATIENT_NOT_REGISTERED with requiresSignOut=true',
      () async {
        final bundle = buildTestPatientBundle(
          initialTokens: buildTestTokens(),
          apiHandler: (_) async => const MockResponse(
            statusCode: 403,
            body: <String, dynamic>{
              'ok': false,
              'code': 'PATIENT_NOT_REGISTERED',
              'error': 'Phone number not enrolled',
            },
          ),
        );

        await expectLater(
          () => bundle.api.fetchMe(),
          throwsA(
            isA<AppException>()
                .having((e) => e.code, 'code', 'PATIENT_NOT_REGISTERED')
                .having((e) => e.requiresSignOut, 'requiresSignOut', isTrue),
          ),
        );
      },
    );
  });

  group('AuthNotifier Email/Password & JWT Session Lifecycle', () {
    test('no stored tokens on startup transitions to unauthenticated', () async {
      final container = buildTestPatientContainer(
        signedIn: false,
        apiHandler: (_) async =>
            const MockResponse(statusCode: 404, body: <String, dynamic>{}),
      );
      addTearDown(container.dispose);

      await container.read(authProvider.notifier).bootstrapSession();
      final state = container.read(authProvider);

      expect(state.status, AuthStatus.unauthenticated);
      expect(state.isSignedIn, isFalse);
    });

    test(
      'invalid / revoked session on startup clears TokenStorage and sets unauthenticated',
      () async {
        final storage = FakeTokenStorage(initialTokens: buildTestTokens());
        final container = buildTestPatientContainer(
          tokenStorage: storage,
          apiHandler: (_) async => const MockResponse(
            statusCode: 403,
            body: <String, dynamic>{
              'ok': false,
              'code': 'PATIENT_NOT_REGISTERED',
            },
          ),
        );
        addTearDown(container.dispose);

        await container.read(authProvider.notifier).bootstrapSession();
        final state = container.read(authProvider);

        expect(state.status, AuthStatus.unauthenticated);
        expect(storage.storedTokens, isNull);
        expect(storage.clearCount, greaterThanOrEqualTo(1));
      },
    );

    test(
      'backend register + login persist JWT tokens & sign patient in',
      () async {
        final storage = FakeTokenStorage();
        final prefs = FakeSecurePrefsService();
        final accessJwt = buildTestJwt(sub: 'PAT-22');
        final refreshJwt = buildTestJwt(sub: 'PAT-22', type: 'patient_refresh');

        final container = buildTestPatientContainer(
          tokenStorage: storage,
          prefs: prefs,
          apiHandler: (opts) async {
            if (opts.path == '/api/patient/auth/register') {
              return MockResponse(
                statusCode: 201,
                body: <String, dynamic>{
                  'ok': true,
                  'patient': <String, dynamic>{
                    'patientId': 'PAT-22',
                    'displayName': 'Meera Nair',
                    'email': 'meera@example.com',
                    'role': 'patient',
                    'languagePref': 'en',
                  },
                  'tokens': <String, dynamic>{
                    'tokenType': 'Bearer',
                    'accessToken': accessJwt,
                    'accessTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(minutes: 15))
                        .toIso8601String(),
                    'refreshToken': refreshJwt,
                    'refreshTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(days: 30))
                        .toIso8601String(),
                  },
                },
              );
            }
            if (opts.path == '/api/patient/auth/login') {
              final body = opts.data as Map<String, dynamic>;
              if (body['password'] != 'StrongPass123') {
                return const MockResponse(
                  statusCode: 401,
                  body: <String, dynamic>{
                    'ok': false,
                    'code': 'INVALID_CREDENTIALS',
                    'error': 'Invalid email or password.',
                  },
                );
              }
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'patient': <String, dynamic>{
                    'patientId': 'PAT-22',
                    'displayName': 'Meera Nair',
                    'email': 'meera@example.com',
                    'role': 'patient',
                    'languagePref': 'en',
                  },
                  'tokens': <String, dynamic>{
                    'tokenType': 'Bearer',
                    'accessToken': accessJwt,
                    'accessTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(minutes: 15))
                        .toIso8601String(),
                    'refreshToken': refreshJwt,
                    'refreshTokenExpiresAt': DateTime.now()
                        .toUtc()
                        .add(const Duration(days: 30))
                        .toIso8601String(),
                  },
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
                'total': 0,
                'page': 1,
                'limit': 20,
                'deliveries': <dynamic>[],
                'requests': <dynamic>[],
              },
            );
          },
        );
        addTearDown(container.dispose);

        final regOk = await container
            .read(authProvider.notifier)
            .registerWithEmail(
              name: 'Meera Nair',
              email: 'meera@example.com',
              password: 'StrongPass123',
            );
        expect(regOk, isTrue);

        final authState = container.read(authProvider);
        expect(authState.status, AuthStatus.authenticated);
        expect(authState.profile?.displayName, 'Meera Nair');
        expect(authState.profile?.email, 'meera@example.com');
        expect(storage.storedTokens?.accessToken, accessJwt);
        expect(storage.storedTokens?.refreshToken, refreshJwt);
        expect(prefs.storedLang, 'en');

        await container.read(authProvider.notifier).signOut();
        expect(container.read(authProvider).status, AuthStatus.unauthenticated);
        expect(storage.storedTokens, isNull);

        final badLoginOk = await container
            .read(authProvider.notifier)
            .loginWithEmail(email: 'meera@example.com', password: 'wrong');
        expect(badLoginOk, isFalse);
        expect(container.read(authProvider).errorMessage, 'Invalid email or password.');

        final goodLoginOk = await container
            .read(authProvider.notifier)
            .loginWithEmail(
              email: 'meera@example.com',
              password: 'StrongPass123',
            );
        expect(goodLoginOk, isTrue);
        expect(container.read(authProvider).status, AuthStatus.authenticated);
        expect(storage.storedTokens?.accessToken, accessJwt);
      },
    );
  });

  group('DeliveryNotifier + Notifications Socket.IO', () {
    test(
      'loads current/history, applies socket tracking & notification:new, and logout resets cleanly',
      () async {
        final socketClient = FakeTrackingSocketClient();
        final container = buildTestPatientContainer(
          socketClient: socketClient,
          apiHandler: (opts) async {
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
                  'total': 1,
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
            if (opts.path == '/api/patient/notifications') {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'unreadCount': 1,
                  'notifications': <Map<String, dynamic>>[
                    <String, dynamic>{
                      'notificationId': 'NTF-001',
                      'title': 'Delivery in transit',
                      'message': 'Drone is on the way.',
                      'severity': 'info',
                      'deliveryId': 'DEL-2026-001',
                      'isRead': false,
                      'timestamp': '2026-12-05T10:30:00Z',
                    },
                  ],
                },
              );
            }
            return const MockResponse(
              statusCode: 404,
              body: <String, dynamic>{},
            );
          },
        );
        addTearDown(container.dispose);

        await container.read(deliveryProvider.notifier).startSession();
        await container.read(notificationsProvider.notifier).startSession();
        expect(socketClient.connectCalls, 1);

        var state = container.read(deliveryProvider);
        expect(state.currentDelivery?.deliveryId, 'DEL-2026-001');
        expect(state.history.length, 1);
        expect(container.read(notificationsProvider).items.length, 1);

        // Push live coordinate + status update and notification:new through Socket.IO
        socketClient.emitEvent(
          TrackingSocketEvent(
            type: 'tracking',
            delivery: sampleDelivery(
              lat: 28.6155,
              lng: 77.2105,
              status: 'arrived',
              trackingState: 'LIVE',
            ),
          ),
        );
        socketClient.emitEvent(
          TrackingSocketEvent(
            type: 'notification:new',
            notification: PatientNotificationItem(
              id: 'NTF-002',
              title: 'Delivery arriving',
              message: 'Drone reached destination.',
              timestamp: DateTime.now(),
              severity: PatientNotificationSeverity.success,
              deliveryId: 'DEL-2026-001',
            ),
          ),
        );
        await Future<void>.delayed(Duration.zero);

        state = container.read(deliveryProvider);
        expect(state.currentDelivery?.status, 'arrived');
        expect(state.currentDelivery?.tracking.lat, 28.6155);
        expect(container.read(notificationsProvider).items.length, 2);
        expect(container.read(notificationsProvider).unreadCount, 2);

        // Clean signout reset
        await container.read(deliveryProvider.notifier).resetSession();
        container.read(notificationsProvider.notifier).resetSession();
        expect(socketClient.disconnectCalls, 1);
        expect(container.read(deliveryProvider).currentDelivery, isNull);
        expect(container.read(notificationsProvider).items, isEmpty);
      },
    );
  });

  group('Registration Error Classification & Safe Diagnostics', () {
    test(
      'maps duplicate email, validation errors, timeouts, connection errors, 503/500 & never logs secrets',
      () {
        final loggedLines = <String>[];
        final prevDebugPrint = debugPrint;
        debugPrint = (String? message, {int? wrapWidth}) {
          if (message != null) loggedLines.add(message);
        };
        addTearDown(() {
          debugPrint = prevDebugPrint;
        });

        const secretPassword = 'SuperSecretPassword!99';
        const secretBearer = 'Bearer eyJ.secret.jwt.token';
        final reqOpts = RequestOptions(
          path: '/api/patient/auth/register',
          baseUrl: 'https://medicopter-backend.onrender.com',
          method: 'POST',
          data: <String, dynamic>{
            'name': 'Aarav',
            'email': 'aarav@example.com',
            'password': secretPassword,
          },
          headers: <String, dynamic>{'Authorization': secretBearer},
        );

        AppException mapWithBody(
          int statusCode,
          Map<String, dynamic>? body,
        ) {
          return AppException.fromDioException(
            DioException(
              requestOptions: reqOpts,
              type: DioExceptionType.badResponse,
              response: Response<dynamic>(
                requestOptions: reqOpts,
                statusCode: statusCode,
                data: body,
              ),
            ),
          );
        }

        final dup = mapWithBody(409, <String, dynamic>{
          'ok': false,
          'code': 'EMAIL_ALREADY_EXISTS',
        });
        expect(dup.code, 'EMAIL_ALREADY_EXISTS');
        expect(dup.message, contains('already registered'));

        final weak = mapWithBody(400, <String, dynamic>{
          'ok': false,
          'code': 'WEAK_PASSWORD',
        });
        expect(weak.code, 'WEAK_PASSWORD');
        expect(weak.message, contains('at least 8 characters'));

        final longPw = mapWithBody(400, <String, dynamic>{
          'ok': false,
          'code': 'PASSWORD_TOO_LONG',
        });
        expect(longPw.code, 'PASSWORD_TOO_LONG');

        final generic400 = mapWithBody(400, <String, dynamic>{});
        expect(generic400.message, contains('check your entered information'));

        final unconf = mapWithBody(503, <String, dynamic>{
          'ok': false,
          'code': 'PATIENT_AUTH_UNCONFIGURED',
          'error': 'Patient authentication is not configured on the server.',
        });
        expect(unconf.code, 'PATIENT_AUTH_UNCONFIGURED');
        expect(unconf.message, contains('temporarily unavailable'));
        expect(unconf.message, isNot(contains('PATIENT_JWT_SECRET')));

        final err500 = mapWithBody(500, <String, dynamic>{});
        expect(err500.message, contains('unexpected server error'));

        final netErr = AppException.fromDioException(
          DioException(
            requestOptions: reqOpts,
            type: DioExceptionType.connectionError,
          ),
        );
        expect(netErr.code, 'NETWORK_UNAVAILABLE');
        expect(netErr.message, contains('Unable to connect'));

        final timeoutErr = AppException.fromDioException(
          DioException(
            requestOptions: reqOpts,
            type: DioExceptionType.connectionTimeout,
          ),
        );
        expect(timeoutErr.code, 'NETWORK_TIMEOUT');
        expect(timeoutErr.message, contains('timed out'));

        final allLogs = loggedLines.join('\n');
        expect(allLogs, contains('/api/patient/auth/register'));
        expect(allLogs, contains('PATIENT_AUTH_UNCONFIGURED'));
        expect(allLogs, isNot(contains(secretPassword)));
        expect(allLogs, isNot(contains(secretBearer)));
      },
    );
  });
}
