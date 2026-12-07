import 'dart:async';

import '../models/delivery.dart';
import '../services/tracking_socket_service.dart';
import 'demo_data.dart';

class DemoTrackingSocketClient implements TrackingSocketClient {
  DemoTrackingSocketClient({this.tickInterval = const Duration(seconds: 3)});

  final Duration tickInterval;

  final StreamController<SocketConnectionStatus> _statusCtrl =
      StreamController<SocketConnectionStatus>.broadcast();
  final StreamController<TrackingSocketEvent> _eventCtrl =
      StreamController<TrackingSocketEvent>.broadcast();

  Timer? _simulationTimer;
  SocketConnectionStatus _status = SocketConnectionStatus.disconnected;
  DemoScenario _scenario = DemoScenario.live;
  int _waypointIndex = 0;
  bool _disposed = false;
  bool _connected = false;

  DemoScenario get scenario => _scenario;

  @override
  Stream<SocketConnectionStatus> get connectionStatusStream =>
      _statusCtrl.stream;

  @override
  Stream<TrackingSocketEvent> get deliveryEventsStream => _eventCtrl.stream;

  @override
  SocketConnectionStatus get currentStatus => _status;

  Delivery? get currentSimulatedDelivery => DemoDataFactory.buildActiveDelivery(
    _scenario,
    waypointIndex: _waypointIndex,
  );

  void _setStatus(SocketConnectionStatus next) {
    if (_disposed || _status == next) return;
    _status = next;
    _statusCtrl.add(next);
  }

  @override
  Future<void> connect() async {
    if (_disposed) return;
    _connected = true;
    _setStatus(
      _scenario == DemoScenario.offline
          ? SocketConnectionStatus.disconnected
          : SocketConnectionStatus.connected,
    );
    _syncSimulationTimer();
  }

  @override
  void requestCurrentDelivery() {
    if (_disposed) return;
    final delivery = currentSimulatedDelivery;
    _eventCtrl.add(
      TrackingSocketEvent(
        type: 'current',
        hasActiveDelivery: delivery != null,
        delivery: delivery,
      ),
    );
  }

  @override
  void subscribeToDelivery(String deliveryId) {
    // Demo simulator operates strictly in memory with a single DEMO assignment.
  }

  void setScenario(DemoScenario next) {
    _scenario = next;
    if (next == DemoScenario.live) {
      _waypointIndex = 0;
    }

    if (_connected) {
      _setStatus(
        next == DemoScenario.offline
            ? SocketConnectionStatus.disconnected
            : SocketConnectionStatus.connected,
      );
    }

    _syncSimulationTimer();
    requestCurrentDelivery();
  }

  void resetScenario() {
    _waypointIndex = 0;
    setScenario(DemoScenario.live);
  }

  void _syncSimulationTimer() {
    _simulationTimer?.cancel();
    _simulationTimer = null;

    if (_disposed || !_connected || _scenario != DemoScenario.live) {
      return;
    }

    _simulationTimer = Timer.periodic(tickInterval, (_) {
      if (_disposed || !_connected || _scenario != DemoScenario.live) return;
      _waypointIndex =
          (_waypointIndex + 1) % DemoDataFactory.simulatedWaypoints.length;
      final delivery = currentSimulatedDelivery;
      if (delivery != null) {
        _eventCtrl.add(
          TrackingSocketEvent(type: 'tracking', delivery: delivery),
        );
      }
    });
  }

  @override
  Future<void> disconnect() async {
    _connected = false;
    _simulationTimer?.cancel();
    _simulationTimer = null;
    _setStatus(SocketConnectionStatus.disconnected);
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _connected = false;
    _simulationTimer?.cancel();
    _simulationTimer = null;
    _statusCtrl.close();
    _eventCtrl.close();
  }
}
