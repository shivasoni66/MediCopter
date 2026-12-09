import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_theme.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/state_views.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  static final RegExp _emailRegex = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    if (!_formKey.currentState!.validate()) return;
    await ref
        .read(authProvider.notifier)
        .loginWithEmail(
          email: _emailController.text.trim(),
          password: _passwordController.text,
        );
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);

    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) {
            return SingleChildScrollView(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
              child: ConstrainedBox(
                constraints: BoxConstraints(minHeight: constraints.maxHeight - 32),
                child: Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 440),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: <Widget>[
                        const MedicopterLogo(size: 56),
                        const SizedBox(height: 12),
                        Text(
                          'MEDICOPTER',
                          style: Theme.of(context).textTheme.headlineSmall,
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Patient Delivery Portal',
                          style: Theme.of(context).textTheme.bodyMedium,
                        ),
                        if (isDemoMode) ...<Widget>[
                          const SizedBox(height: 16),
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              color: AppColors.staleAmberSoft,
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(
                                color: AppColors.staleAmberBorder,
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: <Widget>[
                                const Text(
                                  'Development Demo Mode Active — Simulated local delivery tracking only.',
                                  style: TextStyle(
                                    color: AppColors.staleAmber,
                                    fontSize: 13,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                                const SizedBox(height: 10),
                                OutlinedButton.icon(
                                  onPressed: authState.isBusy
                                      ? null
                                      : () => ref
                                            .read(authProvider.notifier)
                                            .enterDemoModeSession(),
                                  icon: const Icon(Icons.play_arrow_rounded),
                                  label: const Text('Enter Demo Mode'),
                                ),
                              ],
                            ),
                          ),
                        ],
                        const SizedBox(height: 20),
                        Card(
                          child: Padding(
                            padding: const EdgeInsets.all(20),
                            child: Form(
                              key: _formKey,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: <Widget>[
                                  Text(
                                    'Sign in to your account',
                                    style: Theme.of(context).textTheme.titleLarge,
                                  ),
                                  const SizedBox(height: 6),
                                  Text(
                                    'Use your email and password to request medicine deliveries and track drone arrival.',
                                    style: Theme.of(context).textTheme.bodyMedium,
                                  ),
                                  if (authState.errorMessage != null) ...<Widget>[
                                    const SizedBox(height: 16),
                                    AppErrorBanner(message: authState.errorMessage!),
                                  ],
                                  const SizedBox(height: 20),
                                  Text(
                                    'Email address',
                                    style: Theme.of(context).textTheme.titleSmall,
                                  ),
                                  const SizedBox(height: 8),
                                  TextFormField(
                                    key: const Key('login-email-input'),
                                    controller: _emailController,
                                    enabled: !authState.isBusy,
                                    keyboardType: TextInputType.emailAddress,
                                    textInputAction: TextInputAction.next,
                                    autofillHints: const <String>[
                                      AutofillHints.email,
                                    ],
                                    decoration: const InputDecoration(
                                      hintText: 'you@example.com',
                                      prefixIcon: Icon(Icons.email_outlined),
                                    ),
                                    validator: (value) {
                                      final clean = (value ?? '').trim();
                                      if (clean.isEmpty) {
                                        return 'Please enter your email.';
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
                                    key: const Key('login-password-input'),
                                    controller: _passwordController,
                                    enabled: !authState.isBusy,
                                    obscureText: _obscurePassword,
                                    textInputAction: TextInputAction.done,
                                    autofillHints: const <String>[
                                      AutofillHints.password,
                                    ],
                                    decoration: InputDecoration(
                                      hintText: 'Enter your password',
                                      prefixIcon: const Icon(Icons.lock_outline_rounded),
                                      suffixIcon: IconButton(
                                        key: const Key('login-password-toggle'),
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
                                      if ((value ?? '').isEmpty) {
                                        return 'Please enter your password.';
                                      }
                                      return null;
                                    },
                                    onChanged: (_) => ref
                                        .read(authProvider.notifier)
                                        .clearError(),
                                    onFieldSubmitted: (_) => _submit(),
                                  ),
                                  const SizedBox(height: 6),
                                  Align(
                                    alignment: Alignment.centerRight,
                                    child: TextButton(
                                      key: const Key('forgot-password-link'),
                                      onPressed: authState.isBusy
                                          ? null
                                          : () {
                                              ref
                                                  .read(authProvider.notifier)
                                                  .clearError();
                                              context.go(
                                                AppRoutes.forgotPassword,
                                              );
                                            },
                                      child: const Text('Forgot Password?'),
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  PrimaryActionButton(
                                    key: const Key('login-submit-button'),
                                    label: 'Sign In',
                                    loadingLabel: 'Signing in...',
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
                              "Don't have a patient account?",
                              style: Theme.of(context).textTheme.bodyMedium,
                            ),
                            TextButton(
                              key: const Key('create-account-link'),
                              onPressed: authState.isBusy
                                  ? null
                                  : () {
                                      ref
                                          .read(authProvider.notifier)
                                          .clearError();
                                      context.go(AppRoutes.register);
                                    },
                              child: const Text('Create Account'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
