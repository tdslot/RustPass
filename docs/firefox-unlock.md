# Firefox unlock request — design for review (#94)

## Available in the lab

A trusted click on **Unlock in RustPass** requests attention once using the
existing encrypted get-databasehash request with triggerUnlock enabled.
The desktop may only highlight its icon. A locked vault and no open vault
currently produce the same response. Firefox cannot infer which authentication
methods are available. Normal checks and retries never request attention.
The desktop remains responsible for authentication. Only a fresh successful
association check restores Connected. No fill is queued.

## Proposed biometric flow (requires review before desktop changes)

A webpage, an unpaired local client or a replayed request must not be able to
start repeated system prompts, switch the target vault or release credentials.
The existing attention flag alone must never authorize biometric prompts.

Require explicit desktop opt-in per vault, a previously validated pairing,
and authenticated, short-lived session continuity across locking. If that
continuity cannot be verified while locked, fall back to the desktop flow.
Require a fresh user action in the toolbar and bind one request to one vault,
session and expiry. Limit concurrent prompts to one, rate-limit attempts,
and discard requests on cancel, sleep, disconnect, lock or vault switch.
Do not retry authentication automatically. Review how both endpoints prove
identity before enabling this path, especially after a desktop restart.

RustPass checks its live quick-unlock policy and available hardware. Only
RustPass invokes the OS prompt. Mac login password fallback requires the
existing explicit desktop setting. Never accept passwords, biometrics or
tokens from page content. Return only status to the popup. Revalidate the
pairing after unlock. Require a separate user action to request any fill.
