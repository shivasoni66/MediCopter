import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/errors/app_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../widgets/state_views.dart';

class ForgotPasswordScreen extends ConsumerStatefulWidget {
  const ForgotPasswordScreen({super.key});

  @override
  ConsumerState<ForgotPasswordScreen> createState() =>
      _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends ConsumerState<ForgotPasswordScreen> {
  static final RegExp _emailRegex = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  final _requestFormKey = GlobalKey<FormState>();
  final _resetFormKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _tokenController = TextEditingController();
  final _newPasswordController = TextEditingController();
  final _confirmPasswordController = TextEditingController();

  bool _checkingAvailability = true;
  bool _resetAvailable = false;
  bool _submitting = false;
  bool _emailSentStep = false;
  bool _resetCompleted = false;
  bool _obscureNewPassword = true;
  String? _errorMessage;
  String? _infoMessage;

  @override
  void initState() {
    super.initState();
    _loadAvailability();
  }

  @override
  void dispose() {
    _emailController.dispose();
    _tokenController.dispose();
    _newPasswordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> _loadAvailability() async {
    try {
      final status = await ref
          .read(authProvider.notifier)
          .fetchPasswordResetStatus();
      if (!mounted) return;
      setState(() {
        _checkingAvailability = false;
        _resetAvailable = status.enabled;
      });
    } on AppException catch (e) {
      if (!mounted) return;
      setState(() {
        _checkingAvailability = false;
        _resetAvailable = false;
        _errorMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _checkingAvailability = false;
        _resetAvailable = false;
        _errorMessage =
            'Unable to check password reset availability right now.';
      });
    }
  }

  Future<void> _submitResetRequest() async {
    FocusScope.of(context).unfocus();
    if (!_requestFormKey.currentState!.validate()) return;
    setState(() {
      _submitting = true;
      _errorMessage = null;
      _infoMessage = null;
    });
    try {
      final res = await ref
          .read(authProvider.notifier)
          .requestPasswordReset(email: _emailController.text.trim());
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _emailSentStep = true;
        _infoMessage = res.message;
      });
    } on AppException catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        if (e.code == 'EMAIL_PROVIDER_UNCONFIGURED') {
          _resetAvailable = false;
        }
        _errorMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorMessage =
            'Unable to send reset instructions right now. Please retry.';
      });
    }
  }

  Future<void> _submitNewPassword() async {
    FocusScope.of(context).unfocus();
    if (!_resetFormKey.currentState!.validate()) return;
    setState(() {
      _submitting = true;
      _errorMessage = null;
    });
    try {
      await ref
          .read(authProvider.notifier)
          .resetPassword(
            token: _tokenController.text.trim(),
            newPassword: _newPasswordController.text,
          );
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _resetCompleted = true;
        _infoMessage =
            'Your password has been updated. Please sign in with your new password.';
      });
    } on AppException catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorMessage = e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorMessage =
            'Unable to reset your password right now. Please verify your reset token and try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          tooltip: 'Back to Sign In',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: _submitting ? null : () => context.go(AppRoutes.login),
        ),
        title: const Text('Reset Password'),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: _buildBody(context),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_checkingAvailability) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            CircularProgressIndicator(),
            SizedBox(height: 16),
            Text('Checking email recovery service availability...'),
          ],
        ),
      );
    }

    if (_resetCompleted) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.liveGreenSoft,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.liveGreenBorder),
            ),
            child: Row(
              children: <Widget>[
                const Icon(
                  Icons.check_circle_outline_rounded,
                  color: AppColors.liveGreen,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    _infoMessage ?? 'Password updated.',
                    style: const TextStyle(
                      color: AppColors.liveGreen,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          PrimaryActionButton(
            key: const Key('forgot-back-to-login-button'),
            label: 'Back to Sign In',
            onPressed: () => context.go(AppRoutes.login),
          ),
        ],
      );
    }

    if (!_resetAvailable) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          const Row(
            children: <Widget>[
              Icon(Icons.mail_lock_outlined, color: AppColors.staleAmber),
              SizedBox(width: 10),
              Expanded(
                child: Text(
                  'Email Recovery Not Configured',
                  style: TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                    color: AppColors.textPrimary,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: AppColors.staleAmberSoft,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.staleAmberBorder),
            ),
            child: Text(
              _errorMessage ??
                  'Password reset requires an email delivery provider configured on the MEDICOPTER server (EMAIL_PROVIDER, EMAIL_FROM, and API credentials). Please contact your clinic coordinator for assistance.',
              style: const TextStyle(
                color: AppColors.textPrimary,
                fontSize: 13.5,
                height: 1.45,
              ),
            ),
          ),
          const SizedBox(height: 20),
          OutlinedButton(
            key: const Key('forgot-back-to-login-button'),
            onPressed: () => context.go(AppRoutes.login),
            child: const Text('Back to Sign In'),
          ),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        Text(
          _emailSentStep
              ? 'Enter Reset Token & New Password'
              : 'Forgot your password?',
          style: Theme.of(context).textTheme.titleLarge,
        ),
        const SizedBox(height: 6),
        Text(
          _emailSentStep
              ? 'Enter the one-time token sent to your email and choose a new password.'
              : 'Enter the email address registered with your MEDICOPTER patient account.',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        if (_errorMessage != null) ...<Widget>[
          const SizedBox(height: 16),
          AppErrorBanner(message: _errorMessage!),
        ],
        if (_infoMessage != null) ...<Widget>[
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.infoBlueSoft,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: AppColors.infoBlueBorder),
            ),
            child: Text(
              _infoMessage!,
              style: const TextStyle(
                color: AppColors.infoBlue,
                fontSize: 13.5,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
        ],
        const SizedBox(height: 18),
        if (!_emailSentStep)
          Form(
            key: _requestFormKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                TextFormField(
                  key: const Key('forgot-email-input'),
                  controller: _emailController,
                  enabled: !_submitting,
                  keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(
                    labelText: 'Email Address',
                    hintText: 'you@example.com',
                    prefixIcon: Icon(Icons.email_outlined),
                  ),
                  validator: (value) {
                    final clean = (value ?? '').trim();
                    if (clean.isEmpty) {
                      return 'Please enter your email address.';
                    }
                    if (!_emailRegex.hasMatch(clean)) {
                      return 'Please enter a valid email address.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 18),
                PrimaryActionButton(
                  key: const Key('forgot-send-button'),
                  label: 'Send Reset Email',
                  loadingLabel: 'Sending...',
                  isLoading: _submitting,
                  onPressed: _submitResetRequest,
                ),
                const SizedBox(height: 10),
                TextButton(
                  onPressed: _submitting
                      ? null
                      : () => setState(() {
                          _emailSentStep = true;
                          _errorMessage = null;
                        }),
                  child: const Text('I already have a reset token'),
                ),
              ],
            ),
          )
        else
          Form(
            key: _resetFormKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                TextFormField(
                  key: const Key('reset-token-input'),
                  controller: _tokenController,
                  enabled: !_submitting,
                  decoration: const InputDecoration(
                    labelText: 'Reset Token',
                    hintText: 'Paste reset token from email',
                    prefixIcon: Icon(Icons.vpn_key_outlined),
                  ),
                  validator: (value) {
                    if ((value ?? '').trim().isEmpty) {
                      return 'Please enter your reset token.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 14),
                TextFormField(
                  key: const Key('reset-new-password-input'),
                  controller: _newPasswordController,
                  enabled: !_submitting,
                  obscureText: _obscureNewPassword,
                  decoration: InputDecoration(
                    labelText: 'New Password',
                    hintText: 'At least 8 characters',
                    prefixIcon: const Icon(Icons.lock_outline_rounded),
                    suffixIcon: IconButton(
                      onPressed: () {
                        setState(() {
                          _obscureNewPassword = !_obscureNewPassword;
                        });
                      },
                      icon: Icon(
                        _obscureNewPassword
                            ? Icons.visibility_outlined
                            : Icons.visibility_off_outlined,
                      ),
                    ),
                  ),
                  validator: (value) {
                    final raw = value ?? '';
                    if (raw.length < 8) {
                      return 'Password must be at least 8 characters.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 14),
                TextFormField(
                  key: const Key('reset-confirm-password-input'),
                  controller: _confirmPasswordController,
                  enabled: !_submitting,
                  obscureText: _obscureNewPassword,
                  decoration: const InputDecoration(
                    labelText: 'Confirm New Password',
                    prefixIcon: Icon(Icons.lock_reset_rounded),
                  ),
                  validator: (value) {
                    if ((value ?? '') != _newPasswordController.text) {
                      return 'Passwords do not match.';
                    }
                    return null;
                  },
                ),
                const SizedBox(height: 18),
                PrimaryActionButton(
                  key: const Key('reset-password-submit-button'),
                  label: 'Update Password',
                  loadingLabel: 'Updating...',
                  isLoading: _submitting,
                  onPressed: _submitNewPassword,
                ),
                const SizedBox(height: 10),
                TextButton(
                  onPressed: _submitting
                      ? null
                      : () => setState(() {
                          _emailSentStep = false;
                          _errorMessage = null;
                        }),
                  child: const Text('Request another token'),
                ),
              ],
            ),
          ),
      ],
    );
  }
}
