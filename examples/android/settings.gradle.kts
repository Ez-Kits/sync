pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        // Holds the library built from this repository. An app of your own does not need it.
        mavenLocal()
    }
}

rootProject.name = "todos"
include(":app")
