import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
    id("com.google.gms.google-services")
}

// ── Load key.properties for Release Signing ───────────────────────────────────
val keyPropertiesFile = rootProject.file("key.properties")
val keyProperties = Properties()
if (keyPropertiesFile.exists()) {
    keyProperties.load(FileInputStream(keyPropertiesFile))
}

android {
    namespace = "com.company.AirIsDrop"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_17.toString()
    }

    // ── Release Signing Config ────────────────────────────────────────────────
    signingConfigs {
        create("release") {
            val ksFile = file(keyProperties["storeFile"] as String? ?: "upload-keystore.jks")
            if (ksFile.exists()) {
                keyAlias = keyProperties["keyAlias"] as String? ?: "upload"
                keyPassword = keyProperties["keyPassword"] as String? ?: "AirIsDrop@2026"
                storeFile = ksFile
                storePassword = keyProperties["storePassword"] as String? ?: "AirIsDrop@2026"
            }
        }
    }

    defaultConfig {
        applicationId = "com.company.AirIsDrop"
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName

        ndk {
            abiFilters.addAll(setOf("armeabi-v7a", "arm64-v8a", "x86_64"))
        }
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }

    // ── Unified Release Configuration (Universal APK) ─────────────────────────
    splits {
        abi {
            isEnable = false
            reset()
            include("armeabi-v7a", "arm64-v8a", "x86_64")
            isUniversalApk = true
        }
    }

    // ── Build Types ───────────────────────────────────────────────────────────
    buildTypes {
        debug {
            isDebuggable = true
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = signingConfigs.getByName("debug")
        }

        release {
            val keystoreFile = file("upload-keystore.jks")
            val debugKeystore = file("${System.getProperty("user.home")}/.android/debug.keystore")

            if (keystoreFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            } else if (debugKeystore.exists()) {
                signingConfig = signingConfigs.getByName("debug")
            } else {
                // Disable release signing validation when no keystores exist on CI runner
                signingConfig = null
            }

            // Universal APK stability: Disable resource shrinking & minification to prevent logo/asset loss
            isMinifyEnabled = false
            isShrinkResources = false

            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
}

flutter {
    source = "../.."
}
