Pod::Spec.new do |s|
  s.name = 'Caret'
  s.version = '1.0.0'
  s.summary = "The caret of React Native's text field stays where the person is typing"
  s.homepage = 'https://sepiaprivacy.com'
  s.license = 'MIT'
  s.author = 'Sepia Privacy'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.source_files = '*.m'
  s.dependency 'React-Core'
end
