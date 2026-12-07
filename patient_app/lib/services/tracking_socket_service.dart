import 'dart:async';

import 'package:socket_io_client/socket_io_client.dart' as sio;

import '../config/app_config.dart';
import '../models/delivery.dart';
import '../models/medicine_request.dart';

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
    this.hasActiveDelivery,
    this.delivery,
    this.medicineRequest,
  });

  final String
  type; // 'current' | 'tracking' | 'status' | 'medicine_request_updated'
  final bool? hasActiveDelivery;
  final Delivery? delivery;
  final MedicineRequest? medicineRequest;
}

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

class SocketIoPatientClient implements TrackingSocketClient {
  SocketIoPatientClient({required this._config, required this._getIdToken});

  final AppConfig _config;
  final Future<String?> Function({bool forceRefresh}) _getIdToken;

  final StreamController<SocketConnectionStatus> _statusCtrl =
      StreamController<SocketConnectionStatus>.broadcast();
  final StreamController<TrackingSocketEvent> _eventCtrl =
      StreamController<TrackingSocketEvent>.broadcast();

  sio.Socket? _socket;
  SocketConnectionStatus _status = SocketConnectionStatus.disconnected;
  bool _manualDisconnect = false;
  bool _disposed = false;
  bool _retriedAuthRefresh = false;

  @override
  Stream<SocketConnectionStatus> get connectionStatusStream =>
      _statusCtrl.stream;

  @override
  Stream<TrackingSocketEvent> get deliveryEventsStream => _eventCtrl.stream;

  @override
  SocketConnectionStatus get currentStatus => _status;

  void _setStatus(SocketConnectionStatus next) {
    if (_disposed || _status == next) return;
    _status = next;
    _statusCtrl.add(next);
  }

  @override
  Future<void> connect() async {
    if (_disposed) return;
    if (_socket != null &&
        (_status == SocketConnectionStatus.connected ||
            _status == SocketConnectionStatus.connecting)) {
      return;
    }
    _manualDisconnect = false;
    _retriedAuthRefresh = false;
    await _connectWithToken(forceRefresh: false);
  }

  Future<void> _connectWithToken({required bool forceRefresh}) async {
    if (_disposed || _manualDisconnect) return;
    _setStatus(SocketConnectionStatus.connecting);

    String? token;
    try {
      token = await _getIdToken(forceRefresh: forceRefresh);
    } catch (_) {
      token = null;
    }
    if (_disposed || _manualDisconnect) return;
    if (token == null || token.isEmpty) {
      _setStatus(SocketConnectionStatus.authError);
      return;
    }

    _disposeSocketOnly();

    final opts = sio.OptionBuilder()
        .setTransports(<String>['websocket', 'polling'])
        .setAuth(<String, dynamic>{'token': token})
        .enableReconnection()
        .setReconnectionAttempts(9999)
        .setReconnectionDelay(2000)
        .setReconnectionDelayMax(15000)
        .disableAutoConnect()
        .build();

    final socket = sio.io(_config.patientSocketNamespaceUrl, opts);
    _socket = socket;

    socket.onConnect((_) {
      _retriedAuthRefresh = false;
      _setStatus(SocketConnectionStatus.connected);
      socket.emit('delivery:request_current');
    });

    socket.onDisconnect((_) {
      if (_manualDisconnect || _disposed) {
        _setStatus(SocketConnectionStatus.disconnected);
      } else {
        _setStatus(SocketConnectionStatus.reconnecting);
      }
    });

    socket.onReconnectAttempt((_) async {
      if (_manualDisconnect || _disposed) return;
      _setStatus(SocketConnectionStatus.reconnecting);
      try {
        final fresh = await _getIdToken(forceRefresh: false);
        if (fresh != null && fresh.isNotEmpty) {
          socket.auth = <String, dynamic>{'token': fresh};
        }
      } catch (_) {}
    });

    socket.onConnectError((dynamic err) async {
      if (_manualDisconnect || _disposed) return;
      final msg = (err ?? '').toString().toLowerCase();
      final isServerUnavailable =
          msg.contains('service unavailable') ||
          msg.contains('database is disconnected') ||
          msg.contains('authentication is unavailable');
      final isAuthFailure =
          !isServerUnavailable &&
          (msg.contains('unauthorized') ||
              msg.contains('forbidden') ||
              msg.contains('expired') ||
              msg.contains('invalid') ||
              msg.contains('token') ||
              msg.contains('enrolled') ||
              msg.contains('linked to another') ||
              msg.contains('suspended'));

      if (isAuthFailure && !_retriedAuthRefresh) {
        _retriedAuthRefresh = true;
        _disposeSocketOnly();
        await _connectWithToken(forceRefresh: true);
        return;
      }

      if (isAuthFailure) {
        _setStatus(SocketConnectionStatus.authError);
        _disposeSocketOnly();
      } else {
        _setStatus(SocketConnectionStatus.reconnecting);
      }
    });

    socket.on('delivery:current', (dynamic data) {
      if (_disposed || data is! Map) return;
      final map = Map<String, dynamic>.from(data);
      final hasActive = map['hasActiveDelivery'] == true;
      final rawDelivery = map['delivery'];
      final delivery = rawDelivery is Map
          ? Delivery.fromJson(Map<String, dynamic>.from(rawDelivery))
          : null;
      _eventCtrl.add(
        TrackingSocketEvent(
          type: 'current',
          hasActiveDelivery: hasActive,
          delivery: delivery,
        ),
      );
    });

    socket.on('delivery:tracking', (dynamic data) {
      if (_disposed || data is! Map) return;
      final rawDelivery = data['delivery'];
      if (rawDelivery is! Map) return;
      _eventCtrl.add(
        TrackingSocketEvent(
          type: 'tracking',
          delivery: Delivery.fromJson(Map<String, dynamic>.from(rawDelivery)),
        ),
      );
    });

    socket.on('delivery:status', (dynamic data) {
      if (_disposed || data is! Map) return;
      final rawDelivery = data['delivery'];
      if (rawDelivery is! Map) return;
      _eventCtrl.add(
        TrackingSocketEvent(
          type: 'status',
          delivery: Delivery.fromJson(Map<String, dynamic>.from(rawDelivery)),
        ),
      );
    });

    socket.on('medicine-request:updated', (dynamic data) {
      if (_disposed || data is! Map) return;
      final rawRequest = data['request'];
      if (rawRequest is! Map) return;
      _eventCtrl.add(
        TrackingSocketEvent(
          type: 'medicine_request_updated',
          medicineRequest: MedicineRequest.fromJson(
            Map<String, dynamic>.from(rawRequest),
          ),
        ),
      );
    });

    socket.connect();
  }

  @override
  void requestCurrentDelivery() {
    final s = _socket;
    if (s != null && s.connected) {
      s.emit('delivery:request_current');
    }
  }

  @override
  void subscribeToDelivery(String deliveryId) {
    final cleanId = deliveryId.trim();
    if (cleanId.isEmpty) return;
    final s = _socket;
    if (s != null && s.connected) {
      s.emit('delivery:subscribe', <String, dynamic>{'deliveryId': cleanId});
    }
  }

  void _disposeSocketOnly() {
    final s = _socket;
    _socket = null;
    if (s != null) {
      try {
        s.clearListeners();
        s.disconnect();
        s.dispose();
      } catch (_) {}
    }
  }

  @override
  Future<void> disconnect() async {
    _manualDisconnect = true;
    _disposeSocketOnly();
    _setStatus(SocketConnectionStatus.disconnected);
  }

  @override
  void dispose() {
    _disposed = true;
    _manualDisconnect = true;
    _disposeSocketOnly();
    _statusCtrl.close();
    _eventCtrl.close();
  }
}
