#!/bin/bash
# Native macOS test build. No Apple identity, secrets or publishing step.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -s) == Darwin ]] || exit 1
export MACOSX_DEPLOYMENT_TARGET=13.0
export CARGO_TARGET_DIR="$PWD/target"
arch=$(uname -m)
version=$(awk -F'"' '/^version = / {print $2;exit}' Cargo.toml)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
RUSTPASS_MAC_BUNDLE=1 cargo build --release --locked --bin rustpass
mkdir -p target/macos
stage=$(mktemp -d "$PWD/target/macos/build.XXXXXX")
app="$stage/RustPass.app"
p="$app/Contents"
mkdir -p "$p/MacOS" "$p/Resources"
install -m 755 target/release/rustpass "$p/MacOS/RustPass"
base64 -D -i packaging/macos/RustPass.icns.b64 -o "$p/Resources/RustPass.icns"
cp LICENSE "$p/Resources/LICENSE"
cat > "$p/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>RustPass</string>
<key>CFBundleExecutable</key><string>RustPass</string>
<key>CFBundleIdentifier</key><string>io.github.tdslot.RustPassTest</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleIconFile</key><string>RustPass.icns</string>
<key>LSMinimumSystemVersion</key><string>$MACOSX_DEPLOYMENT_TARGET</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeName</key><string>KeePass Database</string>
<key>CFBundleTypeRole</key><string>Editor</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>CFBundleTypeExtensions</key><array><string>kdbx</string></array>
<key>LSItemContentTypes</key><array><string>org.keepass.kdbx</string></array>
</dict></array>
<key>UTImportedTypeDeclarations</key><array><dict>
<key>UTTypeIdentifier</key><string>org.keepass.kdbx</string>
<key>UTTypeConformsTo</key><array><string>public.data</string></array>
<key>UTTypeTagSpecification</key><dict>
<key>public.filename-extension</key><array><string>kdbx</string></array>
</dict></dict></array>
</dict></plist>
PLIST
plutil -lint "$p/Info.plist"
lipo -verify_arch "$arch" "$p/MacOS/RustPass"
sips -g pixelWidth "$p/Resources/RustPass.icns"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict --verbose=2 "$app"
"$p/MacOS/RustPass" --version | grep -F "$version"
zip="RustPass-$version-macOS-$arch-test.zip"
ditto -c -k --keepParent "$app" "$stage/$zip"
ditto -x -k "$stage/$zip" "$stage/check"
codesign --verify --strict "$stage/check/RustPass.app"
(cd "$stage" && shasum -a 256 "$zip" | tee "$zip.sha256")
mv "$stage/$zip" "$stage/$zip.sha256" target/macos/
echo "Local test app: $app"
