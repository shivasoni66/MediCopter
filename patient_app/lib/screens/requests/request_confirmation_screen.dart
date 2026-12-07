import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/medicine_request.dart';
import '../../navigation/app_router.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicine_request_widgets.dart';
import '../../widgets/status_badge.dart';

class RequestConfirmationScreen extends ConsumerWidget {
  const RequestConfirmationScreen({super.key, this.request});

  final MedicineRequest? request;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isDemoMode = ref.watch(isDemoModeProvider);
    final activeRequest =
        request ?? ref.watch(medicineRequestsProvider).lastSubmittedRequest;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Request Submitted'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 12),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 28),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  children: <Widget>[
                    Container(
                      width: 64,
                      height: 64,
                      decoration: BoxDecoration(
                        color: AppColors.liveGreenSoft,
                        shape: BoxShape.circle,
                        border: Border.all(color: AppColors.liveGreenBorder),
                      ),
                      child: const Icon(
                        Icons.check_rounded,
                        size: 36,
                        color: AppColors.liveGreen,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      'Your medicine request has been submitted successfully.',
                      style: Theme.of(context).textTheme.titleLarge,
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 10),
                    Text(
                      'Your request is waiting for review. Submission does not mean that the medicine has been approved or dispatched.',
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: AppColors.textSecondary,
                        height: 1.4,
                      ),
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            ),
            if (activeRequest != null) ...<Widget>[
              const SizedBox(height: 16),
              Card(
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
                          Text(
                            activeRequest.requestId,
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                          MedicineRequestStatusBadge(
                            status: activeRequest.status,
                          ),
                        ],
                      ),
                      const Divider(height: 24),
                      _SummaryRow(
                        label: 'Medicine name',
                        value: activeRequest.medicineHeading,
                      ),
                      const SizedBox(height: 10),
                      _SummaryRow(
                        label: 'Quantity',
                        value: activeRequest.quantitySummary,
                      ),
                      const SizedBox(height: 10),
                      _SummaryRow(
                        label: 'Delivery destination',
                        value: activeRequest.formattedDestination,
                      ),
                      const SizedBox(height: 10),
                      _SummaryRow(
                        label: 'Submitted at',
                        value: formatDateTime(activeRequest.createdAt),
                      ),
                    ],
                  ),
                ),
              ),
            ],
            const SizedBox(height: 20),
            FilledButton(
              onPressed: () => context.pushReplacement(AppRoutes.myRequests),
              child: const Text('View My Requests'),
            ),
            const SizedBox(height: 10),
            OutlinedButton(
              onPressed: () => context.go(AppRoutes.home),
              child: const Text('Back to Home'),
            ),
          ],
        ),
      ),
    );
  }
}

class _SummaryRow extends StatelessWidget {
  const _SummaryRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(label, style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: 2),
        Text(
          value,
          style: const TextStyle(
            color: AppColors.textPrimary,
            fontSize: 14.5,
            fontWeight: FontWeight.w600,
          ),
        ),
      ],
    );
  }
}
