import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/delivery.dart';
import '../../models/medicine_request.dart';
import '../../navigation/app_router.dart';
import '../../services/tracking_socket_service.dart';
import '../../state/delivery_notifier.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/map_markers.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

/// Allows widget tests to supply an offline [TileProvider] so `flutter_map`
/// never attempts live HTTP requests to OpenStreetMap during automated tests.
final mapTileProviderProvider = Provider<TileProvider?>((ref) => null);

class _ActiveTrackTarget {
  const _ActiveTrackTarget({
    required this.key,
    required this.label,
    this.request,
    this.delivery,
    this.deliveryId,
  });

  final String key;
  final String label;
  final MedicineRequest? request;
  final Delivery? delivery;
  final String? deliveryId;
}

class LiveTrackingScreen extends ConsumerStatefulWidget {
  const LiveTrackingScreen({
    super.key,
    this.initialDeliveryId,
    this.initialRequestId,
  });

  final String? initialDeliveryId;
  final String? initialRequestId;

  @override
  ConsumerState<LiveTrackingScreen> createState() => _LiveTrackingScreenState();
}

class _LiveTrackingScreenState extends ConsumerState<LiveTrackingScreen> {
  final MapController _mapController = MapController();
  bool _mapReady = false;
  bool _userAdjustedCamera = false;
  String? _selectedTargetKey;
  String? _lastAutoFittedSignature;

  LatLng? _fromDronePoint;
  LatLng? _toDronePoint;
  double? _fromHeadingDeg;
  double? _toHeadingDeg;
  String? _droneMarkerKeyId;

  final Map<String, Delivery> _fetchedDeliveriesById = <String, Delivery>{};
  final Set<String> _fetchingDeliveryIds = <String>{};

  @override
  void initState() {
    super.initState();
    _applyRoutePreference();
    Future<void>.microtask(_initialSync);
  }

  @override
  void didUpdateWidget(covariant LiveTrackingScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialDeliveryId != oldWidget.initialDeliveryId ||
        widget.initialRequestId != oldWidget.initialRequestId) {
      _applyRoutePreference(resetCamera: true);
    }
  }

  void _applyRoutePreference({bool resetCamera = false}) {
    final reqId = widget.initialRequestId?.trim();
    final delId = widget.initialDeliveryId?.trim();
    if (reqId != null && reqId.isNotEmpty) {
      _selectedTargetKey = 'req:$reqId';
    } else if (delId != null && delId.isNotEmpty) {
      _selectedTargetKey = 'del:$delId';
    }
    if (resetCamera) {
      _userAdjustedCamera = false;
      _lastAutoFittedSignature = null;
    }
    if (delId != null && delId.isNotEmpty) {
      Future<void>.microtask(() => _ensureDeliveryLoaded(delId));
    }
  }

  Future<void> _initialSync() async {
    if (!mounted) return;
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshCurrentDelivery(silent: true),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(silent: true),
    ]);
    final delId = widget.initialDeliveryId?.trim();
    if (delId != null && delId.isNotEmpty) {
      await _ensureDeliveryLoaded(delId);
    }
  }

  Future<void> _handleRefresh() async {
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).reconnectRealtime(),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(),
    ]);
    final delId = widget.initialDeliveryId?.trim();
    if (delId != null && delId.isNotEmpty) {
      await _ensureDeliveryLoaded(delId, force: true);
    }
  }

  Future<void> _ensureDeliveryLoaded(
    String deliveryId, {
    bool force = false,
  }) async {
    final cleanId = deliveryId.trim();
    if (cleanId.isEmpty) return;
    final current = ref.read(deliveryProvider).currentDelivery;
    if (!force && current?.deliveryId == cleanId) return;
    if (!force && _fetchedDeliveriesById.containsKey(cleanId)) return;
    if (_fetchingDeliveryIds.contains(cleanId)) return;

    _fetchingDeliveryIds.add(cleanId);
    try {
      final fetched = await ref
          .read(deliveryProvider.notifier)
          .fetchOwnedDeliveryById(cleanId);
      if (mounted && fetched != null) {
        setState(() {
          _fetchedDeliveriesById[cleanId] = fetched;
        });
      }
    } catch (_) {
      // Background prefetch for non-primary active requests should not throw unhandled errors.
    } finally {
      _fetchingDeliveryIds.remove(cleanId);
    }
  }

  bool _isActiveRequest(MedicineRequest req) {
    final normalized = req.status.trim().toLowerCase();
    return normalized != 'fulfilled' &&
        normalized != 'rejected' &&
        normalized != 'cancelled';
  }

  List<_ActiveTrackTarget> _buildActiveTargets({
    required DeliveryState deliveryState,
    required MedicineRequestsState requestsState,
  }) {
    final targets = <_ActiveTrackTarget>[];
    final linkedDeliveryIds = <String>{};
    final current = deliveryState.currentDelivery;
    final terminated = deliveryState.lastTerminatedDelivery;

    final activeRequests = requestsState.requests
        .where(_isActiveRequest)
        .toList();

    for (final req in activeRequests) {
      Delivery? matchedDelivery;
      final reqDeliveryId = req.deliveryId?.trim();
      if (terminated != null &&
          ((reqDeliveryId != null &&
                  reqDeliveryId == terminated.deliveryId) ||
              terminated.medicineRequestId == req.requestId)) {
        continue;
      }
      if (reqDeliveryId != null && reqDeliveryId.isNotEmpty) {
        linkedDeliveryIds.add(reqDeliveryId);
        if (current != null && current.deliveryId == reqDeliveryId) {
          matchedDelivery = current;
        } else {
          matchedDelivery = _fetchedDeliveriesById[reqDeliveryId];
          if (matchedDelivery == null) {
            Future<void>.microtask(() => _ensureDeliveryLoaded(reqDeliveryId));
          }
        }
      } else if (current != null &&
          current.isActive &&
          current.medicineRequestId == req.requestId) {
        matchedDelivery = current;
        linkedDeliveryIds.add(current.deliveryId);
      }

      if (matchedDelivery != null && !matchedDelivery.isActive) {
        continue;
      }

      targets.add(
        _ActiveTrackTarget(
          key: 'req:${req.requestId}',
          label: '${req.medicineName} (${req.requestId})',
          request: req,
          delivery: matchedDelivery,
          deliveryId: reqDeliveryId ?? matchedDelivery?.deliveryId,
        ),
      );
    }

    if (current != null &&
        current.isActive &&
        !linkedDeliveryIds.contains(current.deliveryId)) {
      targets.insert(
        0,
        _ActiveTrackTarget(
          key: 'del:${current.deliveryId}',
          label: current.title.isNotEmpty
              ? current.title
              : 'Delivery ${current.deliveryId}',
          delivery: current,
          deliveryId: current.deliveryId,
        ),
      );
    }

    return targets;
  }

  _ActiveTrackTarget? _resolveSelectedTarget(List<_ActiveTrackTarget> targets) {
    if (targets.isEmpty) return null;

    if (_selectedTargetKey != null) {
      for (final target in targets) {
        if (target.key == _selectedTargetKey) {
          return target;
        }
        if (widget.initialDeliveryId != null &&
            target.deliveryId == widget.initialDeliveryId) {
          return target;
        }
      }
    }

    final initialDelId = widget.initialDeliveryId?.trim();
    if (initialDelId != null && initialDelId.isNotEmpty) {
      for (final target in targets) {
        if (target.deliveryId == initialDelId) {
          return target;
        }
      }
    }

    // Prefer a target with an active drone delivery over an unassigned request.
    for (final target in targets) {
      if (target.delivery != null) {
        return target;
      }
    }
    return targets.first;
  }

  void _syncDroneAnimation({
    required Delivery? delivery,
    required LatLng? nextDronePoint,
  }) {
    if (delivery == null || nextDronePoint == null || !delivery.isActive) {
      _fromDronePoint = null;
      _toDronePoint = null;
      _fromHeadingDeg = null;
      _toHeadingDeg = null;
      _droneMarkerKeyId = null;
      return;
    }

    final nextHeading = (delivery.tracking.heading ?? 0).toDouble();
    if (_droneMarkerKeyId != delivery.deliveryId || _toDronePoint == null) {
      _droneMarkerKeyId = delivery.deliveryId;
      _fromDronePoint = nextDronePoint;
      _toDronePoint = nextDronePoint;
      _fromHeadingDeg = nextHeading;
      _toHeadingDeg = nextHeading;
      return;
    }

    final moved =
        (_toDronePoint!.latitude - nextDronePoint.latitude).abs() > 1e-7 ||
        (_toDronePoint!.longitude - nextDronePoint.longitude).abs() > 1e-7 ||
        ((_toHeadingDeg ?? 0) - nextHeading).abs() > 0.5;
    if (moved) {
      _fromDronePoint = _toDronePoint;
      _toDronePoint = nextDronePoint;
      _fromHeadingDeg = _toHeadingDeg ?? nextHeading;
      _toHeadingDeg = nextHeading;
    }
  }

  List<LatLng> _collectFitPoints({
    required List<LatLng> routeLatLngs,
    required LatLng? dronePoint,
    required LatLng? destPoint,
  }) {
    final points = <LatLng>[...routeLatLngs];
    if (dronePoint != null) points.add(dronePoint);
    if (destPoint != null) points.add(destPoint);
    return points;
  }

  bool _hasDistinctBounds(List<LatLng> points) {
    if (points.length < 2) return false;
    final first = points.first;
    return points.any(
      (p) =>
          (p.latitude - first.latitude).abs() > 1e-5 ||
          (p.longitude - first.longitude).abs() > 1e-5,
    );
  }

  void _fitCameraToPoints(List<LatLng> points) {
    if (!_mapReady || points.isEmpty) return;
    if (_hasDistinctBounds(points)) {
      _mapController.fitCamera(
        CameraFit.bounds(
          bounds: LatLngBounds.fromPoints(points),
          padding: const EdgeInsets.all(56),
          maxZoom: 16.5,
        ),
      );
    } else {
      _mapController.move(points.first, 15.0);
    }
  }

  void _zoomBy(double delta) {
    if (!_mapReady) return;
    final cam = _mapController.camera;
    final targetZoom = (cam.zoom + delta).clamp(3.0, 18.0);
    setState(() {
      _userAdjustedCamera = true;
    });
    _mapController.move(cam.center, targetZoom);
  }

  void _scheduleAutoCameraFit({
    required String selectionId,
    required List<LatLng> points,
  }) {
    if (points.isEmpty || _userAdjustedCamera) return;
    final signature =
        '$selectionId:${points.length}:${points.first.latitude.toStringAsFixed(4)},${points.last.longitude.toStringAsFixed(4)}';
    if (_lastAutoFittedSignature == signature) return;
    _lastAutoFittedSignature = signature;

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _userAdjustedCamera) return;
      _fitCameraToPoints(points);
    });
  }

  String _connectionLabel(SocketConnectionStatus status, bool isDemo) {
    if (status == SocketConnectionStatus.connected) {
      return isDemo ? 'Demo Stream' : 'Live Connected';
    }
    return 'Reconnecting...';
  }

  @override
  Widget build(BuildContext context) {
    final isDemo = ref.watch(isDemoModeProvider);
    final deliveryState = ref.watch(deliveryProvider);
    final requestsState = ref.watch(medicineRequestsProvider);
    final tileProvider = ref.watch(mapTileProviderProvider);

    final activeTargets = _buildActiveTargets(
      deliveryState: deliveryState,
      requestsState: requestsState,
    );
    final selectedTarget = _resolveSelectedTarget(activeTargets);

    Delivery? terminatedDelivery;
    if (selectedTarget == null) {
      final delId = widget.initialDeliveryId?.trim();
      if (delId != null && delId.isNotEmpty) {
        final fetched = _fetchedDeliveriesById[delId];
        if (fetched != null && !fetched.isActive) {
          terminatedDelivery = fetched;
        }
      }
      terminatedDelivery ??= deliveryState.lastTerminatedDelivery;
    }

    final initialLoading =
        selectedTarget == null &&
        terminatedDelivery == null &&
        ((!deliveryState.hasLoadedCurrent && deliveryState.isLoadingCurrent) ||
            (!requestsState.hasLoaded && requestsState.isLoading));

    return Scaffold(
      appBar: AppBar(
        title: const Text('Track Delivery'),
        actions: <Widget>[
          if (isDemo)
            const Padding(
              padding: EdgeInsets.only(right: 6),
              child: Center(child: DemoModeBadge(label: 'DEMO DATA')),
            ),
          IconButton(
            key: const Key('track-refresh-button'),
            tooltip: 'Refresh tracking',
            onPressed: _handleRefresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: initialLoading
          ? const AppLoadingView(message: 'Loading live delivery tracking...')
          : Column(
              children: <Widget>[
                if (deliveryState.socketStatus !=
                    SocketConnectionStatus.connected)
                  _ConnectionStatusBanner(
                    onRetry: () {
                      ref.read(deliveryProvider.notifier).reconnectRealtime();
                    },
                  ),
                if (activeTargets.length > 1)
                  _ActiveRequestSelector(
                    targets: activeTargets,
                    selectedKey: selectedTarget?.key,
                    onSelect: (target) {
                      setState(() {
                        _selectedTargetKey = target.key;
                        _userAdjustedCamera = false;
                        _lastAutoFittedSignature = null;
                      });
                      if (target.deliveryId != null) {
                        _ensureDeliveryLoaded(target.deliveryId!);
                      }
                    },
                  ),
                Expanded(
                  child: _buildMainBody(
                    context: context,
                    isDemo: isDemo,
                    deliveryState: deliveryState,
                    requestsState: requestsState,
                    selectedTarget: selectedTarget,
                    terminatedDelivery: terminatedDelivery,
                    tileProvider: tileProvider,
                  ),
                ),
              ],
            ),
    );
  }

  Widget _buildMainBody({
    required BuildContext context,
    required bool isDemo,
    required DeliveryState deliveryState,
    required MedicineRequestsState requestsState,
    required _ActiveTrackTarget? selectedTarget,
    required Delivery? terminatedDelivery,
    required TileProvider? tileProvider,
  }) {
    if (selectedTarget == null && terminatedDelivery == null) {
      if (deliveryState.currentError != null &&
          deliveryState.currentError!.isNotEmpty) {
        return ListView(
          padding: const EdgeInsets.all(16),
          children: <Widget>[
            AppErrorBanner(
              message: deliveryState.currentError!,
              onRetry: _handleRefresh,
            ),
            const SizedBox(height: 16),
            _NoActiveDeliveryCard(
              onMyRequests: () => context.go(AppRoutes.myRequests),
              onRequestMedicine: () => context.push(AppRoutes.requestMedicine),
            ),
          ],
        );
      }

      return ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          _NoActiveDeliveryCard(
            onMyRequests: () => context.go(AppRoutes.myRequests),
            onRequestMedicine: () => context.push(AppRoutes.requestMedicine),
          ),
        ],
      );
    }

    final displayDelivery = selectedTarget?.delivery ?? terminatedDelivery;
    final displayRequest = selectedTarget?.request;
    final isTerminated =
        displayDelivery != null && !displayDelivery.isActive;

    // Case B: Active medicine request without an assigned delivery yet.
    if (displayDelivery == null && displayRequest != null) {
      return _UnassignedRequestView(
        request: displayRequest,
        connectionStatus: deliveryState.socketStatus,
        isDemo: isDemo,
        connectionLabel: _connectionLabel(deliveryState.socketStatus, isDemo),
        onViewRequestDetails: () {
          context.push(AppRoutes.requestDetails(displayRequest.requestId));
        },
      );
    }

    final delivery = displayDelivery!;
    final trail = deliveryState
        .trailForDelivery(delivery)
        .map((p) => LatLng(p.lat, p.lng))
        .toList(growable: false);
    final destPoint = delivery.destination.hasValidCoordinates
        ? LatLng(delivery.destination.lat!, delivery.destination.lng!)
        : null;

    final hasUsableDroneGps =
        delivery.isActive &&
        delivery.tracking.hasValidCoordinates &&
        (delivery.tracking.state == TrackingState.live ||
            delivery.tracking.state == TrackingState.stale);
    final dronePoint = hasUsableDroneGps
        ? LatLng(delivery.tracking.lat!, delivery.tracking.lng!)
        : null;

    _syncDroneAnimation(delivery: delivery, nextDronePoint: dronePoint);

    final fitPoints = _collectFitPoints(
      routeLatLngs: trail,
      dronePoint: dronePoint,
      destPoint: destPoint,
    );

    if (_mapReady && fitPoints.isNotEmpty) {
      _scheduleAutoCameraFit(
        selectionId: delivery.deliveryId,
        points: fitPoints,
      );
    }

    final isStale =
        delivery.isActive && delivery.tracking.state == TrackingState.stale;
    final isGpsUnavailable =
        delivery.isActive && delivery.tracking.state == TrackingState.offline;

    final startPoint = trail.length >= 2 ? trail.first : null;
    final lastUpdatedAt =
        delivery.tracking.updatedAt ??
        delivery.completedAt ??
        delivery.cancelledAt ??
        delivery.updatedAt;

    return Column(
      children: <Widget>[
        Expanded(
          child: Stack(
            children: <Widget>[
              if (fitPoints.isNotEmpty)
                FlutterMap(
                  mapController: _mapController,
                  options: MapOptions(
                    initialCenter: dronePoint ?? destPoint ?? trail.first,
                    initialZoom: 15,
                    minZoom: 3,
                    maxZoom: 18,
                    onMapReady: () {
                      _mapReady = true;
                      if (fitPoints.isNotEmpty && !_userAdjustedCamera) {
                        _fitCameraToPoints(fitPoints);
                      }
                    },
                    onPositionChanged: (camera, hasGesture) {
                      if (hasGesture) {
                        _userAdjustedCamera = true;
                      }
                    },
                  ),
                  children: <Widget>[
                    TileLayer(
                      urlTemplate:
                          'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                      userAgentPackageName: 'com.medicopter.patient_app',
                      tileProvider: tileProvider,
                    ),
                    if (trail.length >= 2)
                      PolylineLayer(
                        polylines: <Polyline>[
                          Polyline(
                            points: trail,
                            strokeWidth: 4,
                            color: AppColors.infoBlue,
                          ),
                        ],
                      ),
                    _buildAnimatedMarkerLayer(
                      startPoint: startPoint,
                      destPoint: destPoint,
                      destLabel: delivery.destination.name,
                      dronePoint: dronePoint,
                      isLive: delivery.tracking.state == TrackingState.live,
                      isTerminated: isTerminated,
                    ),
                  ],
                )
              else
                _MapCoordinatesUnavailableView(
                  isTerminated: isTerminated,
                  status: delivery.status,
                ),
              // Status / warning overlay banners on top of the map.
              Positioned(
                top: 12,
                left: 12,
                right: fitPoints.isNotEmpty ? 68 : 12,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: <Widget>[
                    if (isTerminated)
                      _MapOverlayBanner(
                        icon: delivery.status == 'completed'
                            ? Icons.check_circle_outline
                            : Icons.cancel_outlined,
                        backgroundColor: delivery.status == 'completed'
                            ? AppColors.liveGreenSoft
                            : AppColors.medicalRedSoft,
                        borderColor: delivery.status == 'completed'
                            ? AppColors.liveGreenBorder
                            : AppColors.medicalRedBorder,
                        foregroundColor: delivery.status == 'completed'
                            ? AppColors.liveGreen
                            : AppColors.medicalRed,
                        title: delivery.status == 'completed'
                            ? 'Delivery Completed'
                            : 'Delivery Cancelled',
                        subtitle: delivery.status == 'completed'
                            ? 'Live tracking has stopped because your medicine was delivered.'
                            : 'Live tracking has stopped because this delivery was cancelled.',
                      )
                    else if (isStale)
                      _MapOverlayBanner(
                        icon: Icons.schedule_rounded,
                        backgroundColor: AppColors.staleAmberSoft,
                        borderColor: AppColors.staleAmberBorder,
                        foregroundColor: AppColors.staleAmber,
                        title: 'Location not updated recently',
                        subtitle: lastUpdatedAt != null
                            ? 'Last location update: ${formatTimeOnly(lastUpdatedAt)} (${formatRelativeUpdate(lastUpdatedAt)})'
                            : 'Waiting for a fresh GPS signal from the drone.',
                      )
                    else if (isGpsUnavailable && fitPoints.isNotEmpty)
                      const _MapOverlayBanner(
                        icon: Icons.gps_off_rounded,
                        backgroundColor: AppColors.surface,
                        borderColor: AppColors.border,
                        foregroundColor: AppColors.textPrimary,
                        title: 'Drone location is currently unavailable',
                        subtitle:
                            'Destination shown below. Live GPS marker will appear once telemetry arrives.',
                      ),
                  ],
                ),
              ),
              if (fitPoints.isNotEmpty)
                Positioned(
                  top: 12,
                  right: 12,
                  child: Column(
                    children: <Widget>[
                      _MapControlButton(
                        key: const Key('map-recenter-button'),
                        tooltip: 'Recenter map',
                        icon: Icons.my_location_rounded,
                        onPressed: () {
                          setState(() {
                            _userAdjustedCamera = false;
                          });
                          if (!_mapReady) return;
                          if (dronePoint != null && destPoint == null) {
                            _mapController.move(dronePoint, 15.5);
                          } else {
                            _fitCameraToPoints(fitPoints);
                          }
                        },
                      ),
                      const SizedBox(height: 8),
                      _MapControlButton(
                        key: const Key('map-fit-route-button'),
                        tooltip: 'Fit route to map',
                        icon: Icons.fit_screen_rounded,
                        onPressed: () {
                          setState(() {
                            _userAdjustedCamera = false;
                          });
                          _fitCameraToPoints(fitPoints);
                        },
                      ),
                      const SizedBox(height: 8),
                      _MapControlButton(
                        key: const Key('map-zoom-in-button'),
                        tooltip: 'Zoom in',
                        icon: Icons.add,
                        onPressed: () => _zoomBy(1.0),
                      ),
                      const SizedBox(height: 8),
                      _MapControlButton(
                        key: const Key('map-zoom-out-button'),
                        tooltip: 'Zoom out',
                        icon: Icons.remove,
                        onPressed: () => _zoomBy(-1.0),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
        _DeliveryBottomInfoPanel(
          delivery: delivery,
          request: displayRequest,
          lastUpdatedAt: lastUpdatedAt,
          connectionLabel: _connectionLabel(deliveryState.socketStatus, isDemo),
          isConnected:
              deliveryState.socketStatus == SocketConnectionStatus.connected,
          isTerminated: isTerminated,
          hasRouteTrail: trail.length >= 2,
          onViewDetails: () {
            context.push(AppRoutes.deliveryDetails(delivery.deliveryId));
          },
          onDismissTerminated: isTerminated
              ? () {
                  ref.read(deliveryProvider.notifier).dismissLastTerminatedDelivery();
                }
              : null,
        ),
      ],
    );
  }

  Widget _buildAnimatedMarkerLayer({
    required LatLng? startPoint,
    required LatLng? destPoint,
    required String destLabel,
    required LatLng? dronePoint,
    required bool isLive,
    required bool isTerminated,
  }) {
    List<Marker> staticMarkers() => <Marker>[
      if (startPoint != null)
        Marker(
          point: startPoint,
          width: 100,
          height: 72,
          alignment: Alignment.topCenter,
          child: const StartMapMarker(label: 'Start'),
        ),
      if (destPoint != null)
        Marker(
          point: destPoint,
          width: 164,
          height: 84,
          alignment: Alignment.topCenter,
          child: DestinationMapMarker(label: destLabel),
        ),
    ];

    if (dronePoint == null || isTerminated) {
      return MarkerLayer(markers: staticMarkers());
    }

    final fromPt = _fromDronePoint ?? dronePoint;
    final fromH = _fromHeadingDeg ?? 0.0;
    final toH = _toHeadingDeg ?? fromH;
    final deltaH = ((toH - fromH + 540) % 360) - 180;

    return TweenAnimationBuilder<double>(
      key: ValueKey<String>(
        'drone:${dronePoint.latitude.toStringAsFixed(5)},${dronePoint.longitude.toStringAsFixed(5)}',
      ),
      tween: Tween<double>(begin: 0, end: 1),
      duration: const Duration(milliseconds: 420),
      curve: Curves.easeOutCubic,
      builder: (context, t, _) {
        final currentLat =
            fromPt.latitude + (dronePoint.latitude - fromPt.latitude) * t;
        final currentLng =
            fromPt.longitude + (dronePoint.longitude - fromPt.longitude) * t;
        final currentHeading = (fromH + deltaH * t).round();

        return MarkerLayer(
          markers: <Marker>[
            ...staticMarkers(),
            Marker(
              point: LatLng(currentLat, currentLng),
              width: 112,
              height: 96,
              alignment: Alignment.center,
              child: DroneMapMarker(isLive: isLive, heading: currentHeading),
            ),
          ],
        );
      },
    );
  }
}

class _ConnectionStatusBanner extends StatelessWidget {
  const _ConnectionStatusBanner({required this.onRetry});

  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: const BoxDecoration(
        color: AppColors.staleAmberSoft,
        border: Border(bottom: BorderSide(color: AppColors.staleAmberBorder)),
      ),
      child: Row(
        children: <Widget>[
          const Icon(
            Icons.sync_rounded,
            size: 16,
            color: AppColors.staleAmber,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Reconnecting...',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: AppColors.textPrimary,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          TextButton(
            onPressed: onRetry,
            style: TextButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              minimumSize: const Size(0, 30),
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            child: const Text('Retry'),
          ),
        ],
      ),
    );
  }
}

class _ActiveRequestSelector extends StatelessWidget {
  const _ActiveRequestSelector({
    required this.targets,
    required this.selectedKey,
    required this.onSelect,
  });

  final List<_ActiveTrackTarget> targets;
  final String? selectedKey;
  final ValueChanged<_ActiveTrackTarget> onSelect;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
      decoration: const BoxDecoration(
        color: AppColors.surface,
        border: Border(bottom: BorderSide(color: AppColors.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: targets
              .map((target) {
                final selected = target.key == selectedKey;
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    key: Key('track-selector-${target.key}'),
                    label: Text(target.label),
                    selected: selected,
                    onSelected: (_) => onSelect(target),
                  ),
                );
              })
              .toList(growable: false),
        ),
      ),
    );
  }
}

class _NoActiveDeliveryCard extends StatelessWidget {
  const _NoActiveDeliveryCard({
    required this.onMyRequests,
    required this.onRequestMedicine,
  });

  final VoidCallback onMyRequests;
  final VoidCallback onRequestMedicine;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Container(
              width: 60,
              height: 60,
              decoration: BoxDecoration(
                color: AppColors.surfaceSubtle,
                borderRadius: BorderRadius.circular(16),
              ),
              child: const Icon(
                Icons.location_searching_rounded,
                size: 30,
                color: AppColors.textMuted,
              ),
            ),
            const SizedBox(height: 16),
            Text(
              'No active delivery',
              style: Theme.of(context).textTheme.titleMedium,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(
              'Your live delivery location will appear here once your medicine request is assigned.',
              style: Theme.of(context).textTheme.bodyMedium,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 22),
            PrimaryActionButton(
              label: 'My Requests',
              icon: Icons.list_alt_outlined,
              onPressed: onMyRequests,
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: onRequestMedicine,
              icon: const Icon(Icons.add_circle_outline, size: 18),
              label: const Text('Request Medicine'),
            ),
          ],
        ),
      ),
    );
  }
}

class _UnassignedRequestView extends StatelessWidget {
  const _UnassignedRequestView({
    required this.request,
    required this.connectionStatus,
    required this.isDemo,
    required this.connectionLabel,
    required this.onViewRequestDetails,
  });

  final MedicineRequest request;
  final SocketConnectionStatus connectionStatus;
  final bool isDemo;
  final String connectionLabel;
  final VoidCallback onViewRequestDetails;

  @override
  Widget build(BuildContext context) {
    final normalized = request.status.trim().toLowerCase();
    final stepIndex = switch (normalized) {
      'pending_review' => 0,
      'under_review' => 1,
      'approved' => 2,
      _ => 0,
    };

    const steps = <String>[
      'Request Submitted',
      'Preparing Medicine',
      'Request Accepted',
      'Drone Assigned',
    ];

    return Column(
      children: <Widget>[
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: <Widget>[
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(18),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Row(
                        children: <Widget>[
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              color: AppColors.infoBlueSoft,
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: const Icon(
                              Icons.medication_outlined,
                              color: AppColors.infoBlue,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                                Text(
                                  request.medicineHeading,
                                  style: Theme.of(context).textTheme.titleMedium,
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  'Live map activates after drone assignment',
                                  style: Theme.of(context).textTheme.bodySmall,
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      Text(
                        'Your request has not been assigned to a drone yet. No live GPS coordinates are available until dispatch assignment.',
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                      const SizedBox(height: 16),
                      ...List<Widget>.generate(steps.length, (i) {
                        final done = i < stepIndex;
                        final current = i == stepIndex;
                        final color = current || done
                            ? AppColors.infoBlue
                            : AppColors.border;
                        return Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Row(
                            children: <Widget>[
                              Icon(
                                done
                                    ? Icons.check_circle
                                    : current
                                    ? Icons.radio_button_checked
                                    : Icons.radio_button_unchecked,
                                size: 20,
                                color: color,
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  steps[i],
                                  style: Theme.of(context)
                                      .textTheme
                                      .bodyMedium
                                      ?.copyWith(
                                        fontWeight: current
                                            ? FontWeight.w700
                                            : FontWeight.w500,
                                        color: current || done
                                            ? AppColors.textPrimary
                                            : AppColors.textMuted,
                                      ),
                                ),
                              ),
                            ],
                          ),
                        );
                      }),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
        _DeliveryBottomInfoPanel(
          request: request,
          lastUpdatedAt: request.updatedAt ?? request.createdAt,
          connectionLabel: connectionLabel,
          isConnected: connectionStatus == SocketConnectionStatus.connected,
          isTerminated: false,
          hasRouteTrail: false,
          onViewDetails: onViewRequestDetails,
          detailsButtonLabel: 'View Request Details',
        ),
      ],
    );
  }
}

class _MapCoordinatesUnavailableView extends StatelessWidget {
  const _MapCoordinatesUnavailableView({
    required this.isTerminated,
    required this.status,
  });

  final bool isTerminated;
  final String status;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      color: AppColors.background,
      padding: const EdgeInsets.all(16),
      alignment: Alignment.center,
      child: SingleChildScrollView(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Card(
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  const Icon(
                    Icons.gps_off_rounded,
                    size: 30,
                    color: AppColors.textMuted,
                  ),
                  const SizedBox(height: 10),
                  Text(
                    isTerminated
                        ? (status == 'completed'
                              ? 'Delivery Completed'
                              : 'Delivery Cancelled')
                        : 'Drone location is currently unavailable',
                    style: Theme.of(context).textTheme.titleMedium,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 6),
                  Text(
                    isTerminated
                        ? 'Live GPS tracking has ended for this delivery.'
                        : 'Live coordinates will appear here as soon as the drone sends its GPS position.',
                    style: Theme.of(context).textTheme.bodyMedium,
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _MapOverlayBanner extends StatelessWidget {
  const _MapOverlayBanner({
    required this.icon,
    required this.backgroundColor,
    required this.borderColor,
    required this.foregroundColor,
    required this.title,
    required this.subtitle,
  });

  final IconData icon;
  final Color backgroundColor;
  final Color borderColor;
  final Color foregroundColor;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: backgroundColor,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: borderColor),
          boxShadow: const <BoxShadow>[
            BoxShadow(
              color: Color(0x140F172A),
              blurRadius: 8,
              offset: Offset(0, 2),
            ),
          ],
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Icon(icon, size: 18, color: foregroundColor),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    title,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: foregroundColor,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    subtitle,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _MapControlButton extends StatelessWidget {
  const _MapControlButton({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: Material(
        color: AppColors.surface,
        elevation: 2,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: const BorderSide(color: AppColors.border),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onPressed,
          child: SizedBox(
            width: 40,
            height: 40,
            child: Icon(icon, size: 20, color: AppColors.textPrimary),
          ),
        ),
      ),
    );
  }
}

class _DeliveryBottomInfoPanel extends StatelessWidget {
  const _DeliveryBottomInfoPanel({
    this.delivery,
    this.request,
    required this.lastUpdatedAt,
    required this.connectionLabel,
    required this.isConnected,
    required this.isTerminated,
    required this.hasRouteTrail,
    required this.onViewDetails,
    this.onDismissTerminated,
    this.detailsButtonLabel = 'View Delivery Details',
  });

  final Delivery? delivery;
  final MedicineRequest? request;
  final DateTime? lastUpdatedAt;
  final String connectionLabel;
  final bool isConnected;
  final bool isTerminated;
  final bool hasRouteTrail;
  final VoidCallback onViewDetails;
  final VoidCallback? onDismissTerminated;
  final String detailsButtonLabel;

  @override
  Widget build(BuildContext context) {
    final screenHeight = MediaQuery.sizeOf(context).height;
    final maxPanelHeight = math.min(
      280.0,
      math.max(210.0, screenHeight * 0.45),
    );

    final statusLabel = delivery != null
        ? trackDeliveryStatusLabel(delivery!.status)
        : trackRequestStatusLabel(request!.status);

    final requestId =
        delivery?.medicineRequestId ?? request?.requestId ?? delivery!.deliveryId;

    final destinationLabel = delivery != null
        ? delivery!.destination.name
        : request!.formattedDestination;

    final droneLabel = delivery?.droneLabel?.trim();
    final updatedText = lastUpdatedAt != null
        ? '${formatTimeOnly(lastUpdatedAt)} (${formatRelativeUpdate(lastUpdatedAt)})'
        : 'Awaiting update';

    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: maxPanelHeight),
      child: Container(
        width: double.infinity,
        decoration: const BoxDecoration(
          color: AppColors.surface,
          border: Border(top: BorderSide(color: AppColors.border)),
          boxShadow: <BoxShadow>[
            BoxShadow(
              color: Color(0x0D0F172A),
              blurRadius: 10,
              offset: Offset(0, -3),
            ),
          ],
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: <Widget>[
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          requestId,
                          style: Theme.of(context).textTheme.bodySmall?.copyWith(
                            fontWeight: FontWeight.w600,
                            color: AppColors.textMuted,
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 1),
                        Text(
                          request?.medicineHeading ??
                              delivery?.title ??
                              'Medicine Delivery',
                          style: Theme.of(context).textTheme.titleMedium,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  _TrackStatusPill(
                    label: statusLabel,
                    isTerminated: isTerminated,
                    isCancelled:
                        delivery?.status == 'cancelled' ||
                        request?.status == 'cancelled' ||
                        request?.status == 'rejected',
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Row(
                children: <Widget>[
                  const Icon(
                    Icons.place_outlined,
                    size: 16,
                    color: AppColors.textMuted,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      destinationLabel,
                      style: Theme.of(context).textTheme.bodySmall,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: <Widget>[
                  if (droneLabel != null && droneLabel.isNotEmpty)
                    _InfoChip(
                      icon: Icons.flight_outlined,
                      label: 'Drone: $droneLabel',
                    ),
                  _InfoChip(
                    icon: Icons.access_time_rounded,
                    label: 'Updated: $updatedText',
                  ),
                  _InfoChip(
                    icon: isConnected
                        ? Icons.wifi_rounded
                        : Icons.sync_problem_rounded,
                    label: connectionLabel,
                    highlightColor: isConnected
                        ? AppColors.liveGreen
                        : AppColors.staleAmber,
                  ),
                  if (hasRouteTrail)
                    const _InfoChip(
                      icon: Icons.route_rounded,
                      label: 'Route Active',
                      highlightColor: AppColors.infoBlue,
                    ),
                ],
              ),
              const SizedBox(height: 8),
              Row(
                children: <Widget>[
                  Expanded(
                    child: OutlinedButton.icon(
                      key: const Key('track-view-details-button'),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(0, 38),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 6,
                        ),
                      ),
                      onPressed: onViewDetails,
                      icon: const Icon(Icons.info_outline, size: 18),
                      label: Text(detailsButtonLabel),
                    ),
                  ),
                  if (onDismissTerminated != null) ...<Widget>[
                    const SizedBox(width: 10),
                    TextButton(
                      key: const Key('track-dismiss-completed-button'),
                      onPressed: onDismissTerminated,
                      child: const Text('Dismiss'),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TrackStatusPill extends StatelessWidget {
  const _TrackStatusPill({
    required this.label,
    required this.isTerminated,
    required this.isCancelled,
  });

  final String label;
  final bool isTerminated;
  final bool isCancelled;

  @override
  Widget build(BuildContext context) {
    final bg = isCancelled
        ? AppColors.medicalRedSoft
        : isTerminated
        ? AppColors.liveGreenSoft
        : AppColors.infoBlueSoft;
    final border = isCancelled
        ? AppColors.medicalRedBorder
        : isTerminated
        ? AppColors.liveGreenBorder
        : AppColors.infoBlueBorder;
    final fg = isCancelled
        ? AppColors.medicalRed
        : isTerminated
        ? AppColors.liveGreen
        : AppColors.infoBlue;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: border),
      ),
      child: Text(
        label,
        style: Theme.of(context).textTheme.bodySmall?.copyWith(
          color: fg,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}

class _InfoChip extends StatelessWidget {
  const _InfoChip({
    required this.icon,
    required this.label,
    this.highlightColor,
  });

  final IconData icon;
  final String label;
  final Color? highlightColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: AppColors.background,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Icon(
            icon,
            size: 14,
            color: highlightColor ?? AppColors.textMuted,
          ),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: highlightColor ?? AppColors.textSecondary,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
