import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../core/utils/formatters.dart';
import '../../models/medicine_request.dart';
import '../../navigation/app_router.dart';
import '../../state/medicine_requests_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class RequestMedicineScreen extends ConsumerStatefulWidget {
  const RequestMedicineScreen({super.key});

  @override
  ConsumerState<RequestMedicineScreen> createState() =>
      _RequestMedicineScreenState();
}

class _RequestMedicineScreenState extends ConsumerState<RequestMedicineScreen> {
  final GlobalKey<FormState> _formKey = GlobalKey<FormState>();

  final TextEditingController _medicineNameCtrl = TextEditingController();
  final TextEditingController _strengthCtrl = TextEditingController();
  final TextEditingController _quantityCtrl = TextEditingController(text: '1');
  final TextEditingController _instructionsCtrl = TextEditingController();
  final TextEditingController _addressCtrl = TextEditingController();
  final TextEditingController _localityCtrl = TextEditingController();
  final TextEditingController _pinCodeCtrl = TextEditingController();
  final TextEditingController _landmarkCtrl = TextEditingController();

  MedicineForm _selectedForm = MedicineForm.tablet;
  QuantityUnit _selectedUnit = QuantityUnit.tablets;

  @override
  void initState() {
    super.initState();
    for (final ctrl in <TextEditingController>[
      _medicineNameCtrl,
      _strengthCtrl,
      _quantityCtrl,
      _instructionsCtrl,
      _addressCtrl,
      _localityCtrl,
      _pinCodeCtrl,
      _landmarkCtrl,
    ]) {
      ctrl.addListener(_onFieldChanged);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(medicineRequestsProvider.notifier).clearSubmitError();
    });
  }

  @override
  void dispose() {
    for (final ctrl in <TextEditingController>[
      _medicineNameCtrl,
      _strengthCtrl,
      _quantityCtrl,
      _instructionsCtrl,
      _addressCtrl,
      _localityCtrl,
      _pinCodeCtrl,
      _landmarkCtrl,
    ]) {
      ctrl
        ..removeListener(_onFieldChanged)
        ..dispose();
    }
    super.dispose();
  }

  void _onFieldChanged() {
    if (mounted) {
      setState(() {});
    }
  }

  String? _validateMedicineName(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty) return 'Please enter the medicine name.';
    if (v.length < 2) return 'Medicine name must be at least 2 characters.';
    if (v.length > 120) return 'Medicine name must not exceed 120 characters.';
    return null;
  }

  String? _validateStrength(String? value) {
    final v = (value ?? '').trim();
    if (v.length > 60) {
      return 'Strength or variant must not exceed 60 characters.';
    }
    return null;
  }

  String? _validateQuantity(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty) return 'Please enter quantity.';
    final parsed = int.tryParse(v);
    if (parsed == null || parsed < 1 || parsed > 1000) {
      return 'Enter a whole number between 1 and 1000.';
    }
    return null;
  }

  String? _validateInstructions(String? value) {
    final v = (value ?? '').trim();
    if (v.length > 400) {
      return 'Instructions must not exceed 400 characters.';
    }
    return null;
  }

  String? _validateAddress(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty) return 'Please enter your delivery address.';
    if (v.length < 5) return 'Please enter a more complete delivery address.';
    if (v.length > 240) return 'Address must not exceed 240 characters.';
    return null;
  }

  String? _validateLocality(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty) return 'Please enter your area or locality.';
    if (v.length < 2) return 'Locality must be at least 2 characters.';
    if (v.length > 100) return 'Locality must not exceed 100 characters.';
    return null;
  }

  String? _validatePinCode(String? value) {
    final v = (value ?? '').trim();
    if (v.isEmpty) return 'Please enter a 6-digit PIN code.';
    if (!isValidIndianPinCode(v)) {
      return 'Enter a valid 6-digit Indian PIN code (e.g. 462016).';
    }
    return null;
  }

  String? _validateLandmark(String? value) {
    final v = (value ?? '').trim();
    if (v.length > 120) return 'Landmark must not exceed 120 characters.';
    return null;
  }

  bool get _isFormReady {
    return _validateMedicineName(_medicineNameCtrl.text) == null &&
        _validateStrength(_strengthCtrl.text) == null &&
        _validateQuantity(_quantityCtrl.text) == null &&
        _validateInstructions(_instructionsCtrl.text) == null &&
        _validateAddress(_addressCtrl.text) == null &&
        _validateLocality(_localityCtrl.text) == null &&
        _validatePinCode(_pinCodeCtrl.text) == null &&
        _validateLandmark(_landmarkCtrl.text) == null;
  }

  Future<void> _handleSubmit() async {
    if (ref.read(medicineRequestsProvider).isSubmitting) return;
    final isValid = _formKey.currentState?.validate() ?? false;
    if (!isValid) return;

    final parsedQty = int.parse(_quantityCtrl.text.trim());
    final input = CreateMedicineRequestInput(
      medicineName: _medicineNameCtrl.text.trim(),
      strength: _strengthCtrl.text.trim(),
      medicineForm: _selectedForm,
      quantity: parsedQty,
      quantityUnit: _selectedUnit,
      instructions: _instructionsCtrl.text.trim(),
      deliveryAddress: _addressCtrl.text.trim(),
      locality: _localityCtrl.text.trim(),
      pinCode: _pinCodeCtrl.text.trim(),
      landmark: _landmarkCtrl.text.trim(),
    );

    final created = await ref
        .read(medicineRequestsProvider.notifier)
        .submitRequest(input);
    if (!mounted || created == null) return;
    context.pushReplacement(AppRoutes.requestConfirmation, extra: created);
  }

  @override
  Widget build(BuildContext context) {
    final reqState = ref.watch(medicineRequestsProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);
    final canSubmit = _isFormReady && !reqState.isSubmitting;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Request Medicine'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: DemoModeBadge(label: 'DEMO DATA'),
            ),
          TextButton(
            onPressed: reqState.isSubmitting
                ? null
                : () => context.push(AppRoutes.myRequests),
            child: const Text('My Requests'),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        autovalidateMode: AutovalidateMode.onUserInteraction,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              Text(
                'Tell us which medicine you need.',
                style: Theme.of(context).textTheme.bodyMedium
                    ?.copyWith(color: AppColors.textSecondary, fontSize: 15),
              ),
              const SizedBox(height: 14),
              if (reqState.submitError != null) ...<Widget>[
                AppErrorBanner(message: reqState.submitError!),
                const SizedBox(height: 14),
              ],
              const SectionHeader(title: 'Medicine Details'),
              const SizedBox(height: 10),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      TextFormField(
                        key: const Key('field-medicine-name'),
                        controller: _medicineNameCtrl,
                        textCapitalization: TextCapitalization.words,
                        maxLength: 120,
                        decoration: const InputDecoration(
                          labelText: 'Medicine name *',
                          hintText: 'Enter medicine name',
                          counterText: '',
                        ),
                        validator: _validateMedicineName,
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        key: const Key('field-strength'),
                        controller: _strengthCtrl,
                        maxLength: 60,
                        decoration: const InputDecoration(
                          labelText: 'Strength or variant (optional)',
                          hintText: 'Example: 500 mg',
                          counterText: '',
                        ),
                        validator: _validateStrength,
                      ),
                      const SizedBox(height: 14),
                      DropdownButtonFormField<MedicineForm>(
                        key: const Key('field-medicine-form'),
                        initialValue: _selectedForm,
                        isExpanded: true,
                        decoration: const InputDecoration(
                          labelText: 'Medicine form *',
                        ),
                        items: MedicineForm.values
                            .map(
                              (form) => DropdownMenuItem<MedicineForm>(
                                value: form,
                                child: Text(form.label),
                              ),
                            )
                            .toList(),
                        onChanged: reqState.isSubmitting
                            ? null
                            : (value) {
                                if (value != null) {
                                  setState(() => _selectedForm = value);
                                }
                              },
                      ),
                      const SizedBox(height: 14),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          Expanded(
                            flex: 2,
                            child: TextFormField(
                              key: const Key('field-quantity'),
                              controller: _quantityCtrl,
                              keyboardType: TextInputType.number,
                              inputFormatters: <TextInputFormatter>[
                                FilteringTextInputFormatter.digitsOnly,
                                LengthLimitingTextInputFormatter(4),
                              ],
                              decoration: const InputDecoration(
                                labelText: 'Quantity *',
                              ),
                              validator: _validateQuantity,
                            ),
                          ),
                          const SizedBox(width: 12),
                          Expanded(
                            flex: 3,
                            child: DropdownButtonFormField<QuantityUnit>(
                              key: const Key('field-quantity-unit'),
                              initialValue: _selectedUnit,
                              isExpanded: true,
                              decoration: const InputDecoration(
                                labelText: 'Quantity unit *',
                              ),
                              items: QuantityUnit.values
                                  .map(
                                    (unit) => DropdownMenuItem<QuantityUnit>(
                                      value: unit,
                                      child: Text(unit.label),
                                    ),
                                  )
                                  .toList(),
                              onChanged: reqState.isSubmitting
                                  ? null
                                  : (value) {
                                      if (value != null) {
                                        setState(() => _selectedUnit = value);
                                      }
                                    },
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        key: const Key('field-instructions'),
                        controller: _instructionsCtrl,
                        maxLines: 3,
                        maxLength: 400,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Additional instructions',
                          hintText: 'Add any important details (optional)',
                          alignLabelWithHint: true,
                        ),
                        validator: _validateInstructions,
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 20),
              const SectionHeader(title: 'Delivery Destination'),
              const SizedBox(height: 10),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      TextFormField(
                        key: const Key('field-delivery-address'),
                        controller: _addressCtrl,
                        maxLines: 2,
                        maxLength: 240,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Full delivery address *',
                          hintText: 'House / flat number, street, building',
                          counterText: '',
                          alignLabelWithHint: true,
                        ),
                        validator: _validateAddress,
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        key: const Key('field-locality'),
                        controller: _localityCtrl,
                        maxLength: 100,
                        textCapitalization: TextCapitalization.words,
                        decoration: const InputDecoration(
                          labelText: 'Area / locality *',
                          hintText: 'Neighborhood or sector name',
                          counterText: '',
                        ),
                        validator: _validateLocality,
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        key: const Key('field-pin-code'),
                        controller: _pinCodeCtrl,
                        keyboardType: TextInputType.number,
                        maxLength: 6,
                        inputFormatters: <TextInputFormatter>[
                          FilteringTextInputFormatter.digitsOnly,
                          LengthLimitingTextInputFormatter(6),
                        ],
                        decoration: const InputDecoration(
                          labelText: 'PIN code *',
                          hintText: '6-digit Indian PIN code',
                          counterText: '',
                        ),
                        validator: _validatePinCode,
                      ),
                      const SizedBox(height: 14),
                      TextFormField(
                        key: const Key('field-landmark'),
                        controller: _landmarkCtrl,
                        maxLength: 120,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Landmark (optional)',
                          hintText: 'Nearby school, clinic, or gate',
                          counterText: '',
                        ),
                        validator: _validateLandmark,
                      ),
                    ],
                  ),
                ),
              ),
              if (_isFormReady) ...<Widget>[
                const SizedBox(height: 20),
                const SectionHeader(title: 'Review Before Submitting'),
                const SizedBox(height: 10),
                Card(
                  color: AppColors.surface,
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        _ReviewLine(
                          label: 'Medicine',
                          value: _strengthCtrl.text.trim().isEmpty
                              ? '${_medicineNameCtrl.text.trim()} (${_selectedForm.label})'
                              : '${_medicineNameCtrl.text.trim()} (${_strengthCtrl.text.trim()}, ${_selectedForm.label})',
                        ),
                        const SizedBox(height: 8),
                        _ReviewLine(
                          label: 'Quantity',
                          value:
                              '${_quantityCtrl.text.trim()} ${_selectedUnit.label}',
                        ),
                        const SizedBox(height: 8),
                        _ReviewLine(
                          label: 'Destination',
                          value: [
                            _addressCtrl.text.trim(),
                            _localityCtrl.text.trim(),
                            'PIN ${_pinCodeCtrl.text.trim()}',
                            if (_landmarkCtrl.text.trim().isNotEmpty)
                              'Landmark: ${_landmarkCtrl.text.trim()}',
                          ].join(', '),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 16),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: AppColors.infoBlueSoft,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.infoBlueBorder),
                ),
                child: const Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Icon(
                      Icons.info_outline,
                      size: 19,
                      color: AppColors.infoBlue,
                    ),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Medicine requests are subject to review and availability. Submitting a request does not confirm approval or delivery.',
                        style: TextStyle(
                          color: AppColors.textPrimary,
                          fontSize: 13,
                          height: 1.4,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              FilledButton(
                key: const Key('btn-submit-medicine-request'),
                onPressed: canSubmit ? _handleSubmit : null,
                child: reqState.isSubmitting
                    ? const SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(
                          strokeWidth: 2.5,
                          color: Colors.white,
                        ),
                      )
                    : const Text('Submit Medicine Request'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReviewLine extends StatelessWidget {
  const _ReviewLine({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        SizedBox(
          width: 92,
          child: Text(label, style: Theme.of(context).textTheme.bodySmall),
        ),
        Expanded(
          child: Text(
            value,
            style: const TextStyle(
              color: AppColors.textPrimary,
              fontSize: 14,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ],
    );
  }
}
