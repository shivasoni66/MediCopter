import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../navigation/app_router.dart';
import '../../services/tracking_socket_service.dart';
import '../../state/auth_notifier.dart';
import '../../state/delivery_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/delivery_summary_card.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen> {
  bool _sessionTriggered = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _sessionTriggered) return;
      _sessionTriggered = true;
      ref.read(deliveryProvider.notifier).startSession();
    });
  }

  Future<void> _onRefresh() async {
    final authStatus = ref.read(authProvider).status;
    if (authStatus == AuthStatus.backendOffline) {
      await ref.read(authProvider.notifier).authorizeExistingFirebaseSession();
    }
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshCurrentDelivery(),
      ref.read(deliveryProvider.notifier).refreshHistory(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final deliveryState = ref.watch(deliveryProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);
    final displayName = authState.profile?.displayName ?? 'Patient';
    final activeDelivery = deliveryState.currentDelivery;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Row(
          children: <Widget>[
            MedicopterLogo(size: 32),
            SizedBox(width: 10),
            Flexible(
              child: Text(
                'MEDICOPTER',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
        actions: <Widget>[
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: _RealtimeIndicatorChip(
              status: deliveryState.socketStatus,
              isDemo: isDemoMode,
            ),
          ),
        ],
      ),
      body: RefreshIndicator(
        color: AppColors.medicalRed,
        onRefresh: _onRefresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
          children: <Widget>[
            Wrap(
              spacing: 8,
              runSpacing: 6,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: <Widget>[
                Text(
                  'Hello, $displayName',
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                if (isDemoMode) const DemoModeBadge(),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              'Track your assigned medical delivery in real time.',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            if (authState.status == AuthStatus.backendOffline &&
                authState.errorMessage != null) ...<Widget>[
              AppErrorBanner(
                isWarning: true,
                message: authState.errorMessage!,
                onRetry: _onRefresh,
              ),
              const SizedBox(height: 14),
            ] else if (deliveryState.currentError != null) ...<Widget>[
              AppErrorBanner(
                isWarning: true,
                message: deliveryState.currentError!,
                onRetry: () => ref
                    .read(deliveryProvider.notifier)
                    .refreshCurrentDelivery(),
              ),
              const SizedBox(height: 14),
            ],
            if (!deliveryState.hasLoadedCurrent &&
                deliveryState.isLoadingCurrent)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 48),
                child: AppLoadingView(
                  message: 'Checking your assigned medical delivery...',
                ),
              )
            else if (activeDelivery != null) ...<Widget>[
              const SectionHeader(title: 'Current Delivery'),
              const SizedBox(height: 10),
              DeliverySummaryCard(
                delivery: activeDelivery,
                onTap: () => context.push(
                  AppRoutes.deliveryDetails(activeDelivery.deliveryId),
                ),
                onTrackPressed: () => context.push(AppRoutes.tracking),
                onDetailsPressed: () => context.push(
                  AppRoutes.deliveryDetails(activeDelivery.deliveryId),
                ),
              ),
            ] else ...<Widget>[
              AppEmptyView(
                icon: Icons.medical_services_outlined,
                title: 'No active medical delivery',
                message: 'Your delivery tracking details will appear here once a delivery is assigned to you.',
                actionLabel: 'Refresh Status',
                onAction: _onRefresh,
              ),
            ],
            const SizedBox(height: 16),
            Card(
              child: ListTile(
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 6,
                ),
                leading: Container(
                  width: 40,
                  height: 40,
                  decoration: BoxDecoration(
                    color: AppColors.medicalRedSoft,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: const Icon(
                    Icons.medication_outlined,
                    color: AppColors.medicalRed,
                  ),
                ),
                title: Text(
                  'My Medicine Requests',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                subtitle: const Text('Submit or check your medicine requests'),
                trailing: const Icon(
                  Icons.chevron_right,
                  color: AppColors.textMuted,
                ),
                onTap: () => context.push(AppRoutes.myRequests),
              ),
            ),
            if (deliveryState.history.isNotEmpty) ...<Widget>[
              const SizedBox(height: 24),
              SectionHeader(
                title: 'Recent Deliveries',
                trailing: TextButton(
                  onPressed: () => context.go(AppRoutes.history),
                  child: const Text('See all'),
                ),
              ),
              const SizedBox(height: 6),
              ...deliveryState.history
                  .take(2)
                  .map(
                    (item) => Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Card(
                        child: ListTile(
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 16,
                            vertical: 6,
                          ),
                          title: Text(
                            item.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                          subtitle: Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Text(
                              '${item.destination.name} • ${formatDateTime(item.completedAt ?? item.cancelledAt ?? item.updatedAt)}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          trailing: DeliveryStatusBadge(status: item.status),
                          onTap: () => context.push(
                            AppRoutes.deliveryDetails(item.deliveryId),
                          ),
                        ),
                      ),
                    ),
                  ),
            ],
          ],
        ),
      ),
    );
  }
}

class _RealtimeIndicatorChip extends StatelessWidget {
  const _RealtimeIndicatorChip({required this.status, this.isDemo = false});

  final SocketConnectionStatus status;
  final bool isDemo;

  @override
  Widget build(BuildContext context) {
    final Color dotColor;
    final String label;

    switch (status) {
      case SocketConnectionStatus.connected:
        dotColor = isDemo ? AppColors.staleAmber : AppColors.liveGreen;
        label = isDemo ? 'Simulated' : 'Connected';
        break;
      case SocketConnectionStatus.connecting:
        dotColor = AppColors.staleAmber;
        label = 'Connecting';
        break;
      case SocketConnectionStatus.reconnecting:
        dotColor = AppColors.staleAmber;
        label = 'Reconnecting';
        break;
      case SocketConnectionStatus.authError:
        dotColor = AppColors.medicalRed;
        label = 'Auth error';
        break;
      case SocketConnectionStatus.disconnected:
        dotColor = AppColors.textMuted;
        label = 'Offline';
        break;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: AppColors.surfaceSubtle,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Container(
            width: 7,
            height: 7,
            decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Text(
            label,
            style: const TextStyle(
              color: AppColors.textSecondary,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}
