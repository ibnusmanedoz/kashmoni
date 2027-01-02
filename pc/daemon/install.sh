#!/usr/bin/env bash
# Installs / updates the Kash Moni agent daemon for the current user (no sudo):
#   ~/.kashmoni/agent/           runtime folder (config.json, token, chats, node_modules/classic-level)
#   ~/.kashmoni/agent/kashmoni-agent.mjs, km_agent_import.mjs
#   ~/.config/systemd/user/kashmoni-agent.service   (enabled, Restart=always)
# Usage: bash pc/daemon/install.sh [--no-start]
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="$HOME/.kashmoni/agent"
export PATH="$HOME/.local/node24/bin:$PATH"

[ -f "$HERE/dist/kashmoni-agent.mjs" ] || bash "$HERE/build.sh"

mkdir -p "$DIR/chats" "$HOME/.config/systemd/user"
chmod 700 "$DIR"
if [ ! -d "$DIR/node_modules/classic-level" ]; then
  echo "Installing classic-level (reads Brave's extension storage for the first import)..."
  npm install --prefix "$DIR" --no-audit --no-fund --silent classic-level >/dev/null
fi
install -m 700 "$HERE/dist/kashmoni-agent.mjs" "$DIR/kashmoni-agent.mjs"
install -m 700 "$HERE/km_agent_import.mjs" "$DIR/km_agent_import.mjs"

if [ ! -f "$DIR/config.json" ]; then
  echo "Importing settings from the Brave extension..."
  node "$DIR/km_agent_import.mjs"
fi

cat > "$HOME/.config/systemd/user/kashmoni-agent.service" <<EOF
[Unit]
Description=Kash Moni AI - local agent daemon (voice)
After=network-online.target kashmoni-helper.service

[Service]
Type=simple
ExecStart=$(command -v node || echo "$HOME/.local/node24/bin/node") $DIR/kashmoni-agent.mjs
Environment=KM_AGENT_DIR=$DIR
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable kashmoni-agent.service >/dev/null 2>&1 || true
if [ "$1" != "--no-start" ]; then
  systemctl --user restart kashmoni-agent.service
  sleep 2
  systemctl --user is-active kashmoni-agent.service
fi
echo "Installed to $DIR. Logs: journalctl --user -u kashmoni-agent -f"
