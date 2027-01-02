#!/usr/bin/env bash
# Kash Moni push-to-talk hotkey: install / check / remove a GNOME keyboard shortcut
# that runs km-talk (POST /wake on the voice service), so you can talk to Kash
# without saying "hey jarvis" out loud.
#
#   km-hotkey.sh install [binding]   add the shortcut (default '<Super>k' = Super+K)
#   km-hotkey.sh status              show the current shortcut and its keys
#   km-hotkey.sh test                press it from the shell (runs km-talk once)
#   km-hotkey.sh remove              remove the shortcut
#
# Works on Zorin / Ubuntu GNOME on X11 and Wayland (gsettings custom keybindings).
set -uo pipefail

SCHEMA="org.gnome.settings-daemon.plugins.media-keys"
BASE="/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/"
ID="km-talk"
PATH_KEY="$BASE$ID/"
KB="$SCHEMA.custom-keybinding:$PATH_KEY"   # relocatable child schema: SCHEMA:PATH KEY VALUE
NAME="Kash Moni: talk"
CMD="$HOME/.local/bin/km-talk"
DEFAULT_BINDING="<Super>k"

die() { echo "km-hotkey: $*" >&2; exit 1; }
command -v gsettings >/dev/null || die "gsettings not found (is this a GNOME / Zorin desktop session?)"
command -v gsettings >/dev/null && [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -S "/run/user/$(id -u)/bus" ] \
  && export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"

list_current() { gsettings get "$SCHEMA" custom-keybindings; }

in_list() { case "$(list_current)" in *"'$PATH_KEY'"*) return 0 ;; *) return 1 ;; esac; }

add_to_list() {
  in_list && return 0
  local cur new
  cur=$(list_current)
  case "$cur" in
    "[]"|"@as []") new="['$PATH_KEY']" ;;
    *)             new="${cur%]}"; new="$new, '$PATH_KEY']" ;;
  esac
  gsettings set "$SCHEMA" custom-keybindings "$new"
}

drop_from_list() {
  in_list || return 0
  local cur new
  cur=$(list_current)
  cur="${cur//\'$PATH_KEY\', /}"
  new="${cur//\'$PATH_KEY\'/}"
  # tidy leftover comma / empty list
  new=$(printf '%s' "$new" | sed -e 's/\[, /[/' -e 's/, \]/]/' -e 's/\[ *, *\]/[]/')
  gsettings set "$SCHEMA" custom-keybindings "$new"
}

others_use() {  # others_use "<Super>k" -> prints the settings that already hold this key
  gsettings list-recursively 2>/dev/null | grep -F "'$1'" | grep -v "$PATH_KEY" | head -5
}

cmd_status() {
  if in_list; then
    printf 'shortcut : %s\ncommand  : %s\nbinding  : %s\n' \
      "$(gsettings get "$KB" name)" \
      "$(gsettings get "$KB" command)" \
      "$(gsettings get "$KB" binding)"
  else
    echo "shortcut : not installed"
  fi
  printf 'km-talk  : %s\n' "$([ -x "$CMD" ] && echo "installed ($CMD)" || echo "MISSING ($CMD)")"
}

cmd_install() {
  local binding="${1:-$DEFAULT_BINDING}"
  [ -x "$CMD" ] || die "missing $CMD - run pc/voice/install.sh first"
  local clash; clash=$(others_use "$binding")
  if [ -n "$clash" ]; then
    echo "km-hotkey: note, this key is also used by:" >&2
    echo "$clash" | sed 's/^/  /' >&2
    [ "${2:-}" = "--force" ] || die "$binding is taken; pick another, e.g. km-hotkey.sh install '<Control><Alt>k'"
  fi
  gsettings set "$KB" name "$NAME" || die "could not set the shortcut name"
  gsettings set "$KB" command "$CMD" || die "could not set the shortcut command"
  gsettings set "$KB" binding "$binding" || die "could not set the shortcut key"
  add_to_list
  cmd_status
  echo "Press $binding to talk to Kash (again while it speaks = shut up and listen)."
}

cmd_remove() {
  drop_from_list
  gsettings reset "$KB" name 2>/dev/null || true
  gsettings reset "$KB" command 2>/dev/null || true
  gsettings reset "$KB" binding 2>/dev/null || true
  echo "shortcut removed (the key is free again)"
}

case "${1:-status}" in
  install) shift; cmd_install "$@" ;;
  status)  cmd_status ;;
  remove)  cmd_remove ;;
  test)    "$CMD" && echo "km-talk ran (check the mic: you should hear the ding)" ;;
  -h|--help|help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown command '${1}'. Try: install | status | test | remove" ;;
esac
