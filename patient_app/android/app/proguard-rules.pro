# Keep Flutter, Firebase, and Socket.IO runtime reflection classes intact under R8
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.view.** { *; }
-keep class com.medicopter.medicopter_patient.** { *; }

-keepattributes *Annotation*
-keepattributes Signature
-keepattributes InnerClasses

# Flutter Map / OkHttp / Coroutines / Firebase safety
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn okhttp3.**
