#!/usr/bin/env node
// Answers your messages to the Telegram bot with the link to the online map.
//   node listen.mjs     runs until stopped (schedule.sh keeps it running in the background)
// Only replies in the chat saved by telegram-setup.mjs, so strangers who find the bot get nothing.

import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const LOG_FILE = join(DIR, 'listen.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (name) => {
  try {
    return JSON.parse(readFileSync(join(DIR, name), 'utf8'));
  } catch {
    return null;
  }
};

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  appendFileSync(LOG_FILE, line + '\n');
}

async function api(token, method, body, timeoutMs = 15000) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res.json();
}

// Config and status are re-read for every reply, so changes to config.json and each
// run's new counts are picked up without restarting.
function replyText() {
  const config = readJson('config.json') || {};
  const status = readJson('status.json');
  const url = config.site?.url;
  if (!url) return 'The map is not online yet: no "site" is set in config.json.';
  const lines = [`Map of current flats: ${url}`];
  if (status) {
    const when = new Date(status.ranAt).toLocaleString('en-GB', {
      timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit',
    });
    lines.push(`${status.matches} flats (${status.furnished} furnished) up to £${config.maxPricePcm.toLocaleString('en-GB')} pcm, last checked ${when}.`);
  }
  return lines.join('\n');
}

async function main() {
  log('listening for Telegram messages');
  let offset = 0;
  for (;;) {
    const { botToken, chatId } = readJson('config.json')?.telegram || {};
    if (!botToken || !chatId) {
      await sleep(60000);
      continue;
    }
    try {
      // Long poll: Telegram holds the request open for up to 50 s until a message arrives.
      const r = await api(botToken, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, 70000);
      if (!r.ok) throw new Error(r.description);
      for (const u of r.result) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (!msg || String(msg.chat.id) !== String(chatId)) continue;
        // Skip messages that waited while the Mac was asleep for more than 10 minutes.
        if (Date.now() / 1000 - msg.date > 600) continue;
        const sent = await api(botToken, 'sendMessage', { chat_id: chatId, text: replyText() });
        log(sent.ok ? 'replied with map link' : `reply failed: ${sent.description}`);
      }
    } catch (e) {
      log(`error: ${e.message}`);
      await sleep(30000);
    }
  }
}

main();
