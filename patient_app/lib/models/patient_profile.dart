class PatientProfile {
  const PatientProfile({
    required this.patientId,
    required this.displayName,
    required this.phoneNumberMasked,
    required this.languagePref,
  });

  final String patientId;
  final String displayName;
  final String phoneNumberMasked;
  final String languagePref;

  factory PatientProfile.fromJson(Map<String, dynamic> json) {
    final rawLang = json['languagePref']?.toString().trim().toLowerCase();
    return PatientProfile(
      patientId: (json['patientId'] ?? '').toString().trim(),
      displayName: (json['displayName'] ?? 'Patient').toString().trim(),
      phoneNumberMasked: (json['phoneNumberMasked'] ?? 'Unavailable')
          .toString()
          .trim(),
      languagePref: rawLang == 'hi' ? 'hi' : 'en',
    );
  }

  String get languageLabel => languagePref == 'hi' ? 'Hindi' : 'English';
}
