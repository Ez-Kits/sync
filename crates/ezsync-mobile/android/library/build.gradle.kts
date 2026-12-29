import com.android.build.api.dsl.LibraryExtension

plugins {
    id("com.android.library")
    kotlin("plugin.serialization")
    id("com.google.devtools.ksp")
    id("com.vanniktech.maven.publish")
}

extensions.configure<LibraryExtension> {
    namespace = "org.ezkits.sync.android"
    compileSdk = 36
    ndkVersion = "29.0.14206865"
    defaultConfig {
        minSdk = 23
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

/** Builds the Rust engine for the processors of Android devices, and of the emulator. */
abstract class BuildEngine @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:Internal
    abstract val repo: DirectoryProperty

    @get:Internal
    abstract val ndk: DirectoryProperty

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    // Cargo knows better than Gradle what changed.
    init {
        outputs.upToDateWhen { false }
    }

    @TaskAction
    fun build() {
        exec.exec {
            workingDir = repo.get().asFile
            environment("ANDROID_NDK_HOME", ndk.get().asFile.path)
            commandLine(
                "cargo", "ndk", "--target", "arm64-v8a", "--target", "armeabi-v7a", "--target", "x86_64",
                "--platform", "23", "--output-dir", output.get().asFile.path,
                "build", "--package", "ezsync-mobile", "--lib", "--profile", "mobile",
            )
        }
    }
}

androidComponents {
    val buildEngine = tasks.register<BuildEngine>("buildEngine") {
        description = "Builds the Rust engine for Android. Needs cargo-ndk."
        this.repo = rootDir.resolve("../../..")
        ndk = sdkComponents.ndkDirectory
    }
    onVariants { variant ->
        variant.sources.jniLibs?.addGeneratedSourceDirectory(buildEngine, BuildEngine::output)
    }
}

dependencies {
    api(project(":client"))
    api("net.java.dev.jna:jna:5.19.1@aar")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation(kotlin("test-junit"))
    androidTestImplementation("androidx.room3:room3-runtime:3.0.3")
    androidTestImplementation("androidx.sqlite:sqlite-bundled:2.7.1")
    kspAndroidTest("androidx.room3:room3-compiler:3.0.3")
}

mavenPublishing { coordinates(artifactId = "ezsync-android") }
