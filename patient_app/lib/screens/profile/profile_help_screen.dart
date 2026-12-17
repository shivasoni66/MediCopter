import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/errors/app_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../demo/demo_data.dart';
import '../../demo/demo_scenario_notifier.dart';
import '../../navigation/app_router.dart';
import '../../state/auth_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/state_views.dart';

class ProfileHelpScreen extends ConsumerWidget {
  const ProfileHelpScreen({super.key});

  Future<void> _confirmSignOut(BuildContext context, WidgetRef ref) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Sign Out'),
        content: const Text(
          'Sign out of MEDICOPTER on this device? You can sign back in any time with your email and password.',
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Sign Out'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await ref.read(authProvider.notifier).signOut();
    }
  }

  Future<void> _confirmSignOutAll(BuildContext context, WidgetRef ref) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Sign Out All Devices'),
        content: const Text(
          'Revoke every active MEDICOPTER login session across all your devices?',
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Revoke All Sessions'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    try {
      await ref.read(authProvider.notifier).signOutAllSessions();
    } on AppException catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.message)),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authState = ref.watch(authProvider);
    final profile = authState.profile;
    final isDemoMode = ref.watch(isDemoModeProvider);
    final currentScenario = ref.watch(demoScenarioProvider);

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Profile & Help')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: <Widget>[
          const SectionHeader(title: 'Patient Account'),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  _ProfileRow(
                    icon: Icons.person_outline,
                    label: 'Name',
                    value: profile?.displayName ?? 'MEDICOPTER Patient',
                  ),
                  const Divider(height: 22),
                  _ProfileRow(
                    icon: Icons.badge_outlined,
                    label: 'Patient ID',
                    value: profile?.patientId ?? 'Unavailable',
                  ),
                  const Divider(height: 22),
                  _ProfileRow(
                    icon: Icons.email_outlined,
                    label: 'Email Address',
                    value: authState.emailDisplay.isNotEmpty
                        ? authState.emailDisplay
                        : 'Patient Account',
                  ),
                  const Divider(height: 22),
                  _ProfileRow(
                    icon: Icons.translate_outlined,
                    label: 'Preferred Language',
                    value: profile?.languageLabel ?? 'English',
                  ),
                  const Divider(height: 22),
                  _ProfileRow(
                    icon: Icons.verified_user_outlined,
                    label: 'Session Security',
                    value: isDemoMode
                        ? 'Development Demo Session (Local Only)'
                        : 'Active Encrypted JWT Session',
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 22),
          const SectionHeader(title: 'Medicine Requests'),
          const SizedBox(height: 10),
          Card(
            child: Column(
              children: <Widget>[
                ListTile(
                  leading: const Icon(
                    Icons.add_circle_outline,
                    color: AppColors.medicalRed,
                  ),
                  title: const Text('Request Medicine Delivery'),
                  subtitle: const Text(
                    'Submit dosage and delivery address details for review',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push(AppRoutes.requestMedicine),
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.list_alt_outlined),
                  title: const Text('My Medicine Requests'),
                  subtitle: const Text(
                    'Review submission status and linked drone deliveries',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.go(AppRoutes.myRequests),
                ),
                const Divider(height: 1),
                ListTile(
                  key: const Key('profile-history-tile'),
                  leading: const Icon(Icons.history_outlined),
                  title: const Text('Delivery & Request History'),
                  subtitle: const Text(
                    'Browse completed deliveries and past requests',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push(AppRoutes.history),
                ),
                const Divider(height: 1),
                ListTile(
                  key: const Key('profile-notifications-tile'),
                  leading: const Icon(Icons.notifications_outlined),
                  title: const Text('Updates & Notifications'),
                  subtitle: const Text(
                    'View status alerts and mark updates as read',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push(AppRoutes.notifications),
                ),
              ],
            ),
          ),
          const SizedBox(height: 22),
          const SectionHeader(title: 'Safety & Support'),
          const SizedBox(height: 10),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    'During Drone Arrival',
                    style: TextStyle(
                      fontWeight: FontWeight.w600,
                      fontSize: 15,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  SizedBox(height: 8),
                  Text(
                    '• Keep at least 5 meters clear of the landing/drop zone while rotors are spinning.\n'
                    '• Wait until the MEDICOPTER operator completes release before collecting the package.\n'
                    '• Do not attempt to control or redirect the drone from the app — tracking is read-only.',
                    style: TextStyle(
                      fontSize: 13.5,
                      color: AppColors.textSecondary,
                      height: 1.45,
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (isDemoMode) ...<Widget>[
            const SizedBox(height: 22),
            const SectionHeader(title: 'Development Demo Controls'),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: <Widget>[
                    const Text(
                      'Switch local simulated tracking and delivery states (never affects live hardware):',
                      style: TextStyle(
                        fontSize: 13.5,
                        color: AppColors.textSecondary,
                      ),
                    ),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: <Widget>[
                        for (final scenario in DemoScenario.values)
                          ChoiceChip(
                            label: Text(scenario.title),
                            selected: currentScenario == scenario,
                            onSelected: (_) => ref
                                .read(demoScenarioProvider.notifier)
                                .setScenario(scenario),
                          ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    OutlinedButton(
                      onPressed: () =>
                          ref.read(demoScenarioProvider.notifier).resetDemo(),
                      child: const Text('Reset Demo Data'),
                    ),
                  ],
                ),
              ),
            ),
          ],
          const SizedBox(height: 24),
          PrimaryActionButton(
            key: const Key('sign-out-button'),
            label: 'Sign Out',
            icon: Icons.logout_rounded,
            isLoading: authState.isBusy,
            onPressed: () => _confirmSignOut(context, ref),
          ),
          if (!isDemoMode) ...<Widget>[
            const SizedBox(height: 10),
            OutlinedButton.icon(
              key: const Key('sign-out-all-button'),
              onPressed: authState.isBusy
                  ? null
                  : () => _confirmSignOutAll(context, ref),
              icon: const Icon(Icons.devices_other_outlined),
              label: const Text('Sign Out From All Devices'),
            ),
          ],
        ],
      ),
    );
  }
}

class _ProfileRow extends StatelessWidget {
  const _ProfileRow({
    required this.icon,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Icon(icon, size: 19, color: AppColors.textMuted),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(label, style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 2),
              Text(
                value,
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  fontSize: 15,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
