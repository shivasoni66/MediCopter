import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/utils/formatters.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';
import '../models/patient_notification.dart';

class NotificationsNotifier extends Notifier<List<PatientNotificationItem>> {
  final Set<String> _seenKeys = <String>{};

  @override
  List<PatientNotificationItem> build() => const <PatientNotificationItem>[];

  void clear() {
    _seenKeys.clear();
    state = const <PatientNotificationItem>[];
  }

  void observeDeliveryUpdate(Delivery? previous, Delivery current) {
    final statusKey = 'status:${current.deliveryId}:${current.status}';
    if (previous == null ||
        previous.deliveryId != current.deliveryId ||
        previous.status != current.status) {
      if (_seenKeys.add(statusKey)) {
        _prepend(
          PatientNotificationItem(
            id: statusKey,
            deliveryId: current.deliveryId,
            title: 'Delivery ${deliveryStatusLabel(current.status)}',
            message:
                '${current.title} (${current.deliveryId}) — ${deliveryStatusLabel(current.status)} for ${current.destination.name}.',
            timestamp: current.updatedAt ?? DateTime.now(),
            severity: current.status == 'cancelled'
                ? NotificationSeverity.alert
                : (current.status == 'completed' || current.status == 'arrived')
                ? NotificationSeverity.success
                : NotificationSeverity.info,
          ),
        );
      }
    }

    if (previous != null &&
        previous.deliveryId == current.deliveryId &&
        previous.tracking.state != current.tracking.state &&
        current.isActive) {
      final tsKey =
          'track:${current.deliveryId}:${current.tracking.state.label}:${DateTime.now().millisecondsSinceEpoch ~/ 30000}';
      if (_seenKeys.add(tsKey)) {
        switch (current.tracking.state) {
          case TrackingState.live:
            _prepend(
              PatientNotificationItem(
                id: tsKey,
                deliveryId: current.deliveryId,
                title: 'Live Tracking Active',
                message: 'Receiving live drone location for ${current.title}.',
                timestamp: current.tracking.updatedAt ?? DateTime.now(),
                severity: NotificationSeverity.success,
              ),
            );
            break;
          case TrackingState.stale:
            _prepend(
              PatientNotificationItem(
                id: tsKey,
                deliveryId: current.deliveryId,
                title: 'Location Update Delayed',
                message:
                    'Location data for ${current.title} is temporarily outdated.',
                timestamp: DateTime.now(),
                severity: NotificationSeverity.warning,
              ),
            );
            break;
          case TrackingState.offline:
            _prepend(
              PatientNotificationItem(
                id: tsKey,
                deliveryId: current.deliveryId,
                title: 'Drone Tracking Unavailable',
                message:
                    'Live location is currently unavailable for ${current.title}.',
                timestamp: DateTime.now(),
                severity: NotificationSeverity.alert,
              ),
            );
            break;
        }
      }
    }
  }

  void observeMedicineRequestSubmitted(MedicineRequest request) {
    final reqKey = 'medreq-sub:${request.requestId}';
    if (!_seenKeys.add(reqKey)) return;

    _prepend(
      PatientNotificationItem(
        id: reqKey,
        requestId: request.requestId,
        title: 'Medicine Request Submitted',
        message:
            'Request ${request.requestId} for ${request.medicineHeading} was submitted (${formatDateTime(request.createdAt)}).',
        timestamp: request.createdAt ?? DateTime.now(),
        severity: NotificationSeverity.info,
      ),
    );
  }

  void observeMedicineRequestStatusUpdate(
    MedicineRequest? previous,
    MedicineRequest current, {
    bool fromRealtime = false,
  }) {
    final normalizedStatus = current.status.trim().toLowerCase();
    if (normalizedStatus == 'pending_review') return;

    final transitioned = previous != null && previous.status != current.status;
    if (!fromRealtime && !transitioned) return;

    final statusKey = 'medreq-status:${current.requestId}:$normalizedStatus';
    if (!_seenKeys.add(statusKey)) return;

    final latestNote = current.timeline.isNotEmpty
        ? current.timeline.last.message.trim()
        : '';
    final statusTitle =
        'Request ${medicineRequestStatusLabel(normalizedStatus)}';
    final detailText = latestNote.isNotEmpty
        ? latestNote
        : medicineRequestStatusExplanation(normalizedStatus);

    _prepend(
      PatientNotificationItem(
        id: statusKey,
        requestId: current.requestId,
        title: statusTitle,
        message:
            '${current.medicineHeading} (${current.requestId}): $detailText',
        timestamp: current.updatedAt ?? DateTime.now(),
        severity:
            (normalizedStatus == 'approved' || normalizedStatus == 'fulfilled')
            ? NotificationSeverity.success
            : (normalizedStatus == 'rejected' ||
                  normalizedStatus == 'cancelled')
            ? NotificationSeverity.alert
            : NotificationSeverity.info,
      ),
    );
  }

  void markAllRead() {
    state = state.map((n) => n.copyWith(isRead: true)).toList(growable: false);
  }

  void _prepend(PatientNotificationItem item) {
    final next = <PatientNotificationItem>[item, ...state];
    state = next.length > 50 ? next.sublist(0, 50) : next;
  }
}

final notificationsProvider =
    NotifierProvider<NotificationsNotifier, List<PatientNotificationItem>>(
      NotificationsNotifier.new,
    );
