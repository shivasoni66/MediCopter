import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/config/app_config.dart';
import 'package:medicopter_patient/core/errors/app_exception.dart';
import 'package:medicopter_patient/services/auth_gateway.dart';
import 'package:medicopter_patient/services/patient_api_service.dart';
import 'package:medicopter_patient/services/tracking_socket_service.dart';
import 'package:medicopter_patient/state/auth_notifier.dart';
import 'package:medicopter_patient/state/delivery_notifier.dart';
import 'package:medicopter_patient/state/notifications_notifier.dart';
import 'package:medicopter_patient/state/providers.dart';

import 'test_fakes.dart';

PatientApiService _createApiService({
  required FakeAuthGateway authGateway,
  required Future<MockResponse> Function(RequestOptions options) handler,
}) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.invalid'));
  final adapter = MockHttpAdapter(handler);
  dio.httpClientAdapter = adapter;
  return PatientApiService(
    config: const AppConfig(apiBaseUrl: 'https://example.invalid'),
    authGateway: authGateway,
    dio: dio,
  );
}

void main() {
  group('PatientApiService', () {
    test('refreshes expired token once on 401 PATIENT_TOKEN_EXPIRED', () async {
      final authGateway = FakeAuthGateway(
        initialUser: const AuthSessionUser(id: 'u1'),
        token: 'expired-token',
        refreshedToken: 'fresh-token',
      );
      int calls = 0;

      final api = _createApiService(
        authGateway: authGateway,
        handler: (opts) async {
          calls += 1;
          final auth = opts.headers['Authorization'];
          if (auth == 'Bearer expired-token') {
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
                'phoneNumberMasked': '+91 ••••••1111',
                'languagePref': 'en',
              },
            },
          );
        },
      );

      final profile = await api.fetchMe();
      expect(calls, 2);
      expect(authGateway.forceRefreshCount, 1);
      expect(profile.displayName, 'Riya Verma');
    });

    test('surfaces 403 PATIENT_NOT_ENROLLED with friendly message', () async {
      final authGateway = FakeAuthGateway(
        initialUser: const AuthSessionUser(id: 'u1'),
      );
      final api = _createApiService(
        authGateway: authGateway,
        handler: (_) async => const MockResponse(
          statusCode: 403,
          body: <String, dynamic>{
            'ok': false,
            'code': 'PATIENT_NOT_ENROLLED',
            'error': 'Patient not enrolled',
          },
        ),
      );

      expect(
        () => api.fetchMe(),
        throwsA(
          isA<AppException>()
              .having((e) => e.code, 'code', 'PATIENT_NOT_ENROLLED')
              .having((e) => e.requiresSignOut, 'requiresSignOut', isTrue),
        ),
      );
    });
  });

  group('AuthNotifier lifecycle', () {
    test(
      'unconfigured Firebase falls back cleanly to unauthenticated',
      () async {
        final authGateway = FakeAuthGateway(configured: false);
        final container = ProviderContainer(
          overrides: [
            authGatewayProvider.overrideWithValue(authGateway),
            securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
            trackingSocketClientProvider.overrideWithValue(
              FakeTrackingSocketClient(),
            ),
          ],
        );
        addTearDown(container.dispose);

        await container.read(authProvider.notifier).bootstrapSession();
        final state = container.read(authProvider);

        expect(state.status, AuthStatus.unauthenticated);
        expect(state.firebaseAvailable, isFalse);
      },
    );

    test('not-enrolled error signs out and transitions to denied', () async {
      final authGateway = FakeAuthGateway(
        initialUser: const AuthSessionUser(id: 'u1'),
      );
      final api = _createApiService(
        authGateway: authGateway,
        handler: (_) async => const MockResponse(
          statusCode: 403,
          body: <String, dynamic>{'ok': false, 'code': 'PATIENT_NOT_ENROLLED'},
        ),
      );

      final container = ProviderContainer(
        overrides: [
          authGatewayProvider.overrideWithValue(authGateway),
          patientApiServiceProvider.overrideWithValue(api),
          securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
          trackingSocketClientProvider.overrideWithValue(
            FakeTrackingSocketClient(),
          ),
        ],
      );
      addTearDown(container.dispose);

      await container.read(authProvider.notifier).bootstrapSession();
      final state = container.read(authProvider);

      expect(state.status, AuthStatus.denied);
      expect(state.errorCode, 'PATIENT_NOT_ENROLLED');
      expect(authGateway.signOutCount, 1);
    });

    test('OTP send and verify signs patient in on valid /auth/me', () async {
      final authGateway = FakeAuthGateway();
      final prefs = FakeSecurePrefsService();
      final api = _createApiService(
        authGateway: authGateway,
        handler: (opts) async {
          if (opts.path == '/api/patient/auth/me') {
            return const MockResponse(
              statusCode: 200,
              body: <String, dynamic>{
                'ok': true,
                'patient': <String, dynamic>{
                  'patientId': 'PAT-22',
                  'displayName': 'Meera Nair',
                  'phoneNumberMasked': '+91 ••••••4321',
                  'languagePref': 'en',
                },
              },
            );
          }
          return const MockResponse(statusCode: 404, body: <String, dynamic>{});
        },
      );

      final container = ProviderContainer(
        overrides: [
          authGatewayProvider.overrideWithValue(authGateway),
          patientApiServiceProvider.overrideWithValue(api),
          securePrefsProvider.overrideWithValue(prefs),
          trackingSocketClientProvider.overrideWithValue(
            FakeTrackingSocketClient(),
          ),
        ],
      );
      addTearDown(container.dispose);

      final sent = await container
          .read(authProvider.notifier)
          .requestOtp('+919876544321');
      expect(sent, isTrue);

      final verified = await container
          .read(authProvider.notifier)
          .verifyOtpAndSignIn('123456');
      expect(verified, isTrue);

      final authState = container.read(authProvider);
      expect(authState.status, AuthStatus.authenticated);
      expect(authState.profile?.displayName, 'Meera Nair');
      expect(prefs.storedLang, 'en');
    });
  });

  group('DeliveryNotifier + realtime Socket.IO updates', () {
    test(
      'loads current/history, applies socket tracking & logout resets cleanly',
      () async {
        final authGateway = FakeAuthGateway(
          initialUser: const AuthSessionUser(id: 'u1'),
        );
        final socketClient = FakeTrackingSocketClient();
        final api = _createApiService(
          authGateway: authGateway,
          handler: (opts) async {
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
            return const MockResponse(
              statusCode: 404,
              body: <String, dynamic>{},
            );
          },
        );

        final container = ProviderContainer(
          overrides: [
            authGatewayProvider.overrideWithValue(authGateway),
            patientApiServiceProvider.overrideWithValue(api),
            securePrefsProvider.overrideWithValue(FakeSecurePrefsService()),
            trackingSocketClientProvider.overrideWithValue(socketClient),
          ],
        );
        addTearDown(container.dispose);

        await container.read(deliveryProvider.notifier).startSession();
        expect(socketClient.connectCalls, 1);

        var state = container.read(deliveryProvider);
        expect(state.currentDelivery?.deliveryId, 'DEL-2026-001');
        expect(state.history.length, 1);
        expect(container.read(notificationsProvider).length, 1);

        // Push live coordinate + status update through Socket.IO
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
        await Future<void>.delayed(Duration.zero);

        state = container.read(deliveryProvider);
        expect(state.currentDelivery?.status, 'arrived');
        expect(state.currentDelivery?.tracking.lat, 28.6155);
        expect(container.read(notificationsProvider).length, 2);

        // Clean signout reset
        await container.read(deliveryProvider.notifier).resetSession();
        expect(socketClient.disconnectCalls, 1);
        expect(container.read(deliveryProvider).currentDelivery, isNull);
      },
    );
  });
}
