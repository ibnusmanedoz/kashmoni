#!/usr/bin/env bash
# Builds the Android app UI from the shared PC extension code.
#   pc/extension/js/*   -> web/shared/   (the brain + tools, shared by both)
#   pc/extension/sidepanel.js -> web/app.js (Android UI, via tools/make_app_js.py)
#   then bundles everything into app/src/main/assets/app/
# Needs: python3 and Node.js (npx downloads esbuild the first time).
set -e
cd "$(dirname "$0")"
mkdir -p web/shared app/src/main/assets/app
cp pc/extension/js/agent.js pc/extension/js/tools.js pc/extension/js/markdown.js web/shared/
cp pc/extension/viewer.html pc/extension/viewer.bundle.js web/
cp pc/helper/kashmoni_helper.py termux/kashmoni_helper.py
python3 tools/make_app_js.py pc/extension/sidepanel.js
# netFetch (one HTTP helper, used for the helper, OpenRouter and updates) sits inside the
# part of sidepanel.js that make_app_js.py replaces, so the Android header must define it.
# Without it every request failed with "netFetch is not defined", which the UI showed as
# the misleading "Can't reach the helper".
python3 - <<'PY'
p = "web/app.js"
s = open(p).read()
if "const netFetch" not in s:
    a = "// Called from Java when the app goes to the background"
    assert s.count(a) == 1, "netFetch insert point not found in web/app.js"
    s = s.replace(a, "// One HTTP helper for both apps: on the phone it goes through the native bridge (no CORS).\n"
                     "const netFetch = (url, opts) => (PLATFORM.http || fetch)(url, opts);\n" + a, 1)
    open(p, "w").write(s)
    print("web/app.js: added netFetch")
PY
# phone styles = shared styles + phone-only tweaks
cat pc/extension/sidepanel.css web/app-phone.css > web/app.css
OUT=app/src/main/assets/app
npx --yes esbuild@0.24 web/app.js --bundle --format=iife --target=chrome80 --charset=utf8 --outfile="$OUT/app.bundle.js" --log-level=warning
cp web/index.html web/app.css web/icon.png web/viewer.html web/viewer.bundle.js "$OUT/"
echo "Android UI built into $OUT"
