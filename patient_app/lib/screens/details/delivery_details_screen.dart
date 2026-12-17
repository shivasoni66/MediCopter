import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/errors/app_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/delivery.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../state/delivery_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/delivery_progress_stepper.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class DeliveryDetailsScreen extends ConsumerStatefulWidget {
  const DeliveryDetailsScreen({super.key, required this.deliveryId});

  final String deliveryId;

  @override
  ConsumerState<DeliveryDetailsScreen> createState() =>
      _DeliveryDetailsScreenState();
}

class _DeliveryDetailsScreenState extends ConsumerState<DeliveryDetailsScreen> {
  Delivery? _delivery;
  bool _isLoading = true;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _loadDelivery();
  }

  Future<void> _loadDelivery() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final fetched = await ref
          .read(deliveryRepositoryProvider)
          .getDeliveryById(widget.deliveryId);
      if (!mounted) return;
      setState(() {
        _delivery = fetched;
        _isLoading = false;
      });
    } on AppException catch (e) {
      if (!mounted) return;
      if (e.requiresSignOut) {
        setState(() {
          _errorMessage = e.message;
          _isLoading = false;
        });
        await ref
            .read(authProvider.notifier)
            .authorizeExistingSession();
        return;
      }
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Unable to load delivery details right now.';
        _isLoading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<DeliveryState>(deliveryProvider, (prev, next) {
      if (prev?.currentDelivery?.deliveryId == widget.deliveryId &&
          next.currentDelivery == null &&
          mounted) {
        _loadDelivery();
      }
    });

    final isDemoMode = ref.watch(isDemoModeProvider);
    final deliveryState = ref.watch(deliveryProvider);
    final liveCurrent = deliveryState.currentDelivery;
    Delivery? historyMatch;
    for (final item in deliveryState.history) {
      if (item.deliveryId == widget.deliveryId) {
        historyMatch = item;
        break;
      }
    }
    final displayDelivery =
        liveCurrent != null && liveCurrent.deliveryId == widget.deliveryId
        ? liveCurrent
        : (historyMatch != null &&
                  (_delivery == null ||
                      historyMatch.status != _delivery!.status)
              ? historyMatch
              : _delivery);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Delivery Details'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
          IconButton(
            tooltip: 'Refresh details',
            icon: const Icon(Icons.refresh),
            onPressed: _loadDelivery,
          ),
        ],
      ),
      body: _buildBody(context, displayDelivery),
    );
  }

  Widget _buildBody(BuildContext context, Delivery? delivery) {
    if (_isLoading && delivery == null) {
      return const AppLoadingView(message: 'Loading delivery details...');
    }

    if (_errorMessage != null && delivery == null) {
      return Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: AppEmptyView(
            icon: Icons.error_outline,
            title: 'Delivery unavailable',
            message: _errorMessage!,
            actionLabel: 'Try Again',
            onAction: _loadDelivery,
          ),
        ),
      );
    }

    if (delivery == null) {
      return const Center(
        child: SingleChildScrollView(
          padding: EdgeInsets.all(20),
          child: AppEmptyView(
            icon: Icons.inventory_2_outlined,
            title: 'Delivery not found',
            message: 'This delivery could not be found in your account.',
          ),
        ),
      );
    }

    final timeline = List<DeliveryTimelineEntry>.from(
      delivery.timeline.reversed,
    );
    timeline.sort((a, b) {
      final aMs = a.timestamp?.millisecondsSinceEpoch;
      final bMs = b.timestamp?.millisecondsSinceEpoch;
      if (aMs != null && bMs != null && aMs != bMs) {
        return bMs.compareTo(aMs);
      }
      return 0;
    });

    return RefreshIndicator(
      color: AppColors.medicalRed,
      onRefresh: _loadDelivery,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
        children: <Widget>[
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: <Widget>[
                      DeliveryStatusBadge(status: delivery.status),
                      if (delivery.isActive)
                        TrackingStateBadge(state: delivery.tracking.state),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Text(
                    delivery.title,
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Delivery ID: ${delivery.deliveryId}',
                    style: Theme.of(context).textTheme.bodySmall
                        ?.copyWith(fontWeight: FontWeight.w600),
                  ),
                  if (delivery.medicineRequestId != null &&
                      delivery.medicineRequestId!.isNotEmpty) ...<Widget>[
                    const SizedBox(height: 4),
                    Text(
                      'Medicine Request ID: ${delivery.medicineRequestId}',
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: AppColors.textSecondary,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ],
                  const SizedBox(height: 10),
                  Text(
                    deliveryStatusExplanation(
                      delivery.status,
                      destinationName: delivery.destination.name,
                    ),
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  if (delivery.isActive) ...<Widget>[
                    const SizedBox(height: 16),
                    FilledButton.icon(
                      onPressed: () => context.go(
                        '${AppRoutes.tracking}?deliveryId=${Uri.encodeComponent(delivery.deliveryId)}',
                      ),
                      icon: const Icon(Icons.map_outlined, size: 20),
                      label: const Text('Track on Live Map'),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 20),
          DeliveryProgressStepper(status: delivery.status),
          const SizedBox(height: 16),
          const SectionHeader(title: 'Package & Destination'),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _DetailRow(
                    icon: Icons.medical_services_outlined,
                    label: 'Medical Payload',
                    value: delivery.payloadSummary.isNotEmpty
                        ? delivery.payloadSummary
                        : 'Medical supply consignment',
                  ),
                  const Divider(height: 24),
                  _DetailRow(
                    icon: Icons.location_on_outlined,
                    label: 'Destination',
                    value: delivery.destination.name,
                  ),
                ],
              ),
            ),
          ),
          if (delivery.assignedAt != null ||
              delivery.dispatchedAt != null ||
              delivery.completedAt != null ||
              delivery.cancelledAt != null) ...<Widget>[
            const SizedBox(height: 20),
            const SectionHeader(title: 'Schedule & Times'),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    if (delivery.assignedAt != null)
                      _DetailRow(
                        icon: Icons.assignment_turned_in_outlined,
                        label: 'Assigned',
                        value: formatDateTime(delivery.assignedAt),
                      ),
                    if (delivery.dispatchedAt != null) ...<Widget>[
                      if (delivery.assignedAt != null)
                        const Divider(height: 24),
                      _DetailRow(
                        icon: Icons.flight_takeoff_outlined,
                        label: 'Dispatched',
                        value: formatDateTime(delivery.dispatchedAt),
                      ),
                    ],
                    if (delivery.completedAt != null) ...<Widget>[
                      if (delivery.assignedAt != null ||
                          delivery.dispatchedAt != null)
                        const Divider(height: 24),
                      _DetailRow(
                        icon: Icons.check_circle_outline,
                        label: 'Completed',
                        value: formatDateTime(delivery.completedAt),
                      ),
                    ],
                    if (delivery.cancelledAt != null) ...<Widget>[
                      if (delivery.assignedAt != null ||
                          delivery.dispatchedAt != null)
                        const Divider(height: 24),
                      _DetailRow(
                        icon: Icons.cancel_outlined,
                        label: 'Cancelled',
                        value: formatDateTime(delivery.cancelledAt),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ],
          const SizedBox(height: 20),
          const SectionHeader(title: 'Delivery Timeline'),
          const SizedBox(height: 10),
          if (timeline.isEmpty)
            const AppEmptyView(
              icon: Icons.timeline_outlined,
              title: 'No updates recorded yet',
              message: 'Status milestones will appear here as your delivery progresses.',
            )
          else
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: <Widget>[
                    for (int i = 0; i < timeline.length; i++)
                      _TimelineTile(
                        entry: timeline[i],
                        isFirst: i == 0,
                        isLast: i == timeline.length - 1,
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({
    required this.icon,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Icon(icon, size: 19, color: AppColors.textMuted),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(label, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 2),
              Text(
                value,
                style: Theme.of(context).textTheme.bodyLarge
                    ?.copyWith(fontWeight: FontWeight.w500, fontSize: 15),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _TimelineTile extends StatelessWidget {
  const _TimelineTile({
    required this.entry,
    required this.isFirst,
    required this.isLast,
  });

  final DeliveryTimelineEntry entry;
  final bool isFirst;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final dotColor = isFirst
        ? deliveryStatusForeground(entry.status)
        : AppColors.textMuted;

    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          SizedBox(
            width: 22,
            child: Column(
              children: <Widget>[
                Container(
                  width: 11,
                  height: 11,
                  margin: const EdgeInsets.only(top: 4),
                  decoration: BoxDecoration(
                    color: dotColor,
                    shape: BoxShape.circle,
                  ),
                ),
                if (!isLast)
                  Expanded(
                    child: Container(
                      width: 2,
                      color: AppColors.border,
                      margin: const EdgeInsets.symmetric(vertical: 4),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: isLast ? 0 : 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    deliveryStatusLabel(entry.status),
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    entry.message,
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    formatDateTime(entry.timestamp),
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
