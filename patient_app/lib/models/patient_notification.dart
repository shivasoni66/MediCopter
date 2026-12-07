enum NotificationSeverity { info, success, warning, alert }

class PatientNotificationItem {
  const PatientNotificationItem({
    required this.id,
    required this.title,
    required this.message,
    required this.timestamp,
    this.deliveryId,
    this.requestId,
    this.severity = NotificationSeverity.info,
    this.isRead = false,
  });

  final String id;
  final String title;
  final String message;
  final DateTime timestamp;
  final String? deliveryId;
  final String? requestId;
  final NotificationSeverity severity;
  final bool isRead;

  PatientNotificationItem copyWith({bool? isRead}) {
    return PatientNotificationItem(
      id: id,
      title: title,
      message: message,
      timestamp: timestamp,
      deliveryId: deliveryId,
      requestId: requestId,
      severity: severity,
      isRead: isRead ?? this.isRead,
    );
  }
}
