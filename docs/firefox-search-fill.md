# Firefox search and fill · #94 fork design

Use a disposable profile and synthetic vault only. No upstream protocol changes
until maintainer review. The existing KeePassXC-Browser flow stays independent.

## Boundaries

Assume the installed host, local IPC peer and browser profile are trusted.
The encrypted session protects message contents but the initial key exchange
does not prove desktop identity. A compromised host can impersonate RustPass.
A page can read anything placed in its fields, even before submission.
Never use production credentials in this experiment.

## Listing

Default off. Require an explicit desktop grant for the active vault and
association. Use the encrypted get-database-entries action. Never fall back
to bulk get-logins to build a list. Only title, UUID and sanitized origin may
leave the desktop. Titles and hosts can themselves be sensitive. Skip missing
or unsupported URLs, denied records and recycle bin entries. Never include
the username, password, notes, query, fragment, path or embedded URL credentials.
Filter in the extension popup. Keep results out of page scripts and storage.

## Selection

A user click selects one listed UUID. Send encrypted get-logins with
keepassxc://by-uuid/<uuid> and the current origin. Validate the association,
vault, origin and selected entry again at approval. Quick fill is an explicit per-pairing grant (Pair & fill or Fill & remember) that trusts
the client to report the exact scheme, host and effective port. With that
grant a matching selection can return directly. Otherwise show the desktop
user the entry title, saved origin and requested origin, with an explicit
warning for different origins. Offer Deny or Fill once. No remembered mismatch grant
and no automatic selection. Cancel, expiry or failed validation releases nothing.

## Delivery

Verify the selected UUID, vault, pairing and live document before filling.
Only target the active top-level document, a visible unambiguous login form
and a same-origin submission target. Never submit. Discard stale requests
on navigation, vault change, lock, disconnect or timeout. Do not queue or retry
fills. No login password or OTP in the popup, logs, clipboard or persistent extension
storage. JavaScript cannot guarantee memory erasure. The Firefox profile retains an encrypted pairing credential per vault.
See the [trust assumptions](../browser/firefox/SECURITY.md).

## Before production

Review endpoint authentication, OS IPC permissions, session lifetime,
revocation, damaged metadata, focus changes, malicious forms and extension
conflicts. Compare both extensions separately on the same test sites.

## Related-origin experiment

The response can include a related-site flag. It ranks an entry for review
without revealing other saved addresses. A different origin can be used once
or explicitly added to an entry in the desktop dialog. Approval adds the
exact origin and an entry-specific marker, with a history snapshot. Never
grant wildcard authority. See browser/firefox/SECURITY.md for scope.
The form probe distinguishes a full login, username, password and TOTP.
Each selection binds to the original document and controls. Only requested
values are sent after approval. Separate steps require separate clicks.
