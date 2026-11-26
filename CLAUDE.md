# CLAUDE.md: London flat bot

Instructions for Claude when someone asks you to set up, customise or fix this bot. The person you
are helping is probably not a developer, so explain each step in plain English, run the commands
yourself where you can, and tell them exactly what to click or type when only they can do it.

## What it is

A Node script (no dependencies, Node 18+) that searches Rightmove, OnTheMarket and OpenRent for
rentals matching `config.json`. It filters by area, rent and bedrooms, sends alerts for new listings
and price drops (macOS notifications and Telegram), and builds a map page (`digest.html`). That page
can optionally be published to GitHub Pages. It runs on a Mac every 30 minutes via launchd.

| File | Role |
|---|---|
| `bot.mjs` | The search. `--dry` prints matches and changes nothing; `--test-notify`; `--publish` re-uploads the map. |
| `config.example.json` | Template. Copy to `config.json` (git-ignored) and edit that. |
| `find-area.mjs` | `node find-area.mjs "Area"`: Rightmove IDs, OnTheMarket slug, OpenRent term, rough outline, postcodes. |
| `telegram-setup.mjs` | Interactive: asks for the BotFather token, finds the chat id, saves both, sends a test. |
| `listen.mjs` | Long-running: replies to Telegram messages with the map link. |
| `pages-setup.sh` | Creates a public `<github user>/flat-map` repo, saves `site` in config, publishes, enables Pages. |
| `schedule.sh` | `on` / `off` / `status`. Installs two LaunchAgents: the 30-minute search and the listener. |

Generated and git-ignored: `config.json`, `seen.json` (what has been alerted), `status.json`,
`digest.html`, `site/` (scratch git folder for uploads), `*.log`.

## Rules

- **Never print, echo or commit the Telegram bot token** (`config.json` → `telegram.botToken`).
  Don't `cat config.json`; read or edit specific keys with a small `node -e` script instead.
  `config.json` must stay git-ignored.
- **Don't ask the person to paste their token into the chat.** Have them run
  `node telegram-setup.mjs` in their own Terminal, which asks for it there.
- **Let the person run `./schedule.sh on` themselves** in Terminal. It installs background jobs
  (LaunchAgents) on their Mac, so they should be the one to switch it on. You can run
  `./schedule.sh off` and `status`.
- GitHub sign-in is theirs too: they run `gh auth login --web`. Never handle their passwords.
- Keep the request rate as it is (1.5 s between requests, every 30 minutes). These sites
  discourage scraping; this is for personal use only.
- After changing `config.json`, always run `node bot.mjs --dry` and check the output before
  telling them it works.

## Setting it up for someone new

1. Check `node --version` (need 18+; if missing, they install the LTS from nodejs.org) and
   `git --version`.
2. `cp config.example.json config.json`. The example is a working search for south-west London
   (2 beds, up to £2,400, ten areas), so it's a fine starting point.
3. Ask them:
   - which areas they want,
   - the maximum monthly rent,
   - how many bedrooms (one number, or a range like `[1, 2]`),
   - whether furnished matters (`"prefer"`, `"require"` or `"any"`),
   - whether they want Mac notifications (`notifyMac`).
   If they give a weekly rent or a per-person split, convert it to the monthly total and confirm.
4. Build the area settings (next section), replacing the example areas they don't want.
5. `node bot.mjs --dry` (takes 2 to 5 minutes). Show them how many matches each area got.
6. Telegram (optional but recommended): walk them through the steps in the README's Telegram
   section, then have them run `node telegram-setup.mjs`. Afterwards check
   `node bot.mjs --test-notify`.
7. First real run: `node bot.mjs`. This saves a baseline without sending alerts. Then
   `open digest.html` so they can see the map and area outlines.
8. Online map (optional): needs `gh` (`brew install gh`; Homebrew from brew.sh if missing) and
   their `gh auth login --web`. Then run `./pages-setup.sh`. Tell them the repo is public but only
   holds the map page.
9. They run `./schedule.sh on`. If macOS asks whether "node" may access the folder, they click
   Allow. Check with `./schedule.sh status`, then have them message their Telegram bot to see the
   reply.

## Adding or changing an area

Each area needs entries in five places in `config.json`. Run `node find-area.mjs "Area name"` to get
them (set `CITY=Manchester` etc. for outside London):

- `rightmoveRegions`: `"Label": "<id>"`. Pick the REGION in the right city. Neighbouring regions
  (e.g. Clapham Junction for Clapham) can be added too; overlapping searches are de-duplicated.
- `onthemarketSlugs`: the slug, if find-area says it works. Otherwise use a nearby area's slug.
- `openrentTerms`: `"Name, London"`. If find-area says OpenRent doesn't know the name, use a
  nearby one.
- `areas`: `"Name": { "polygon": [[lat, lng], ...] }`. These are the real filter: listings outside
  every outline are dropped, and the name is the label shown everywhere. find-area gives an
  OpenStreetMap boundary or just a box around the centre. Reshape a box to follow the
  neighbourhood's real edges (main roads, railways, the river), using what you know of the
  geography. Make neighbouring outlines share edges so there are no gaps. Coordinates are
  `[latitude, longitude]`, with west of Greenwich as negative longitude.
- `postcodeAreas`: `"SW4": "Clapham"`. Listings that state a postcode district not in this list
  are dropped, which keeps out spill-over from neighbouring districts. A district split between
  two areas takes a list, `"SW11": ["North Battersea", "Clapham"]`; the outline decides which
  label, and the first is the fallback. The postcode parser expects London-style districts (SW, W,
  N, E, NW, SE, EC, WC). Outside London, extend the regex in `postcodeDistrict()` in `bot.mjs`.

Then `node bot.mjs --dry` and check:

- the per-area matches look right (addresses really are in that area),
- "Dropped by postcode" only lists places they don't want (e.g. Brixton SW2 when adding
  Clapham). If wanted districts appear there, add them to `postcodeAreas`,
- listings with no postcode that are clearly outside the area mean the outline is too big, so pull
  that edge in.

On the next real run, listings already in a newly added area are saved quietly (no flood of
Telegram messages); only later ones alert. Removing an area just stops its listings appearing.

## Other settings

- `maxPricePcm`: monthly total. Weekly prices are converted (×52/12).
- `bedrooms`: `2` or `[1, 2]`. Studios count as 0 bedrooms and are only included if the range
  starts at 0.
- `furnished`: `"prefer"` sorts furnished first and keeps everything; `"require"` drops listings
  that say unfurnished (unstated ones stay); `"any"` ignores it.
- `notifyMac`: macOS notification banners on new listings.
- `telegram`: set by `telegram-setup.mjs`. `site`: set by `pages-setup.sh`. Delete `site` to stop
  uploading.
- The map page itself has a price slider, a furnished filter and area tick boxes. Those only
  change what the page shows, not the alerts.

## Troubleshooting

- `bot.log` has every run. "Rightmove: 0 raw listings" or "no data" for one site usually means that
  site changed its page layout; the others keep working. The parsers are `rightmove()`,
  `onthemarket()` and `openrent()` in `bot.mjs`, which read each site's embedded JSON
  (`__NEXT_DATA__`) or JS arrays.
- "Map upload failed" in `bot.log`: `gh auth status` and `gh auth setup-git`.
- No Telegram replies: `./schedule.sh status` (the listener should be running) and `listen.log`.
  Only one process can read the bot's messages, so stop the listener (`./schedule.sh off`)
  before re-running `telegram-setup.mjs`.
- The Mac has to be awake: nothing runs while it sleeps, and it catches up on wake.
- Start completely fresh: delete `seen.json`.
- Zoopla is not supported. It blocks automated requests.
