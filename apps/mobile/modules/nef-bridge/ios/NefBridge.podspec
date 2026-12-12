Pod::Spec.new do |s|
  s.name           = 'NefBridge'
  s.version        = '1.0.0'
  s.summary        = 'Hands the signed-in session to the widget and the watch app.'
  s.description    = 'Keeps the server address and session in the shared keychain group for the widget, sends them to the paired watch, and asks widgets to refresh.'
  s.author         = 'ai-assist'
  s.homepage       = 'https://github.com/aboogie24/ai-assist'
  s.license        = 'MIT'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'WatchConnectivity', 'WidgetKit', 'Security'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files   = '**/*.swift'
end
