import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../core/utils/formatters.dart';
import '../models/delivery.dart';
import 'status_badge.dart';

class DeliverySummaryCard extends StatelessWidget {
  const DeliverySummaryCard({
    super.key,
    required this.delivery,
    this.onTap,
    this.onTrackPressed,
    this.onDetailsPressed,
  });

  final Delivery delivery;
  final VoidCallback? onTap;
  final VoidCallback? onTrackPressed;
  final VoidCallback? onDetailsPressed;

  @override
  Widget build(BuildContext context) {
    final trackingText = delivery.tracking.isLive
        ? 'Live drone location available'
        : delivery.tracking.state == TrackingState.stale
        ? 'Location update delayed'
        : 'Live tracking currently offline';

    return Card(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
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
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          delivery.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 4),
                        Text(
                          delivery.deliveryId,
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(
                                fontWeight: FontWeight.w600,
                                letterSpacing: 0.2,
                              ),
                        ),
                      ],
                    ),
                  ),
                  if (onTap != null && onTrackPressed == null) ...<Widget>[
                    const SizedBox(width: 8),
                    const Icon(Icons.chevron_right, color: AppColors.textMuted),
                  ],
                ],
              ),
              if (delivery.isActive) ...<Widget>[
                const SizedBox(height: 8),
                Text(
                  deliveryStatusExplanation(
                    delivery.status,
                    destinationName: delivery.destination.name,
                  ),
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
              ],
              const SizedBox(height: 12),
              _InfoRow(
                icon: Icons.location_on_outlined,
                label: 'Destination',
                value: delivery.destination.name,
              ),
              if (delivery.isActive) ...<Widget>[
                const SizedBox(height: 8),
                _InfoRow(
                  icon: Icons.radar_outlined,
                  label: 'Tracking',
                  value: trackingText,
                ),
                const SizedBox(height: 8),
                _InfoRow(
                  icon: Icons.schedule_outlined,
                  label: 'Last update',
                  value: formatRelativeUpdate(delivery.tracking.updatedAt),
                ),
              ] else ...<Widget>[
                const SizedBox(height: 8),
                _InfoRow(
                  icon: Icons.event_available_outlined,
                  label: delivery.status == 'cancelled'
                      ? 'Cancelled'
                      : 'Completed',
                  value: formatDateTime(
                    delivery.completedAt ??
                        delivery.cancelledAt ??
                        delivery.updatedAt,
                  ),
                ),
              ],
              if (onTrackPressed != null ||
                  onDetailsPressed != null) ...<Widget>[
                const SizedBox(height: 16),
                if (onTrackPressed != null)
                  FilledButton.icon(
                    onPressed: onTrackPressed,
                    icon: const Icon(Icons.map_outlined, size: 20),
                    label: const Text('Track Delivery'),
                  ),
                if (onDetailsPressed != null) ...<Widget>[
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: onDetailsPressed,
                    icon: const Icon(Icons.receipt_long_outlined, size: 18),
                    label: const Text('View Delivery Details'),
                  ),
                ],
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({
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
        Icon(icon, size: 17, color: AppColors.textMuted),
        const SizedBox(width: 8),
        Expanded(
          child: RichText(
            text: TextSpan(
              style: Theme.of(context).textTheme.bodyMedium,
              children: <InlineSpan>[
                TextSpan(
                  text: '$label: ',
                  style: const TextStyle(
                    color: AppColors.textMuted,
                    fontWeight: FontWeight.w500,
                  ),
                ),
                TextSpan(
                  text: value,
                  style: const TextStyle(
                    color: AppColors.textPrimary,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
