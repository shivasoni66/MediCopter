import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/delivery.dart';
import '../../navigation/app_router.dart';
import '../../state/delivery_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/map_markers.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

final mapTileProviderProvider = Provider<TileProvider?>((ref) => null);

class LiveTrackingScreen extends ConsumerStatefulWidget {
  const LiveTrackingScreen({super.key});

  @override
  ConsumerState<LiveTrackingScreen> createState() => _LiveTrackingScreenState();
}

class _LiveTrackingScreenState extends ConsumerState<LiveTrackingScreen> {
  final MapController _mapController = MapController();
  bool _followDrone = true;
  bool _mapReady = false;
  LatLng? _animFromLatLng;
  LatLng? _animTargetLatLng;
  int _animRevision = 0;

  @override
  void dispose() {
    _mapController.dispose();
    super.dispose();
  }

  LatLng? _focusTarget(Delivery? delivery) {
    if (delivery == null) return null;
    if (delivery.tracking.hasValidCoordinates) {
      return LatLng(delivery.tracking.lat!, delivery.tracking.lng!);
    }
    if (delivery.destination.hasValidCoordinates) {
      return LatLng(delivery.destination.lat!, delivery.destination.lng!);
    }
    return null;
  }

  void _recenter(Delivery? delivery) {
    final target = _focusTarget(delivery);
    if (target == null || !_mapReady) return;
    setState(() => _followDrone = true);
    _mapController.move(target, _mapController.camera.zoom);
  }

  void _adjustZoom(double delta) {
    if (!_mapReady) return;
    final nextZoom = (_mapController.camera.zoom + delta).clamp(4.0, 18.0);
    _mapController.move(_mapController.camera.center, nextZoom);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<DeliveryState>(deliveryProvider, (prev, next) {
      final prevTrack = prev?.currentDelivery?.tracking;
      final nextTrack = next.currentDelivery?.tracking;
      if (nextTrack != null && nextTrack.hasValidCoordinates) {
        final nextPoint = LatLng(nextTrack.lat!, nextTrack.lng!);
        if (_animTargetLatLng == null) {
          _animFromLatLng = nextPoint;
          _animTargetLatLng = nextPoint;
        } else if (_animTargetLatLng!.latitude != nextPoint.latitude ||
            _animTargetLatLng!.longitude != nextPoint.longitude) {
          _animFromLatLng = _animTargetLatLng;
          _animTargetLatLng = nextPoint;
          _animRevision++;
        }
        final coordsChanged =
            prevTrack == null ||
            !prevTrack.hasValidCoordinates ||
            prevTrack.lat != nextTrack.lat ||
            prevTrack.lng != nextTrack.lng;
        if (_followDrone && _mapReady && coordsChanged) {
          _mapController.move(nextPoint, _mapController.camera.zoom);
        }
      } else {
        _animFromLatLng = null;
        _animTargetLatLng = null;
      }
    });

    final deliveryState = ref.watch(deliveryProvider);
    final delivery = deliveryState.currentDelivery;
    final isDemoMode = ref.watch(isDemoModeProvider);
    final tileProvider = ref.watch(mapTileProviderProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Live Delivery Tracking'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: DemoModeBadge(label: 'DEMO'),
            ),
          IconButton(
            tooltip: 'Refresh tracking',
            icon: const Icon(Icons.refresh),
            onPressed: () {
              ref.read(deliveryProvider.notifier).reconnectRealtime();
            },
          ),
        ],
      ),
      body: delivery == null
          ? Padding(
              padding: const EdgeInsets.all(20),
              child: Center(
                child: AppEmptyView(
                  icon: Icons.location_off_outlined,
                  title: 'No active delivery to track',
                  message: 'Live tracking becomes active when a medical delivery is assigned to your account.',
                  actionLabel: 'Back to Home',
                  onAction: () {
                    if (context.canPop()) {
                      context.pop();
                    } else {
                      context.go(AppRoutes.home);
                    }
                  },
                ),
              ),
            )
          : _buildTrackingBody(
              context,
              delivery,
              deliveryState,
              tileProvider,
              isDemoMode,
            ),
    );
  }

  Widget _buildTrackingBody(
    BuildContext context,
    Delivery delivery,
    DeliveryState deliveryState,
    TileProvider? tileProvider,
    bool isDemoMode,
  ) {
    final tracking = delivery.tracking;
    final destination = delivery.destination;
    final initialFocus = _focusTarget(delivery);
    if (initialFocus == null) {
      _mapReady = false;
    }

    final markers = <Marker>[];
    if (destination.hasValidCoordinates) {
      markers.add(
        Marker(
          point: LatLng(destination.lat!, destination.lng!),
          width: 156,
          height: 86,
          alignment: Alignment.topCenter,
          child: DestinationMapMarker(label: destination.name),
        ),
      );
    }
    if (tracking.hasValidCoordinates) {
      final targetPoint = LatLng(tracking.lat!, tracking.lng!);
      _animFromLatLng ??= targetPoint;
      _animTargetLatLng ??= targetPoint;
    } else {
      _animFromLatLng = null;
      _animTargetLatLng = null;
    }

    String? stateBannerMessage;
    if (tracking.state == TrackingState.stale) {
      stateBannerMessage =
          'Location may be outdated. Last update ${formatRelativeUpdate(tracking.updatedAt)}.';
    } else if (tracking.state == TrackingState.offline) {
      stateBannerMessage = tracking.hasValidCoordinates
          ? 'Drone connection unavailable. Showing last received location (${formatRelativeUpdate(tracking.updatedAt)}).'
          : 'Drone connection unavailable. Waiting for a valid live GPS fix.';
    }

    return Column(
      children: <Widget>[
        if (isDemoMode)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: const BoxDecoration(
              color: AppColors.staleAmberSoft,
              border: Border(
                bottom: BorderSide(color: AppColors.staleAmberBorder),
              ),
            ),
            child: const Text(
              'DEMO DATA — Simulated drone tracking (not connected to hardware).',
              style: TextStyle(
                color: AppColors.staleAmber,
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
              ),
              textAlign: TextAlign.center,
            ),
          ),
        Expanded(
          child: initialFocus == null
              ? Center(
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(20),
                    child: AppEmptyView(
                      icon: Icons.gps_off_outlined,
                      title: 'GPS location not available yet',
                      message: 'We are waiting for valid location coordinates from your assigned MEDICOPTER.',
                      actionLabel: 'Refresh',
                      onAction: () => ref
                          .read(deliveryProvider.notifier)
                          .refreshCurrentDelivery(),
                    ),
                  ),
                )
              : Stack(
                  children: <Widget>[
                    FlutterMap(
                      mapController: _mapController,
                      options: MapOptions(
                        initialCenter: initialFocus,
                        initialZoom: 14.5,
                        minZoom: 4,
                        maxZoom: 18,
                        onMapReady: () {
                          _mapReady = true;
                        },
                        onMapEvent: (event) {
                          final isUserGestureSource =
                              event.source == MapEventSource.dragStart ||
                              event.source == MapEventSource.onDrag ||
                              event.source ==
                                  MapEventSource.multiFingerGestureStart;
                          if ((event is MapEventMoveStart ||
                                  event is MapEventMove) &&
                              isUserGestureSource) {
                            if (_followDrone) {
                              setState(() => _followDrone = false);
                            }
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
                        MarkerLayer(markers: markers),
                        if (tracking.hasValidCoordinates &&
                            _animFromLatLng != null &&
                            _animTargetLatLng != null)
                          TweenAnimationBuilder<double>(
                            key: ValueKey<int>(_animRevision),
                            tween: Tween<double>(begin: 0, end: 1),
                            duration:
                                (_animFromLatLng!.latitude !=
                                        _animTargetLatLng!.latitude ||
                                    _animFromLatLng!.longitude !=
                                        _animTargetLatLng!.longitude)
                                ? const Duration(milliseconds: 450)
                                : Duration.zero,
                            curve: Curves.easeOutCubic,
                            builder: (context, t, _) {
                              final lat =
                                  _animFromLatLng!.latitude +
                                  (_animTargetLatLng!.latitude -
                                          _animFromLatLng!.latitude) *
                                      t;
                              final lng =
                                  _animFromLatLng!.longitude +
                                  (_animTargetLatLng!.longitude -
                                          _animFromLatLng!.longitude) *
                                      t;
                              return MarkerLayer(
                                markers: <Marker>[
                                  Marker(
                                    point: LatLng(lat, lng),
                                    width: 116,
                                    height: 86,
                                    alignment: Alignment.topCenter,
                                    child: DroneMapMarker(
                                      isLive: tracking.isLive,
                                      heading: tracking.heading,
                                    ),
                                  ),
                                ],
                              );
                            },
                          ),
                      ],
                    ),
                    if (stateBannerMessage != null)
                      Positioned(
                        top: 12,
                        left: 12,
                        right: 12,
                        child: AppErrorBanner(
                          isWarning: true,
                          message: stateBannerMessage,
                        ),
                      ),
                    Positioned(
                      right: 12,
                      bottom: 14,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: <Widget>[
                          _RecenterButton(
                            isFollowing: _followDrone,
                            onPressed: () => _recenter(delivery),
                          ),
                          const SizedBox(height: 8),
                          _MapControlButton(
                            tooltip: 'Zoom in',
                            icon: Icons.add,
                            onPressed: () => _adjustZoom(1),
                          ),
                          const SizedBox(height: 8),
                          _MapControlButton(
                            tooltip: 'Zoom out',
                            icon: Icons.remove,
                            onPressed: () => _adjustZoom(-1),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
        ),
        Container(
          width: double.infinity,
          decoration: const BoxDecoration(
            color: AppColors.surface,
            border: Border(top: BorderSide(color: AppColors.border)),
          ),
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
          child: SafeArea(
            top: false,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: <Widget>[
                    DeliveryStatusBadge(status: delivery.status),
                    TrackingStateBadge(state: tracking.state),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  delivery.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 2),
                Text(
                  'To ${destination.name} • Updated ${formatRelativeUpdate(tracking.updatedAt)}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 4),
                Text(
                  _trackingExplanation(tracking),
                  style: Theme.of(context).textTheme.bodyMedium
                      ?.copyWith(fontSize: 13),
                ),
                const SizedBox(height: 10),
                OutlinedButton.icon(
                  onPressed: () => context.push(
                    AppRoutes.deliveryDetails(delivery.deliveryId),
                  ),
                  icon: const Icon(Icons.receipt_long_outlined, size: 18),
                  label: const Text('View Delivery Details'),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  String _trackingExplanation(DeliveryTracking tracking) {
    if (!tracking.hasValidCoordinates) {
      return 'No GPS location has been received yet.';
    }
    switch (tracking.state) {
      case TrackingState.live:
        return 'Live drone position is actively updating on the map.';
      case TrackingState.stale:
        return 'Showing the last received position. Updates are temporarily delayed.';
      case TrackingState.offline:
        return 'Live GPS signal is paused; map shows the last known position.';
    }
  }
}

class _RecenterButton extends StatelessWidget {
  const _RecenterButton({required this.isFollowing, required this.onPressed});

  final bool isFollowing;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      elevation: 2,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(
          color: isFollowing ? AppColors.medicalRed : AppColors.border,
        ),
      ),
      child: InkWell(
        onTap: onPressed,
        borderRadius: BorderRadius.circular(12),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: isFollowing ? 12 : 14),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Icon(
                  isFollowing ? Icons.my_location : Icons.location_searching,
                  size: 20,
                  color: isFollowing
                      ? AppColors.medicalRed
                      : AppColors.textPrimary,
                ),
                if (!isFollowing) ...<Widget>[
                  const SizedBox(width: 6),
                  const Text(
                    'Recenter',
                    style: TextStyle(
                      color: AppColors.textPrimary,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _MapControlButton extends StatelessWidget {
  const _MapControlButton({
    required this.tooltip,
    required this.icon,
    required this.onPressed,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AppColors.surface,
      elevation: 2,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: AppColors.border),
      ),
      child: IconButton(
        tooltip: tooltip,
        constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
        onPressed: onPressed,
        icon: Icon(icon, color: AppColors.textPrimary),
      ),
    );
  }
}
