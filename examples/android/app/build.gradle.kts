plugins {
    id("com.android.application") version "9.5.3"
    // The Android plugin compiles Kotlin with an older version unless this one is on its classpath.
    kotlin("jvm") version "2.5.0" apply false
    kotlin("plugin.compose") version "2.5.0"
    kotlin("plugin.serialization") version "2.5.0"
}

android {
    namespace = "org.ezkits.example.todos"
    compileSdk = 36
    defaultConfig {
        applicationId = "org.ezkits.example.todos"
        minSdk = 23
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    buildFeatures { compose = true }
    // Shrunk, to check the rules that the library brings.
    buildTypes.named("release") {
        isMinifyEnabled = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        signingConfig = signingConfigs.getByName("debug")
    }
}

val ezSync = rootDir.resolve("../../crates/version.txt").readText().trim()

dependencies {
    implementation("org.ez-kits:ezsync-android:$ezSync")
    implementation(platform("androidx.compose:compose-bom:2025.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.12.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
}
