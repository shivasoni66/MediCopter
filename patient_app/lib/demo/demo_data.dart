import '../models/delivery.dart';
import '../models/patient_profile.dart';

enum DemoScenario {
  live,
  stale,
  offline,
  noGps,
  empty,
  historyError;

  String get title {
    switch (this) {
      case DemoScenario.live:
        return 'Live Tracking (DEMO)';
      case DemoScenario.stale:
        return 'Stale Location (DEMO)';
      case DemoScenario.offline:
        return 'Offline Drone (DEMO)';
      case DemoScenario.noGps:
        return 'No GPS Fix (DEMO)';
      case DemoScenario.empty:
        return 'No Active Delivery (DEMO)';
      case DemoScenario.historyError:
        return 'History Error (DEMO)';
    }
  }

  String get subtitle {
    switch (this) {
      case DemoScenario.live:
        return 'Simulated drone movement to Demo Medical Center';
      case DemoScenario.stale:
        return 'Delayed location warning with original timestamp';
      case DemoScenario.offline:
        return 'Simulated drone connection unavailable banner';
      case DemoScenario.noGps:
        return 'Validates empty map state with no drone marker';
      case DemoScenario.empty:
        return 'Validates empty home & tracking screens';
      case DemoScenario.historyError:
        return 'Validates history error banner and retry';
    }
  }
}

class DemoWaypoint {
  const DemoWaypoint({
    required this.lat,
    required this.lng,
    required this.heading,
  });

  final double lat;
  final double lng;
  final int heading;
}

class DemoDataFactory {
  const DemoDataFactory._();

  static const String demoDeliveryId = 'DEMO-2026-001';
  static const double demoDestLat = 28.6139;
  static const double demoDestLng = 77.2090;

  static const PatientProfile demoPatient = PatientProfile(
    patientId: 'DEMO-PAT-001',
    displayName: 'MEDICOPTER Demo Patient',
    email: 'demo@medicopter.local',
    role: 'patient',
    languagePref: 'en',
  );

  // Clearly simulated coordinates strictly for local DEMO map testing.
  static const List<DemoWaypoint> simulatedWaypoints = <DemoWaypoint>[
    DemoWaypoint(lat: 28.6242, lng: 77.2188, heading: 222),
    DemoWaypoint(lat: 28.6224, lng: 77.2170, heading: 222),
    DemoWaypoint(lat: 28.6206, lng: 77.2152, heading: 222),
    DemoWaypoint(lat: 28.6188, lng: 77.2134, heading: 222),
    DemoWaypoint(lat: 28.6170, lng: 77.2118, heading: 220),
    DemoWaypoint(lat: 28.6155, lng: 77.2104, heading: 218),
  ];

  static Delivery? buildActiveDelivery(
    DemoScenario scenario, {
    int waypointIndex = 0,
    DateTime? now,
  }) {
    if (scenario == DemoScenario.empty) {
      return null;
    }

    final refTime = (now ?? DateTime.now()).toUtc();
    final assignedAt = refTime.subtract(const Duration(minutes: 28));
    final dispatchedAt = refTime.subtract(const Duration(minutes: 14));
    final waypoint =
        simulatedWaypoints[waypointIndex % simulatedWaypoints.length];

    final DeliveryDestination destination;
    final DeliveryTracking tracking;

    switch (scenario) {
      case DemoScenario.live:
      case DemoScenario.historyError:
        destination = const DeliveryDestination(
          name: 'Demo Medical Center (DEMO)',
          lat: demoDestLat,
          lng: demoDestLng,
        );
        tracking = DeliveryTracking(
          available: true,
          state: TrackingState.live,
          lat: waypoint.lat,
          lng: waypoint.lng,
          heading: waypoint.heading,
          updatedAt: refTime,
        );
        break;
      case DemoScenario.stale:
        destination = const DeliveryDestination(
          name: 'Demo Medical Center (DEMO)',
          lat: demoDestLat,
          lng: demoDestLng,
        );
        tracking = DeliveryTracking(
          available: false,
          state: TrackingState.stale,
          lat: waypoint.lat,
          lng: waypoint.lng,
          heading: waypoint.heading,
          updatedAt: refTime.subtract(const Duration(minutes: 6)),
        );
        break;
      case DemoScenario.offline:
        destination = const DeliveryDestination(
          name: 'Demo Medical Center (DEMO)',
          lat: demoDestLat,
          lng: demoDestLng,
        );
        tracking = DeliveryTracking(
          available: false,
          state: TrackingState.offline,
          lat: waypoint.lat,
          lng: waypoint.lng,
          heading: waypoint.heading,
          updatedAt: refTime.subtract(const Duration(minutes: 12)),
        );
        break;
      case DemoScenario.noGps:
        destination = const DeliveryDestination(
          name: 'Demo Medical Center (DEMO)',
        );
        tracking = const DeliveryTracking(
          available: false,
          state: TrackingState.offline,
        );
        break;
      case DemoScenario.empty:
        return null;
    }

    return Delivery(
      deliveryId: demoDeliveryId,
      status: 'in_transit',
      title: 'Medical Supply Delivery',
      payloadSummary: 'Medical Supply Package (DEMO Data)',
      destination: destination,
      assignedAt: assignedAt,
      dispatchedAt: dispatchedAt,
      updatedAt: tracking.updatedAt ?? refTime,
      tracking: tracking,
      timeline: <DeliveryTimelineEntry>[
        DeliveryTimelineEntry(
          status: 'assigned',
          message: 'DEMO delivery assigned to MEDICOPTER Demo Patient.',
          timestamp: assignedAt,
        ),
        DeliveryTimelineEntry(
          status: 'approved',
          message: 'DEMO flight clearance confirmed.',
          timestamp: assignedAt.add(const Duration(minutes: 5)),
        ),
        DeliveryTimelineEntry(
          status: 'dispatched',
          message: 'Simulated dispatch from Demo Hub.',
          timestamp: dispatchedAt,
        ),
        DeliveryTimelineEntry(
          status: 'in_transit',
          message: 'DEMO delivery en route to Demo Medical Center.',
          timestamp: dispatchedAt.add(const Duration(minutes: 4)),
        ),
      ],
    );
  }

  static List<Delivery> buildHistoryDeliveries({DateTime? now}) {
    final base = (now ?? DateTime.now()).toUtc();
    return List<Delivery>.generate(24, (index) {
      final numId = (index + 2).toString().padLeft(3, '0');
      final isCancelled = index % 5 == 3;
      final status = isCancelled ? 'cancelled' : 'completed';
      final dayOffset = index + 1;
      final assignedAt = base.subtract(Duration(days: dayOffset, hours: 2));
      final completedAt = isCancelled
          ? null
          : base.subtract(Duration(days: dayOffset, hours: 1));
      final cancelledAt = isCancelled
          ? base.subtract(Duration(days: dayOffset, hours: 1))
          : null;

      return Delivery(
        deliveryId: 'DEMO-2026-$numId',
        status: status,
        title: isCancelled
            ? 'Emergency Cold-Chain Supply (Cancelled)'
            : 'Medical Supply Delivery',
        payloadSummary: isCancelled
            ? 'Diagnostic Reagent Kit (DEMO Data)'
            : 'Medical Supply Package (DEMO Data)',
        destination: const DeliveryDestination(
          name: 'Demo Medical Center (DEMO)',
          lat: demoDestLat,
          lng: demoDestLng,
        ),
        assignedAt: assignedAt,
        dispatchedAt: isCancelled
            ? null
            : assignedAt.add(const Duration(minutes: 15)),
        completedAt: completedAt,
        cancelledAt: cancelledAt,
        updatedAt: completedAt ?? cancelledAt ?? assignedAt,
        tracking: DeliveryTracking.offlineEmpty(),
        timeline: <DeliveryTimelineEntry>[
          DeliveryTimelineEntry(
            status: 'assigned',
            message: 'DEMO consignment created.',
            timestamp: assignedAt,
          ),
          if (!isCancelled)
            DeliveryTimelineEntry(
              status: 'dispatched',
              message: 'DEMO drone departed hub.',
              timestamp: assignedAt.add(const Duration(minutes: 15)),
            ),
          DeliveryTimelineEntry(
            status: status,
            message: isCancelled
                ? 'DEMO delivery cancelled prior to launch.'
                : 'DEMO consignment safely delivered at Demo Medical Center.',
            timestamp: completedAt ?? cancelledAt ?? assignedAt,
          ),
        ],
      );
    });
  }
}
