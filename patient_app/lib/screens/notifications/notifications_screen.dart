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

class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notifState = ref.watch(notificationsProvider);
    final items = notifState.items;
    final unreadCount = notifState.unreadCount;
    final isDemoMode = ref.watch(isDemoModeProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Updates'),
        actions: <Widget>[
          if (items.isNotEmpty && unreadCount > 0)
            TextButton(
              onPressed: notifState.isUpdating
                  ? null
                  : () => ref.read(notificationsProvider.notifier).markAllRead(),
              child: const Text(
                'Mark all read',
                style: TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
        ],
      ),
      body: RefreshIndicator(
        color: AppColors.medicalRed,
        onRefresh: () =>
            ref.read(notificationsProvider.notifier).refreshNotifications(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
          children: <Widget>[
            if (isDemoMode) ...<Widget>[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: AppColors.staleAmberSoft,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.staleAmberBorder),
                ),
                child: const Text(
                  'Demo Mode: updates are generated from the local delivery simulator.',
                  style: TextStyle(
                    color: AppColors.staleAmber,
                    fontSize: 13.5,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              const SizedBox(height: 14),
            ],
            if (notifState.errorMessage != null) ...<Widget>[
              AppErrorBanner(
                message: notifState.errorMessage!,
                onRetry: () => ref
                    .read(notificationsProvider.notifier)
                    .refreshNotifications(),
              ),
              const SizedBox(height: 14),
            ],
            if (notifState.isLoading && !notifState.hasLoaded && items.isEmpty)
              const Padding(
                padding: EdgeInsets.only(top: 48),
                child: AppLoadingView(message: 'Loading updates...'),
              )
            else if (items.isEmpty)
              const AppEmptyView(
                icon: Icons.notifications_none_outlined,
                title: 'No updates yet',
                message:
                    'When your medicine requests are reviewed or your drone delivery progresses, live notifications will appear here.',
              )
            else ...<Widget>[
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(
                  unreadCount > 0
                      ? '$unreadCount unread notification${unreadCount == 1 ? '' : 's'}'
                      : 'All caught up',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              for (final item in items) ...<Widget>[
                _NotificationTile(
                  item: item,
                  onTap: () {
                    if (!item.isRead) {
                      ref
                          .read(notificationsProvider.notifier)
                          .markAsRead(item.id);
                    }
                    final deliveryId = item.deliveryId;
                    final requestId = item.requestId;
                    if (deliveryId != null && deliveryId.isNotEmpty) {
                      context.push(AppRoutes.deliveryDetails(deliveryId));
                    } else if (requestId != null && requestId.isNotEmpty) {
                      context.push(AppRoutes.requestDetails(requestId));
                    }
                  },
                ),
                const SizedBox(height: 10),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _NotificationTile extends StatelessWidget {
  const _NotificationTile({required this.item, required this.onTap});

  final PatientNotificationItem item;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final Color accent;
    final IconData icon;
    switch (item.severity) {
      case PatientNotificationSeverity.success:
        accent = AppColors.liveGreen;
        icon = Icons.check_circle_outline;
        break;
      case PatientNotificationSeverity.warning:
        accent = AppColors.staleAmber;
        icon = Icons.warning_amber_rounded;
        break;
      case PatientNotificationSeverity.alert:
        accent = AppColors.medicalRed;
        icon = Icons.notifications_active_outlined;
        break;
      case PatientNotificationSeverity.info:
        accent = AppColors.infoBlue;
        icon = Icons.info_outline;
        break;
    }

    return Card(
      color: item.isRead ? AppColors.surface : const Color(0xFFFAFBFD),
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
                  color: accent.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Icon(icon, color: accent, size: 20),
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
                                      ? FontWeight.w600
                                      : FontWeight.w700,
                                ),
                          ),
                        ),
                        if (!item.isRead)
                          Container(
                            width: 8,
                            height: 8,
                            margin: const EdgeInsets.only(left: 8),
                            decoration: const BoxDecoration(
                              color: AppColors.medicalRed,
                              shape: BoxShape.circle,
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      item.message,
                      style: Theme.of(context).textTheme.bodyMedium,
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
