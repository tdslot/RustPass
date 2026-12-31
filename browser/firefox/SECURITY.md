# Communication boundaries and remaining review

## Connection lab

Firefox starts the dedicated native host org.rustpass.firefox_lab with
an extension ID allowlist. The proxy forwards messages to RustPass over
its existing local IPC. No HTTP service or network connection is needed.
Only the packaged popup can request pairing or a retry. It receives status
labels and, only when connected, the first eight hex digits of the pairing
ID for comparison with Vault settings. The Firefox hint only suggests a
display name and does not establish client identity. The extension does not log or persist association secrets.

Only the ephemeral public key exchange uses plaintext. The client uses
TweetNaCl box with RustPass framing. It checks the exchange nonce and
server key, authenticates each box, verifies the response nonce against
the outstanding request, and discards the channel on malformed messages,
unexpected plaintext, port loss or timeout. Requests are serialized.
A replacement connection starts a new key exchange. After checking the
active database hash, the extension rechecks a matching session association.
Only an explicit user action starts a new pairing.

## Trust assumptions

The initial exchange does not independently authenticate the desktop
executable or IPC peer. A database hash is a routing hint, not identity.
The pairing credential is a bearer secret carried inside the encrypted
channel. A substituted native host or hostile local process impersonating
the desktop can defeat this trust model. This lab assumes a trusted
machine, browser profile, native manifest, executable and local IPC path.
Use only disposable test data. JavaScript cannot guarantee erasure of
copies in managed memory. Pairing modifies the test vault even though
the extension does not persist its copy. Repeated pairing can leave
unused records. No security audit or production readiness is implied.

## Proposed gate before enabling search or fill

Agree on desktop identity assurance, local IPC access controls, pairing
revocation, expiry and association storage before testing with real secrets.
Keep listing disabled by default and explicitly authorized per vault.
Return only the necessary title, opaque ID and sanitized address. Avoid
URL query strings, fragments and embedded credentials. Keep search results
out of page scripts. Bind requests to the active document, origin and vault.
Invalidate on navigation, lock, vault switch, disconnect and timeout.
Never replay a fill after reconnect. Require desktop approval for UUID
requests, showing both the saved and current addresses. Deny missing URLs
by default. Never remember a mismatched approval. Cancel must release no
credentials. These are design proposals, not implemented server changes.
