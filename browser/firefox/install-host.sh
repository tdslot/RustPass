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
python3 - "$proxy" "$dir" "${2:-}" <<'PY'
import json
import os
import pathlib
import sys
import tempfile

proxy, directory, mode = sys.argv[1:]
if mode not in ("", "--repair-missing"):
    sys.exit("Expected --repair-missing or no option.")
name = "org.rustpass.firefox_lab"
path = pathlib.Path(directory) / (name + ".json")
spec = dict(name=name, description="RustPass Firefox lab", path=proxy,
            type="stdio", allowed_extensions=["firefox-lab@rustpass.invalid"])
if path.is_symlink():
    sys.exit("Refusing to change a symlink.")
if not path.exists():
    with path.open("x") as out:
        json.dump(spec, out, indent=2)
    print("Created", path)
elif not mode:
    sys.exit("Registration already exists. No changes made.")
else:
    existing = json.loads(path.read_text())
    if not isinstance(existing, dict) or not isinstance(existing.get("path"), str):
        sys.exit("Invalid manifest. No changes made.")
    old = pathlib.Path(existing["path"])
    if not old.is_absolute() or existing != dict(spec, path=str(old)):
        sys.exit("Unexpected lab registration. No changes made.")
    if old.exists():
        if old.samefile(proxy):
            print("Registration already points to this build.")
            sys.exit(0)
        sys.exit("Another proxy is installed. No changes made.")
    if old.name != "rustpass-proxy" or old.is_symlink():
        sys.exit("Unexpected proxy path. No changes made.")
    backup = path.with_suffix(".json.bak")
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as out:
        temporary = pathlib.Path(out.name)
        json.dump(spec, out, indent=2)
    try:
        os.link(path, backup)
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()
    print("Repaired lab registration. Previous manifest:", backup)
PY
