#!/usr/bin/env bash
# Run inside a fresh Xvfb display with only the bundled demo database.
set -euo pipefail
export LIBGL_ALWAYS_SOFTWARE=1 OMP_THREAD_LIMIT=1
openbox >/dev/null 2>&1 &
sleep 1
ulimit -s 32768
target/debug/rustpass --showcase &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
sleep 4
xwininfo -root -tree | grep -i 'rustpass' || true
kill -0 "$pid"
win=$(xdotool search --onlyvisible --name '[Rr]ust[Pp]ass' | tail -1)
echo "Found $win"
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
if [ -z "$pos" ]; then
  echo "No GitHub row in OCR, searching from startup state"
  search github
  snap github
  pos=$(awk '$7>390 && $7<1150 && $8>132 && tolower($12) ~ /github/ {print int(($7+$9/2)/2),int(($8+$10/2)/2); exit}' "$RUNNER_TEMP/view.tsv")
fi
test -n "$pos"
xdotool mousemove --window "$win" $pos click 1
snap selected
search postgres
snap filtered
search zzznomatchxyz
snap empty
xdotool key Escape
snap restored

xdotool mousemove --window "$win" 1100 28 click 1
snap templates
xdotool mousemove --window "$win" 408 256 click 1
snap physical
kill "$pid"
wait "$pid" || true
printf '%s\n' disposable-lab-only | target/debug/rustpass --pw-stdin relay-lab.kdbx &
pid=$!
sleep 6
win=$(xdotool search --onlyvisible --name '[Rr]ust[Pp]ass' | tail -1)
xdotool windowfocus "$win"
search node
snap server
xdotool mousemove --window "$win" 930 610 click --repeat 9 5
snap sections
xdotool mousemove --window "$win" 1161 585 click 1
snap editor
xdotool mousemove --window "$win" 749 562 click --repeat 12 5
snap editbottom
pos=$(awk 'tolower($12)=="split" {print int(($7+$9/2)/2),int(($8+$10/2)/2); exit}' "$RUNNER_TEMP/view.tsv")
if [ -n "$pos" ]; then
  xdotool mousemove --window "$win" $pos click 1
  snap split
  xdotool mousemove --window "$win" 944 ${pos#* } click 1
  snap expanded
fi
