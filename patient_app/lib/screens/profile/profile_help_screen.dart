import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/app_theme.dart';
import '../../demo/demo_data.dart';
import '../../demo/demo_scenario_notifier.dart';
import '../../state/auth_notifier.dart';
import '../../state/delivery_notifier.dart';
import '../../state/notifications_notifier.dart';
import '../../state/providers.dart';
import '../../widgets/medicopter_logo.dart';
import '../../widgets/state_views.dart';
import '../../widgets/status_badge.dart';

class ProfileHelpScreen extends ConsumerWidget {
  const ProfileHelpScreen({super.key});

  Future<void> _confirmSignOut(
    BuildContext context,
    WidgetRef ref, {
    required bool isDemoMode,
  }) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(isDemoMode ? 'Exit Demo Mode?' : 'Sign out?'),
        content: Text(
          isDemoMode
              ? 'This exits the local demo session without affecting any real patient or backend records.'
              : 'You will need to verify your phone number again to view your MEDICOPTER delivery.',
        ),
        actions: <Widget>[
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(isDemoMode ? 'Exit Demo' : 'Sign Out'),
          ),
        ],
      ),
    );

    if (confirmed != true) return;
    await ref.read(deliveryProvider.notifier).resetSession();
    ref.read(notificationsProvider.notifier).clear();
    await ref.read(authProvider.notifier).signOut();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authState = ref.watch(authProvider);
    final isDemoMode = ref.watch(isDemoModeProvider);
    final activeScenario = ref.watch(demoScenarioProvider);
    final profile = authState.profile;

    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Profile & Help'),
        actions: <Widget>[
          if (isDemoMode)
            const Padding(
              padding: EdgeInsets.only(right: 12),
              child: DemoModeBadge(),
            ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
        children: <Widget>[
          const SectionHeader(title: 'Patient Information'),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: <Widget>[
                  CircleAvatar(
                    radius: 26,
                    backgroundColor: AppColors.medicalRedSoft,
                    child: Text(
                      (profile?.displayName.isNotEmpty ?? false)
                          ? profile!.displayName[0].toUpperCase()
                          : 'P',
                      style: const TextStyle(
                        color: AppColors.medicalRed,
                        fontSize: 20,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          profile?.displayName ?? 'Patient Account',
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 3),
                        Text(
                          profile?.phoneNumberMasked ?? 'Phone verified',
                          style: Theme.of(context).textTheme.bodyMedium,
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'Language: ${profile?.languageLabel ?? 'English'}',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 20),
          const SectionHeader(title: 'Help & Privacy'),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const _HelpBullet(
                    icon: Icons.radar_outlined,
                    title: 'If live tracking shows STALE or OFFLINE',
                    body: 'Temporary network gaps can pause live map coordinates. Pull down on the Home screen or tap Refresh on the map to check the latest position.',
                  ),
                  const Divider(height: 24),
                  const _HelpBullet(
                    icon: Icons.support_agent_outlined,
                    title: 'Need urgent delivery assistance?',
                    body: 'Contact your hospital pharmacy or care coordinator directly using your patient registration number.',
                  ),
                  const Divider(height: 24),
                  const _HelpBullet(
                    icon: Icons.shield_outlined,
                    title: 'Privacy & Permissions',
                    body: 'This app only displays your assigned medical delivery. It does not collect background device location, contacts, or camera access.',
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 20),
          const SectionHeader(title: 'About'),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: <Widget>[
                  const MedicopterLogo(size: 40),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: <Widget>[
                        Text(
                          'MEDICOPTER Patient App',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'Version 1.0.0 • Medical Drone Delivery Tracking',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (isDemoMode) ...<Widget>[
            const SizedBox(height: 20),
            const SectionHeader(
              title: 'Developer Demo Controls',
              trailing: DemoModeBadge(label: 'SIMULATED'),
            ),
            const SizedBox(height: 10),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Text(
                      'Demo Scenarios',
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Switch local simulated tracking and delivery states without connecting to Firebase, backend APIs, or drone hardware.',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<DemoScenario>(
                      initialValue: activeScenario,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'Active Demo Scenario',
                      ),
                      items: DemoScenario.values
                          .map(
                            (scenario) => DropdownMenuItem<DemoScenario>(
                              value: scenario,
                              child: Text(scenario.title),
                            ),
                          )
                          .toList(),
                      onChanged: (selected) {
                        if (selected == null) return;
                        ref
                            .read(demoScenarioProvider.notifier)
                            .setScenario(selected);
                      },
                    ),
                    const SizedBox(height: 8),
                    Text(
                      activeScenario.subtitle,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: () =>
                          ref.read(demoScenarioProvider.notifier).resetDemo(),
                      icon: const Icon(Icons.restart_alt, size: 18),
                      label: const Text('Reset Demo'),
                    ),
                  ],
                ),
              ),
            ),
          ],
          const SizedBox(height: 24),
          OutlinedButton.icon(
            onPressed: () =>
                _confirmSignOut(context, ref, isDemoMode: isDemoMode),
            icon: const Icon(Icons.logout, color: AppColors.medicalRed),
            label: Text(
              isDemoMode ? 'Exit Demo' : 'Sign Out',
              style: const TextStyle(color: AppColors.medicalRed),
            ),
            style: OutlinedButton.styleFrom(
              side: const BorderSide(color: AppColors.medicalRedBorder),
            ),
          ),
        ],
      ),
    );
  }
}

class _HelpBullet extends StatelessWidget {
  const _HelpBullet({
    required this.icon,
    required this.title,
    required this.body,
  });

  final IconData icon;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Icon(icon, size: 20, color: AppColors.textSecondary),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(title, style: Theme.of(context).textTheme.titleSmall),
              const SizedBox(height: 2),
              Text(body, style: Theme.of(context).textTheme.bodyMedium),
            ],
          ),
        ),
      ],
    );
  }
}
