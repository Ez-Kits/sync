import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm")
    kotlin("plugin.serialization")
    id("com.vanniktech.maven.publish")
}

val repo = rootDir.resolve("../../..")
val nativeDebug = repo.resolve("target/debug")

val buildNative = tasks.register<Exec>("buildNative") {
    description = "Builds the Rust engine for this computer, for the bindings and the tests."
    workingDir = repo
    commandLine("cargo", "build", "--package", "ezsync-mobile")
}

val generateBindings = tasks.register<Exec>("generateBindings") {
    description = "Writes the Kotlin bindings of the Rust engine."
    dependsOn(buildNative)
    val library = nativeDebug.resolve(System.mapLibraryName("ezsync_mobile"))
    val output = layout.buildDirectory.dir("generated/uniffi")
    inputs.file(library)
    outputs.dir(output)
    workingDir = repo
    commandLine(
        "cargo", "run", "--package", "ezsync-mobile", "--features", "bindgen", "--bin", "uniffi-bindgen", "--",
        "generate", "--no-format", "--language", "kotlin", "--out-dir", output.get().asFile.path, library.path,
    )
}

kotlin {
    compilerOptions { jvmTarget = JvmTarget.JVM_11 }
    sourceSets.main { kotlin.srcDir(generateBindings) }
}

java {
    sourceCompatibility = JavaVersion.VERSION_11
    targetCompatibility = JavaVersion.VERSION_11
}

dependencies {
    // For the Kotlin of ../build.gradle.kts, like everything here that apps get.
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.11.0")
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    // Android needs the .aar of JNA instead, which the Android library brings.
    compileOnly("net.java.dev.jna:jna:5.19.1")
    testImplementation("net.java.dev.jna:jna:5.19.1")
    testImplementation(kotlin("test"))
    testImplementation("app.cash.sqldelight:sqlite-driver:2.4.1")
}

tasks.test {
    useJUnitPlatform()
    dependsOn(buildNative)
    systemProperty("jna.library.path", nativeDebug.path)
    // Set by packages/sync-durable-object/tests-native: a running server to sync with.
    environment.keys.filter { it.startsWith("EZSYNC_TEST_") }.forEach { inputs.property(it, environment[it]) }
}

mavenPublishing { coordinates(artifactId = "ezsync-client") }
