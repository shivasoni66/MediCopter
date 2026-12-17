import '../core/utils/formatters.dart';

enum TrackingState {
  live,
  stale,
  offline;

  static TrackingState fromApi(String? raw) {
    switch (raw?.toUpperCase().trim()) {
      case 'LIVE':
        return TrackingState.live;
      case 'STALE':
        return TrackingState.stale;
      case 'OFFLINE':
      default:
        return TrackingState.offline;
    }
  }

  String get label {
    switch (this) {
      case TrackingState.live:
        return 'LIVE';
      case TrackingState.stale:
        return 'STALE';
      case TrackingState.offline:
        return 'OFFLINE';
    }
  }
}

class DeliveryDestination {
  const DeliveryDestination({required this.name, this.lat, this.lng});

  final String name;
  final double? lat;
  final double? lng;

  bool get hasValidCoordinates => isValidGpsCoordinate(lat, lng);

  factory DeliveryDestination.fromJson(Map<String, dynamic>? json) {
    if (json == null) {
      return const DeliveryDestination(name: 'Assigned Destination');
    }
    final lat = _toDouble(json['lat']);
    final lng = _toDouble(json['lng']);
    final valid = isValidGpsCoordinate(lat, lng);
    return DeliveryDestination(
      name: (json['name'] ?? 'Assigned Destination').toString().trim(),
      lat: valid ? lat : null,
      lng: valid ? lng : null,
    );
  }
}

class DeliveryTracking {
  const DeliveryTracking({
    required this.available,
    required this.state,
    this.lat,
    this.lng,
    this.heading,
    this.updatedAt,
  });

  final bool available;
  final TrackingState state;
  final double? lat;
  final double? lng;
  final int? heading;
  final DateTime? updatedAt;

  bool get hasValidCoordinates => isValidGpsCoordinate(lat, lng);

  bool get isLive =>
      available && state == TrackingState.live && hasValidCoordinates;

  factory DeliveryTracking.offlineEmpty() =>
      const DeliveryTracking(available: false, state: TrackingState.offline);

  factory DeliveryTracking.fromJson(Map<String, dynamic>? json) {
    if (json == null) return DeliveryTracking.offlineEmpty();
    final state = TrackingState.fromApi(json['state']?.toString());
    final lat = _toDouble(json['lat']);
    final lng = _toDouble(json['lng']);
    final valid = isValidGpsCoordinate(lat, lng);
    final rawHeading = json['heading'];
    final parsedHeading = rawHeading is num && rawHeading.isFinite
        ? rawHeading.round()
        : null;
    final available =
        json['available'] == true && valid && state == TrackingState.live;

    return DeliveryTracking(
      available: available,
      state: state,
      lat: valid ? lat : null,
      lng: valid ? lng : null,
      heading:
          valid &&
              parsedHeading != null &&
              parsedHeading >= 0 &&
              parsedHeading <= 360
          ? parsedHeading
          : null,
      updatedAt: _toDateTime(json['updatedAt']),
    );
  }
}

class DeliveryTimelineEntry {
  const DeliveryTimelineEntry({
    required this.status,
    required this.message,
    this.timestamp,
  });

  final String status;
  final String message;
  final DateTime? timestamp;

  factory DeliveryTimelineEntry.fromJson(Map<String, dynamic> json) {
    return DeliveryTimelineEntry(
      status: (json['status'] ?? '').toString().trim(),
      message: (json['message'] ?? 'Status updated.').toString().trim(),
      timestamp: _toDateTime(json['timestamp']),
    );
  }
}

class DeliveryRoutePoint {
  const DeliveryRoutePoint({required this.lat, required this.lng});

  final double lat;
  final double lng;

  @override
  bool operator ==(Object other) =>
      other is DeliveryRoutePoint && other.lat == lat && other.lng == lng;

  @override
  int get hashCode => Object.hash(lat, lng);
}

class Delivery {
  const Delivery({
    required this.deliveryId,
    this.medicineRequestId,
    this.droneLabel,
    required this.status,
    required this.title,
    required this.payloadSummary,
    required this.destination,
    this.assignedAt,
    this.dispatchedAt,
    this.completedAt,
    this.cancelledAt,
    this.updatedAt,
    required this.tracking,
    required this.timeline,
    this.routePoints = const <DeliveryRoutePoint>[],
  });

  final String deliveryId;
  final String? medicineRequestId;
  final String? droneLabel;
  final String status;
  final String title;
  final String payloadSummary;
  final DeliveryDestination destination;
  final DateTime? assignedAt;
  final DateTime? dispatchedAt;
  final DateTime? completedAt;
  final DateTime? cancelledAt;
  final DateTime? updatedAt;
  final DeliveryTracking tracking;
  final List<DeliveryTimelineEntry> timeline;
  final List<DeliveryRoutePoint> routePoints;

  bool get isActive =>
      status == 'assigned' ||
      status == 'approved' ||
      status == 'dispatched' ||
      status == 'in_transit' ||
      status == 'arrived';

  factory Delivery.fromJson(Map<String, dynamic> json) {
    final rawTimeline = json['timeline'];
    final timeline = rawTimeline is List
        ? rawTimeline
              .whereType<Map>()
              .map(
                (e) => DeliveryTimelineEntry.fromJson(
                  Map<String, dynamic>.from(e),
                ),
              )
              .toList()
        : <DeliveryTimelineEntry>[];

    final rawMedReqId = json['medicineRequestId'];
    final medicineRequestId =
        rawMedReqId is String && rawMedReqId.trim().isNotEmpty
        ? rawMedReqId.trim()
        : null;

    final rawDrone =
        json['droneLabel'] ??
        json['droneName'] ??
        json['droneId'] ??
        json['deviceId'];
    final droneLabel = rawDrone is String && rawDrone.trim().isNotEmpty
        ? rawDrone.trim()
        : null;

    final rawRoute = json['routePoints'] ?? json['route'];
    final routePoints = <DeliveryRoutePoint>[];
    if (rawRoute is List) {
      for (final item in rawRoute) {
        if (item is Map) {
          final lat = _toDouble(item['lat']);
          final lng = _toDouble(item['lng']);
          if (isValidGpsCoordinate(lat, lng)) {
            routePoints.add(DeliveryRoutePoint(lat: lat!, lng: lng!));
          }
        }
      }
    }

    return Delivery(
      deliveryId: (json['deliveryId'] ?? '').toString().trim(),
      medicineRequestId: medicineRequestId,
      droneLabel: droneLabel,
      status: (json['status'] ?? 'assigned').toString().trim(),
      title: (json['title'] ?? 'Medical Delivery').toString().trim(),
      payloadSummary: (json['payloadSummary'] ?? '').toString().trim(),
      destination: DeliveryDestination.fromJson(
        json['destination'] is Map
            ? Map<String, dynamic>.from(json['destination'] as Map)
            : null,
      ),
      assignedAt: _toDateTime(json['assignedAt']),
      dispatchedAt: _toDateTime(json['dispatchedAt']),
      completedAt: _toDateTime(json['completedAt']),
      cancelledAt: _toDateTime(json['cancelledAt']),
      updatedAt: _toDateTime(json['updatedAt']),
      tracking: DeliveryTracking.fromJson(
        json['tracking'] is Map
            ? Map<String, dynamic>.from(json['tracking'] as Map)
            : null,
      ),
      timeline: timeline,
      routePoints: routePoints,
    );
  }
}

class DeliveryHistoryPage {
  const DeliveryHistoryPage({
    required this.total,
    required this.page,
    required this.limit,
    required this.deliveries,
  });

  final int total;
  final int page;
  final int limit;
  final List<Delivery> deliveries;

  bool get hasMore => (page * limit) < total && deliveries.isNotEmpty;

  factory DeliveryHistoryPage.fromJson(Map<String, dynamic> json) {
    final rawList = json['deliveries'];
    final deliveries = rawList is List
        ? rawList
              .whereType<Map>()
              .map((e) => Delivery.fromJson(Map<String, dynamic>.from(e)))
              .toList()
        : <Delivery>[];
    return DeliveryHistoryPage(
      total: (json['total'] is num)
          ? (json['total'] as num).toInt()
          : deliveries.length,
      page: (json['page'] is num) ? (json['page'] as num).toInt() : 1,
      limit: (json['limit'] is num) ? (json['limit'] as num).toInt() : 20,
      deliveries: deliveries,
    );
  }
}

double? _toDouble(dynamic value) {
  if (value is num && value.isFinite) return value.toDouble();
  if (value is String) {
    final parsed = double.tryParse(value.trim());
    if (parsed != null && parsed.isFinite) return parsed;
  }
  return null;
}

DateTime? _toDateTime(dynamic value) {
  if (value == null) return null;
  if (value is String && value.trim().isNotEmpty) {
    return DateTime.tryParse(value.trim());
  }
  return null;
}
