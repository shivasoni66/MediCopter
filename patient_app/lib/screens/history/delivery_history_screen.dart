import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/delivery_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/delivery_summary_card.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class DeliveryHistoryScreen extends ConsumerWidget {
  const DeliveryHistoryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final deliveryState = ref.watch(deliveryProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Delivery History'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 12),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
        ],
      ),
      body: RefreshIndicator(
        color: AppColors.medicalRed,
        onRefresh: () => ref.read(deliveryProvider.notifier).refreshHistory(),
        child: _buildContent(context, ref, deliveryState),
      ),
    );
  }

  Widget _buildContent(
    BuildContext context,
    WidgetRef ref,
    DeliveryState state,
  ) {
    if (state.isLoadingHistory && state.history.isEmpty) {
      return const AppLoadingView(message: 'Loading delivery history...');
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
      children: <Widget>[
        if (state.historyError != null) ...<Widget>[
          AppErrorBanner(
            isWarning: true,
            message: state.historyError!,
            onRetry: () => ref.read(deliveryProvider.notifier).refreshHistory(),
          ),
          const SizedBox(height: 14),
        ],
        if (state.history.isEmpty)
          AppEmptyView(
            icon: Icons.history_outlined,
            title: 'No past deliveries yet',
            message: 'Completed and cancelled medical deliveries for your account will appear here.',
            actionLabel: 'Refresh',
            onAction: () =>
                ref.read(deliveryProvider.notifier).refreshHistory(),
          )
        else ...<Widget>[
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Text(
              'Showing ${state.history.length} of ${state.historyTotal} deliveries',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          ...state.history.map(
            (delivery) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: DeliverySummaryCard(
                delivery: delivery,
                onTap: () => context.push(
                  AppRoutes.deliveryDetails(delivery.deliveryId),
                ),
              ),
            ),
          ),
          if (state.hasMoreHistory) ...<Widget>[
            const SizedBox(height: 6),
            OutlinedButton(
              onPressed: state.isLoadingMoreHistory
                  ? null
                  : () => ref.read(deliveryProvider.notifier).loadMoreHistory(),
              child: state.isLoadingMoreHistory
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text('Load Older Deliveries'),
            ),
          ],
        ],
      ],
    );
  }
}
