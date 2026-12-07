import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/errors/app_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/medicine_request.dart';
import '../../state/auth_notifier.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicine_request_widgets.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class RequestDetailsScreen extends ConsumerStatefulWidget {
  const RequestDetailsScreen({
    super.key,
    required this.requestId,
    this.initialRequest,
  });

  final String requestId;
  final MedicineRequest? initialRequest;

  @override
  ConsumerState<RequestDetailsScreen> createState() =>
      _RequestDetailsScreenState();
}

class _RequestDetailsScreenState extends ConsumerState<RequestDetailsScreen> {
  MedicineRequest? _request;
  bool _isLoading = true;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _request = widget.initialRequest;
    _loadRequest();
  }

  Future<void> _loadRequest() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final fetched = await ref
          .read(medicineRequestRepositoryProvider)
          .getRequestById(widget.requestId);
      if (!mounted) return;
      setState(() {
        _request = fetched;
        _isLoading = false;
      });
    } on AppException catch (e) {
      if (!mounted) return;
      if (e.requiresSignOut) {
        setState(() {
          _errorMessage = e.message;
          _isLoading = false;
        });
        await ref
            .read(authProvider.notifier)
            .authorizeExistingFirebaseSession();
        return;
      }
      setState(() {
        _errorMessage = e.message;
        _isLoading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _errorMessage = 'Unable to load request details right now.';
        _isLoading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDemoMode = ref.watch(isDemoModeProvider);
    final listMatches = ref
        .watch(medicineRequestsProvider)
        .requests
        .where((item) => item.requestId == widget.requestId);
    final providerMatch = listMatches.isNotEmpty ? listMatches.first : null;
    MedicineRequest? displayRequest = _request ?? providerMatch;
    if (_request != null && providerMatch != null) {
      final fetchedLen = _request!.timeline.length;
      final liveLen = providerMatch.timeline.length;
      final providerNewer =
          liveLen > fetchedLen ||
          (liveLen == fetchedLen &&
              providerMatch.updatedAt != null &&
              _request!.updatedAt != null &&
              providerMatch.updatedAt!.isAfter(_request!.updatedAt!));
      if (providerNewer) {
        displayRequest = providerMatch;
      }
    }

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Request Details'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
          IconButton(
            tooltip: 'Refresh request details',
            icon: const Icon(Icons.refresh),
            onPressed: _loadRequest,
          ),
        ],
      ),
      body: _buildBody(context, displayRequest),
    );
  }

  Widget _buildBody(BuildContext context, MedicineRequest? request) {
    if (_isLoading && request == null) {
      return const AppLoadingView(message: 'Loading request details...');
    }

    if (_errorMessage != null && request == null) {
      return Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: AppEmptyView(
            icon: Icons.error_outline,
            title: 'Request unavailable',
            message: _errorMessage!,
            actionLabel: 'Try Again',
            onAction: _loadRequest,
          ),
        ),
      );
    }

    if (request == null) {
      return const Center(
        child: SingleChildScrollView(
          padding: EdgeInsets.all(20),
          child: AppEmptyView(
            icon: Icons.medication_outlined,
            title: 'Medicine request not found',
            message:
                'This medicine request could not be found in your account.',
          ),
        ),
      );
    }

    final timeline = request.timeline.reversed.toList(growable: false);

    return RefreshIndicator(
      color: AppColors.medicalRed,
      onRefresh: _loadRequest,
      child: SingleChildScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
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
                        MedicineRequestStatusBadge(status: request.status),
                        Text(
                          request.requestId,
                          style: Theme.of(context).textTheme.bodySmall
                              ?.copyWith(fontWeight: FontWeight.w600),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                      request.medicineHeading,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      medicineRequestStatusExplanation(request.status),
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: AppColors.textSecondary,
                        height: 1.4,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            const SectionHeader(title: 'Medicine Details'),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    _DetailFieldRow(
                      label: 'Medicine Name',
                      value: request.medicineName,
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(
                      label: 'Strength / Variant',
                      value:
                          (request.strength != null &&
                              request.strength!.isNotEmpty)
                          ? request.strength!
                          : 'Not specified',
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(
                      label: 'Medicine Form',
                      value: request.medicineForm.label,
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(
                      label: 'Quantity',
                      value: request.quantitySummary,
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(
                      label: 'Additional Instructions',
                      value:
                          (request.instructions != null &&
                              request.instructions!.isNotEmpty)
                          ? request.instructions!
                          : 'None provided',
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            const SectionHeader(title: 'Delivery Address'),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    _DetailFieldRow(
                      label: 'Full Address',
                      value: request.deliveryAddress,
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(
                      label: 'Area / Locality',
                      value: request.locality,
                    ),
                    const Divider(height: 20),
                    _DetailFieldRow(label: 'PIN Code', value: request.pinCode),
                    if (request.landmark != null &&
                        request.landmark!.isNotEmpty) ...<Widget>[
                      const Divider(height: 20),
                      _DetailFieldRow(
                        label: 'Landmark',
                        value: request.landmark!,
                      ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            const SectionHeader(title: 'Submission & Status Updates'),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    _DetailFieldRow(
                      label: 'Submitted',
                      value: formatDateTime(request.createdAt),
                    ),
                    if (timeline.isNotEmpty) ...<Widget>[
                      const Divider(height: 24),
                      ...List<Widget>.generate(timeline.length, (i) {
                        final entry = timeline[i];
                        final isLast = i == timeline.length - 1;
                        return Padding(
                          padding: EdgeInsets.only(bottom: isLast ? 0 : 14),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: <Widget>[
                              Container(
                                margin: const EdgeInsets.only(top: 4),
                                width: 10,
                                height: 10,
                                decoration: const BoxDecoration(
                                  color: AppColors.medicalRed,
                                  shape: BoxShape.circle,
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: <Widget>[
                                    Text(
                                      medicineRequestStatusLabel(entry.status),
                                      style: Theme.of(context)
                                          .textTheme
                                          .titleSmall,
                                    ),
                                    if (entry.message.isNotEmpty) ...<Widget>[
                                      const SizedBox(height: 2),
                                      Text(
                                        entry.message,
                                        style: Theme.of(context)
                                            .textTheme
                                            .bodyMedium,
                                      ),
                                    ],
                                    const SizedBox(height: 2),
                                    Text(
                                      formatDateTime(entry.timestamp),
                                      style: Theme.of(context)
                                          .textTheme
                                          .bodySmall,
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        );
                      }),
                    ],
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DetailFieldRow extends StatelessWidget {
  const _DetailFieldRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(label, style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: 3),
        Text(
          value,
          style: const TextStyle(
            color: AppColors.textPrimary,
            fontSize: 14.5,
            fontWeight: FontWeight.w500,
          ),
        ),
      ],
    );
  }
}
