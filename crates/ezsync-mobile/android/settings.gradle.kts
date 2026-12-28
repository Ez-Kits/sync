pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    plugins {
        kotlin("jvm") version "2.5.0"
        kotlin("plugin.serialization") version "2.5.0"
        id("com.android.library") version "9.6.0"
        id("com.vanniktech.maven.publish") version "0.37.0"
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "ezsync"

include(":client")

// The Android library needs the Android SDK; the client and its tests only need a JDK and Rust.
val androidSdk = System.getenv("ANDROID_HOME") ?: System.getenv("ANDROID_SDK_ROOT")
if (androidSdk != null || file("local.properties").exists()) {
    include(":library")
}
