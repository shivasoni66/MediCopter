import 'package:flutter_test/flutter_test.dart';
import 'package:medicopter_patient/core/utils/formatters.dart';
import 'package:medicopter_patient/models/delivery.dart';
import 'package:medicopter_patient/models/patient_profile.dart';

import 'test_fakes.dart';

void main() {
  group('isValidGpsCoordinate', () {
    test('rejects null, 0/0, NaN, infinite, and out-of-range coordinates', () {
      expect(isValidGpsCoordinate(null, 77.2), isFalse);
      expect(isValidGpsCoordinate(28.6, null), isFalse);
      expect(isValidGpsCoordinate(0.0, 0.0), isFalse);
      expect(isValidGpsCoordinate(double.nan, 77.2), isFalse);
      expect(isValidGpsCoordinate(28.6, double.infinity), isFalse);
      expect(isValidGpsCoordinate(-91.0, 77.2), isFalse);
      expect(isValidGpsCoordinate(28.6, 181.0), isFalse);
    });

    test('accepts valid real-world coordinates', () {
      expect(isValidGpsCoordinate(28.6139, 77.2090), isTrue);
      expect(isValidGpsCoordinate(-33.8688, 151.2093), isTrue);
    });
  });

  group('Delivery & Tracking parsing', () {
    test('parses LIVE tracking with valid coordinates', () {
      final delivery = Delivery.fromJson(sampleDeliveryJson());

      expect(delivery.deliveryId, 'DEL-2026-001');
      expect(delivery.isActive, isTrue);
      expect(delivery.tracking.state, TrackingState.live);
      expect(delivery.tracking.isLive, isTrue);
      expect(delivery.tracking.hasValidCoordinates, isTrue);
      expect(delivery.destination.hasValidCoordinates, isTrue);
      expect(delivery.timeline.length, 2);
    });

    test('drops invalid (0,0) coordinates while preserving state', () {
      final delivery = Delivery.fromJson(
        sampleDeliveryJson(
          trackingState: 'OFFLINE',
          trackingAvailable: true,
          lat: 0.0,
          lng: 0.0,
          destLat: 0.0,
          destLng: 0.0,
        ),
      );

      expect(delivery.tracking.state, TrackingState.offline);
      expect(delivery.tracking.available, isFalse);
      expect(delivery.tracking.hasValidCoordinates, isFalse);
      expect(delivery.destination.hasValidCoordinates, isFalse);
    });

    test(
      'treats STALE tracking as non-live while preserving last coordinates',
      () {
        final delivery = Delivery.fromJson(
          sampleDeliveryJson(
            trackingState: 'STALE',
            trackingAvailable: false,
            lat: 28.6201,
            lng: 77.2152,
          ),
        );

        expect(delivery.tracking.state, TrackingState.stale);
        expect(delivery.tracking.isLive, isFalse);
        expect(delivery.tracking.hasValidCoordinates, isTrue);
      },
    );
  });

  group('PatientProfile parsing', () {
    test('parses safe patient profile without leaking extra fields', () {
      final profile = PatientProfile.fromJson(<String, dynamic>{
        'patientId': 'PAT-001',
        'displayName': 'Aarav Sharma',
        'phoneNumberMasked': '+91 ••••••3210',
        'languagePref': 'hi',
      });

      expect(profile.patientId, 'PAT-001');
      expect(profile.displayName, 'Aarav Sharma');
      expect(profile.phoneNumberMasked, '+91 ••••••3210');
      expect(profile.languagePref, 'hi');
      expect(profile.languageLabel, 'Hindi');
    });
  });
}
