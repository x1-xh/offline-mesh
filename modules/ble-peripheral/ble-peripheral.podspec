require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ble-peripheral'
  s.version        = package['version']
  s.summary        = 'BLE Peripheral Expo Module'
  s.description    = 'BLE Peripheral Module for Expo'
  s.author         = 'offline-mesh'
  s.homepage       = 'https://github.com'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/**/*.{h,m,mm,swift}'
end
