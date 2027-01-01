# Communication boundaries and remaining review

## Connection lab

Firefox starts the dedicated native host org.rustpass.firefox_lab with
an extension ID allowlist. The proxy forwards messages to RustPass over
its existing local IPC. No HTTP service or network connection is needed.
Only the packaged popup can request pairing or a retry. It receives status
labels and, only when connected, the first eight hex digits of the pairing
ID for comparison with Vault settings. The Firefox hint only suggests a
display name and does not establish client identity. The extension does not log association secrets.
With search enabled the popup additionally receives titles, UUIDs and
sanitized origins. The selected login goes directly from the background
script to a temporary isolated script after desktop authorization. Page scripts
can read filled fields. Never submit real credentials.

Only the ephemeral public key exchange uses plaintext. The client uses
TweetNaCl box with RustPass framing. It checks the exchange nonce and
server key, authenticates each box, verifies the response nonce against
the outstanding request, and discards the channel on malformed messages,
unexpected plaintext, port loss or timeout. Requests are serialized.
A replacement connection starts a new key exchange. After checking the
active database hash, the extension rechecks the matching association with test-associate before enabling access.
Only an explicit user action starts a new pairing.

## Trust assumptions

The initial exchange does not independently authenticate the desktop
executable or IPC peer. A database hash is a routing hint, not identity.
The pairing credential is a bearer secret carried inside the encrypted
channel. A substituted native host or hostile local process impersonating
the desktop can defeat this trust model. This lab assumes a trusted
machine, browser profile, native manifest, executable and local IPC path.
Use only disposable test data. JavaScript cannot guarantee erasure of
copies in managed memory. The extension stores the vault hash and
an AES-GCM encrypted pairing ID and bearer secret in profile-local IndexedDB.
The hash is authenticated as additional data. The non-extractable Web Crypto
key lives alongside the ciphertext. This is no substitute for OS key storage.
Treat a copied profile or compromised extension as exposure of the pairing.
No login data, OTPs or search results are saved by this store. Locking or
disconnecting retains the pairing. Explicit rejection for the same vault
and ID removes it. Revoke unused associations in RustPass and save the vault. No security audit or production readiness is implied.

## Search experiment

See [the fork design](../../docs/firefox-search-fill.md). The new listing
and UUID route require the per-pairing grant. This grant is independent of
the legacy browser integration. Existing get-logins URL matching and its
remembered permissions are unchanged. The client reports the target origin.
A modified client can lie. Quick fill requires an explicit Pair & fill,
Fill & remember, or per-pairing settings choice. Previously granted search
permissions alone never enable this mode. It trusts that client to report both user
intent and the exact origin. A compromised client with this grant could
request credentials by reporting each saved origin. Use synthetic data only.
Different origins always require one-time approval. Compare both addresses before every approval.
The display name, browser hint and short ID are not identity proofs.

The add-on never retries a fill. A closed popup may have an outstanding
one-time request because desktop approval normally dismisses the popup.
Deny in RustPass to cancel. The form script checks a per-document marker,
the address and visible fields. These checks do not make a hostile page
safe. Host authentication and maintainer review remain outstanding.

## Related sites

The desktop uses the bundled Public Suffix List (including private rules)
for suggestions only. Sibling hosts may be controlled by different parties.
A shared registrable domain never authorizes a fill. The approval dialog
compares the exact origins and offers Fill once or an explicit entry edit.
Add URL & fill saves a KP2A_URL plus an entry-scoped approval marker binding
the primary and additional origins. This applies to all authorized pairings
of that vault. A matching URL alone, a protected field, or a marker without
the corresponding URL is insufficient. Removing a URL stops matching it,
but restoring that exact URL can reactivate the marker.
The legacy KeePassXC-Browser path is unchanged.

For isolated login steps only the requested field goes to the form. TOTP
is generated on demand in RustPass. The seed is never sent. A compromised
authorized client could request each field separately. Use disposable data.

## Inline experiment

The extension now also accepts an inline port from its top-frame content
script. It checks the active tab and origin, sends only exact-origin matches
and accepts fill or unlock requests. It cannot pair or browse unrelated
sites inline. A manual assignment binds one visible empty input, including
on a page without a form. Passwords still require a password input.
Before filling, the script rechecks the document, URL, form and field.

The closed shadow tree reduces accidental DOM interference. It is not a
trusted browser surface. A page can spoof or obscure the controls, observe
keystrokes, and read filled fields. Never enter secrets in the inline
filter. Avoid real accounts and real management consoles in this lab.

After a successful inline fill, storage.local keeps up to 200 records of
hashed pairing/site, path, input structure and entry identifiers, plus
the assigned role, count and ordering. These are local usage metadata.
Hashes can reveal patterns and do not anonymize predictable inputs.
No search terms, field values or OTP seeds are recorded. A learned choice
only affects ordering or field selection after a click. It cannot authorize
a different origin. Clear learned choices separately from revoking pairings.

## Toolbar login review (0.7.5)

A separate per-pairing browser_save grant defaults off. It requires a valid
search-enabled association. Enable it only for a trusted test profile. It
authorizes the paired client to see eligible group paths and to approve
writes without a second desktop dialog. A compromised client could modify
passwords or infer matches. This is a stronger permission than quick fill.
Revoke it in Vault settings → Browsers and save the vault.

Only a trusted click on the explicit HTTP loopback Orbit fixture at / or
/index.html can trigger the automatic review. The success marker is a
simulation, not proof of authentication. Use synthetic credentials only.
The background script checks the active tab, document binding, origin and
mute preference before sending the proposal over the boxed lab channel.
The dedicated toolbar UI receives the account name and group choices,
never the proposed password or association key. The page cannot confirm
a write. There is no manual password capture in the popup. An exact
origin, username and form fingerprint must identify one eligible entry
before an update is offered. The fingerprint in entry custom data covers
origin, path, form and field structure, excluding input values. It does
not prove sign-in success or authorize a write. Older entries without it
require manual editing in RustPass. Passkey assertions are separate.

A single in-memory offer expires after 60 seconds. The GUI binds its random
ticket to the pairing, vault session, origin, username, proposed password
and original target. Confirmation rechecks authorization, group and account.
The client clears its offer earlier and invalidates it on navigation or
disconnect. Closing the toolbar alone allows reopening before expiry.
Only a digest scoped to vault, pairing and site persists for muted sites.
No automatic retry or fallback to set-login. Approval changes the in-memory
vault. Disk persistence and conflict reporting use existing GUI settings.
