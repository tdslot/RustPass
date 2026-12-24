#!/usr/bin/env bash
# Run inside a fresh Xvfb display with only the bundled demo database.
set -euo pipefail
export LIBGL_ALWAYS_SOFTWARE=1 OMP_THREAD_LIMIT=1
target/debug/rustpass --showcase >"$RUNNER_TEMP/showcase.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
win=$(timeout 40 xdotool search --sync --onlyvisible --pid "$pid" --name RustPass | head -1)
xdotool windowfocus "$win"
sleep 3
mkdir -p captures
snap() {
  sleep 1
  import -window "$win" "captures/$1.png"
  convert "captures/$1.png" -resize 200% -colorspace Gray -negate -contrast-stretch 1%x1% "$RUNNER_TEMP/view.png"
  tesseract "$RUNNER_TEMP/view.png" stdout --psm 11 tsv 2>/dev/null > "$RUNNER_TEMP/view.tsv"
  echo "$1"
  awk '$12 ~ /[Gg]it[Hh]ub|[Pp]ostgre|[Cc]loudflare|[Pp]roduction|octo|superadmin|matching|entries|results/ {print int($7/2), int($8/2), $12}' "$RUNNER_TEMP/view.tsv"
}
search() {
  xdotool key ctrl+f
  sleep .5
  xdotool key ctrl+a
  xdotool type --delay 90 "$1"
}
snap initial
pos=$(awk '$7>400 && $7<1150 && tolower($12) ~ /github/ {print int(($7+$9/2)/2),int(($8+$10/2)/2); exit}' "$RUNNER_TEMP/view.tsv")
test -n "$pos"
xdotool mousemove --window "$win" $pos click 1
snap selected
search postgres
snap filtered
search zzznomatchxyz
snap empty
xdotool key Escape
snap restored
