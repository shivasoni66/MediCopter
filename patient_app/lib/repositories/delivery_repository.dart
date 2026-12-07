import '../models/delivery.dart';
import '../services/patient_api_service.dart';
import '../services/tracking_socket_service.dart';

class DeliveryRepository {
  DeliveryRepository({required this._apiService, required this._socketClient});

  final PatientApiService _apiService;
  final TrackingSocketClient _socketClient;

  Stream<SocketConnectionStatus> get socketStatusStream =>
      _socketClient.connectionStatusStream;

  Stream<TrackingSocketEvent> get deliveryEventsStream =>
      _socketClient.deliveryEventsStream;

  SocketConnectionStatus get socketStatus => _socketClient.currentStatus;

  Future<Delivery?> getCurrentDelivery() => _apiService.fetchCurrentDelivery();

  Future<DeliveryHistoryPage> getDeliveryHistory({
    int page = 1,
    int limit = 20,
  }) => _apiService.fetchDeliveryHistory(page: page, limit: limit);

  Future<Delivery> getDeliveryById(String deliveryId) =>
      _apiService.fetchDeliveryById(deliveryId);

  Future<void> connectRealtime() => _socketClient.connect();

  void requestRealtimeCurrent() => _socketClient.requestCurrentDelivery();

  void subscribeToDelivery(String deliveryId) =>
      _socketClient.subscribeToDelivery(deliveryId);

  Future<void> disconnectRealtime() => _socketClient.disconnect();
}
