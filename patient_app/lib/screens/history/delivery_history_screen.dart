import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/delivery_notifier.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../widgets/delivery_summary_card.dart';
import '../../widgets/medicine_request_widgets.dart';
import '../../widgets/state_views.dart';

enum _HistoryFilter { all, deliveries, requests }

class DeliveryHistoryScreen extends ConsumerStatefulWidget {
  const DeliveryHistoryScreen({super.key});

  @override
  ConsumerState<DeliveryHistoryScreen> createState() =>
      _DeliveryHistoryScreenState();
}

class _DeliveryHistoryScreenState extends ConsumerState<DeliveryHistoryScreen> {
  _HistoryFilter _filter = _HistoryFilter.all;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final reqState = ref.read(medicineRequestsProvider);
      if (!reqState.hasLoaded && !reqState.isLoading) {
        ref.read(medicineRequestsProvider.notifier).refreshRequests();
      }
    });
  }

  Future<void> _onRefresh() async {
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshHistory(),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final deliveryState = ref.watch(deliveryProvider);
    final reqState = ref.watch(medicineRequestsProvider);

    final pastDeliveries = deliveryState.history;
    final pastRequests = reqState.requests
        .where(
          (r) =>
              r.status == 'fulfilled' ||
              r.status == 'rejected' ||
              r.status == 'cancelled' ||
              _filter == _HistoryFilter.requests,
        )
        .toList(growable: false);

    final showDeliveries = _filter != _HistoryFilter.requests;
    final showRequests = _filter != _HistoryFilter.deliveries;

    final isInitialLoading =
        (showDeliveries &&
            deliveryState.isLoadingHistory &&
            pastDeliveries.isEmpty) ||
        (showRequests && reqState.isLoading && !reqState.hasLoaded);

    final visibleDeliveries = showDeliveries ? pastDeliveries : const [];
    final visibleRequests = showRequests ? pastRequests : const [];

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('History')),
      body: RefreshIndicator(
        color: AppColors.medicalRed,
        onRefresh: _onRefresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
          children: <Widget>[
            SegmentedButton<_HistoryFilter>(
              segments: const <ButtonSegment<_HistoryFilter>>[
                ButtonSegment<_HistoryFilter>(
                  value: _HistoryFilter.all,
                  label: Text('All'),
                ),
                ButtonSegment<_HistoryFilter>(
                  value: _HistoryFilter.deliveries,
                  label: Text('Deliveries'),
                ),
                ButtonSegment<_HistoryFilter>(
                  value: _HistoryFilter.requests,
                  label: Text('Requests'),
                ),
              ],
              selected: <_HistoryFilter>{_filter},
              onSelectionChanged: (selected) {
                if (selected.isNotEmpty) {
                  setState(() => _filter = selected.first);
                }
              },
            ),
            const SizedBox(height: 14),
            if (showDeliveries && deliveryState.historyError != null) ...<Widget>[
              AppErrorBanner(
                message: deliveryState.historyError!,
                onRetry: () =>
                    ref.read(deliveryProvider.notifier).refreshHistory(),
              ),
              const SizedBox(height: 14),
            ],
            if (showRequests && reqState.errorMessage != null) ...<Widget>[
              AppErrorBanner(
                message: reqState.errorMessage!,
                onRetry: () => ref
                    .read(medicineRequestsProvider.notifier)
                    .refreshRequests(),
              ),
              const SizedBox(height: 14),
            ],
            if (isInitialLoading)
              const Padding(
                padding: EdgeInsets.only(top: 48),
                child: AppLoadingView(message: 'Loading history...'),
              )
            else if (visibleDeliveries.isEmpty && visibleRequests.isEmpty)
              const AppEmptyView(
                icon: Icons.history_outlined,
                title: 'No history records found',
                message:
                    'Completed or cancelled deliveries and past medicine requests will appear here with timestamps.',
              )
            else ...<Widget>[
              if (showDeliveries && visibleDeliveries.isNotEmpty) ...<Widget>[
                SectionHeader(
                  title: 'Past Deliveries (${deliveryState.historyTotal})',
                ),
                const SizedBox(height: 10),
                for (final item in visibleDeliveries) ...<Widget>[
                  DeliverySummaryCard(
                    delivery: item,
                    onTap: () => context.push(
                      AppRoutes.deliveryDetails(item.deliveryId),
                    ),
                  ),
                  const SizedBox(height: 12),
                ],
                if (deliveryState.hasMoreHistory)
                  Padding(
                    padding: const EdgeInsets.only(top: 4, bottom: 16),
                    child: OutlinedButton(
                      onPressed: deliveryState.isLoadingMoreHistory
                          ? null
                          : () => ref
                                .read(deliveryProvider.notifier)
                                .loadMoreHistory(),
                      child: deliveryState.isLoadingMoreHistory
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(
                                strokeWidth: 2.2,
                              ),
                            )
                          : const Text('Load Older Deliveries'),
                    ),
                  ),
              ],
              if (showRequests && visibleRequests.isNotEmpty) ...<Widget>[
                SectionHeader(
                  title: _filter == _HistoryFilter.requests
                      ? 'Medicine Requests (${visibleRequests.length})'
                      : 'Past Medicine Requests (${visibleRequests.length})',
                ),
                const SizedBox(height: 10),
                for (final req in visibleRequests) ...<Widget>[
                  MedicineRequestSummaryCard(
                    request: req,
                    onTap: () => context.push(
                      AppRoutes.requestDetails(req.requestId),
                      extra: req,
                    ),
                  ),
                  const SizedBox(height: 12),
                ],
                if (reqState.hasMore)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: OutlinedButton(
                      onPressed: reqState.isLoadingMore
                          ? null
                          : () => ref
                                .read(medicineRequestsProvider.notifier)
                                .loadMoreRequests(),
                      child: reqState.isLoadingMore
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(
                                strokeWidth: 2.2,
                              ),
                            )
                          : const Text('Load Older Requests'),
                    ),
                  ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
