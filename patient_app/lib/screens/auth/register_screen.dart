import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/state_views.dart';

class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  static final RegExp _emailRegex = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  final _formKey = GlobalKey<FormState>();
  final _nameController = TextEditingController();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmPasswordController = TextEditingController();
  bool _obscurePassword = true;
  bool _obscureConfirmPassword = true;

  @override
  void dispose() {
    _nameController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    if (!_formKey.currentState!.validate()) return;
    await ref
        .read(authProvider.notifier)
        .registerWithEmail(
          name: _nameController.text.trim(),
          email: _emailController.text.trim(),
          password: _passwordController.text,
        );
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);

    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          tooltip: 'Back to Sign In',
          icon: const Icon(Icons.arrow_back_rounded),
          onPressed: authState.isBusy
              ? null
              : () {
                  ref.read(authProvider.notifier).clearError();
                  context.go(AppRoutes.login);
                },
        ),
        title: const Text('Create Account'),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 20),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: <Widget>[
                  const MedicopterLogo(size: 52),
                  const SizedBox(height: 12),
                  Text(
                    'Patient Registration',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Create your MEDICOPTER patient account to request medicine deliveries.',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                  const SizedBox(height: 20),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Form(
                        key: _formKey,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: <Widget>[
                            if (authState.errorMessage != null) ...<Widget>[
                              AppErrorBanner(message: authState.errorMessage!),
                              const SizedBox(height: 16),
                            ],
                            Text(
                              'Full Name',
                              style: Theme.of(context).textTheme.titleSmall,
                            ),
                            const SizedBox(height: 8),
                            TextFormField(
                              key: const Key('register-name-input'),
                              controller: _nameController,
                              enabled: !authState.isBusy,
                              textCapitalization: TextCapitalization.words,
                              textInputAction: TextInputAction.next,
                              autofillHints: const <String>[AutofillHints.name],
                              decoration: const InputDecoration(
                                hintText: 'e.g. Aarav Verma',
                                prefixIcon: Icon(Icons.person_outline_rounded),
                              ),
                              validator: (value) {
                                final clean = (value ?? '').trim();
                                if (clean.isEmpty) {
                                  return 'Please enter your full name.';
                                }
                                return null;
                              },
                              onChanged: (_) => ref
                                  .read(authProvider.notifier)
                                  .clearError(),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              'Email Address',
                              style: Theme.of(context).textTheme.titleSmall,
                            ),
                            const SizedBox(height: 8),
                            TextFormField(
                              key: const Key('register-email-input'),
                              controller: _emailController,
                              enabled: !authState.isBusy,
                              keyboardType: TextInputType.emailAddress,
                              textInputAction: TextInputAction.next,
                              autofillHints: const <String>[AutofillHints.email],
                              decoration: const InputDecoration(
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
                              onChanged: (_) => ref
                                  .read(authProvider.notifier)
                                  .clearError(),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              'Password',
                              style: Theme.of(context).textTheme.titleSmall,
                            ),
                            const SizedBox(height: 8),
                            TextFormField(
                              key: const Key('register-password-input'),
                              controller: _passwordController,
                              enabled: !authState.isBusy,
                              obscureText: _obscurePassword,
                              textInputAction: TextInputAction.next,
                              autofillHints: const <String>[
                                AutofillHints.newPassword,
                              ],
                              decoration: InputDecoration(
                                hintText: 'At least 8 characters',
                                prefixIcon: const Icon(Icons.lock_outline_rounded),
                                suffixIcon: IconButton(
                                  key: const Key('register-password-toggle'),
                                  tooltip: _obscurePassword
                                      ? 'Show password'
                                      : 'Hide password',
                                  onPressed: () {
                                    setState(() {
                                      _obscurePassword = !_obscurePassword;
                                    });
                                  },
                                  icon: Icon(
                                    _obscurePassword
                                        ? Icons.visibility_outlined
                                        : Icons.visibility_off_outlined,
                                  ),
                                ),
                              ),
                              validator: (value) {
                                final raw = value ?? '';
                                if (raw.isEmpty) {
                                  return 'Please enter a password.';
                                }
                                if (raw.length < 8) {
                                  return 'Password must be at least 8 characters.';
                                }
                                return null;
                              },
                              onChanged: (_) => ref
                                  .read(authProvider.notifier)
                                  .clearError(),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              'Confirm Password',
                              style: Theme.of(context).textTheme.titleSmall,
                            ),
                            const SizedBox(height: 8),
                            TextFormField(
                              key: const Key('register-confirm-password-input'),
                              controller: _confirmPasswordController,
                              enabled: !authState.isBusy,
                              obscureText: _obscureConfirmPassword,
                              textInputAction: TextInputAction.done,
                              decoration: InputDecoration(
                                hintText: 'Re-enter your password',
                                prefixIcon: const Icon(Icons.lock_reset_rounded),
                                suffixIcon: IconButton(
                                  key: const Key(
                                    'register-confirm-password-toggle',
                                  ),
                                  tooltip: _obscureConfirmPassword
                                      ? 'Show confirm password'
                                      : 'Hide confirm password',
                                  onPressed: () {
                                    setState(() {
                                      _obscureConfirmPassword =
                                          !_obscureConfirmPassword;
                                    });
                                  },
                                  icon: Icon(
                                    _obscureConfirmPassword
                                        ? Icons.visibility_outlined
                                        : Icons.visibility_off_outlined,
                                  ),
                                ),
                              ),
                              validator: (value) {
                                final raw = value ?? '';
                                if (raw.isEmpty) {
                                  return 'Please confirm your password.';
                                }
                                if (raw != _passwordController.text) {
                                  return 'Passwords do not match.';
                                }
                                return null;
                              },
                              onChanged: (_) => ref
                                  .read(authProvider.notifier)
                                  .clearError(),
                              onFieldSubmitted: (_) => _submit(),
                            ),
                            const SizedBox(height: 22),
                            PrimaryActionButton(
                              key: const Key('register-submit-button'),
                              label: 'Create Account',
                              loadingLabel: 'Creating account...',
                              isLoading: authState.isBusy,
                              onPressed: _submit,
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  Wrap(
                    alignment: WrapAlignment.center,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: <Widget>[
                      Text(
                        'Already have an account?',
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                      TextButton(
                        key: const Key('go-to-login-link'),
                        onPressed: authState.isBusy
                            ? null
                            : () {
                                ref.read(authProvider.notifier).clearError();
                                context.go(AppRoutes.login);
                              },
                        child: const Text('Sign In'),
                      ),
                    ],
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
