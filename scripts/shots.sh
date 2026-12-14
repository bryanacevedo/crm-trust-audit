#!/bin/sh
# Screenshots of the page for docs/. Needs Google Chrome. Usage: sh scripts/shots.sh
cd "$(dirname "$0")/.." || exit 1
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
shot() { # name width height hash
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --user-data-dir="${TMPDIR:-/tmp}/crm-trust-audit-shots" \
    --window-size="$2,$3" --virtual-time-budget=3000 --force-prefers-reduced-motion --screenshot="$PWD/docs/$1.png" "file://$PWD/index.html$4" >/dev/null 2>&1
}
shot desktop 1280 1290 ""
shot desktop-full 1280 2150 ""
shot desktop-aged 1280 1500 "#aged"
shot desktop-moved 1280 1500 "#pushed"
shot desktop-owner 1280 1500 "#noOwner"
# Chrome will not open a window as narrow as a phone, so the phone shot frames the page at 390px.
FRAME="${TMPDIR:-/tmp}/crm-trust-audit-phone.html"
printf '<!doctype html><style>html,body{margin:0}iframe{border:0;width:390px;height:3400px;display:block}</style><iframe src="file://%s/index.html#aged"></iframe>' "$PWD" > "$FRAME"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir="${TMPDIR:-/tmp}/crm-trust-audit-shots" \
  --window-size=390,3400 --virtual-time-budget=3000 --force-prefers-reduced-motion --screenshot="$PWD/docs/phone.png" "file://$FRAME" >/dev/null 2>&1
