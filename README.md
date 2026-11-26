# London flat bot

Checks **Rightmove**, **OnTheMarket** and **OpenRent** every 30 minutes for rentals that match your
areas, budget and bedrooms. When a new flat appears or a price drops, it messages you on
Telegram. It also keeps a map of every current match, which you can open on your phone.

It runs on your Mac. Out of the box it's set up for 2-bed flats up to £2,400 a month in south-west
London (Fulham, Hammersmith, West Kensington, North Battersea, Earl's Court, West Brompton,
Chelsea, Pimlico, Clapham and Notting Hill), and you can change all of that.

## What you need

- **A Mac.** The search itself runs on any computer with Node, but the background schedule and
  notifications are Mac-only.
- **Node.js 18 or newer.** Check in Terminal with `node --version`. If it says "command not
  found", install the LTS version from https://nodejs.org.
- **Telegram** on your phone, for alerts (optional, but it's the useful part).
- **A GitHub account**, only if you want the map online (optional).
- **Claude Code** if you want Claude to set it up for you: the Code tab in the Claude desktop app,
  or `claude` in Terminal. Ordinary Claude chat can't run commands on your Mac.

## Quick start with Claude (easiest)

Open Claude Code and paste this:

> Download the flat bot from https://github.com/TallyHoetc/london-flat-bot into my Documents
> folder with git clone, read its CLAUDE.md, and set it up for me. Ask me which areas I want, my
> maximum monthly rent and how many bedrooms, then walk me through Telegram alerts, the online map
> and switching it on.

Claude will ask you a few questions, set up your areas, test the search and guide you through the
rest. A few steps are yours to do in Terminal (pasting your Telegram token, signing in to GitHub,
and switching the schedule on); Claude will tell you exactly what to type.

The rest of this README is the same process done by hand.

## Setting it up by hand

### 1. Download it

```bash
cd ~/Documents
git clone https://github.com/TallyHoetc/london-flat-bot.git
cd london-flat-bot
cp config.example.json config.json
```

If `git` isn't installed, macOS offers to install the developer tools. Say yes, then run it again.

### 2. Choose your search

Open `config.json` in any text editor (TextEdit works) and change:

- `maxPricePcm`: the most you'll pay per month in total, e.g. `2400`. For a weekly budget,
  multiply by 52 and divide by 12.
- `bedrooms`: one number (`2`) or a range (`[1, 2]`). Use `0` for studios, e.g. `[0, 1]`.
- `furnished`: `"prefer"` lists furnished flats first but keeps everything. `"require"` hides
  ones that say unfurnished. `"any"` ignores furnishing.
- `notifyMac`: `true` for a Mac notification banner on new flats, `false` for Telegram only.

To change the areas, see "Adding or removing areas" below. It's the fiddliest part, so it's a good
job to give Claude.

Test it. The search takes 2 to 5 minutes and prints every match without saving anything:

```bash
node bot.mjs --dry
```

Then do the first real run. This saves what's currently listed, so you're only alerted about new
ones from now on, and builds the map:

```bash
node bot.mjs
open digest.html
```

### 3. Telegram alerts

You make your own Telegram bot, which takes about two minutes:

1. In Telegram, search for **@BotFather** (it has a blue tick) and open it.
2. Send `/newbot`.
3. It asks for a name. Type anything, e.g. `Flat Hunter`.
4. It asks for a username. This has to be unique and end in `bot`, e.g. `jamie_flat_hunter_bot`.
   If it's taken, try another.
5. BotFather replies with a token that looks like `123456789:AAH...`. Copy it. Anyone with this
   token can control your bot, so don't share it or paste it into chats.
6. In Terminal, in the bot's folder, run:

   ```bash
   node telegram-setup.mjs
   ```

   Paste the token when it asks. Then, when it tells you to, open your new bot in Telegram (search
   for its username) and press **Start**. The script picks up your chat, saves everything in
   `config.json`, and sends you a test message.

New flats then arrive as a Telegram message with a photo, the price, furnishing and a link.

### 4. The map online (optional)

The map is a file on your Mac (`digest.html`). To open it on your phone, put it online with
GitHub Pages, which is free:

1. If you don't have a GitHub account, make one at https://github.com.
2. Install GitHub's command-line tool. If you don't have Homebrew, install it first from
   https://brew.sh. Then:

   ```bash
   brew install gh
   gh auth login --web
   ```

   Choose GitHub.com and HTTPS, and say yes to authenticating Git. It shows a code; press Enter, and
   your browser opens so you can enter the code and approve.
3. In the bot's folder:

   ```bash
   ./pages-setup.sh
   ```

   This creates a public repo called `flat-map` on your account, uploads the map, switches on
   GitHub Pages and prints your link, e.g. `https://yourname.github.io/flat-map/`.

From then on, the map is re-uploaded after every check. The repo only holds the map page (listing
details from the property sites), never your token or settings. Anyone with the link could open it,
but search engines are asked not to list it. To stop uploading, delete the `"site"` section from
`config.json`.

### 5. Switch it on

```bash
./schedule.sh on
```

This starts two background jobs: the search every 30 minutes, and a listener that answers your
Telegram messages. If macOS asks whether "node" can access your Documents folder, click
**Allow**. Check them with `./schedule.sh status`.

Message your bot anything (e.g. "map") and it replies with the map link, how many flats there
are, and when it last checked.

To pause it, run `./schedule.sh off`. Turn it back on with `./schedule.sh on`.

## Using it

- **Alerts:** each new listing or price drop sends one Telegram message. When you add a new area,
  the flats already listed there are put on the map without a message each.
- **The map:** every match has a price pin. Green is furnished, blue doesn't say, grey is
  unfurnished, and an orange border means new. Click a pin to jump to its listing, or click a
  listing's title to zoom the map to it. At the top, the **Max rent** slider, the **Show** menu
  (furnished filter) and the **Areas** tick boxes filter what you see. Each phone or computer
  remembers its own settings, and none of them change the alerts.
- **The same flat on several sites** is shown once, with a link to each site.

## Does the Mac need to be on?

Yes. The Mac must be on, awake and logged in. While it sleeps, nothing is checked, you get no
alerts, and the bot doesn't answer messages. The online map still opens but shows the last check.
When the Mac wakes, it catches up with one check, so you hear about new flats late but don't miss
them.

To keep it checking while plugged in, go to **System Settings → Battery → Options** and turn on
**"Prevent automatic sleeping on power adapter when the display is off"**. Closing the lid still
puts it to sleep, unless it's connected to an external monitor.

**Only run it on one Mac.** If two Macs run it, every alert arrives twice.

## Adding or removing areas

The easiest way is to ask Claude Code, e.g. "add Islington and Highbury to my flat bot and remove
Pimlico". CLAUDE.md tells it how.

By hand, each area needs five entries in `config.json`. This command looks them up:

```bash
node find-area.mjs "Islington"
```

It prints:

- **Rightmove region ID** → add to `rightmoveRegions`, e.g. `"Islington": "87515"`. Pick the one
  in the right city.
- **OnTheMarket slug** → add to `onthemarketSlugs`, e.g. `"islington"`.
- **OpenRent search term** → add to `openrentTerms`, e.g. `"Islington, London"`.
- **An outline** → add to `areas`. This is the actual filter, because flats outside every outline
  are dropped. Often it's only a box around the centre, so adjust the corners to cover the streets
  you want. Each point is `[latitude, longitude]`; you can read them off Google Maps by
  right-clicking a spot.
- **Postcode districts** → add the right ones to `postcodeAreas`, e.g. `"N1": "Islington"`.
  Flats listing any other district are dropped, which stops neighbouring areas sneaking in.

Then run `node bot.mjs --dry` and check the results. "Dropped by postcode" at the end lists what
was filtered out. If an area you want is in there, add its district to `postcodeAreas`.

To remove an area, delete its entries from those five places.

## Commands

```bash
node bot.mjs              # search now (alerts, map, upload)
node bot.mjs --dry        # search and print matches, change nothing
node bot.mjs --test-notify
node find-area.mjs "Name" # look up a new area
node telegram-setup.mjs   # connect Telegram
./pages-setup.sh          # put the map online
./schedule.sh on          # run in the background (search every 30 min + Telegram replies)
./schedule.sh off         # stop both
./schedule.sh status
open digest.html          # the map, on this Mac
```

## Files

| File | What it is |
|---|---|
| `config.json` | Your settings and Telegram token. Private: never share it (it's git-ignored). |
| `config.example.json` | The template `config.json` is copied from. |
| `bot.mjs` | The search. |
| `listen.mjs` | Answers your Telegram messages with the map link. |
| `find-area.mjs`, `telegram-setup.mjs`, `pages-setup.sh`, `schedule.sh` | Setup helpers. |
| `seen.json` | Every listing already alerted. Delete it to start fresh. |
| `digest.html` | The map page. |
| `bot.log`, `listen.log` | What happened on each run. |

## Troubleshooting

- **No alerts for ages:** run `./schedule.sh status`, and look at the end of `bot.log`. Each check
  adds a line like "88 matches (72 furnished), 0 new or reduced". Quiet days are normal.
- **A site shows 0 listings in `bot.log`:** it has probably changed its page layout. The other
  sites keep working. Ask Claude to fix the parser for that site.
- **The bot doesn't reply on Telegram:** the Mac must be awake and `./schedule.sh status` must
  show the listener running. If you re-run `telegram-setup.mjs`, run `./schedule.sh off` first,
  then `./schedule.sh on` afterwards, because only one program can read the bot's messages.
- **"Map upload failed" in `bot.log`:** run `gh auth status`. If you're signed out, run
  `gh auth login --web`, then `gh auth setup-git`.
- **You updated Node:** run `./schedule.sh on` again, because it records where Node is installed.

## Notes

- Zoopla isn't included. It blocks automated requests, and most of its lettings are on Rightmove
  or OnTheMarket too.
- These sites' terms discourage automated access. Keep this to personal use at the current
  gentle rate (1.5 seconds between requests, every 30 minutes).
- It's built for London. Elsewhere in the UK, the searches work, but the postcode filter needs a
  small change; ask Claude.
- Getting updates: `git pull` in the folder. Your `config.json` and history are untouched.
