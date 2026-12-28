require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name = "EzSyncReactNative"
  s.version = package["version"]
  s.summary = package["description"]
  s.homepage = package["homepage"]
  s.license = package["license"]
  s.authors = package["author"]
  s.platforms = { :ios => min_ios_version_supported }
  s.source = { :git => "https://github.com/Ez-Kits/sync.git", :tag => "sync-client-react-native-v#{s.version}" }
  s.source_files = "ios/**/*.{mm,swift}"

  install_modules_dependencies(s)

  # The engine: the Swift package of the same version, or a folder with it while working on both.
  spm_dependency(
    s,
    url: ENV["EZSYNC_SWIFT_PACKAGE"] || "https://github.com/Ez-Kits/sync",
    requirement: { kind: "exactVersion", version: s.version.to_s },
    products: ["EzSyncFFI"]
  )
end
