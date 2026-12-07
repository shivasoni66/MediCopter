import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/patient_notification.dart';
import '../../navigation/app_router.dart';
import '../../state/notifications_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(notificationsProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);
    final hasUnread = items.any((item) => !item.isRead);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Delivery Updates'),
        actions: <Widget>[
          if (hasUnread)
            Padding(
              padding: const EdgeInsets.only(right: 4),
              child: TextButton(
                onPressed: () =>
                    ref.read(notificationsProvider.notifier).markAllRead(),
                child: const Text('Mark all read'),
              ),
            ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
        children: <Widget>[
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.surfaceSubtle,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.border),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                const Icon(
                  Icons.info_outline_rounded,
                  color: AppColors.textSecondary,
                  size: 20,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      if (isDemoMode) ...<Widget>[
                        const DemoModeBadge(label: 'DEMO DATA'),
                        const SizedBox(height: 6),
                      ],
                      Text(
                        isDemoMode
                            ? 'Simulated DEMO delivery status and tracking alerts appear here locally while the app is open. Background push notifications (FCM) are not yet enabled.'
                            : 'Status and tracking alerts appear here while the app is open. Background push notifications (FCM) are planned for a future release.',
                        style: const TextStyle(
                          color: AppColors.textSecondary,
                          fontSize: 13,
                          height: 1.35,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          if (items.isEmpty)
            const AppEmptyView(
              icon: Icons.notifications_none_outlined,
              title: 'No delivery updates yet',
              message: 'Live dispatch, transit, and arrival alerts for your assigned delivery will appear here.',
            )
          else
            ...items.map(
              (item) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _NotificationCard(
                  item: item,
                  onTap: item.requestId != null
                      ? () => context.push(
                          AppRoutes.requestDetails(item.requestId!),
                        )
                      : item.deliveryId != null
                      ? () => context.push(
                          AppRoutes.deliveryDetails(item.deliveryId!),
                        )
                      : null,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _NotificationCard extends StatelessWidget {
  const _NotificationCard({required this.item, this.onTap});

  final PatientNotificationItem item;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final Color iconColor;
    final Color bgColor;
    final IconData iconData;

    switch (item.severity) {
      case NotificationSeverity.success:
        iconColor = AppColors.liveGreen;
        bgColor = AppColors.liveGreenSoft;
        iconData = Icons.check_circle_outline;
        break;
      case NotificationSeverity.warning:
        iconColor = AppColors.staleAmber;
        bgColor = AppColors.staleAmberSoft;
        iconData = Icons.warning_amber_rounded;
        break;
      case NotificationSeverity.alert:
        iconColor = AppColors.medicalRed;
        bgColor = AppColors.medicalRedSoft;
        iconData = Icons.error_outline;
        break;
      case NotificationSeverity.info:
        iconColor = AppColors.infoBlue;
        bgColor = AppColors.infoBlueSoft;
        iconData = Icons.local_shipping_outlined;
        break;
    }

    return Card(
      color: AppColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(
          color: item.isRead ? AppColors.border : AppColors.medicalRedBorder,
        ),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(14),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: bgColor,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Icon(iconData, color: iconColor, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Row(
                      children: <Widget>[
                        Expanded(
                          child: Text(
                            item.title,
                            style: Theme.of(context).textTheme.titleSmall
                                ?.copyWith(
                                  fontWeight: item.isRead
                                      ? FontWeight.w500
                                      : FontWeight.w700,
                                ),
                          ),
                        ),
                        if (!item.isRead) ...<Widget>[
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 7,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: AppColors.medicalRedSoft,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: const Text(
                              'NEW',
                              style: TextStyle(
                                color: AppColors.medicalRed,
                                fontSize: 10.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      item.message,
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: item.isRead
                            ? AppColors.textMuted
                            : AppColors.textSecondary,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      formatDateTime(item.timestamp),
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
