# RustPass 0.3.1 on macOS · local test builds

This branch is a packaging experiment for [RustPass #54](https://github.com/laurentvv/RustPass/issues/54). It uses the [proposed icon](https://github.com/laurentvv/RustPass/issues/55). The builds have an ad hoc signature only. They have no Developer ID signature or Apple notarization. Use a disposable database with synthetic entries. Keep your normal password manager and default KDBX association unchanged.

## Build on your own Mac

Use a native terminal with Xcode Command Line Tools, Git and a current stable Rust toolchain installed. The build targets macOS 13 or later. CI targets macOS 15 on Intel and macOS 26 on Apple Silicon. Other versions remain unverified.

```sh
git clone --branch macos/bundle-test --single-branch https://github.com/tdslot/RustPass.git RustPass-mac-test
cd RustPass-mac-test
git rev-parse HEAD
uname -m
cargo test --locked --lib --tests --no-fail-fast
bash packaging/macos/build.sh
open target/macos
```

Review the checkout before building. Open the most recent build directory and launch RustPass.app. The script prints the exact app path. It does not install the app or change the default KDBX handler. The ZIP and SHA-256 file are in target/macos. Native builds produce one architecture at a time. CI uses a faster release profile with LTO off.

## GitHub Actions artifacts

Open a successful macOS test bundles run in this fork. Match the artifact to About This Mac (Apple chip → arm64, Intel → x86_64). Unzip the outer artifact, then in that folder check the inner archive before extracting it.

```sh
shasum -a 256 -c RustPass-*.zip.sha256
```

The checksum checks for transfer errors. It cannot authenticate the publisher. If Gatekeeper blocks the download, leave the protection enabled and use the local build procedure above. No signing credentials are needed for a local test.

## Short manual check

1. Launch from Finder. Check the keyhole icon, Dock, text clarity, window resizing, and File Open / Cancel.
2. Create a temporary database named Test Vault ą.kdbx in a local folder. Add a fictional login and Markdown note. Save, lock, unlock and quit.
3. Right-click the file in Finder and choose Open With → RustPass. Check the exact path on the unlock form before typing anything. If the app is missing from the menu, record that result.
4. With the form already in use, open another test file from Finder. The current path and credentials should stay untouched. Use Open inside the app to switch files.
5. Exercise search, copy with a dummy value, lock, quit and reopen. Confirm edits survived. Do not include passwords, database files or personal paths in feedback.

Record the commit, macOS version, processor, launch method, first failing step and observed message. CI checks process startup only. It cannot confirm visual quality or that Finder selected the correct file.

## Implementation notes

The bundle script opts into a small native AppKit Open Documents adapter via RUSTPASS_MAC_BUNDLE=1. Run it on the target architecture. Normal Cargo builds omit the adapter. Only the GUI executable is packaged. The test identifier is io.github.tdslot.RustPassTest. The icon is a base64-encoded ICNS, decoded during packaging. No upstream release is published.
