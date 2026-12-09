enum PatientNotificationSeverity { info, success, warning, alert }

class PatientNotificationItem {
  const PatientNotificationItem({
    required this.id,
    required this.title,
    required this.message,
    required this.timestamp,
    required this.severity,
    this.isRead = false,
    this.deliveryId,
    this.requestId,
    this.readAt,
  });

  final String id;
  final String title;
  final String message;
  final DateTime timestamp;
  final PatientNotificationSeverity severity;
  final bool isRead;
  final String? deliveryId;
  final String? requestId;
  final DateTime? readAt;

  PatientNotificationItem copyWith({
    bool? isRead,
    DateTime? readAt,
  }) => PatientNotificationItem(
    id: id,
    title: title,
    message: message,
    timestamp: timestamp,
    severity: severity,
    isRead: isRead ?? this.isRead,
    deliveryId: deliveryId,
    requestId: requestId,
    readAt: readAt ?? this.readAt,
  );

  static PatientNotificationSeverity _parseSeverity(String? raw) {
    switch ((raw ?? '').trim().toLowerCase()) {
      case 'success':
        return PatientNotificationSeverity.success;
      case 'warning':
        return PatientNotificationSeverity.warning;
      case 'alert':
        return PatientNotificationSeverity.alert;
      default:
        return PatientNotificationSeverity.info;
    }
  }

  factory PatientNotificationItem.fromJson(Map<String, dynamic> json) {
    DateTime parseDate(dynamic v, DateTime fallback) {
      if (v is String && v.trim().isNotEmpty) {
        return DateTime.tryParse(v.trim())?.toLocal() ?? fallback;
      }
      return fallback;
    }

    final now = DateTime.now();
    return PatientNotificationItem(
      id: (json['notificationId'] as String? ?? json['id'] as String? ?? '')
          .trim(),
      title: (json['title'] as String? ?? 'Notification').trim(),
      message: (json['message'] as String? ?? '').trim(),
      timestamp: parseDate(json['timestamp'], now),
      severity: _parseSeverity(json['severity'] as String?),
      isRead: json['isRead'] == true,
      deliveryId: (json['deliveryId'] as String?)?.trim(),
      requestId: (json['requestId'] as String?)?.trim(),
      readAt: json['readAt'] != null
          ? DateTime.tryParse(json['readAt'].toString())?.toLocal()
          : null,
    );
  }
}
