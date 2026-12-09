import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';
import 'config/app_config.dart';
import 'state/providers.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  final config = AppConfig.fromEnvironment();
  bool firebaseInitialized = false;

  if (!config.isDemoMode) {
    try {
      await Firebase.initializeApp(options: config.toFirebaseOptions());
      firebaseInitialized = true;
    } catch (_) {
      // Allow app startup cleanly even before google-services.json is configured.
      firebaseInitialized = false;
    }
  }

  runApp(
    ProviderScope(
      overrides: [
        firebaseConfiguredProvider.overrideWithValue(firebaseInitialized),
      ],
      child: const MedicopterPatientApp(),
    ),
  );
}
