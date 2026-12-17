import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../demo/demo_medicine_requests.dart';
import '../../navigation/app_router.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicine_request_widgets.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class MyRequestsScreen extends ConsumerStatefulWidget {
  const MyRequestsScreen({super.key});

  @override
  ConsumerState<MyRequestsScreen> createState() => _MyRequestsScreenState();
}

class _MyRequestsScreenState extends ConsumerState<MyRequestsScreen> {
  String _activeDemoFilter = 'default';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(medicineRequestsProvider.notifier).refreshRequests();
    });
  }

  Future<void> _applyDemoFilter(String mode) async {
    final repo = ref.read(medicineRequestRepositoryProvider);
    if (repo is! DemoMedicineRequestRepository) return;
    setState(() => _activeDemoFilter = mode);
    switch (mode) {
      case 'under_review':
        repo.applyScenario(statusOverride: 'under_review');
        break;
      case 'rejected':
        repo.applyScenario(statusOverride: 'rejected');
        break;
      case 'empty':
        repo.applyScenario(empty: true);
        break;
      case 'error':
        repo.applyScenario(error: true);
        break;
      default:
        repo.applyScenario();
        break;
    }
    await ref.read(medicineRequestsProvider.notifier).refreshRequests();
  }

  @override
  Widget build(BuildContext context) {
    final reqState = ref.watch(medicineRequestsProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text(
          'My Medicine Requests',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
          IconButton(
            key: const Key('my-requests-history-button'),
            tooltip: 'Past requests & history',
            onPressed: () => context.push(AppRoutes.history),
            icon: const Icon(Icons.history_outlined),
          ),
          IconButton(
            tooltip: 'New medicine request',
            icon: const Icon(Icons.add_circle_outline),
            onPressed: () => context.push(AppRoutes.requestMedicine),
          ),
        ],
      ),
      body: RefreshIndicator(
        color: AppColors.medicalRed,
        onRefresh: () =>
            ref.read(medicineRequestsProvider.notifier).refreshRequests(),
        child: _buildBody(context, reqState, isDemoMode),
      ),
    );
  }

  Widget _buildBody(
    BuildContext context,
    MedicineRequestsState state,
    bool isDemoMode,
  ) {
    if (state.isLoading && state.requests.isEmpty && !state.hasLoaded) {
      return const AppLoadingView(message: 'Loading your medicine requests...');
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
      children: <Widget>[
        if (isDemoMode) ...<Widget>[
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: <Widget>[
              for (final option in const <(String, String)>[
                ('default', 'Sample List'),
                ('under_review', 'Under Review'),
                ('rejected', 'Rejected'),
                ('empty', 'Empty'),
                ('error', 'Error'),
              ])
                ChoiceChip(
                  label: Text(option.$2),
                  selected: _activeDemoFilter == option.$1,
                  onSelected: (_) => _applyDemoFilter(option.$1),
                ),
            ],
          ),
          const SizedBox(height: 14),
        ],
        if (state.errorMessage != null) ...<Widget>[
          AppErrorBanner(
            isWarning: true,
            message: state.errorMessage!,
            onRetry: () =>
                ref.read(medicineRequestsProvider.notifier).refreshRequests(),
          ),
          const SizedBox(height: 14),
        ],
        Card(
          child: ListTile(
            key: const Key('open-past-history-tile'),
            leading: const Icon(Icons.history_outlined, color: AppColors.medicalRed),
            title: const Text('Past Requests & Delivery History'),
            subtitle: const Text('View completed deliveries and archived requests'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.push(AppRoutes.history),
          ),
        ),
        const SizedBox(height: 14),
        if (state.isLoading && state.requests.isEmpty)
          const AppLoadingView(message: 'Loading your medicine requests...')
        else if (state.requests.isEmpty)
          AppEmptyView(
            icon: Icons.medication_outlined,
            title: 'No medicine requests yet',
            message: 'Tap Request Medicine whenever you need to submit a new medicine request.',
            actionLabel: 'Request Medicine',
            onAction: () => context.push(AppRoutes.requestMedicine),
          )
        else ...<Widget>[
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Text(
              'Showing ${state.requests.length} of ${state.total} requests',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          ...state.requests.map(
            (item) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: MedicineRequestSummaryCard(
                request: item,
                onTap: () => context.push(
                  AppRoutes.requestDetails(item.requestId),
                  extra: item,
                ),
              ),
            ),
          ),
          if (state.hasMore) ...<Widget>[
            const SizedBox(height: 6),
            OutlinedButton(
              onPressed: state.isLoadingMore
                  ? null
                  : () => ref
                        .read(medicineRequestsProvider.notifier)
                        .loadMoreRequests(),
              child: state.isLoadingMore
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text('Load Older Requests'),
            ),
          ],
        ],
      ],
    );
  }
}
