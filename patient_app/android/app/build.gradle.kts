import java.util.Properties
import org.gradle.api.GradleException

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

fun readReleaseProp(propKey: String, envKey: String): String {
    val fromFile = keystoreProperties.getProperty(propKey)?.trim() ?: ""
    if (fromFile.isNotEmpty()) return fromFile
    return System.getenv(envKey)?.trim() ?: ""
}

val releaseStorePath = readReleaseProp("storeFile", "MEDICOPTER_UPLOAD_KEYSTORE_PATH")
val releaseKeyAlias = readReleaseProp("keyAlias", "MEDICOPTER_UPLOAD_KEY_ALIAS")
val releaseStorePassword = readReleaseProp("storePassword", "MEDICOPTER_UPLOAD_STORE_PASSWORD")
val releaseKeyPassword = readReleaseProp("keyPassword", "MEDICOPTER_UPLOAD_KEY_PASSWORD")

val releaseKeystoreFile = if (releaseStorePath.isNotEmpty()) {
    val candidate = file(releaseStorePath)
    if (candidate.exists()) candidate else rootProject.file(releaseStorePath)
} else {
    null
}

val hasReleaseSigning =
    releaseKeystoreFile != null &&
    releaseKeystoreFile.exists() &&
    releaseKeystoreFile.name != "debug.keystore" &&
    releaseKeyAlias.isNotEmpty() &&
    releaseStorePassword.isNotEmpty() &&
    releaseKeyPassword.isNotEmpty()

android {
    namespace = "com.medicopter.medicopter_patient"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "com.medicopter.patient_app"
        minSdk = maxOf(flutter.minSdkVersion, 24)
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseKeystoreFile
                keyAlias = releaseKeyAlias
                storePassword = releaseStorePassword
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
}

gradle.taskGraph.whenReady {
    val releaseSigningTasks = setOf(
        "packageRelease",
        "signReleaseBundle",
        "validateSigningRelease",
        "assembleRelease",
        "bundleRelease"
    )
    val needsReleaseSigning = allTasks.any { task ->
        task.project.path == ":app" && task.name in releaseSigningTasks
    }
    if (needsReleaseSigning && !hasReleaseSigning) {
        throw GradleException(
            "Android release signing is not configured. " +
                "Create a dedicated upload keystore (do not use debug.keystore) and configure " +
                "patient_app/android/key.properties (see key.properties.example) or " +
                "MEDICOPTER_UPLOAD_KEYSTORE_PATH / MEDICOPTER_UPLOAD_KEY_ALIAS / " +
                "MEDICOPTER_UPLOAD_STORE_PASSWORD / MEDICOPTER_UPLOAD_KEY_PASSWORD."
        )
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}
