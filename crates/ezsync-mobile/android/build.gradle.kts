subprojects {
    group = "org.ez-kits"
    // One version for every crate and both mobile libraries.
    version = rootDir.resolve("../../version.txt").readText().trim()
}
