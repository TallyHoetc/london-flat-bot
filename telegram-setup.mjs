#!/usr/bin/env node
// One-off helper: connects the flat bot to your Telegram.
//   node telegram-setup.mjs
// Asks for the token BotFather gave you, waits for you to press Start on your bot,
// saves the token and chat id into config.json, and sends a test message.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_FILE = join(dirname(fileURLToPath(import.meta.url)), 'config.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return res.json();
}

if (!existsSync(CONFIG_FILE)) {
  console.error('No config.json yet. Copy the example first:  cp config.example.json config.json');
  process.exit(1);
}
const saved = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')).telegram?.botToken || '';
const rl = createInterface({ input: process.stdin, output: process.stdout });
const typed = (
  await rl.question(
    saved
      ? 'A bot token is already saved in config.json. Press Enter to use it, or paste a different one: '
      : 'Paste the token from BotFather (looks like 123456789:AA...): ',
  )
).trim();
rl.close();
const token = typed || saved;
if (!token) {
  console.error('\nNo token given. Get one from @BotFather in Telegram (send /newbot) and run this again.');
  process.exit(1);
}

const me = await api(token, 'getMe');
if (!me.ok) {
  console.error(`\nTelegram didn't accept that token (${me.description || 'unknown error'}). Copy it again from BotFather and retry.`);
  process.exit(1);
}
const name = me.result.username;
console.log(`\nToken works: your bot is @${name}.`);
console.log(`Now, in Telegram, open https://t.me/${name} and press Start (or send it any message).`);
console.log('Waiting for your message (up to 3 minutes)...');

// Ignore anything sent before now, so an old chat isn't picked up by mistake.
await api(token, 'deleteWebhook');
const startedAt = Math.floor(Date.now() / 1000) - 5;
let chat = null;
for (let i = 0; i < 60 && !chat; i++) {
  const updates = await api(token, 'getUpdates', { timeout: 0 });
  for (const u of updates.result || []) {
    const msg = u.message || u.edited_message;
    if (msg?.chat?.type === 'private' && msg.date >= startedAt) chat = msg.chat;
  }
  if (!chat) await sleep(3000);
}
if (!chat) {
  console.error('\nNo message arrived. Make sure you pressed Start on the right bot, then run this again.');
  process.exit(1);
}

const config = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
config.telegram = { botToken: token, chatId: String(chat.id) };
writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + '\n');

const sent = await api(token, 'sendMessage', {
  chat_id: chat.id,
  text: `All set, ${chat.first_name || 'there'}. I'll message you here when a new flat matching your search appears.`,
});
console.log(sent.ok
  ? `\nDone. Saved to config.json and sent you a test message, ${chat.first_name || ''}.`
  : `\nSaved to config.json, but the test message failed: ${sent.description}`);
