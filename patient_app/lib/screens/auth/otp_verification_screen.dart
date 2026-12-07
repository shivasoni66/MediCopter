import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../widgets/state_views.dart';

class OtpVerificationScreen extends ConsumerStatefulWidget {
  const OtpVerificationScreen({super.key});

  @override
  ConsumerState<OtpVerificationScreen> createState() =>
      _OtpVerificationScreenState();
}

class _OtpVerificationScreenState extends ConsumerState<OtpVerificationScreen> {
  final _formKey = GlobalKey<FormState>();
  final _otpController = TextEditingController();

  Timer? _cooldownTimer;
  int _secondsRemaining = 30;

  @override
  void initState() {
    super.initState();
    _startCooldown();
  }

  @override
  void dispose() {
    _cooldownTimer?.cancel();
    _otpController.dispose();
    super.dispose();
  }

  void _startCooldown() {
    _cooldownTimer?.cancel();
    setState(() => _secondsRemaining = 30);
    _cooldownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (_secondsRemaining <= 1) {
        timer.cancel();
        setState(() => _secondsRemaining = 0);
      } else {
        setState(() => _secondsRemaining -= 1);
      }
    });
  }

  Future<void> _verifyOtp() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    FocusScope.of(context).unfocus();

    await ref
        .read(authProvider.notifier)
        .verifyOtpAndSignIn(_otpController.text.trim());
  }

  Future<void> _resendOtp() async {
    final phone = ref.read(authProvider).pendingPhoneE164;
    if (phone == null || phone.isEmpty) return;

    final sent = await ref
        .read(authProvider.notifier)
        .requestOtp(phone, isResend: true);
    if (!mounted) return;
    if (sent) {
      _startCooldown();
    }
  }

  void _changeNumber() {
    ref.read(authProvider.notifier).clearError();
    if (context.canPop()) {
      context.pop();
    } else {
      context.go(AppRoutes.login);
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final phone = authState.pendingPhoneE164 ?? 'your mobile number';
    final isDenied = authState.status == AuthStatus.denied;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Verify Phone Number'),
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          tooltip: 'Back to phone login',
          onPressed: _changeNumber,
        ),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: <Widget>[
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
                              'Enter Verification Code',
                              style: Theme.of(context).textTheme.titleLarge,
                            ),
                            const SizedBox(height: 8),
                            Text(
                              'Enter the 6-digit SMS code sent to $phone.',
                              style: Theme.of(context).textTheme.bodyMedium,
                            ),
                            const SizedBox(height: 20),
                            TextFormField(
                              controller: _otpController,
                              enabled: !authState.isVerifyingOtp,
                              keyboardType: TextInputType.number,
                              textInputAction: TextInputAction.done,
                              maxLength: 6,
                              autofillHints: const <String>[
                                AutofillHints.oneTimeCode,
                              ],
                              inputFormatters: <TextInputFormatter>[
                                FilteringTextInputFormatter.digitsOnly,
                              ],
                              style: const TextStyle(
                                fontSize: 22,
                                fontWeight: FontWeight.w700,
                                letterSpacing: 6,
                              ),
                              textAlign: TextAlign.center,
                              decoration: const InputDecoration(
                                labelText: '6-Digit OTP',
                                counterText: '',
                                hintText: '••••••',
                              ),
                              validator: (val) {
                                final digits = (val ?? '').trim();
                                if (digits.length != 6) {
                                  return 'Enter the 6-digit verification code.';
                                }
                                return null;
                              },
                              onFieldSubmitted: (_) => _verifyOtp(),
                            ),
                            const SizedBox(height: 20),
                            PrimaryActionButton(
                              label: 'Verify OTP',
                              loadingLabel: 'Verifying...',
                              icon: Icons.verified_user_outlined,
                              isLoading: authState.isVerifyingOtp,
                              onPressed: authState.isVerifyingOtp
                                  ? null
                                  : _verifyOtp,
                            ),
                            const SizedBox(height: 12),
                            Wrap(
                              alignment: WrapAlignment.spaceBetween,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              spacing: 8,
                              runSpacing: 4,
                              children: <Widget>[
                                TextButton(
                                  onPressed: authState.isVerifyingOtp
                                      ? null
                                      : _changeNumber,
                                  child: const Text('Change number'),
                                ),
                                TextButton(
                                  onPressed:
                                      _secondsRemaining == 0 &&
                                          !authState.isSendingOtp &&
                                          !authState.isVerifyingOtp
                                      ? _resendOtp
                                      : null,
                                  child: Text(
                                    _secondsRemaining > 0
                                        ? 'Resend OTP (${_secondsRemaining}s)'
                                        : 'Resend OTP',
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
