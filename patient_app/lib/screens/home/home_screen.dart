import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../services/tracking_socket_service.dart';
import '../../state/auth_notifier.dart';
import '../../state/delivery_notifier.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/notifications_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/delivery_progress_stepper.dart';
import '../../widgets/delivery_summary_card.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/medicine_request_widgets.dart';
import '../../widgets/state_views.dart';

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
      ref.read(medicineRequestsProvider.notifier).startSession();
      ref.read(notificationsProvider.notifier).startSession();
    });
  }

  Future<void> _onRefresh() async {
    final authStatus = ref.read(authProvider).status;
    if (authStatus == AuthStatus.backendOffline) {
      await ref.read(authProvider.notifier).authorizeExistingSession();
    }
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshCurrentDelivery(),
      ref.read(deliveryProvider.notifier).refreshHistory(),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(silent: true),
      ref.read(notificationsProvider.notifier).refreshNotifications(silent: true),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final deliveryState = ref.watch(deliveryProvider);
    final requestsState = ref.watch(medicineRequestsProvider);
    final unreadCount = ref.watch(unreadNotificationsCountProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);

    final displayName = authState.profile?.displayName ?? 'Patient';
    final activeDelivery = deliveryState.currentDelivery;
    final openRequests = requestsState.requests
        .where(
          (r) =>
              r.status == 'pending_review' ||
              r.status == 'under_review' ||
              r.status == 'approved',
        )
        .toList(growable: false);
    final recentHistory = deliveryState.history.take(3).toList(growable: false);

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
          IconButton(
            key: const Key('home-notifications-button'),
            tooltip: 'Updates & Notifications',
            onPressed: () => context.push(AppRoutes.notifications),
            icon: unreadCount > 0
                ? Badge(
                    isLabelVisible: true,
                    label: Text('$unreadCount'),
                    child: const Icon(Icons.notifications_outlined),
                  )
                : const Icon(Icons.notifications_outlined),
          ),
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: _RealtimeChip(
              status: deliveryState.socketStatus,
              isDemoMode: isDemoMode,
              onTap: () =>
                  ref.read(deliveryProvider.notifier).reconnectRealtime(),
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
            if (isDemoMode) ...<Widget>[
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                decoration: BoxDecoration(
                  color: AppColors.staleAmberSoft,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.staleAmberBorder),
                ),
                child: const Row(
                  children: <Widget>[
                    Icon(
                      Icons.science_outlined,
                      size: 18,
                      color: AppColors.staleAmber,
                    ),
                    SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Demo Mode Active — Local simulated telemetry & deliveries.',
                        style: TextStyle(
                          color: AppColors.staleAmber,
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
            ],
            Row(
              children: <Widget>[
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(
                        'Welcome, $displayName',
                        style: Theme.of(context).textTheme.headlineSmall,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        authState.emailDisplay.isNotEmpty
                            ? 'Signed in as ${authState.emailDisplay}'
                            : 'Medical drone delivery portal',
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                    ],
                  ),
                ),
                if (unreadCount > 0)
                  ActionChip(
                    avatar: const Icon(
                      Icons.notifications_active_outlined,
                      size: 16,
                      color: AppColors.medicalRed,
                    ),
                    label: Text(
                      '$unreadCount new',
                      style: const TextStyle(
                        color: AppColors.medicalRed,
                        fontWeight: FontWeight.w600,
                        fontSize: 12.5,
                      ),
                    ),
                    backgroundColor: AppColors.medicalRedSoft,
                    side: const BorderSide(color: AppColors.medicalRedBorder),
                    onPressed: () => context.push(AppRoutes.notifications),
                  ),
              ],
            ),
            if (authState.status == AuthStatus.backendOffline &&
                authState.errorMessage != null) ...<Widget>[
              const SizedBox(height: 14),
              AppErrorBanner(
                message: authState.errorMessage!,
                isWarning: true,
                onRetry: () => ref
                    .read(authProvider.notifier)
                    .authorizeExistingSession(),
              ),
            ],
            if (deliveryState.currentError != null &&
                deliveryState.currentDelivery == null) ...<Widget>[
              const SizedBox(height: 14),
              AppErrorBanner(
                message: deliveryState.currentError!,
                onRetry: () => ref
                    .read(deliveryProvider.notifier)
                    .refreshCurrentDelivery(),
              ),
            ],
            const SizedBox(height: 20),
            const SectionHeader(title: 'Current Delivery'),
            const SizedBox(height: 10),
            if (deliveryState.isLoadingCurrent &&
                !deliveryState.hasLoadedCurrent)
              const Card(
                child: Padding(
                  padding: EdgeInsets.symmetric(vertical: 28),
                  child: AppLoadingView(
                    message: 'Checking active medicine delivery...',
                  ),
                ),
              )
            else if (activeDelivery != null) ...<Widget>[
              DeliveryProgressStepper(status: activeDelivery.status),
              const SizedBox(height: 12),
              DeliverySummaryCard(
                delivery: activeDelivery,
                onTrackPressed: () => context.go(AppRoutes.tracking),
                onDetailsPressed: () => context.push(
                  AppRoutes.deliveryDetails(activeDelivery.deliveryId),
                ),
              ),
            ] else
              AppEmptyView(
                icon: Icons.medical_services_outlined,
                title: 'No active drone delivery',
                message:
                    'Once a medical coordinator dispatches your delivery, live tracking and drone arrival alerts will appear here.',
                actionLabel: 'Request Medicine',
                onAction: () => context.push(AppRoutes.requestMedicine),
              ),
            const SizedBox(height: 24),
            SectionHeader(
              title: 'Medicine Requests',
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  TextButton(
                    onPressed: () => context.go(AppRoutes.myRequests),
                    child: const Text('View All'),
                  ),
                  TextButton.icon(
                    onPressed: () => context.push(AppRoutes.requestMedicine),
                    icon: const Icon(Icons.add, size: 18),
                    label: const Text('New'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            if (requestsState.isLoading && !requestsState.hasLoaded)
              const Card(
                child: Padding(
                  padding: EdgeInsets.symmetric(vertical: 20),
                  child: AppLoadingView(message: 'Loading your requests...'),
                ),
              )
            else if (requestsState.errorMessage != null &&
                requestsState.requests.isEmpty)
              AppErrorBanner(
                message: requestsState.errorMessage!,
                onRetry: () => ref
                    .read(medicineRequestsProvider.notifier)
                    .refreshRequests(),
              )
            else if (openRequests.isEmpty)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Row(
                    children: <Widget>[
                      const Icon(
                        Icons.medication_outlined,
                        color: AppColors.textMuted,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Text(
                          requestsState.requests.isEmpty
                              ? 'Need medicines delivered? Submit a medicine request for medical review.'
                              : 'No open medicine requests right now (${requestsState.requests.length} total recorded).',
                          style: Theme.of(context).textTheme.bodyMedium,
                        ),
                      ),
                    ],
                  ),
                ),
              )
            else ...<Widget>[
              for (final req in openRequests.take(2)) ...<Widget>[
                MedicineRequestSummaryCard(
                  request: req,
                  onTap: () => context.push(
                    AppRoutes.requestDetails(req.requestId),
                    extra: req,
                  ),
                ),
                const SizedBox(height: 10),
              ],
            ],
            const SizedBox(height: 24),
            SectionHeader(
              title: 'Recent Deliveries',
              trailing: recentHistory.isEmpty
                  ? null
                  : TextButton(
                      onPressed: () => context.push(AppRoutes.history),
                      child: const Text('See All'),
                    ),
            ),
            const SizedBox(height: 8),
            if (deliveryState.isLoadingHistory && recentHistory.isEmpty)
              const Card(
                child: Padding(
                  padding: EdgeInsets.symmetric(vertical: 24),
                  child: AppLoadingView(message: 'Loading recent deliveries...'),
                ),
              )
            else if (recentHistory.isEmpty)
              const Card(
                child: Padding(
                  padding: EdgeInsets.all(16),
                  child: Text(
                    'No past deliveries yet. Completed or cancelled deliveries will appear here.',
                  ),
                ),
              )
            else
              for (final item in recentHistory) ...<Widget>[
                DeliverySummaryCard(
                  delivery: item,
                  onTap: () => context.push(
                    AppRoutes.deliveryDetails(item.deliveryId),
                  ),
                ),
                const SizedBox(height: 10),
              ],
          ],
        ),
      ),
    );
  }
}

class _RealtimeChip extends StatelessWidget {
  const _RealtimeChip({
    required this.status,
    required this.isDemoMode,
    required this.onTap,
  });

  final SocketConnectionStatus status;
  final bool isDemoMode;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final Color fg;
    final Color bg;
    final Color border;
    final String label;

    switch (status) {
      case SocketConnectionStatus.connected:
        fg = AppColors.liveGreen;
        bg = AppColors.liveGreenSoft;
        border = AppColors.liveGreenBorder;
        label = isDemoMode ? 'DEMO' : 'LIVE';
        break;
      case SocketConnectionStatus.connecting:
      case SocketConnectionStatus.reconnecting:
        fg = AppColors.staleAmber;
        bg = AppColors.staleAmberSoft;
        border = AppColors.staleAmberBorder;
        label = 'SYNC';
        break;
      case SocketConnectionStatus.authError:
      case SocketConnectionStatus.disconnected:
        fg = AppColors.textMuted;
        bg = AppColors.surfaceSubtle;
        border = AppColors.border;
        label = 'OFFLINE';
        break;
    }

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(18),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(18),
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
              label,
              style: TextStyle(
                color: fg,
                fontSize: 11.5,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.4,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
