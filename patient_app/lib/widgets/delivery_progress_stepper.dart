import 'package:flutter/material.dart';

import '../core/theme/app_theme.dart';
import '../core/utils/formatters.dart';

class DeliveryProgressStepper extends StatelessWidget {
  const DeliveryProgressStepper({
    super.key,
    required this.status,
  });

  final String status;

  static const List<String> stages = <String>[
    'assigned',
    'approved',
    'dispatched',
    'in_transit',
    'arrived',
    'completed',
  ];

  static const List<String> shortLabels = <String>[
    'Assigned',
    'Approved',
    'Dispatched',
    'In Transit',
    'Arrived',
    'Completed',
  ];

  int _currentStageIndex() {
    return stages.indexOf(status.trim().toLowerCase());
  }

  @override
  Widget build(BuildContext context) {
    final normalized = status.trim().toLowerCase();
    final isCancelled = normalized == 'cancelled';
    final currentIdx = _currentStageIndex();

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: isCancelled ? AppColors.medicalRedBorder : AppColors.border,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: <Widget>[
          Row(
            children: <Widget>[
              Icon(
                isCancelled ? Icons.cancel_outlined : Icons.route_outlined,
                size: 18,
                color: isCancelled
                    ? AppColors.medicalRed
                    : AppColors.textSecondary,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  isCancelled
                      ? 'Delivery Cancelled'
                      : 'Delivery Progress: ${deliveryStatusLabel(status)}',
                  style: Theme.of(context).textTheme.titleSmall?.copyWith(
                    color: isCancelled
                        ? AppColors.medicalRed
                        : AppColors.textPrimary,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (isCancelled)
            const Text(
              'This delivery assignment was cancelled before completion. Any approved medicine request remains eligible for reassignment.',
              style: TextStyle(
                color: AppColors.textSecondary,
                fontSize: 13,
                height: 1.35,
              ),
            )
          else
            LayoutBuilder(
              builder: (context, constraints) {
                return Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    for (int i = 0; i < stages.length; i++)
                      Expanded(
                        child: _StepSegment(
                          label: shortLabels[i],
                          isDone: currentIdx >= i,
                          isCurrent: currentIdx == i,
                          isFirst: i == 0,
                          isLast: i == stages.length - 1,
                          lineActive: currentIdx > i,
                        ),
                      ),
                  ],
                );
              },
            ),
        ],
      ),
    );
  }
}

class _StepSegment extends StatelessWidget {
  const _StepSegment({
    required this.label,
    required this.isDone,
    required this.isCurrent,
    required this.isFirst,
    required this.isLast,
    required this.lineActive,
  });

  final String label;
  final bool isDone;
  final bool isCurrent;
  final bool isFirst;
  final bool isLast;
  final bool lineActive;

  @override
  Widget build(BuildContext context) {
    final activeColor = isCurrent ? AppColors.medicalRed : AppColors.liveGreen;
    final circleColor = isDone ? activeColor : AppColors.border;

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        Row(
          children: <Widget>[
            Expanded(
              child: Container(
                height: 3,
                color: isFirst
                    ? Colors.transparent
                    : (isDone ? activeColor : AppColors.border),
              ),
            ),
            Container(
              width: isCurrent ? 18 : 14,
              height: isCurrent ? 18 : 14,
              decoration: BoxDecoration(
                color: circleColor,
                shape: BoxShape.circle,
                border: Border.all(
                  color: isCurrent
                      ? AppColors.medicalRedSoft
                      : Colors.transparent,
                  width: isCurrent ? 3 : 0,
                ),
              ),
              child: isDone
                  ? const Icon(Icons.check, size: 10, color: Colors.white)
                  : null,
            ),
            Expanded(
              child: Container(
                height: 3,
                color: isLast
                    ? Colors.transparent
                    : (lineActive ? AppColors.liveGreen : AppColors.border),
              ),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Text(
              label,
              maxLines: 1,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 10.5,
                fontWeight: isCurrent ? FontWeight.w700 : FontWeight.w500,
                color: isDone
                    ? AppColors.textPrimary
                    : AppColors.textMuted,
              ),
            ),
          ),
        ),
      ],
    );
  }
}
