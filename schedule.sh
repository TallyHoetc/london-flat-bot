#!/bin/zsh
# Turn the flat bot on or off in the background (macOS launchd).
#   ./schedule.sh on     check every 30 minutes (and at login), and answer Telegram messages
#   ./schedule.sh off    stop both
#   ./schedule.sh status show whether they're loaded
set -e
DIR="${0:A:h}"
NODE="$(command -v node)"
CHECK="com.flatbot.london"   # the search, every 30 minutes
LISTEN="com.flatbot.listen"  # replies to your Telegram messages, always running
AGENTS="$HOME/Library/LaunchAgents"

# write_plist LABEL SCRIPT LOG EXTRA-KEYS
write_plist() {
  cat > "$AGENTS/$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$DIR/$2</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  $4
  <key>StandardOutPath</key><string>$DIR/$3</string>
  <key>StandardErrorPath</key><string>$DIR/$3</string>
</dict>
</plist>
EOF
}

case "$1" in
  on)
    mkdir -p "$AGENTS"
    write_plist "$CHECK" bot.mjs launchd.log '<key>StartInterval</key><integer>1800</integer>'
    write_plist "$LISTEN" listen.mjs listen-launchd.log '<key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>'
    for label in "$CHECK" "$LISTEN"; do
      launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$AGENTS/$label.plist"
    done
    echo "Flat bot on: checking every 30 minutes and answering Telegram messages (using $NODE)."
    ;;
  off)
    for label in "$CHECK" "$LISTEN"; do
      launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
      rm -f "$AGENTS/$label.plist"
    done
    echo "Flat bot off."
    ;;
  status)
    for label in "$CHECK" "$LISTEN"; do
      echo "$label:"
      launchctl print "gui/$(id -u)/$label" 2>/dev/null | grep -E "^\s+(state|last exit code|runs) =" || echo "  not running"
    done
    ;;
  *)
    echo "Usage: $0 on|off|status"; exit 1 ;;
esac
