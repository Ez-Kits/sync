// swift-tools-version: 5.9
import PackageDescription

// `./build.sh` makes what is not in the repository: the engine and its bindings. The release adds
// the engine from its download instead, by replacing the target between the markers.
#if os(Linux)
let engine: Target = .systemLibrary(name: "ezsync_mobileFFI", path: "Engine/linux")
#else
// engine:begin
let engine: Target = .binaryTarget(name: "ezsync_mobileFFI", path: "Engine/ezsync_mobileFFI.xcframework")
// engine:end
#endif

let package = Package(
    name: "EzSync",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "EzSync", targets: ["EzSync"]),
        // For the React Native package only: apps use `EzSync`.
        .library(name: "EzSyncFFI", targets: ["EzSyncFFI"]),
    ],
    targets: [
        engine,
        .target(name: "EzSyncFFI", dependencies: ["ezsync_mobileFFI"]),
        .target(name: "EzSync", dependencies: ["EzSyncFFI"]),
        .testTarget(name: "EzSyncTests", dependencies: ["EzSync"]),
    ]
)
