import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/core/errors/app_exception.dart';
import 'package:medicopter_patient/core/utils/formatters.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/models/medicine_request.dart';
import 'package:medicopter_patient/screens/details/delivery_details_screen.dart';
import 'package:medicopter_patient/screens/requests/request_details_screen.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/services/patient_session_manager.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/auth_notifier.dart';
import 'package:medicopter_patient/state/delivery_notifier.dart';
import 'package:medicopter_patient/state/medicine_requests_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';

import 'test_fakes.dart';

class _ErrorInjectingAdapter implements HttpClientAdapter {
  _ErrorInjectingAdapter(this.onFetch);

  final Future<ResponseBody> Function(RequestOptions options, int attempt)
  onFetch;
  final List<RequestOptions> requests = <RequestOptions>[];
  int _attempt = 0;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) {
    requests.add(options);
    _attempt += 1;
    return onFetch(options, _attempt);
  }

  @override
  void close({bool force = false}) {}
}

PatientApiService _buildApiWithAdapter(
  FakeTokenStorage storage,
  HttpClientAdapter adapter,
) {
  final sessionManager = PatientSessionManager(tokenStorage: storage);
  return PatientApiService(
    config: const AppConfig(
      apiBaseUrl: 'https://medicopter-backend.onrender.com',
    ),
    sessionManager: sessionManager,
    httpClientAdapter: adapter,
    transientRetryDelay: Duration.zero,
  );
}

Map<String, dynamic> _sampleReqJson({
  required String requestId,
  required String status,
  String? deliveryId,
  String updatedAt = '2026-12-09T01:10:00Z',
  int timelineCount = 2,
}) {
  return <String, dynamic>{
    'requestId': requestId,
    'medicineName': 'Amoxicillin',
    'strength': '500 mg',
    'medicineForm': 'capsule',
    'quantity': 2,
    'quantityUnit': 'strips',
    'deliveryAddress': '22 Sample Clinic Lane',
    'locality': 'Arera Colony',
    'pinCode': '462016',
    'status': status,
    'deliveryId': deliveryId,
    'timeline': <Map<String, dynamic>>[
      for (int i = 0; i < timelineCount; i++)
        <String, dynamic>{
          'status': i == timelineCount - 1 ? status : 'pending_review',
          'message': 'Step $i update',
          'timestamp': '2026-12-09T01:0$i:00Z',
        },
    ],
    'createdAt': '2026-12-09T01:00:00Z',
    'updatedAt': updatedAt,
  };
}

void main() {
  group('Authentication & Session Release Readiness', () {
    test('invalid credentials keep user unauthenticated with clear error message', () async {
      final container = buildTestPatientContainer(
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
          return const MockResponse(statusCode: 404, body: <String, dynamic>{});
        },
      );
      addTearDown(container.dispose);

      final ok = await container
          .read(authProvider.notifier)
          .loginWithEmail(
            email: 'patient@example.com',
            password: 'WrongPassword123',
          );

      final st = container.read(authProvider);
      expect(ok, isFalse);
      expect(st.status, AuthStatus.unauthenticated);
      expect(st.isSignedIn, isFalse);
      expect(st.errorMessage, contains('Invalid email or password'));
    });

    test('single-flight bootstrap & backend 503 preserves stored session as backendOffline without profile fabrication', () async {
      var authMeCalls = 0;
      final adapter = _ErrorInjectingAdapter((opts, _) async {
        authMeCalls += 1;
        await Future<void>.delayed(const Duration(milliseconds: 20));
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{
            'ok': false,
            'code': 'DB_UNAVAILABLE',
            'error': 'Unavailable',
          }),
          503,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });
      final storage = FakeTokenStorage(initialTokens: buildTestTokens());
      final container = buildTestPatientContainer(
        tokenStorage: storage,
        apiHandler: (_) async =>
            const MockResponse(statusCode: 500, body: <String, dynamic>{}),
        adapterOverride: adapter,
      );
      addTearDown(container.dispose);

      await Future.wait<void>(<Future<void>>[
        container.read(authProvider.notifier).bootstrapSession(),
        container.read(authProvider.notifier).authorizeExistingSession(),
      ]);

      // Only 1 auth/me call fired (+ 1 safe idempotent GET retry inside PatientApiService)
      expect(authMeCalls, 2);
      final st = container.read(authProvider);
      expect(st.status, AuthStatus.backendOffline);
      expect(st.profile, isNull);
      expect(storage.storedTokens, isNotNull);
    });

    test('transient network error on /me does NOT force sign-out; revoked session DOES sign out', () async {
      final storage = FakeTokenStorage(initialTokens: buildTestTokens());
      final offlineApi = _buildApiWithAdapter(
        storage,
        _ErrorInjectingAdapter((opts, _) async {
          throw DioException(
            requestOptions: opts,
            type: DioExceptionType.connectionError,
          );
        }),
      );

      await expectLater(
        () => offlineApi.fetchMe(),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', 'NETWORK_UNAVAILABLE')
              .having((e) => e.requiresSignOut, 'requiresSignOut', isFalse),
        ),
      );

      final revokedApi = _buildApiWithAdapter(
        storage,
        MockHttpAdapter(
          (_) async => const MockResponse(
            statusCode: 401,
            body: <String, dynamic>{
              'ok': false,
              'code': 'SESSION_REVOKED',
              'error': 'Session revoked',
            },
          ),
        ),
      );
      await expectLater(
        () => revokedApi.fetchMe(),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', 'SESSION_REVOKED')
              .having((e) => e.requiresSignOut, 'requiresSignOut', isTrue),
        ),
      );
    });

    test('logout clears tokens, profile, delivery, requests, notifications, prefs & app restart stays unauthenticated', () async {
      final storage = FakeTokenStorage(
        initialTokens: buildTestTokens(patientId: 'PAT-P5-LOGOUT'),
      );
      final prefs = FakeSecurePrefsService()..storedLang = 'en';
      var logoutCalls = 0;

      final container = buildTestPatientContainer(
        tokenStorage: storage,
        prefs: prefs,
        apiHandler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-P5-LOGOUT',
                  'displayName': 'Test Patient',
                  'phoneNumberMasked': '+91******0001',
                  'languagePref': 'en',
                },
              },
            );
          }
          if (opts.path == '/api/patient/auth/logout') {
            logoutCalls += 1;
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

      await container.read(authProvider.notifier).bootstrapSession();
      expect(container.read(authProvider).status, AuthStatus.authenticated);
      await container.read(deliveryProvider.notifier).startSession();
      expect(container.read(deliveryProvider).currentDelivery, isNotNull);

      await Future.wait<void>(<Future<void>>[
        container.read(authProvider.notifier).signOut(),
        container.read(authProvider.notifier).signOut(),
      ]);

      expect(logoutCalls, 1);
      expect(storage.storedTokens, isNull);
      expect(prefs.cleared, isTrue);
      expect(container.read(authProvider).status, AuthStatus.unauthenticated);
      expect(container.read(authProvider).profile, isNull);
      expect(container.read(deliveryProvider).currentDelivery, isNull);
      expect(container.read(medicineRequestsProvider).requests, isEmpty);
      expect(container.read(notificationsProvider).items, isEmpty);

      // Simulated restart stays signed out
      await container.read(authProvider.notifier).bootstrapSession();
      expect(container.read(authProvider).status, AuthStatus.unauthenticated);
    });
  });

  group('Medicine Request Workflow & Out-of-Order Protection', () {
    test('duplicate submit prevented during in-flight POST & failure does not add fake request', () async {
      var postCount = 0;
      var shouldFail = false;
      final adapter = _ErrorInjectingAdapter((opts, _) async {
        if (opts.method == 'POST') {
          postCount += 1;
          await Future<void>.delayed(const Duration(milliseconds: 25));
          if (shouldFail) {
            throw DioException(
              requestOptions: opts,
              type: DioExceptionType.receiveTimeout,
            );
          }
          return ResponseBody.fromString(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'request': _sampleReqJson(
                requestId: 'REQ-P5-1',
                status: 'pending_review',
                timelineCount: 1,
              ),
            }),
            201,
            headers: const <String, List<String>>{
              Headers.contentTypeHeader: <String>['application/json'],
            },
          );
        }
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'total': 0,
            'page': 1,
            'limit': 20,
            'requests': <dynamic>[],
            'notifications': <dynamic>[],
            'unreadCount': 0,
          }),
          200,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });

      final container = buildTestPatientContainer(
        apiHandler: (_) async =>
            const MockResponse(statusCode: 200, body: <String, dynamic>{}),
        adapterOverride: adapter,
      );
      addTearDown(container.dispose);

      const input = CreateMedicineRequestInput(
        medicineName: 'Amoxicillin',
        medicineForm: MedicineForm.capsule,
        quantity: 2,
        quantityUnit: QuantityUnit.strips,
        deliveryAddress: '22 Sample Clinic Lane',
        locality: 'Arera Colony',
        pinCode: '462016',
      );

      final results = await Future.wait<MedicineRequest?>(<
        Future<MedicineRequest?>
      >[
        container.read(medicineRequestsProvider.notifier).submitRequest(input),
        container.read(medicineRequestsProvider.notifier).submitRequest(input),
      ]);
      expect(postCount, 1);
      expect(results.whereType<MedicineRequest>().length, 1);
      expect(container.read(medicineRequestsProvider).requests.length, 1);

      shouldFail = true;
      final failed = await container
          .read(medicineRequestsProvider.notifier)
          .submitRequest(input);
      expect(failed, isNull);
      expect(postCount, 2, reason: 'POST must NOT auto-retry after timeout');
      expect(
        container.read(medicineRequestsProvider).submitError,
        isNotNull,
      );
      expect(container.read(medicineRequestsProvider).requests.length, 1);
    });

    test('realtime approved+deliveryId request is NOT overwritten by stale in-flight GET refresh', () async {
      final socket = FakeTrackingSocketClient();
      final adapter = _ErrorInjectingAdapter((opts, _) async {
        await Future<void>.delayed(const Duration(milliseconds: 35));
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'total': 1,
            'page': 1,
            'limit': 20,
            'requests': <Map<String, dynamic>>[
              _sampleReqJson(
                requestId: 'REQ-P5-RACE',
                status: 'pending_review',
                deliveryId: null,
                timelineCount: 1,
                updatedAt: '2026-12-09T01:00:00Z',
              ),
            ],
          }),
          200,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });

      final container = buildTestPatientContainer(
        socketClient: socket,
        apiHandler: (_) async =>
            const MockResponse(statusCode: 200, body: <String, dynamic>{}),
        adapterOverride: adapter,
      );
      addTearDown(container.dispose);

      final refreshFuture = container
          .read(medicineRequestsProvider.notifier)
          .refreshRequests();
      await Future<void>.delayed(const Duration(milliseconds: 5));

      socket.emitEvent(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(
            _sampleReqJson(
              requestId: 'REQ-P5-RACE',
              status: 'approved',
              deliveryId: 'DEL-P5-NEW',
              timelineCount: 3,
              updatedAt: '2026-12-09T01:05:00Z',
            ),
          ),
        ),
      );
      await refreshFuture;

      final reqs = container.read(medicineRequestsProvider).requests;
      expect(reqs.length, 1);
      expect(reqs.first.status, 'approved');
      expect(reqs.first.deliveryId, 'DEL-P5-NEW');
      expect(reqs.first.timeline.length, 3);
    });
  });

  group('Delivery Tracking Reliability & Status Edge Cases', () {
    test('unknown future status, missing fields & out-of-order stale GET after completion handled safely', () async {
      final unknownDel = Delivery.fromJson(<String, dynamic>{
        'deliveryId': 'DEL-FUT-1',
        'status': 'custom_hold',
      });
      expect(unknownDel.isActive, isFalse);
      expect(deliveryStatusLabel(unknownDel.status), 'Custom Hold');
      expect(unknownDel.destination.name, 'Assigned Destination');
      expect(unknownDel.tracking.state, TrackingState.offline);
      expect(unknownDel.timeline, isEmpty);

      final socket = FakeTrackingSocketClient();
      final adapter = _ErrorInjectingAdapter((opts, _) async {
        if (opts.path == '/api/patient/deliveries/current') {
          await Future<void>.delayed(const Duration(milliseconds: 35));
          return ResponseBody.fromString(
            jsonEncode(<String, dynamic>{
              'ok': true,
              'hasActiveDelivery': true,
              'delivery': sampleDeliveryJson(
                deliveryId: 'DEL-RACE-1',
                status: 'assigned',
              ),
            }),
            200,
            headers: const <String, List<String>>{
              Headers.contentTypeHeader: <String>['application/json'],
            },
          );
        }
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'total': 1,
            'page': 1,
            'limit': 20,
            'deliveries': <Map<String, dynamic>>[
              sampleDeliveryJson(
                deliveryId: 'DEL-RACE-1',
                status: 'completed',
                trackingState: 'OFFLINE',
                trackingAvailable: false,
              ),
            ],
          }),
          200,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });

      final container = buildTestPatientContainer(
        socketClient: socket,
        apiHandler: (_) async =>
            const MockResponse(statusCode: 200, body: <String, dynamic>{}),
        adapterOverride: adapter,
      );
      addTearDown(container.dispose);

      final startFuture = container
          .read(deliveryProvider.notifier)
          .startSession();
      await Future<void>.delayed(const Duration(milliseconds: 5));

      socket.emitEvent(
        TrackingSocketEvent(
          type: 'status',
          delivery: sampleDelivery(
            deliveryId: 'DEL-RACE-1',
            status: 'completed',
            trackingState: 'OFFLINE',
            trackingAvailable: false,
          ),
        ),
      );
      await startFuture;

      // Completed delivery must NOT be resurrected into active currentDelivery by slow GET
      expect(container.read(deliveryProvider).currentDelivery, isNull);
      expect(container.read(deliveryProvider).history.length, 1);
    });

    testWidgets(
      'RequestDetailsScreen & DeliveryDetailsScreen render fulfilled/cancelled/1.3x text scale without overflow',
      (tester) async {
        tester.view.physicalSize = const Size(360, 700);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final fulfilledReq = MedicineRequest.fromJson(
          _sampleReqJson(
            requestId: 'REQ-UI-1',
            status: 'fulfilled',
            deliveryId: 'DEL-UI-1',
            timelineCount: 3,
          ),
        );
        final completedDel = sampleDeliveryJson(
          deliveryId: 'DEL-UI-1',
          status: 'completed',
          trackingState: 'OFFLINE',
          trackingAvailable: false,
        );

        final container = buildTestPatientContainer(
          apiHandler: (opts) async {
            if (opts.path.contains('/api/patient/medicine-requests/REQ-UI-1')) {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{
                  'ok': true,
                  'request': _sampleReqJson(
                    requestId: 'REQ-UI-1',
                    status: 'fulfilled',
                    deliveryId: 'DEL-UI-1',
                    timelineCount: 3,
                  ),
                },
              );
            }
            if (opts.path.contains('/api/patient/deliveries/DEL-UI-1')) {
              return MockResponse(
                statusCode: 200,
                body: <String, dynamic>{'ok': true, 'delivery': completedDel},
              );
            }
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{},
            );
          },
        );
        addTearDown(container.dispose);

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: MediaQuery(
              data: const MediaQueryData(textScaler: TextScaler.linear(1.3)),
              child: MaterialApp(
                home: RequestDetailsScreen(
                  requestId: 'REQ-UI-1',
                  initialRequest: fulfilledReq,
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('DEL-UI-1'), findsOneWidget);
        expect(find.text('Fulfilled'), findsWidgets);
        expect(tester.takeException(), isNull);

        await tester.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: const MediaQuery(
              data: MediaQueryData(textScaler: TextScaler.linear(1.3)),
              child: MaterialApp(
                home: DeliveryDetailsScreen(deliveryId: 'DEL-UI-1'),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Completed'), findsWidgets);
        expect(find.text('Track on Live Map'), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );
  });

  group('Network Reliability & Release Configuration Guardrails', () {
    test('GET retries once safely on transient error, 429 does NOT retry blindly, malformed JSON handled', () async {
      final storage = FakeTokenStorage(initialTokens: buildTestTokens());
      var transientCount = 0;
      final adapterRetry = _ErrorInjectingAdapter((opts, attempt) async {
        transientCount += 1;
        if (attempt == 1) {
          throw DioException(
            requestOptions: opts,
            type: DioExceptionType.connectionError,
          );
        }
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{
            'ok': true,
            'patient': <String, dynamic>{
              'patientId': 'PAT-RETRY',
              'displayName': 'Retry Ok',
              'phoneNumberMasked': '+91******9999',
              'languagePref': 'en',
            },
          }),
          200,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });
      final apiRetry = _buildApiWithAdapter(storage, adapterRetry);
      final p = await apiRetry.fetchMe();
      expect(transientCount, 2);
      expect(p.patientId, 'PAT-RETRY');

      var rateLimitCalls = 0;
      final adapter429 = _ErrorInjectingAdapter((opts, _) async {
        rateLimitCalls += 1;
        return ResponseBody.fromString(
          jsonEncode(<String, dynamic>{'ok': false, 'code': 'RATE_LIMITED'}),
          429,
          headers: const <String, List<String>>{
            Headers.contentTypeHeader: <String>['application/json'],
          },
        );
      });
      final api429 = _buildApiWithAdapter(storage, adapter429);
      await expectLater(
        () => api429.fetchMe(),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', 'RATE_LIMITED')
              .having((e) => e.statusCode, 'statusCode', 429),
        ),
      );
      expect(rateLimitCalls, 1, reason: 'HTTP 429 must not blindly auto-retry');

      final apiMalformed = _buildApiWithAdapter(
        storage,
        MockHttpAdapter(
          (_) async => const MockResponse(statusCode: 200, body: 'not-a-map'),
        ),
      );
      await expectLater(
        () => apiMalformed.fetchMe(),
        throwsA(
          isA<AppException>().having((e) => e.code, 'code', 'INVALID_RESPONSE'),
        ),
      );
    });

    test('Release AppConfig blocks dev/private URLs & Android config enforces JWT/privacy/no-Firebase', () {
      expect(
        AppConfig.sanitizeBaseUrl(
          'http://localhost:5000',
          isReleaseBuild: true,
        ),
        AppConfig.defaultApiBaseUrl,
      );
      expect(
        AppConfig.sanitizeBaseUrl(
          'https://192.168.1.50:8443',
          isReleaseBuild: true,
        ),
        AppConfig.defaultApiBaseUrl,
      );
      expect(
        AppConfig.sanitizeBaseUrl('https://10.0.2.2', isReleaseBuild: true),
        AppConfig.defaultApiBaseUrl,
      );
      expect(
        AppConfig.sanitizeBaseUrl(
          'https://medicopter-backend.onrender.com/',
          isReleaseBuild: true,
        ),
        AppConfig.defaultApiBaseUrl,
      );
      expect(
        AppConfig.resolveDemoMode(rawMode: 'demo', isDebugBuild: false),
        isFalse,
      );

      final gradleText = File('android/app/build.gradle.kts')
          .readAsStringSync();
      expect(gradleText, contains('com.medicopter.patient_app'));
      expect(gradleText, contains('signingConfigs.findByName("release")'));
      expect(gradleText, isNot(contains('signingConfigs.getByName("debug")')));
      expect(gradleText, isNot(contains('google-services')));
      expect(File('android/app/google-services.json').existsSync(), isFalse);

      final manifestText = File('android/app/src/main/AndroidManifest.xml')
          .readAsStringSync();
      expect(manifestText, contains('android:allowBackup="false"'));
      expect(manifestText, contains('android:usesCleartextTraffic="false"'));
      expect(manifestText, contains('android.permission.INTERNET'));
      expect(manifestText, contains('android.permission.ACCESS_NETWORK_STATE'));
      expect(manifestText, isNot(contains('ACCESS_FINE_LOCATION')));
      expect(manifestText, isNot(contains('CAMERA')));
    });
  });
}
