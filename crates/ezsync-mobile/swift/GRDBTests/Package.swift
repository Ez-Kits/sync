// swift-tools-version: 6.1
import PackageDescription

// The GRDB adapter of docs/ios/own-database.md. A package of its own, so that apps never download GRDB
// because of a test of ours.
let package = Package(
    name: "GRDBTests",
    platforms: [.macOS(.v12)],
    dependencies: [
        .package(name: "EzSync", path: ".."),
        .package(url: "https://github.com/groue/GRDB.swift", from: "7.0.0"),
    ],
    targets: [
        .testTarget(
            name: "GRDBTests",
            dependencies: ["EzSync", .product(name: "GRDB", package: "GRDB.swift")])
    ]
)
