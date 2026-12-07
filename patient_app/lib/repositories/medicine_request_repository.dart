import '../models/medicine_request.dart';
import '../services/patient_api_service.dart';

class MedicineRequestRepository {
  MedicineRequestRepository({required this._apiService});

  final PatientApiService _apiService;

  Future<MedicineRequest> submitRequest(CreateMedicineRequestInput input) {
    return _apiService.submitMedicineRequest(input);
  }

  Future<MedicineRequestPage> getMyRequests({int page = 1, int limit = 20}) {
    return _apiService.fetchMedicineRequests(page: page, limit: limit);
  }

  Future<MedicineRequest> getRequestById(String requestId) {
    return _apiService.fetchMedicineRequestById(requestId);
  }
}
