#!/data/data/com.termux/files/usr/bin/bash
# Kash Moni AI - Termux setup (run once):  bash setup.sh
set -e
echo "== Installing Python, Node.js and Git (a few minutes) =="
pkg update -y
pkg install -y python nodejs git zip poppler
echo "== Phone features (notifications, clipboard) - needs the Termux:API app from F-Droid =="
pkg install -y termux-api || echo "  (termux-api not installed - phone features will be off)"
echo "== Installing the edge-tts voice engine (used for read-aloud) =="
pip install -q --upgrade edge-tts || echo "  (could not install edge-tts - read-aloud will use the phone's own voice)"
DIR="$HOME/kashmoni"
mkdir -p "$DIR"
SRC="$(cd "$(dirname "$0")" && pwd)/kashmoni_helper.py"
if [ -f "$SRC" ]; then cp "$SRC" "$DIR/"; fi
if [ ! -f "$DIR/kashmoni_helper.py" ]; then
  echo "Put kashmoni_helper.py next to this script and run it again."; exit 1
fi
# 'kashmoni' command starts the helper and keeps it running: if it crashes it restarts
# by itself (and tells you with a phone notification). Ctrl+C stops it for real.
cat > "$PREFIX/bin/kashmoni" <<EOS
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock 2>/dev/null || true
case "\$1" in --show-token|--new-token|-h|--help) exec python3 "$DIR/kashmoni_helper.py" "\$@";; esac
trap 'echo; echo "Kash Moni helper stopped."; termux-wake-unlock 2>/dev/null; exit 0' INT TERM
fails=0
while true; do
  started=\$(date +%s)
  python3 "$DIR/kashmoni_helper.py" "\$@"
  code=\$?
  [ \$((\$(date +%s) - started)) -gt 60 ] && fails=0 || fails=\$((fails + 1))
  if [ \$fails -ge 5 ]; then
    termux-notification --id kashmoni --title "Kash Moni helper keeps crashing" --content "Stopped retrying. Open Termux to see the error." 2>/dev/null
    echo "Helper crashed 5 times in a row - stopped. Scroll up for the error."; exit 1
  fi
  termux-notification --id kashmoni --title "Kash Moni helper restarted" --content "It stopped (code \$code) and was started again." 2>/dev/null
  echo "Helper stopped (code \$code) - restarting in 3 s..."; sleep 3
done
EOS
chmod +x "$PREFIX/bin/kashmoni"
# Secrets file: put tokens here (KEY=value) instead of ~/.bashrc. Commands get them; the AI never sees them.
mkdir -p "$HOME/.kashmoni"
[ -f "$HOME/.kashmoni/secrets.env" ] || printf '# KEY=value, one per line, e.g.\n# GITHUB_TOKEN=ghp_...\n' > "$HOME/.kashmoni/secrets.env"
chmod 600 "$HOME/.kashmoni/secrets.env"
# Start automatically when the phone boots (needs the Termux:Boot app from F-Droid, opened once)
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/start-kashmoni" <<EOS
#!/data/data/com.termux/files/usr/bin/bash
nohup kashmoni > "$HOME/.kashmoni/helper.log" 2>&1 &
EOS
chmod +x "$HOME/.termux/boot/start-kashmoni"
echo
echo "== Done =="
echo "Start the helper any time by typing:   kashmoni"
echo "Your token (paste it in the app's Settings):"
python3 "$DIR/kashmoni_helper.py" --show-token
