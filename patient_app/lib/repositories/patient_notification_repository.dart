import '../services/patient_api_service.dart';
import '../services/tracking_socket_service.dart';

class PatientNotificationRepository {
  PatientNotificationRepository({
    required PatientApiService apiService,
    required TrackingSocketClient socketClient,
  }) : _apiService = apiService,
       _socketClient = socketClient;

  final PatientApiService _apiService;
  final TrackingSocketClient _socketClient;

  Stream<TrackingSocketEvent> get socketEventsStream =>
      _socketClient.deliveryEventsStream;

  Future<NotificationListResult> getNotifications({int limit = 50}) {
    return _apiService.fetchNotifications(limit: limit);
  }

  Future<int> markNotificationRead(String notificationId) {
    return _apiService.markNotificationRead(notificationId);
  }

  Future<int> markAllNotificationsRead() {
    return _apiService.markAllNotificationsRead();
  }
}
