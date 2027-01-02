# RustPass Browser · Firefox search lab (#94)

Fork experiment. Use a temporary Firefox profile and a disposable vault
with synthetic data only. Disable competing password fillers for this test.
Read SECURITY.md before pairing.

## Try on macOS or Linux

1. Build a matching RustPass GUI and proxy in a RustPass checkout with
   `cargo build --locked --bin rustpass --bin rustpass-proxy`. Quit any other
   RustPass instance. Start the test GUI with an isolated settings file,
   e.g. in fish from the checkout:

       set lab (mktemp -d)
       ./target/debug/rustpass --config "$lab/settings.json"

2. Create and save a disposable test vault. Enable browser integration in
   Preferences → Security. Verify that the GUI is listening. Do not use
   the built-in KeePassXC manifest installer for this lab.
3. From the unpacked firefox directory, register the separate host once.
   Supply the actual absolute path to the trusted locally built executable:

       sh install-host.sh /absolute/path/to/target/debug/rustpass-proxy

   The helper requires Python 3, creates one per-user Firefox manifest and
   refuses to overwrite existing files by default. After moving a checkout,
   append `--repair-missing` to the install command to replace a missing lab
   proxy path. This keeps the original manifest as `.json.bak` and refuses
   to replace a different live proxy or an existing backup. To check the
   registration while the desktop is running, use
   `python3 browser/firefox/diagnose.py --config <settings-file>` from the repo root.
4. Open Firefox → about:debugging#/runtime/this-firefox → Load Temporary
   Add-on → select addon/manifest.json. Open the toolbar popup. Click
   **Pair test vault**, then select **Pair & fill** once in RustPass for a
   trusted extension. **Pair only** permits status checks without search.
   Existing search-enabled pairings can use **Fill & remember** at the first
   exact match. Revoke or adjust grants in Vault settings → Browsers.
   Pairing adds an association to the vault. Save the test vault before
   closing the GUI. Version 0.5.0 stores a verified pairing in the Firefox
   profile per vault. After upgrading from a memory-only version, pair once
   and save. Check the short ID before revoking obsolete associations.
5. Lock the vault. Click **Unlock in RustPass** in the popup. The OS may only highlight the desktop icon. Unlock in RustPass. Quit and restart the GUI using the same
   configuration, reopen that same test vault and check the popup again.
   Expect Connected to return without a page reload or a new pairing.
   Repeat after sleep. Polling runs every five seconds while healthy.
   Failure retries start at one second and double to a maximum of 30 seconds.
   Opening the popup requests an immediate check.
6. Open Settings using the gear and note the pairing ID. Click Reload in about:debugging. With the same
   unlocked vault, expect Connected with the same ID and association count.
   A Session only warning means storage failed. Wait for a successful retry.
7. A normal installation in the same profile can restore after Firefox quits.
   Firefox removes temporary extensions at shutdown. For restart tests only,
   use a disposable profile. Before quitting, set both
   `extensions.webextensions.keepStorageOnUninstall` and
   `extensions.webextensions.keepUuidOnUninstall` to true in about:config.
   Load the same manifest again after restart and check the ID. These
   preferences retain removed extensions' data across the profile. Delete
   the test profile after testing. See [Mozilla's test guide](https://extensionworkshop.com/documentation/develop/testing-persistent-and-restart-features/).
8. Revoke the test pairing in Vault settings and save. Verify the popup
   loses access. Remove the temporary extension via about:debugging.
   For cleanup remove only the lab manifest printed by the installer.
   The KeePassXC host is independent.

## Search and fill test

From the repository root run the following in a second terminal.

    python3 -m http.server 8787 --bind 127.0.0.1 --directory browser/firefox/demo

Create an Orbit test entry with URL http://127.0.0.1:8787/, a synthetic
email and a dummy password. Add another entry named Lab ESXi with URL
https://other.example/. Save. Open http://127.0.0.1:8787/ and click the
toolbar icon. Expect Orbit first. Select Fill and check both fields.
Clear the form and repeat. No desktop prompt should appear with Pair & fill.
Unapproved origins always require review. Search for ESXi, choose Review, compare both origins and
deny. The fields must stay empty. Repeat and navigate away before approval.
Stop the local server with Ctrl+C.

Only regular HTTPS sites and loopback HTTP are supported. Select one login
per click. No auto-submit or iframe support. The test form
blocks submission. An enabled pairing can list eligible titles, UUIDs
and origins while unlocked. Reopen the popup to refresh after edits.
Listings over 480 KiB are rejected, narrow search terms to see past the
first 50 results in supported vaults.

## Checks

Run Node 22+ from this directory. Set RP_BIN to the absolute directory
containing the RustPass CLI and proxy to include the standalone transport test.

    node --test background.test.cjs search.test.cjs inline.test.cjs
    test_deps=$(mktemp -d)
    npm install --ignore-scripts --prefix "$test_deps" fake-indexeddb@6.2.9
    NODE_PATH="$test_deps/node_modules" node --test pairings.test.cjs
    env RP_BIN=/absolute/path/to/target/debug node --test proxy.test.cjs

The standalone proxy test uses a new local key-file vault. It checks wire
compatibility and rejection of invalid replies. Fake host tests cover
desktop lifecycle transitions. Neither replaces a live Firefox GUI test.

The Firefox-only Manifest V2 persistent background page keeps the port
and session state alive when the popup closes. No remote scripts or external messaging listeners.
The activeTab and scripting permissions allow temporary top-frame access
after opening the toolbar popup or selecting a context menu item.
The manifest allows only the lab extension ID at the native host.
Vendored addon/nacl-fast.js and addon/LICENSE come from tweetnacl 1.0.3
(unmodified npm package). See SECURITY.md for limits.

## Additional sites and separate steps

Keep the first test server running and start the same demo on another port.

    python3 -m http.server 8788 --bind 127.0.0.1 --directory browser/firefox/demo

At http://127.0.0.1:8788/ select Orbit → Review URL. Fill once leaves
the entry unchanged. Add URL & fill writes the exact origin as a KP2A_URL
attribute on the same entry and records the approval. Save the vault.
Reopen the popup on port 8788. Orbit should now be an exact match.
Remove the additional URL in the entry editor to stop matching it.

For separate steps use /username.html, /password.html and /otp.html on
either server. Open the popup on each step. Use a synthetic TOTP in Orbit
for the last one. The demo never submits. The lab supports one visible
autocomplete=username, current-password or one-time-code control per step.
No HOTP, SMS retrieval, split-code widgets or auto-submit.


## Inline lab 0.6.3

Reload the temporary extension and refresh the actual test pages. The separate
inline.html design mockup uses read-only controls and synthetic data. Use the
server above and open / for the working integration. Only use fake logins.

* Click the keyhole to list exact-origin titles. Filter by title, use arrows
  and Enter, or press Escape. A locked vault offers Unlock in RustPass.
* Open /otp.html with a test TOTP. Check that only the code is inserted.
* Open /console.html. Pick a login from either keyhole or the toolbar and check both fields.
  Clear the fields. Right-click Username, choose RustPass → Fill username
  and select an entry. Repeat with Fill password on the password field.
  Reload and click the field icons to test the remembered assignments.
* Check another port before adding its URL. No entry should be offered inline.
  For other sites or related addresses use the toolbar popup.
* In the toolbar popup open Settings (gear) to choose Auto, Inside, Outside
  or Hidden. Inside can hide the icon if there is no safe space. Hidden
  leaves the native context menu available. Clear learned choices resets
  ranking and field choices across the profile without removing pairings.

The menus permission enables the native context menu. Storage keeps local
preferences. Content scripts run automatically on HTTP localhost and
127.0.0.1 (all ports). For a regular HTTPS test page open the connected
toolbar popup once after each navigation or use the context menu. The
extension requests no permanent HTTPS host permissions.


In Settings, Refresh icons retries the inline script on the active tab
and checks how many icons are visible. To test positioning, place a full
viewport layer behind the form, then place a small button over the right
edge of the email input. The email icon should move left and the password
icon should stay at the right edge. Neither should disappear.

### OTP ring (0.6.5)

Rebuild the desktop app and reload the extension. An approved TOTP response
includes the period in seconds and an absolute Unix expiry in seconds. Older
desktop versions still fill the code without a countdown. The indicator only
tracks the code that was filled. It turns amber in the last five seconds,
stops at expiry, and clears on edit or reset. It never requests a new code.
In Auto, short populated fields keep their icon inside when space permits.

### Before filling (0.6.6)

On a recognized OTP field, an exact site match can display a countdown
beside Fill code. The encrypted listing includes only the configured TOTP
period in addition to normal entry metadata. The extension computes the
remaining seconds locally, refreshing at each period boundary. The code
is requested only after selection. Rebuild RustPass to enable previews.

### Multiple accounts and separate steps (0.6.7)

Create two disposable logins for the same test origin with distinct titles,
usernames, passwords and test TOTP keys. Start at /username.html and follow
the links in the same tab. Choose the first account through all three steps.
Repeat, selecting the other account on the first step. It should appear first
at the password and code steps. Always select explicitly. The test links
carry no field values.

A successful fill gives the selected entry priority for up to two minutes
on the next compatible step in the same tab, pairing, vault and origin.
This temporary in-memory preference does not expand the eligible set or
store credentials. Locking, disconnecting, completing OTP or closing the
tab clears the preference.

## 0.7.5 · Save in the Firefox toolbar

Use a current Firefox desktop build, a disposable vault, synthetic accounts
and the matching GUI and proxy. Build both binaries and reload the add-on
and demo page. Run `cargo test --locked --lib smart_save`,
`cargo test --locked --lib vault_settings_quick_fill` and
`node --test browser/firefox/*.test.cjs` from the repository root.

1. In RustPass open Vault settings → Browsers. For the matching search-enabled
   test pairing, enable **Save and update logins in Firefox**, apply and save.
   This is an independent write grant. Leave it off for all other clients.
2. Serve the demo using
   `python3 -m http.server 8787 --bind 127.0.0.1 --directory browser/firefox/demo`.
   Open http://127.0.0.1:8787/ and enter a new test email and test password.
3. Choose **Simulate successful sign-in**. The Firefox toolbar popup should
   open directly to **Save this login?**. If automatic opening is unavailable,
   click the marked RustPass icon. Inspect the suggested group or search by
   path. If there is no suitable suggestion, explicitly choose a group.
4. Choose **Save login**. Check that the original account remains unchanged.
   Repeat the identical sign-in and expect no prompt. Change just the test
   password and expect **Update password** with the same folder fixed.
   Test **Not now** and **Never suggest for this site**. Resume under the site name in Settings.
5. Save the vault if auto-save is off. Check for save errors, reopen the vault
   and verify the password history if enabled.

The local Orbit fixture is the only supported success signal. Start with a
new account for this test. Existing entries without the exact form fingerprint
are never overwritten or silently duplicated. The toolbar has no manual
capture option. Passkey authentication does not create a password offer.
The standalone save.html preview still uses in-memory data.
