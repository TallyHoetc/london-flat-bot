#!/bin/zsh
# Puts the map page online with GitHub Pages, so you can open it on your phone.
#   ./pages-setup.sh            uses a repo called "flat-map" on your GitHub account
#   ./pages-setup.sh my-map     uses a different repo name
# Needs the GitHub command-line tool, signed in:  brew install gh && gh auth login --web && gh auth setup-git
# The repo is public and holds only the map page (listing details, no token or settings).
set -e
DIR="${0:A:h}"
NAME="${1:-flat-map}"
cd "$DIR"

command -v gh >/dev/null || { echo "Install the GitHub tool first: brew install gh"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Sign in to GitHub first: gh auth login --web"; exit 1; }
gh auth setup-git
[ -f config.json ] || { echo "No config.json yet: cp config.example.json config.json"; exit 1; }
[ -f digest.html ] || { echo "No map yet: run 'node bot.mjs' once first (takes a few minutes)."; exit 1; }

OWNER="$(gh api user --jq .login)"
REPO="$OWNER/$NAME"
OWNER_LC="${OWNER:l}"
URL="https://$OWNER_LC.github.io/$NAME/"

if gh repo view "$REPO" >/dev/null 2>&1; then
  echo "Using your existing repo $REPO."
else
  gh repo create "$REPO" --public --description "Flat hunt map (updated automatically)" >/dev/null
  echo "Created public repo $REPO."
fi

node -e '
const fs = require("fs");
const c = JSON.parse(fs.readFileSync("config.json", "utf8"));
c.site = { repo: process.argv[1], url: process.argv[2] };
fs.writeFileSync("config.json", JSON.stringify(c, null, 2) + "\n");
' "$REPO" "$URL"

node bot.mjs --publish
gh api -X POST "repos/$REPO/pages" -f "source[branch]=main" -f "source[path]=/" >/dev/null 2>&1 || true

echo "Waiting for GitHub to build the page (usually under 2 minutes)..."
for i in {1..40}; do
  [ "$(gh api "repos/$REPO/pages" --jq .status 2>/dev/null)" = "built" ] && break
  sleep 6
done
echo "Your map: $URL"
echo "It is re-uploaded after every check. Bookmark it, or message your Telegram bot to get the link."
