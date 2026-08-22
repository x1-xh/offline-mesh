#!/usr/bin/env bash
set -e

echo "📦 === Building Offline Mesh iOS IPA ==="

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

BUILD_DIR="$PROJECT_ROOT/build-artifacts"
PAYLOAD_DIR="$BUILD_DIR/Payload"
IPA_OUTPUT="$BUILD_DIR/OfflineMesh.ipa"

mkdir -p "$BUILD_DIR"
rm -rf "$PAYLOAD_DIR" "$IPA_OUTPUT"

echo "☕ [1/4] Installing CocoaPods dependencies..."
cd ios
pod install
cd "$PROJECT_ROOT"

echo "⚡ [2/4] Exporting offline embedded JavaScript bundle..."
npx expo export:embed \
  --platform ios \
  --dev false \
  --entry-file index.js \
  --bundle-output ios/main.jsbundle \
  --assets-dest ios

echo "🔨 [3/4] Building Release binary with Xcode..."
xcodebuild \
  -workspace ios/offlinemesh.xcworkspace \
  -scheme offlinemesh \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath ios/build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY=""

echo "📦 [4/4] Packaging .app into $IPA_OUTPUT..."
mkdir -p "$PAYLOAD_DIR"
cp -r "ios/build/Build/Products/Release-iphoneos/offlinemesh.app" "$PAYLOAD_DIR/"

cd "$BUILD_DIR"
zip -qry "OfflineMesh.ipa" Payload
rm -rf Payload
cd "$PROJECT_ROOT"

echo "✅ Success! IPA file created at: $IPA_OUTPUT"
