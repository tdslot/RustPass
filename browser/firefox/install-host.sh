#!/bin/sh
set -eu
umask 077
case "$(uname -s)" in
  Darwin) dir="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts" ;;
  Linux) dir="$HOME/.mozilla/native-messaging-hosts" ;;
  *) echo "This script supports macOS and Linux." >&2; exit 1 ;;
esac
proxy="${1:?Pass the absolute path to rustpass-proxy}"
case "$proxy" in
  /*) ;;
  *) echo "Absolute path required." >&2; exit 1 ;;
esac
test -f "$proxy" && test -x "$proxy" || { echo "Proxy is missing or not executable." >&2; exit 1; }
mkdir -p "$dir"
python3 - "$proxy" "$dir" <<'PY'
import json, pathlib, sys
name = "org.rustpass.firefox_lab"
path = pathlib.Path(sys.argv[2]) / (name + ".json")
with path.open("x") as out:
    json.dump(dict(name=name, description="RustPass Firefox lab", path=sys.argv[1],
                   type="stdio", allowed_extensions=["firefox-lab@rustpass.invalid"]), out, indent=2)
print("Created", path)
PY
