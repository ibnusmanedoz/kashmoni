#!/usr/bin/env bash
# Install / update the Kash Moni voice service as a user systemd unit (no sudo).
# Needs ~/.local/share/kashmoni-voice/venv (faster-whisper, piper-tts, openwakeword)
# and the helper's pulseaudio tools (parec, paplay) from pulseaudio-utils.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.kashmoni/voice"
VENV="$HOME/.local/share/kashmoni-voice/venv/bin/python"
UNIT_DIR="$HOME/.config/systemd/user"

if [ ! -x "$VENV" ]; then
  echo "missing venv python: $VENV" >&2
  exit 1
fi
for b in parec paplay; do
  command -v "$b" >/dev/null || { echo "missing $b (install pulseaudio-utils)" >&2; exit 1; }
done

# The free Edge neural voice (edge-tts + ffmpeg). Without it the service falls back to the
# local Piper voice, so this is a soft requirement.
if ! "$VENV" -c "import edge_tts" >/dev/null 2>&1; then
  echo "Installing edge-tts into the voice venv..."
  "$VENV" -m pip install --quiet --upgrade edge-tts >/dev/null 2>&1 || echo "warning: pip install edge-tts failed - will use Piper"
fi
command -v ffmpeg >/dev/null || echo "warning: ffmpeg not found - the Edge voice needs it, will use Piper"

mkdir -p "$DEST" "$UNIT_DIR" "$HOME/.config/autostart"
install -m 0755 "$HERE/km_voice.py" "$DEST/km_voice.py"
# The always-on-top waveform pill (stdlib tkinter, runs with the *system* python3).
install -m 0755 "$HERE/km_wave.py" "$DEST/km_wave.py"
# Voice print window (vi ses: START READING / NEXT BLOCK / FINISH & SAVE) + its launcher.
install -m 0755 "$HERE/km_voiceprint.py" "$DEST/km_voiceprint.py"
install -m 0755 "$HERE/enroll_passage.txt" "$DEST/enroll_passage.txt"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
cat > "$HOME/.local/bin/km-voiceprint" <<EOF
#!/usr/bin/env bash
# Kash Moni voice print window. Pauses the voice service so the mic is free, and always
# starts it again on exit (trap), even if the window crashes. Log: ~/.kashmoni/voice/voiceprint.log
set -u
VOICE="\$HOME/.kashmoni/voice"
PY="$VENV"
LOG="\$VOICE/voiceprint.log"
LOCK="/tmp/km-voiceprint.lock"

exec 9>"\$LOCK"
if ! flock -n 9; then
  notify-send "Kash Moni voice print" "The window is already open." 2>/dev/null
  exit 0
fi

echo "=== \$(date '+%F %T') launcher start" >>"\$LOG"
systemctl --user stop kashmoni-voice >>"\$LOG" 2>&1
finish() {
  systemctl --user start kashmoni-voice >>"\$LOG" 2>&1
  echo "=== \$(date '+%F %T') launcher done (exit \$1)" >>"\$LOG"
}
trap 'finish \$?' EXIT

"\$PY" "\$VOICE/km_voiceprint.py" >>"\$LOG" 2>&1
rc=\$?
if [ \$rc -ne 0 ]; then
  notify-send "Kash Moni voice print stopped" \
    "It closed with an error (code \$rc). Details: ~/.kashmoni/voice/voiceprint.log" 2>/dev/null
fi
exit \$rc
EOF
chmod +x "$HOME/.local/bin/km-voiceprint"
cat > "$HOME/.local/share/applications/kashmoni-voiceprint.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Kash Moni Voice Print
Comment=Record your voice print for Kash Moni (button driven)
Exec=$HOME/.local/bin/km-voiceprint
Icon=audio-input-microphone
Terminal=false
Categories=Utility;AudioVideo;
StartupNotify=true
EOF
# The waveform overlay runs as its own user service so it survives crashes and is
# started at boot (an XDG autostart entry only ran once per desktop login).
rm -f "$HOME/.config/autostart/kashmoni-wave.desktop"
cat > "$UNIT_DIR/kashmoni-wave.service" <<EOF
[Unit]
Description=Kash Moni voice waveform overlay (full-screen, click-through, only visible while the voice service is busy)
After=graphical-session.target

[Service]
Type=simple
WorkingDirectory=$DEST
ExecStart=/usr/bin/python3 $DEST/km_wave.py
Environment=DISPLAY=:0
Environment=XAUTHORITY=%t/gdm/Xauthority
Environment=PYTHONUNBUFFERED=1
Restart=always
RestartSec=5
Nice=10

[Install]
WantedBy=default.target
EOF

# First run writes the default config + token; keep an existing config.
if [ ! -f "$DEST/config.json" ]; then
  "$VENV" - <<'PY'
import importlib.util, json, os, secrets
from pathlib import Path
spec = importlib.util.spec_from_file_location("km_voice", str(Path.home() / ".kashmoni/voice/km_voice.py"))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
cfg = dict(m.DEFAULTS)
Path(m.CONFIG_PATH).write_text(json.dumps(cfg, indent=2) + "\n")
Path(m.TOKEN_PATH).write_text(secrets.token_urlsafe(24))
print("wrote", m.CONFIG_PATH)
PY
  chmod 0644 "$DEST/config.json"; chmod 0600 "$DEST/token"
fi

cat > "$UNIT_DIR/kashmoni-voice.service" <<EOF
[Unit]
Description=Kash Moni voice service (wake word, Whisper ears, Edge/Piper mouth, barge-in, voiceprint)
After=graphical-session.target sound.target kashmoni-agent.service
Wants=kashmoni-agent.service

[Service]
Type=simple
WorkingDirectory=$DEST
ExecStart=$VENV $DEST/km_voice.py
Environment=PYTHONUNBUFFERED=1
Restart=on-failure
RestartSec=3
# Mic + whisper + piper are CPU heavy on an 8 GB box
Nice=5
MemoryMax=1800M

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable kashmoni-voice.service >/dev/null
systemctl --user restart kashmoni-voice.service
# Voice waveform overlay: stopped first so the new unit file always takes effect.
pkill -f "[k]m_wave.py" 2>/dev/null || true
systemctl --user enable kashmoni-wave.service >/dev/null
systemctl --user restart kashmoni-wave.service || echo "warning: kashmoni-wave.service did not start (no display session?)"
sleep 4
systemctl --user --no-pager --lines=8 status kashmoni-voice.service || true
echo "logs: journalctl --user -u kashmoni-voice -f"
