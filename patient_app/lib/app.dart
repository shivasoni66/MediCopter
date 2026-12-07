import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'core/theme/app_theme.dart';
import 'navigation/app_router.dart';
import 'state/auth_notifier.dart';
import 'state/delivery_notifier.dart';
import 'state/providers.dart';

class MedicopterPatientApp extends ConsumerStatefulWidget {
  const MedicopterPatientApp({super.key});

  @override
  ConsumerState<MedicopterPatientApp> createState() =>
      _MedicopterPatientAppState();
}

class _MedicopterPatientAppState extends ConsumerState<MedicopterPatientApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    if (ref.read(isDemoModeProvider)) return;
    if (!ref.read(authProvider).isSignedIn) return;
    ref.read(deliveryProvider.notifier).handleAppResumed();
  }

  @override
  Widget build(BuildContext context) {
    final router = ref.watch(routerProvider);

    return MaterialApp.router(
      title: 'MEDICOPTER',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.lightTheme,
      routerConfig: router,
    );
  }
}
