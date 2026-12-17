import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../state/delivery_notifier.dart';
import '../state/medicine_requests_notifier.dart';
import '../state/notifications_notifier.dart';
import '../state/providers.dart';
import 'demo_data.dart';
import 'demo_medicine_requests.dart';

class DemoScenarioNotifier extends Notifier<DemoScenario> {
  @override
  DemoScenario build() => DemoScenario.live;

  Future<void> setScenario(DemoScenario next) async {
    state = next;
    ref.read(deliveryProvider.notifier).clearRecordedTrails();
    ref.read(demoTrackingSimulatorProvider)?.setScenario(next);
    final reqRepo = ref.read(medicineRequestRepositoryProvider);
    if (reqRepo is DemoMedicineRequestRepository) {
      switch (next) {
        case DemoScenario.empty:
          reqRepo.applyScenario(empty: true);
          break;
        case DemoScenario.historyError:
          reqRepo.applyScenario(error: true);
          break;
        case DemoScenario.stale:
          reqRepo.applyScenario(statusOverride: 'under_review');
          break;
        case DemoScenario.offline:
          reqRepo.applyScenario(statusOverride: 'rejected');
          break;
        case DemoScenario.live:
        case DemoScenario.noGps:
          reqRepo.applyScenario();
          break;
      }
    }
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshCurrentDelivery(silent: true),
      ref.read(deliveryProvider.notifier).refreshHistory(silent: true),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(silent: true),
    ]);
  }

  Future<void> resetDemo() async {
    state = DemoScenario.live;
    ref.read(deliveryProvider.notifier).clearRecordedTrails();
    ref.read(notificationsProvider.notifier).clear();
    ref.read(demoTrackingSimulatorProvider)?.resetScenario();
    final reqRepo = ref.read(medicineRequestRepositoryProvider);
    if (reqRepo is DemoMedicineRequestRepository) {
      reqRepo.resetDemoRequests();
    }
    await Future.wait<void>(<Future<void>>[
      ref.read(deliveryProvider.notifier).refreshCurrentDelivery(),
      ref.read(deliveryProvider.notifier).refreshHistory(),
      ref.read(medicineRequestsProvider.notifier).refreshRequests(),
    ]);
  }
}

final demoScenarioProvider =
    NotifierProvider<DemoScenarioNotifier, DemoScenario>(
      DemoScenarioNotifier.new,
    );
