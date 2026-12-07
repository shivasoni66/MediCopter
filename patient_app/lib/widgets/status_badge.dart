import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../core/utils/formatters.dart';
import '../models/delivery.dart';

class DeliveryStatusBadge extends StatelessWidget {
  const DeliveryStatusBadge({super.key, required this.status});

  final String status;

  @override
  Widget build(BuildContext context) {
    final fg = deliveryStatusForeground(status);
    final bg = deliveryStatusBackground(status);
    final border = deliveryStatusBorder(status);

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Container(
            width: 7,
            height: 7,
            decoration: BoxDecoration(color: fg, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(
            deliveryStatusLabel(status),
            style: TextStyle(
              color: fg,
              fontSize: 12.5,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

class TrackingStateBadge extends StatelessWidget {
  const TrackingStateBadge({super.key, required this.state});

  final TrackingState state;

  @override
  Widget build(BuildContext context) {
    final Color fg;
    final Color bg;
    final Color border;
    final String text;

    switch (state) {
      case TrackingState.live:
        fg = AppColors.liveGreen;
        bg = AppColors.liveGreenSoft;
        border = AppColors.liveGreenBorder;
        text = 'LIVE';
        break;
      case TrackingState.stale:
        fg = AppColors.staleAmber;
        bg = AppColors.staleAmberSoft;
        border = AppColors.staleAmberBorder;
        text = 'STALE';
        break;
      case TrackingState.offline:
        fg = AppColors.textMuted;
        bg = AppColors.surfaceSubtle;
        border = AppColors.border;
        text = 'OFFLINE';
        break;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Container(
            width: 7,
            height: 7,
            decoration: BoxDecoration(color: fg, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(
            text,
            style: TextStyle(
              color: fg,
              fontSize: 12,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.4,
            ),
          ),
        ],
      ),
    );
  }
}

class DemoModeBadge extends StatelessWidget {
  const DemoModeBadge({super.key, this.label = 'DEMO MODE'});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: AppColors.staleAmberSoft,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppColors.staleAmberBorder),
      ),
      child: Text(
        label,
        style: const TextStyle(
          color: AppColors.staleAmber,
          fontSize: 11,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.4,
        ),
      ),
    );
  }
}
