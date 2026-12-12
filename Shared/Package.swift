// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "MetaAdzKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "MetaAdzKit", targets: ["MetaAdzKit"]),
        .library(name: "MetaAdzUI", targets: ["MetaAdzUI"]),
    ],
    targets: [
        .target(name: "MetaAdzKit"),
        .target(name: "MetaAdzUI", dependencies: ["MetaAdzKit"]),
        .testTarget(name: "MetaAdzKitTests", dependencies: ["MetaAdzKit"]),
    ]
)
