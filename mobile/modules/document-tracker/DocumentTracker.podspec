require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "DocumentTracker"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/blobbytoh/Tiong-Seng-Constructors"
  s.license      = "UNLICENSED"
  s.authors      = "Tiong Seng Constructors"

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :path => "." }

  s.source_files = [
    # C++ implementation of the Nitro HybridObject.
    "cpp/**/*.{hpp,cpp}",
  ]

  load "nitrogen/generated/ios/DocumentTracker+autolinking.rb"
  add_nitrogen_files(s)

  s.dependency "NitroModules"
  s.dependency "React-jsi"
  s.dependency "React-callinvoker"
  s.dependency "OpenCV-Dynamic-Framework", "~> 4.10"
  install_modules_dependencies(s)
end
