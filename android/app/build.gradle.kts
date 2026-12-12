plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "jp.thers.comfortabletact"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.thers.comfortabletact.exp"
        minSdk = 24
        targetSdk = 35
        versionCode = 16
        versionName = "0.1.15-glass-exp"
    }

    signingConfigs {
        getByName("debug") {
            val customKeystore = file("debug.keystore")
            if (customKeystore.exists()) {
                storeFile = customKeystore
                storeType = "PKCS12"
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD").takeIf { !it.isNullOrBlank() } ?: "comfortabletact"
                keyAlias = System.getenv("ANDROID_KEY_ALIAS").takeIf { !it.isNullOrBlank() } ?: "comfortabletact"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD").takeIf { !it.isNullOrBlank() } ?: "comfortabletact"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("com.google.android.material:material:1.12.0")
}
