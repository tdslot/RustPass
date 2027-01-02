"""Check the lab registration and proxy handshake without opening any vault."""
import argparse
import base64
import json
import os
from pathlib import Path
import secrets
import struct
import subprocess
import sys


def check():
    root = Path(__file__).resolve().parents[2]
    mac = sys.platform == "darwin"
    folder = ("Library/Application Support/Mozilla/NativeMessagingHosts"
              if mac else ".mozilla/native-messaging-hosts")
    name = "org.rustpass.firefox_lab"
    manifest = Path.home() / folder / (name + ".json")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=root / "firefox-test.json")
    settings = parser.parse_args().config
    if settings.is_file():
        enabled = json.loads(settings.read_text()).get("browser_integration_enabled")
        print("Lab settings: integration", "enabled" if enabled else "disabled")
    else:
        print("Lab settings: not found (check running configuration)")
    if mac:
        sock = Path(os.environ.get("TMPDIR", "/tmp")) / "org.keepassxc.KeePassXC.BrowserServer"
        print("Desktop socket:", "present" if sock.is_socket() else "missing")
        listing = subprocess.run(["/usr/sbin/lsof", "-nP", "-U", "-Fpcn"],
                                 capture_output=True, timeout=8).stdout.splitlines()
        owner = b""
        for line in listing:
            if line.startswith(b"c"):
                owner = line[1:].lower()
            if line.startswith(b"n") and line.endswith(b"/org.keepassxc.KeePassXC.BrowserServer"):
                if owner.startswith(b"keepassxc"):
                    print("Socket: KeePassXC detected. Quit KeePassXC and restart RustPass.")
                    return 1
                if owner == b"rustpass":
                    print("Socket: RustPass detected")
    if not manifest.is_file():
        print("Registration: missing. Run install-host.sh from the checkout.")
        return 1
    spec = json.loads(manifest.read_text())
    if (spec.get("name") != name or spec.get("type") != "stdio"
            or spec.get("allowed_extensions") != ["firefox-lab@rustpass.invalid"]):
        print("Registration: unexpected manifest. No executable started.")
        return 1
    proxy = root / "target/debug/rustpass-proxy"
    if not proxy.is_file() or not os.access(proxy, os.X_OK):
        print("Build: missing executable. Build rustpass-proxy first.")
        return 1
    registered = Path(spec.get("path", ""))
    if not registered.is_absolute() or not registered.is_file() or not registered.samefile(proxy):
        print("Registration: path differs from this debug build. No executable started.")
        return 1
    print("Registration: OK")
    # A throwaway public value suffices for the plaintext greeting.
    # No encrypted requests, credentials, settings changes or pairing.
    request = dict(action="change-public-keys",
                   publicKey=base64.b64encode(bytes([9]) + bytes(31)).decode(),
                   nonce=base64.b64encode(secrets.token_bytes(24)).decode())
    body = json.dumps(request).encode()
    result = subprocess.run([str(proxy), str(manifest), "firefox-lab@rustpass.invalid"],
                            input=struct.pack("<I", len(body)) + body,
                            capture_output=True, timeout=8)
    raw = result.stdout
    if result.returncode or len(raw) < 4 or struct.unpack("<I", raw[:4])[0] != len(raw)-4:
        print("Proxy: startup or framing failed")
        return 1
    reply = json.loads(raw[4:])
    if reply.get("error") == "RustPass is not running or browser integration is disabled":
        print("Proxy: running, desktop unreachable. Check integration and socket owner.")
        return 1
    if (reply.get("nonce") != request["nonce"] or reply.get("success") != "true"
            or reply.get("action") != request["action"] or not reply.get("publicKey")):
        print("Proxy: unexpected greeting. Check for another desktop application.")
        return 1
    print("Proxy: RustPass-compatible greeting OK. Firefox and encrypted status still need testing.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(check())
    except subprocess.TimeoutExpired:
        sys.exit("Diagnostic timed out")
    except (OSError, ValueError, TypeError, AttributeError) as error:
        sys.exit("Diagnostic stopped: " + type(error).__name__)
