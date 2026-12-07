import '../core/errors/app_exception.dart';
import '../models/medicine_request.dart';
import '../repositories/medicine_request_repository.dart';

class DemoMedicineRequestRepository extends MedicineRequestRepository {
  DemoMedicineRequestRepository({required super.apiService}) {
    _requests.addAll(_buildInitialDemoRequests());
  }

  final List<MedicineRequest> _requests = <MedicineRequest>[];
  int _counter = 100;
  bool simulateError = false;
  bool simulateEmpty = false;
  String? statusScenarioOverride;

  void applyScenario({
    bool empty = false,
    bool error = false,
    String? statusOverride,
  }) {
    simulateEmpty = empty;
    simulateError = error;
    statusScenarioOverride = statusOverride;
  }

  void resetDemoRequests() {
    simulateEmpty = false;
    simulateError = false;
    statusScenarioOverride = null;
    _counter = 100;
    _requests
      ..clear()
      ..addAll(_buildInitialDemoRequests());
  }

  @override
  Future<MedicineRequest> submitRequest(
    CreateMedicineRequestInput input,
  ) async {
    _counter += 1;
    final now = DateTime.now();
    final created = MedicineRequest(
      requestId: 'DEMO-REQ-$_counter',
      medicineName: input.medicineName.trim(),
      strength: input.strength?.trim().isEmpty == true
          ? null
          : input.strength?.trim(),
      medicineForm: input.medicineForm,
      quantity: input.quantity,
      quantityUnit: input.quantityUnit,
      instructions: input.instructions?.trim().isEmpty == true
          ? null
          : input.instructions?.trim(),
      deliveryAddress: input.deliveryAddress.trim(),
      locality: input.locality.trim(),
      pinCode: input.pinCode.trim(),
      landmark: input.landmark?.trim().isEmpty == true
          ? null
          : input.landmark?.trim(),
      status: 'pending_review',
      timeline: <MedicineRequestTimelineEntry>[
        MedicineRequestTimelineEntry(
          status: 'pending_review',
          message: 'Sample request saved locally in DEMO mode.',
          timestamp: now,
        ),
      ],
      createdAt: now,
      updatedAt: now,
    );
    _requests.insert(0, created);
    return created;
  }

  @override
  Future<MedicineRequestPage> getMyRequests({
    int page = 1,
    int limit = 20,
  }) async {
    if (simulateError) {
      throw const AppException(
        code: 'DEMO_REQUEST_ERROR',
        message: 'Simulated request load error (DEMO scenario). Tap Retry to recover.',
      );
    }
    if (simulateEmpty) {
      return MedicineRequestPage(
        total: 0,
        page: page,
        limit: limit,
        requests: const <MedicineRequest>[],
      );
    }

    final list = _requests
        .map((item) => _applyStatusOverride(item))
        .toList(growable: false);
    final safePage = page < 1 ? 1 : page;
    final safeLimit = limit < 1 ? 20 : limit;
    final start = (safePage - 1) * safeLimit;
    if (start >= list.length) {
      return MedicineRequestPage(
        total: list.length,
        page: safePage,
        limit: safeLimit,
        requests: const <MedicineRequest>[],
      );
    }
    final end = (start + safeLimit) > list.length
        ? list.length
        : (start + safeLimit);
    return MedicineRequestPage(
      total: list.length,
      page: safePage,
      limit: safeLimit,
      requests: list.sublist(start, end),
    );
  }

  @override
  Future<MedicineRequest> getRequestById(String requestId) async {
    final clean = requestId.trim();
    for (final item in _requests) {
      if (item.requestId == clean) {
        return _applyStatusOverride(item);
      }
    }
    throw const AppException(
      code: 'MEDICINE_REQUEST_NOT_FOUND',
      statusCode: 404,
      message: 'Demo medicine request was not found.',
    );
  }

  MedicineRequest _applyStatusOverride(MedicineRequest item) {
    final target = statusScenarioOverride;
    if (target == null || target.isEmpty || item.requestId != 'DEMO-REQ-001') {
      return item;
    }
    return item.copyWith(
      status: target,
      updatedAt: DateTime.now(),
      timeline: <MedicineRequestTimelineEntry>[
        ...item.timeline,
        MedicineRequestTimelineEntry(
          status: target,
          message:
              'Simulated DEMO status switched to ${target.replaceAll('_', ' ')}.',
          timestamp: DateTime.now(),
        ),
      ],
    );
  }

  static List<MedicineRequest> _buildInitialDemoRequests() {
    final now = DateTime.now();
    return <MedicineRequest>[
      MedicineRequest(
        requestId: 'DEMO-REQ-001',
        medicineName: 'Paracetamol',
        strength: '500 mg',
        medicineForm: MedicineForm.tablet,
        quantity: 2,
        quantityUnit: QuantityUnit.strips,
        instructions: 'Sample local instruction (DEMO)',
        deliveryAddress: '14 Lotus Residency, Arera Colony',
        locality: 'Arera Colony',
        pinCode: '462016',
        landmark: 'Near Central Park',
        status: 'pending_review',
        timeline: <MedicineRequestTimelineEntry>[
          MedicineRequestTimelineEntry(
            status: 'pending_review',
            message: 'Medicine request submitted and awaiting review (DEMO).',
            timestamp: now.subtract(const Duration(minutes: 45)),
          ),
        ],
        createdAt: now.subtract(const Duration(minutes: 45)),
        updatedAt: now.subtract(const Duration(minutes: 45)),
      ),
      MedicineRequest(
        requestId: 'DEMO-REQ-002',
        medicineName: 'ORS Hydration Pack',
        strength: '21.8 g',
        medicineForm: MedicineForm.other,
        quantity: 4,
        quantityUnit: QuantityUnit.packs,
        deliveryAddress: '28 Vidya Nagar, Main Road',
        locality: 'Vidya Nagar',
        pinCode: '462026',
        status: 'approved',
        timeline: <MedicineRequestTimelineEntry>[
          MedicineRequestTimelineEntry(
            status: 'pending_review',
            message: 'Medicine request submitted and awaiting review (DEMO).',
            timestamp: now.subtract(const Duration(days: 1, hours: 2)),
          ),
          MedicineRequestTimelineEntry(
            status: 'approved',
            message: 'Sample approval state for UI preview (DEMO).',
            timestamp: now.subtract(const Duration(days: 1)),
          ),
        ],
        createdAt: now.subtract(const Duration(days: 1, hours: 2)),
        updatedAt: now.subtract(const Duration(days: 1)),
      ),
    ];
  }
}
