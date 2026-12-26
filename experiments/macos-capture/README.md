# RustPass screen capture experiment for macOS

This is a review artifact for [PR #64](https://github.com/laurentvv/RustPass/pull/64). The PR itself still uses the platform exclusion request. This folder contains the standalone v4.7 experiment. It does not change the normal Cargo build.

![Captured RustPass window with the privacy explanation](protected.webp)

The user could still interact with the vault on the Mac. This image shows what the screenshot captured.

## Reproduce with disposable data only

Use macOS 14.4 or later, Xcode command line tools, Python 3, Git and a Rust toolchain compatible with the project. Review [the harness](MacLab-v47.sh) before running it. From this directory run

```sh
bash MacLab-v47.sh
```

The harness looks for commit `c5886775ed16e8771765d38fecd6d1e20b0725b7` locally and can fetch it from tdslot/RustPass. It exports the source, patches a separate copy, and builds and runs a release binary under `~/Library/Caches/RustPass-MacLab/resize-47-c588677-r1`. Repeat runs reuse that copy and its separate settings. Use a fresh cache for a clean build.

1. Create a throwaway vault with an easily recognizable dummy entry.
2. In this lab only, protection starts enabled for a new configuration and the switch is under Preferences → Security. In the PR, the switch is under Preferences → Privacy and defaults to off.
3. Verify that the live app is usable while the screenshot shows the cover. Record the screen while growing and shrinking the window. Check the saved recording for exposed frames, including the title.
4. Disable protection and confirm the same screenshot shows the dummy entry. Re-enable it and restart to check persistence.

## Implementation and tradeoffs

The script embeds the Objective-C bridge, Rust egui plugin, build helper and source patch in that order. Stock eframe 0.38.1 with Glow renders the root UI offscreen between two paint callbacks. The bridge reads pixels into a video buffer and presents the UI in an AVSampleBufferDisplayLayer with capture prevention requested. An ordinary layer underneath contains only the logo and explanation. During a resize the bridge retains the previous protected layer while the replacement gets its first frame.

The startup test checks tessellation order with protection on, off and on again. Only an actual capture can verify the result. Logs track rendering and layer changes, not screenshot events.

## Observations on one Apple Silicon Mac

- macOS 27.3.1 (26C91), 1× display scale. In v4.6, screenshots showed the cover when enabled and the vault when disabled. The saved recording hid content during resize, the setting survived restart and the tester reported no remaining resize artifacts.
- v4.7 built in release mode and passed the paint order check. The screenshot above confirms the English explanation. The reported resize sample had three handoffs and zero timeouts. The full recording and restart checks were performed on v4.6.

This is experimental. It does not lock the vault or guarantee exclusion across capture clients, other windows or system dialogs. The prototype can abort on renderer errors and uses synchronous GPU readback. Before integration, handle failures without exposing content or losing unsaved changes, measure Retina and multiple-display costs, test switching protection while recording, and check older systems and third-party capture clients. Keep the production default off and preserve the Privacy sidebar.
