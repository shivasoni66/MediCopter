import 'dart:async';

import 'package:socket_io_client/socket_io_client.dart' as io;

import '../config/app_config.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';
import '../models/patient_notification.dart';

enum SocketConnectionStatus {
  disconnected,
  connecting,
  connected,
  reconnecting,
  authError,
}

class TrackingSocketEvent {
  const TrackingSocketEvent({
    required this.type,
    this.hasActiveDelivery = false,
    this.delivery,
    this.medicineRequest,
    this.notification,
  });

  final String type;
  final bool hasActiveDelivery;
  final Delivery? delivery;
  final MedicineRequest? medicineRequest;
  final PatientNotificationItem? notification;
}

typedef SocketAccessTokenGetter = Future<String?> Function({
  bool forceRefresh,
});

abstract class TrackingSocketClient {
  Stream<SocketConnectionStatus> get connectionStatusStream;

  Stream<TrackingSocketEvent> get deliveryEventsStream;

  SocketConnectionStatus get currentStatus;

  Future<void> connect();

  void requestCurrentDelivery();

  void subscribeToDelivery(String deliveryId);

  Future<void> disconnect();

  void dispose();
}

class TrackingSocketService implements TrackingSocketClient {
  TrackingSocketService({
    required AppConfig config,
    required SocketAccessTokenGetter getAccessToken,
  }) : _config = config,
       _getAccessToken = getAccessToken;

  final AppConfig _config;
  final SocketAccessTokenGetter _getAccessToken;

  final StreamController<SocketConnectionStatus> _statusController =
      StreamController<SocketConnectionStatus>.broadcast();
  final StreamController<TrackingSocketEvent> _eventController =
      StreamController<TrackingSocketEvent>.broadcast();

  io.Socket? _socket;
  SocketConnectionStatus _currentStatus = SocketConnectionStatus.disconnected;
  bool _disposed = false;
  bool _isConnecting = false;
  bool _refreshingAuth = false;

  @override
  Stream<SocketConnectionStatus> get connectionStatusStream =>
      _statusController.stream;

  @override
  Stream<TrackingSocketEvent> get deliveryEventsStream =>
      _eventController.stream;

  @override
  SocketConnectionStatus get currentStatus => _currentStatus;

  void _emitStatus(SocketConnectionStatus status) {
    if (_disposed) return;
    _currentStatus = status;
    _statusController.add(status);
  }

  @override
  Future<void> connect() async {
    if (_disposed) return;
    if (_currentStatus == SocketConnectionStatus.connected || _isConnecting) {
      return;
    }

    _isConnecting = true;
    _emitStatus(SocketConnectionStatus.connecting);

    final token = await _getAccessToken(forceRefresh: false);
    if (_disposed || token == null || token.trim().isEmpty) {
      _isConnecting = false;
      _emitStatus(SocketConnectionStatus.authError);
      return;
    }

    await _disposeSocketOnly();

    final socket = io.io(
      _config.patientSocketNamespaceUrl,
      io.OptionBuilder()
          .setTransports(<String>['websocket', 'polling'])
          .disableAutoConnect()
          .enableReconnection()
          .setReconnectionAttempts(999999)
          .setReconnectionDelay(1500)
          .setReconnectionDelayMax(8000)
          .setTimeout(12000)
          .setAuth(<String, dynamic>{'token': token})
          .build(),
    );

    socket.onConnect((_) {
      _isConnecting = false;
      _emitStatus(SocketConnectionStatus.connected);
    });

    socket.onDisconnect((_) {
      _isConnecting = false;
      _emitStatus(SocketConnectionStatus.disconnected);
    });

    socket.onConnectError((err) async {
      _isConnecting = false;
      final errText = '$err'.toLowerCase();
      if (errText.contains('unauthorized') ||
          errText.contains('expired') ||
          errText.contains('revoked') ||
          errText.contains('401') ||
          errText.contains('403')) {
        _emitStatus(SocketConnectionStatus.authError);
      } else {
        _emitStatus(SocketConnectionStatus.reconnecting);
      }
      await _refreshSocketAuthToken(socket);
    });

    socket.onError((_) {
      _isConnecting = false;
      _emitStatus(SocketConnectionStatus.disconnected);
    });

    socket.on('reconnect_attempt', (_) async {
      _emitStatus(SocketConnectionStatus.reconnecting);
      await _refreshSocketAuthToken(socket);
    });

    socket.on('delivery:current', (data) {
      if (_disposed || data is! Map) return;
      final map = Map<String, dynamic>.from(data);
      final hasActive = map['hasActiveDelivery'] == true;
      final rawDelivery = map['delivery'];
      final delivery = hasActive && rawDelivery is Map
          ? Delivery.fromJson(Map<String, dynamic>.from(rawDelivery))
          : null;
      _eventController.add(
        TrackingSocketEvent(
          type: 'current',
          hasActiveDelivery: delivery != null,
          delivery: delivery,
        ),
      );
    });

    socket.on('delivery:status', (data) {
      if (_disposed || data is! Map) return;
      final rawDelivery = data['delivery'];
      if (rawDelivery is! Map) return;
      final delivery = Delivery.fromJson(
        Map<String, dynamic>.from(rawDelivery),
      );
      _eventController.add(
        TrackingSocketEvent(
          type: 'status',
          hasActiveDelivery: delivery.isActive,
          delivery: delivery,
        ),
      );
    });

    socket.on('delivery:tracking', (data) {
      if (_disposed || data is! Map) return;
      final rawDelivery = data['delivery'];
      if (rawDelivery is! Map) return;
      final delivery = Delivery.fromJson(
        Map<String, dynamic>.from(rawDelivery),
      );
      _eventController.add(
        TrackingSocketEvent(
          type: 'tracking',
          hasActiveDelivery: true,
          delivery: delivery,
        ),
      );
    });

    socket.on('medicine-request:updated', (data) {
      if (_disposed || data is! Map) return;
      final rawReq = data['request'];
      if (rawReq is! Map) return;
      final req = MedicineRequest.fromJson(Map<String, dynamic>.from(rawReq));
      _eventController.add(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: req,
        ),
      );
    });

    socket.on('notification:new', (data) {
      if (_disposed || data is! Map) return;
      final rawNotif = data['notification'];
      if (rawNotif is! Map) return;
      final item = PatientNotificationItem.fromJson(
        Map<String, dynamic>.from(rawNotif),
      );
      _eventController.add(
        TrackingSocketEvent(
          type: 'notification:new',
          notification: item,
        ),
      );
    });

    _socket = socket;
    socket.connect();
  }

  Future<void> _refreshSocketAuthToken(io.Socket socket) async {
    if (_refreshingAuth || _disposed) return;
    _refreshingAuth = true;
    try {
      final fresh = await _getAccessToken(forceRefresh: true);
      if (fresh != null && fresh.trim().isNotEmpty) {
        socket.auth = <String, dynamic>{'token': fresh};
      }
    } catch (_) {
      // Handled via AuthNotifier session checks
    } finally {
      _refreshingAuth = false;
    }
  }

  @override
  void requestCurrentDelivery() {
    if (_socket == null || _currentStatus != SocketConnectionStatus.connected) {
      return;
    }
    _socket!.emit('delivery:request_current');
  }

  @override
  void subscribeToDelivery(String deliveryId) {
    final cleanId = deliveryId.trim();
    if (_socket == null ||
        cleanId.isEmpty ||
        _currentStatus != SocketConnectionStatus.connected) {
      return;
    }
    _socket!.emit('delivery:subscribe', <String, dynamic>{
      'deliveryId': cleanId,
    });
  }

  @override
  Future<void> disconnect() async {
    _isConnecting = false;
    await _disposeSocketOnly();
    _emitStatus(SocketConnectionStatus.disconnected);
  }

  Future<void> _disposeSocketOnly() async {
    final existing = _socket;
    _socket = null;
    if (existing != null) {
      try {
        existing.clearListeners();
        existing.disconnect();
        existing.dispose();
      } catch (_) {}
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _disposeSocketOnly();
    _statusController.close();
    _eventController.close();
  }
}
