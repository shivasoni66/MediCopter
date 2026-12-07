import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/state_views.dart';

class PhoneLoginScreen extends ConsumerStatefulWidget {
  const PhoneLoginScreen({super.key});

  @override
  ConsumerState<PhoneLoginScreen> createState() => _PhoneLoginScreenState();
}

class _PhoneLoginScreenState extends ConsumerState<PhoneLoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _phoneController = TextEditingController();

  String _countryCode = '+91';

  static const List<String> _countryCodes = <String>[
    '+91',
    '+1',
    '+44',
    '+971',
  ];

  @override
  void dispose() {
    _phoneController.dispose();
    super.dispose();
  }

  String _buildE164Phone(String rawInput) {
    final trimmed = rawInput.trim().replaceAll(RegExp(r'[\s\-()]'), '');
    if (trimmed.startsWith('+')) {
      return trimmed;
    }
    final digitsOnly = trimmed.replaceAll(RegExp(r'[^0-9]'), '');
    if (_countryCode == '+91' &&
        digitsOnly.length == 12 &&
        digitsOnly.startsWith('91')) {
      return '+$digitsOnly';
    }
    final strippedLeadingZero =
        digitsOnly.startsWith('0') &&
            (digitsOnly.length > 10 ||
                (_countryCode != '+91' && digitsOnly.length >= 10))
        ? digitsOnly.substring(1)
        : digitsOnly;
    return '$_countryCode$strippedLeadingZero';
  }

  String? _validatePhone(String? value) {
    final raw = (value ?? '').trim();
    if (raw.isEmpty) {
      return 'Enter your registered mobile number.';
    }
    final e164 = _buildE164Phone(raw);
    if (!RegExp(r'^\+[1-9][0-9]{7,14}$').hasMatch(e164)) {
      return 'Enter a valid mobile number (for example, 9876543210).';
    }
    return null;
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    FocusScope.of(context).unfocus();

    final e164 = _buildE164Phone(_phoneController.text);
    final sent = await ref.read(authProvider.notifier).requestOtp(e164);
    if (!mounted) return;

    final currentAuth = ref.read(authProvider);
    if (sent && !currentAuth.isSignedIn && currentAuth.verificationId != null) {
      context.push(AppRoutes.otp);
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);
    final isDenied = authState.status == AuthStatus.denied;

    return Scaffold(
      backgroundColor: AppColors.background,
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
                  const Center(child: MedicopterLogo(size: 68)),
                  const SizedBox(height: 18),
                  Text(
                    'MEDICOPTER',
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                      letterSpacing: 0.6,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Patient Medical Delivery Tracking',
                    style: Theme.of(context).textTheme.bodyMedium,
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 24),
                  if (!authState.firebaseAvailable) ...<Widget>[
                    const AppErrorBanner(
                      isWarning: true,
                      message: 'Phone verification is not configured in this build. Please add Firebase Android configuration (google-services.json) to sign in.',
                    ),
                    const SizedBox(height: 16),
                  ],
                  if (authState.errorMessage != null) ...<Widget>[
                    AppErrorBanner(
                      isWarning: !isDenied,
                      message: authState.errorMessage!,
                    ),
                    const SizedBox(height: 16),
                  ],
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Form(
                        key: _formKey,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: <Widget>[
                            Text(
                              'Patient Sign In',
                              style: Theme.of(context).textTheme.titleLarge,
                            ),
                            const SizedBox(height: 6),
                            Text(
                              'Enter the phone number registered for your MEDICOPTER delivery. We will send a 6-digit verification code via SMS.',
                              style: Theme.of(context).textTheme.bodyMedium,
                            ),
                            const SizedBox(height: 20),
                            Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                                SizedBox(
                                  width: 114,
                                  child: DropdownButtonFormField<String>(
                                    initialValue: _countryCode,
                                    isExpanded: true,
                                    decoration: const InputDecoration(
                                      labelText: 'Code',
                                      contentPadding: EdgeInsets.symmetric(
                                        horizontal: 12,
                                        vertical: 14,
                                      ),
                                    ),
                                    items: _countryCodes
                                        .map(
                                          (code) => DropdownMenuItem<String>(
                                            value: code,
                                            child: Text(code),
                                          ),
                                        )
                                        .toList(),
                                    onChanged: authState.isSendingOtp
                                        ? null
                                        : (val) {
                                            if (val == null) return;
                                            setState(() => _countryCode = val);
                                          },
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: TextFormField(
                                    controller: _phoneController,
                                    enabled: !authState.isSendingOtp,
                                    keyboardType: TextInputType.phone,
                                    textInputAction: TextInputAction.done,
                                    inputFormatters: <TextInputFormatter>[
                                      FilteringTextInputFormatter.allow(
                                        RegExp(r'[0-9+\s\-]'),
                                      ),
                                    ],
                                    decoration: const InputDecoration(
                                      labelText: 'Mobile Number',
                                      hintText: '9876543210',
                                      helperText:
                                          'Indian numbers default to +91',
                                    ),
                                    validator: _validatePhone,
                                    onFieldSubmitted: (_) => _submit(),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 20),
                            PrimaryActionButton(
                              label: 'Send OTP',
                              loadingLabel: 'Sending code...',
                              icon: Icons.sms_outlined,
                              isLoading: authState.isSendingOtp,
                              onPressed:
                                  authState.firebaseAvailable &&
                                      !authState.isSendingOtp
                                  ? _submit
                                  : null,
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  Text(
                    'Access is limited to enrolled patients assigned to a MEDICOPTER delivery.',
                    style: Theme.of(context).textTheme.bodySmall,
                    textAlign: TextAlign.center,
                  ),
                  if (isDemoMode) ...<Widget>[
                    const SizedBox(height: 16),
                    OutlinedButton.icon(
                      onPressed: () =>
                          ref.read(authProvider.notifier).resumeDemoSession(),
                      icon: const Icon(Icons.play_arrow_outlined),
                      label: const Text('Resume Demo Mode'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
