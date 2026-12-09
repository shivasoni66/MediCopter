class PatientProfile {
  const PatientProfile({
    required this.patientId,
    required this.displayName,
    this.email,
    this.role = 'patient',
    this.phoneNumberMasked,
    this.languagePref = 'en',
  });

  final String patientId;
  final String displayName;
  final String? email;
  final String role;
  final String? phoneNumberMasked;
  final String languagePref;

  String get languageLabel => languagePref == 'hi' ? 'Hindi' : 'English';

  String get emailDisplay {
    final e = (email ?? '').trim();
    if (e.isNotEmpty) return e;
    final p = (phoneNumberMasked ?? '').trim();
    if (p.isNotEmpty) return p;
    return 'Patient Account';
  }

  factory PatientProfile.fromJson(Map<String, dynamic> json) {
    final rawEmail = (json['email'] as String?)?.trim().toLowerCase();
    final rawPhone = (json['phoneNumberMasked'] as String?)?.trim();
    final rawRole = (json['role'] as String?)?.trim();
    return PatientProfile(
      patientId: (json['patientId'] as String? ?? '').trim(),
      displayName: (json['displayName'] as String? ?? 'MEDICOPTER Patient')
          .trim(),
      email: (rawEmail != null && rawEmail.isNotEmpty) ? rawEmail : null,
      role: (rawRole != null && rawRole.isNotEmpty) ? rawRole : 'patient',
      phoneNumberMasked:
          (rawPhone != null && rawPhone.isNotEmpty) ? rawPhone : null,
      languagePref: (json['languagePref'] as String? ?? 'en').trim(),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
    'patientId': patientId,
    'displayName': displayName,
    if (email != null && email!.isNotEmpty) 'email': email,
    'role': role,
    if (phoneNumberMasked != null && phoneNumberMasked!.isNotEmpty)
      'phoneNumberMasked': phoneNumberMasked,
    'languagePref': languagePref,
  };
}
