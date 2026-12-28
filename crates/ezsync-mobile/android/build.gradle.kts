// Every plugin loads here once. The Android plugin then compiles with this Kotlin instead of its own older one.
buildscript {
    // Only with the Android SDK, as in settings.gradle.kts.
    if (findProject(":library") != null) {
        repositories {
            google()
            mavenCentral()
        }
        dependencies {
            classpath("com.android.library:com.android.library.gradle.plugin:9.5.3")
        }
    }
}

plugins {
    kotlin("jvm") apply false
    kotlin("plugin.serialization") apply false
    id("com.vanniktech.maven.publish") apply false
}

subprojects {
    group = "org.ez-kits"
    // One version for every crate and both mobile libraries.
    version = rootDir.resolve("../../version.txt").readText().trim()
}
