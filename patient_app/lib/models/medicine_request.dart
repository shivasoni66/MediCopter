enum MedicineForm {
  tablet('tablet', 'Tablet'),
  capsule('capsule', 'Capsule'),
  syrup('syrup', 'Syrup'),
  injection('injection', 'Injection'),
  drops('drops', 'Drops'),
  cream('cream', 'Cream'),
  other('other', 'Other');

  const MedicineForm(this.apiValue, this.label);

  final String apiValue;
  final String label;

  static MedicineForm fromApi(String? raw) {
    final normalized = (raw ?? '').trim().toLowerCase();
    for (final item in MedicineForm.values) {
      if (item.apiValue == normalized) return item;
    }
    return MedicineForm.other;
  }
}

enum QuantityUnit {
  tablets('tablets', 'Tablets'),
  capsules('capsules', 'Capsules'),
  strips('strips', 'Strips'),
  bottles('bottles', 'Bottles'),
  packs('packs', 'Packs'),
  units('units', 'Units'),
  other('other', 'Other');

  const QuantityUnit(this.apiValue, this.label);

  final String apiValue;
  final String label;

  static QuantityUnit fromApi(String? raw) {
    final normalized = (raw ?? '').trim().toLowerCase();
    for (final item in QuantityUnit.values) {
      if (item.apiValue == normalized) return item;
    }
    return QuantityUnit.other;
  }
}

class CreateMedicineRequestInput {
  const CreateMedicineRequestInput({
    required this.medicineName,
    this.strength,
    required this.medicineForm,
    required this.quantity,
    required this.quantityUnit,
    this.instructions,
    required this.deliveryAddress,
    required this.locality,
    required this.pinCode,
    this.landmark,
  });

  final String medicineName;
  final String? strength;
  final MedicineForm medicineForm;
  final int quantity;
  final QuantityUnit quantityUnit;
  final String? instructions;
  final String deliveryAddress;
  final String locality;
  final String pinCode;
  final String? landmark;

  Map<String, dynamic> toJson() {
    String? cleanOptional(String? raw) {
      if (raw == null) return null;
      final trimmed = raw.trim();
      return trimmed.isEmpty ? null : trimmed;
    }

    return <String, dynamic>{
      'medicineName': medicineName.trim(),
      if (cleanOptional(strength) != null) 'strength': cleanOptional(strength),
      'medicineForm': medicineForm.apiValue,
      'quantity': quantity,
      'quantityUnit': quantityUnit.apiValue,
      if (cleanOptional(instructions) != null)
        'instructions': cleanOptional(instructions),
      'deliveryAddress': deliveryAddress.trim(),
      'locality': locality.trim(),
      'pinCode': pinCode.trim(),
      if (cleanOptional(landmark) != null) 'landmark': cleanOptional(landmark),
    };
  }
}

class MedicineRequestTimelineEntry {
  const MedicineRequestTimelineEntry({
    required this.status,
    required this.message,
    this.timestamp,
  });

  final String status;
  final String message;
  final DateTime? timestamp;

  factory MedicineRequestTimelineEntry.fromJson(Map<String, dynamic> json) {
    return MedicineRequestTimelineEntry(
      status: (json['status'] as String?)?.trim() ?? 'pending_review',
      message: (json['message'] as String?)?.trim() ?? '',
      timestamp: _parseDate(json['timestamp']),
    );
  }
}

class MedicineRequest {
  const MedicineRequest({
    required this.requestId,
    required this.medicineName,
    this.strength,
    required this.medicineForm,
    required this.quantity,
    required this.quantityUnit,
    this.instructions,
    required this.deliveryAddress,
    required this.locality,
    required this.pinCode,
    this.landmark,
    required this.status,
    this.deliveryId,
    required this.timeline,
    this.createdAt,
    this.updatedAt,
  });

  final String requestId;
  final String medicineName;
  final String? strength;
  final MedicineForm medicineForm;
  final int quantity;
  final QuantityUnit quantityUnit;
  final String? instructions;
  final String deliveryAddress;
  final String locality;
  final String pinCode;
  final String? landmark;
  final String status;
  final String? deliveryId;
  final List<MedicineRequestTimelineEntry> timeline;
  final DateTime? createdAt;
  final DateTime? updatedAt;

  String get quantitySummary => '$quantity ${quantityUnit.label}';

  String get medicineHeading {
    final s = strength?.trim();
    if (s == null || s.isEmpty) return medicineName;
    return '$medicineName ($s)';
  }

  String get formattedDestination {
    final parts = <String>[
      deliveryAddress,
      locality,
      'PIN $pinCode',
      if (landmark != null && landmark!.trim().isNotEmpty)
        'Landmark: ${landmark!.trim()}',
    ];
    return parts.join(', ');
  }

  MedicineRequest copyWith({
    String? status,
    String? deliveryId,
    bool clearDeliveryId = false,
    List<MedicineRequestTimelineEntry>? timeline,
    DateTime? updatedAt,
  }) {
    return MedicineRequest(
      requestId: requestId,
      medicineName: medicineName,
      strength: strength,
      medicineForm: medicineForm,
      quantity: quantity,
      quantityUnit: quantityUnit,
      instructions: instructions,
      deliveryAddress: deliveryAddress,
      locality: locality,
      pinCode: pinCode,
      landmark: landmark,
      status: status ?? this.status,
      deliveryId: clearDeliveryId ? null : (deliveryId ?? this.deliveryId),
      timeline: timeline ?? this.timeline,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }

  static bool isIncomingFresher(
    MedicineRequest previous,
    MedicineRequest incoming,
  ) {
    final prevAt = previous.updatedAt;
    final nextAt = incoming.updatedAt;
    if (prevAt != null && nextAt != null) {
      if (nextAt.isAfter(prevAt)) return true;
      if (nextAt.isBefore(prevAt)) return false;
      if (incoming.timeline.length > previous.timeline.length) return true;
      if (incoming.status != previous.status) return true;
      if (incoming.timeline.length < previous.timeline.length) return false;
      return true;
    }
    if (incoming.timeline.length > previous.timeline.length) return true;
    if (incoming.timeline.length < previous.timeline.length) return false;
    return true;
  }

  factory MedicineRequest.fromJson(Map<String, dynamic> json) {
    final rawTimeline = json['timeline'];
    final timeline = rawTimeline is List
        ? rawTimeline
              .whereType<Map>()
              .map(
                (item) => MedicineRequestTimelineEntry.fromJson(
                  Map<String, dynamic>.from(item),
                ),
              )
              .toList(growable: false)
        : const <MedicineRequestTimelineEntry>[];

    final rawQty = json['quantity'];
    final parsedQty = rawQty is num
        ? rawQty.toInt()
        : int.tryParse('${rawQty ?? 1}') ?? 1;

    final rawDeliveryId = json['deliveryId'];
    final deliveryId =
        rawDeliveryId is String && rawDeliveryId.trim().isNotEmpty
        ? rawDeliveryId.trim()
        : null;

    return MedicineRequest(
      requestId: (json['requestId'] as String?)?.trim() ?? '',
      medicineName: (json['medicineName'] as String?)?.trim() ?? '',
      strength: (json['strength'] as String?)?.trim(),
      medicineForm: MedicineForm.fromApi(json['medicineForm'] as String?),
      quantity: parsedQty,
      quantityUnit: QuantityUnit.fromApi(json['quantityUnit'] as String?),
      instructions: (json['instructions'] as String?)?.trim(),
      deliveryAddress: (json['deliveryAddress'] as String?)?.trim() ?? '',
      locality: (json['locality'] as String?)?.trim() ?? '',
      pinCode: (json['pinCode'] as String?)?.trim() ?? '',
      landmark: (json['landmark'] as String?)?.trim(),
      status: (json['status'] as String?)?.trim() ?? 'pending_review',
      deliveryId: deliveryId,
      timeline: timeline,
      createdAt: _parseDate(json['createdAt']),
      updatedAt: _parseDate(json['updatedAt']),
    );
  }
}

class MedicineRequestPage {
  const MedicineRequestPage({
    required this.total,
    required this.page,
    required this.limit,
    required this.requests,
  });

  final int total;
  final int page;
  final int limit;
  final List<MedicineRequest> requests;

  bool get hasMore => (page * limit) < total;

  factory MedicineRequestPage.fromJson(Map<String, dynamic> json) {
    final rawList = json['requests'];
    final items = rawList is List
        ? rawList
              .whereType<Map>()
              .map(
                (item) =>
                    MedicineRequest.fromJson(Map<String, dynamic>.from(item)),
              )
              .toList(growable: false)
        : const <MedicineRequest>[];

    return MedicineRequestPage(
      total: (json['total'] as num?)?.toInt() ?? items.length,
      page: (json['page'] as num?)?.toInt() ?? 1,
      limit: (json['limit'] as num?)?.toInt() ?? 20,
      requests: items,
    );
  }
}

DateTime? _parseDate(Object? raw) {
  if (raw is! String || raw.trim().isEmpty) return null;
  return DateTime.tryParse(raw.trim());
}
