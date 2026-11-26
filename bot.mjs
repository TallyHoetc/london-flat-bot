#!/usr/bin/env node
// London flat bot: searches Rightmove, OnTheMarket and OpenRent for rentals in the
// areas in config.json, keeps the ones under budget, tells you about new listings and price
// drops, and uploads the map page to GitHub Pages. No dependencies (Node 18+).
//
//   node bot.mjs            normal run: alert on new listings / price drops
//   node bot.mjs --dry      search and print, but don't save state or notify
//   node bot.mjs --test-notify   send a test notification and exit
//   node bot.mjs --publish  upload the current map page to GitHub Pages and exit

import { readFileSync, writeFileSync, existsSync, appendFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
if (!existsSync(join(DIR, 'config.json'))) {
  console.error('No config.json yet. Copy the example and edit it:  cp config.example.json config.json');
  process.exit(1);
}
const CONFIG = JSON.parse(readFileSync(join(DIR, 'config.json'), 'utf8'));
// "bedrooms" is either one number (2) or a range ([1, 2]).
const [MIN_BEDS, MAX_BEDS] = [].concat(CONFIG.bedrooms, CONFIG.bedrooms).slice(0, 2).map(Number);
const BEDS_LABEL = MIN_BEDS === MAX_BEDS ? `${MIN_BEDS} bed` : `${MIN_BEDS} to ${MAX_BEDS} bed`;
const STATE_FILE = join(DIR, 'seen.json');
const DIGEST_FILE = join(DIR, 'digest.html');
const STATUS_FILE = join(DIR, 'status.json'); // last run's counts, read by listen.mjs
const SITE_DIR = join(DIR, 'site'); // scratch git folder for uploading the map
const LOG_FILE = join(DIR, 'bot.log');
const DRY = process.argv.includes('--dry');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  if (!DRY) appendFileSync(LOG_FILE, line + '\n');
}

// ---------------------------------------------------------------- fetching

let lastFetch = 0;
async function getHtml(url) {
  // Be polite: at least 1.5 s between requests, one retry on failure.
  for (let attempt = 0; attempt < 2; attempt++) {
    const wait = lastFetch + 1500 - Date.now();
    if (wait > 0) await sleep(wait);
    lastFetch = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-GB,en;q=0.9', Accept: 'text/html' },
      });
      if (res.ok) return await res.text();
      log(`HTTP ${res.status} for ${url}`);
    } catch (e) {
      log(`fetch error for ${url}: ${e.message}`);
    }
    await sleep(4000);
  }
  return null;
}

function nextData(html) {
  const m = html && html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  return m ? JSON.parse(m[1]) : null;
}

// ---------------------------------------------------------------- sources
// Each source returns normalised listings:
// { source, id, url, pcm, beds, title, address, lat, lng, listed, image, shared }

function toPcm(amount, frequency) {
  switch ((frequency || 'monthly').toLowerCase()) {
    case 'weekly': return Math.round((amount * 52) / 12);
    case 'daily': return Math.round((amount * 365) / 12);
    case 'quarterly': return Math.round(amount / 3);
    case 'yearly': case 'annually': return Math.round(amount / 12);
    default: return amount;
  }
}

// Furnishing isn't in the listing data, so each site is also searched once per furnish type
// and listings are tagged by which of those searches they turn up in.
// Result: 'furnished' | 'part' | 'flexible' (furnished or unfurnished) | 'unfurnished' | null (not stated)
function furnishFrom(tags) {
  if (!tags || !tags.size) return null;
  const furnished = tags.has('furnished') || tags.has('part');
  if (furnished && tags.has('unfurnished')) return 'flexible';
  if (tags.has('furnished')) return 'furnished';
  if (tags.has('part')) return 'part';
  return 'unfurnished';
}

function furnishFromText(text) {
  const t = String(text || '').toLowerCase();
  if (/furnished or unfurnished|unfurnished or furnished|flexible furnish/.test(t)) return 'flexible';
  if (/part[- ]?furnished/.test(t)) return 'part';
  if (/\bunfurnished\b/.test(t)) return 'unfurnished';
  if (/\bfurnished\b/.test(t)) return 'furnished';
  return null;
}

async function rightmoveSearch(name, region, extra = {}) {
  const props = [];
  for (let index = 0; index < 24 * 6; index += 24) {
    const url =
      'https://www.rightmove.co.uk/property-to-rent/find.html?' +
      new URLSearchParams({
        locationIdentifier: `REGION^${region}`,
        minBedrooms: MIN_BEDS,
        maxBedrooms: MAX_BEDS,
        maxPrice: CONFIG.maxPricePcm,
        radius: '0.0',
        includeLetAgreed: 'false',
        dontShow: 'houseShare,retirement,student',
        ...extra,
        index,
      });
    const d = nextData(await getHtml(url));
    const sr = d?.props?.pageProps?.searchResults;
    if (!sr) { log(`Rightmove ${name}: no data (page layout may have changed)`); return null; }
    props.push(...(sr.properties || []));
    const total = Number(String(sr.resultCount || '0').replace(/,/g, ''));
    if (index + 24 >= total) break;
  }
  return props;
}

async function rightmove() {
  const out = [];
  const tags = new Map(); // id -> Set of furnish tags
  for (const [name, region] of Object.entries(CONFIG.rightmoveRegions)) {
    const props = await rightmoveSearch(name, region);
    if (!props?.length) continue;
    for (const [tag, value] of [['furnished', 'furnished'], ['part', 'partFurnished'], ['unfurnished', 'unfurnished']]) {
      for (const p of (await rightmoveSearch(name, region, { furnishTypes: value })) || []) {
        const id = String(p.id);
        if (!tags.has(id)) tags.set(id, new Set());
        tags.get(id).add(tag);
      }
    }
    {
      for (const p of props) {
        out.push({
          source: 'Rightmove',
          id: String(p.id),
          url: `https://www.rightmove.co.uk/properties/${p.id}`,
          pcm: toPcm(p.price?.amount, p.price?.frequency),
          beds: p.bedrooms,
          title: `${p.bedrooms} bed ${(p.propertySubType || 'property').toLowerCase()}`,
          address: (p.displayAddress || '').replace(/\s+/g, ' ').trim(),
          summary: p.summary || '',
          lat: p.location?.latitude,
          lng: p.location?.longitude,
          listed: p.firstVisibleDate || p.listingUpdate?.listingUpdateDate || null,
          available: p.letAvailableDate || null,
          image: p.images?.[0]?.srcUrl || null,
          agent: p.customer?.brandTradingName || '',
          shared: /house ?share|\broom\b/i.test(p.propertySubType || ''),
        });
      }
    }
  }
  for (const l of out) l.furnish = furnishFrom(tags.get(l.id)) || furnishFromText(l.summary);
  return out;
}

async function onthemarketSearch(slug, extra = {}) {
  const list = [];
  const ids = new Set();
  for (let page = 1; page <= 5; page++) {
    const url =
      `https://www.onthemarket.com/to-rent/property/${slug}/?` +
      new URLSearchParams({
        'min-bedrooms': MIN_BEDS,
        'max-bedrooms': MAX_BEDS,
        'max-price': CONFIG.maxPricePcm,
        ...extra,
        ...(page > 1 ? { page } : {}),
      });
    const d = nextData(await getHtml(url));
    const r = d?.props?.pageProps?.initialReduxState?.results;
    if (!r) { log(`OnTheMarket ${slug}: no data (page layout may have changed)`); return null; }
    let added = 0;
    // Only `list` matches the search; `suggestedProperties` are outside the criteria.
    for (const p of r.list || []) {
      if (ids.has(p.id)) continue;
      ids.add(p.id);
      list.push(p);
      added++;
    }
    if (added === 0 || (r.list || []).length < 20) break;
  }
  return list;
}

async function onthemarket() {
  const out = [];
  const tags = new Map();
  for (const slug of CONFIG.onthemarketSlugs) {
    const list = await onthemarketSearch(slug);
    if (!list?.length) continue;
    for (const tag of ['furnished', 'part-furnished', 'unfurnished']) {
      for (const p of (await onthemarketSearch(slug, { furnished: tag })) || []) {
        const id = String(p.id);
        if (!tags.has(id)) tags.set(id, new Set());
        tags.get(id).add(tag === 'part-furnished' ? 'part' : tag);
      }
    }
    {
      for (const p of list) {
        const pcmMatch = String(p.price || '').match(/£([\d,]+)\s*pcm/i);
        const pwMatch = String(p.price || '').match(/£([\d,]+)\s*pw/i);
        const pcm = pcmMatch
          ? Number(pcmMatch[1].replace(/,/g, ''))
          : pwMatch ? toPcm(Number(pwMatch[1].replace(/,/g, '')), 'weekly') : NaN;
        out.push({
          source: 'OnTheMarket',
          id: String(p.id),
          url: `https://www.onthemarket.com${p['details-url']}`,
          pcm,
          beds: p.bedrooms,
          title: p['property-title'] || '',
          address: p.address || '',
          summary: (p.features || []).join(' | '),
          lat: p.location?.lat,
          lng: p.location?.lon,
          listed: null,
          available: null,
          image: p['cover-image']?.default || p.images?.[0]?.default || null,
          agent: p.agent?.name || '',
          label: p['days-since-added-reduced'] || '',
          // Careful: "2 bedroom flat" contains "room", so match whole words only.
          shared: /\broom\b|house ?share|flat ?share/i.test(p['property-title'] || ''),
        });
      }
    }
  }
  for (const l of out) l.furnish = furnishFrom(tags.get(l.id)) || furnishFromText(l.summary);
  return out;
}

function jsArray(html, name) {
  const m = html.match(new RegExp(`var ${name} = \\[([\\s\\S]*?)\\];`));
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter((s) => s !== '').map((s) => s.replace(/^['"]|['"]$/g, ''));
}

async function openrent() {
  const byId = new Map();
  const cards = {};
  for (const term of CONFIG.openrentTerms) {
    // OpenRent ignores most filter params server-side, so everything is filtered below.
    const url =
      'https://www.openrent.co.uk/properties-to-rent/?' +
      new URLSearchParams({
        term,
        prices_max: CONFIG.maxPricePcm,
        bedrooms_min: MIN_BEDS,
        bedrooms_max: MAX_BEDS,
      });
    const html = await getHtml(url);
    if (!html) continue;
    const ids = jsArray(html, 'PROPERTYIDS');
    if (!ids.length) { log(`OpenRent ${term}: no data (page layout may have changed)`); continue; }
    const prices = jsArray(html, 'prices');
    const beds = jsArray(html, 'bedrooms');
    const shared = jsArray(html, 'isshared');
    const studio = jsArray(html, 'isstudio');
    const lats = jsArray(html, 'PROPERTYLISTLATITUDES');
    const lngs = jsArray(html, 'PROPERTYLISTLONGITUDES');
    const listedMs = jsArray(html, 'dateFirstListedMs');
    const live = jsArray(html, 'islivelistBool');
    const furn = jsArray(html, 'furnished');
    const unfurn = jsArray(html, 'unfurnished');
    // Only the first ~20 results are rendered as cards (with title, link and photo);
    // the rest are lazy-loaded, so their details are filled in later by openrentDetails().
    for (const m of html.matchAll(/<a href="(\/property-to-rent\/[^"]*\/(\d+))"[^>]*>([\s\S]*?)<\/a>/g)) {
      if (cards[m[2]]) continue;
      const alt = m[3].match(/alt="([^"]*)"/);
      const img = m[3].match(/src="(\/\/imagescdn\.openrent\.co\.uk[^"]+)"/);
      cards[m[2]] = { href: m[1], title: alt?.[1], image: img ? 'https:' + img[1] : null };
    }
    ids.forEach((id, i) => {
      if (live[i] === '0' || byId.has(id)) return;
      byId.set(id, {
        source: 'OpenRent',
        id,
        url: `https://www.openrent.co.uk/${id}`,
        pcm: Number(prices[i]),
        beds: Number(beds[i]),
        title: `${beds[i]} bed property`,
        address: '',
        summary: 'Direct from landlord (no agent fees)',
        lat: Number(lats[i]),
        lng: Number(lngs[i]),
        listed: listedMs[i] ? new Date(Number(listedMs[i])).toISOString() : null,
        available: null,
        image: null,
        agent: 'Landlord',
        shared: shared[i] === '1' || studio[i] === '1',
        furnish:
          furn[i] === '1' && unfurn[i] === '1' ? 'flexible'
          : furn[i] === '1' ? 'furnished'
          : unfurn[i] === '1' ? 'unfurnished' : null,
      });
    });
  }
  for (const l of byId.values()) {
    const card = cards[l.id];
    if (card) applyOpenrentSlug(l, card.href, card.title, card.image);
  }
  return [...byId.values()];
}

// "/property-to-rent/london/2-bed-flat-cassidy-road-sw6/3047077" -> title + address with postcode.
function applyOpenrentSlug(l, href, title, image) {
  l.url = `https://www.openrent.co.uk${href}`;
  const slug = href.split('/').slice(-2, -1)[0] || '';
  const words = slug.split('-');
  const pc = /^(sw|se|nw|ec|wc|w|e|n)\d{1,2}[a-z]?$/.test(words.at(-1)) ? words.pop().toUpperCase() : '';
  const fromSlug = words.join(' ').replace(/^(\d+) bed (\w+) /, (_, n, t) => `${n} Bed ${t[0].toUpperCase()}${t.slice(1)}, `);
  const t = title || fromSlug.replace(/\b[a-z]/g, (c) => c.toUpperCase()) + (pc ? `, ${pc}` : '');
  l.title = t.split(',')[0];
  l.address = t.split(',').slice(1).join(',').trim();
  if (image) l.image = image;
}

// For matching OpenRent listings without a card, follow the short link's redirect to get
// the descriptive slug (address + postcode). One cheap request per new listing.
async function openrentDetails(listings, seen) {
  for (const l of listings) {
    if (l.source !== 'OpenRent' || l.address) continue;
    const cached = seen[key(l)];
    if (cached?.href) { applyOpenrentSlug(l, cached.href); continue; }
    const wait = lastFetch + 1500 - Date.now();
    if (wait > 0) await sleep(wait);
    lastFetch = Date.now();
    try {
      const res = await fetch(l.url, { redirect: 'manual', headers: { 'User-Agent': UA } });
      const loc = res.headers.get('location');
      if (loc) applyOpenrentSlug(l, new URL(loc, 'https://www.openrent.co.uk').pathname);
    } catch (e) {
      log(`OpenRent lookup failed for ${l.id}: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------- filtering

function inPolygon(lat, lng, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function areaFor(l) {
  if (!Number.isFinite(l.lat) || !Number.isFinite(l.lng)) return null;
  for (const [name, { polygon }] of Object.entries(CONFIG.areas)) {
    if (inPolygon(l.lat, l.lng, polygon)) return name;
  }
  return null;
}

// Last postcode district in the address, e.g. "Goldhawk Road, London, W12 8QQ" -> "W12".
function postcodeDistrict(address) {
  const all = [...String(address).toUpperCase().matchAll(/\b((?:SW|SE|NW|EC|WC|W|E|N)\d{1,2}[A-Z]?)(?=\s+\d[A-Z]{2}\b|\s*$|\s*,)/g)];
  return all.length ? all.at(-1)[1] : null;
}

// The outlines are approximate, so a stated postcode outside the target districts wins
// (keeps out Putney SW15, Shepherds Bush W12, Wandsworth SW18 etc. near the borders).
// Postcode district -> area label; listings stating any other district are dropped.
const AREA_BY_POSTCODE = CONFIG.postcodeAreas;

// A district can map to several areas (SW11 is North Battersea or Clapham): the outline
// picks between them, and the first is used if the outline says something else.
function postcodeOk(l) {
  const pc = postcodeDistrict(l.address);
  l.postcode = pc;
  const allowed = [].concat(AREA_BY_POSTCODE[pc] || []);
  if (allowed.length && !allowed.includes(l.area)) l.area = allowed[0];
  return !pc || allowed.length > 0;
}

// Studios are only excluded when the search starts at 1 bedroom or more.
const EXCLUDE = new RegExp(`\\b(room in|house ?share|flat ?share|${MIN_BEDS > 0 ? 'studio|' : ''}student|retirement|over 55s?|holiday let|short let)\\b`, 'i');
// Parking spaces, garages and storage units are listed as 0 bedrooms; keep them out of studio searches.
const NOT_A_HOME = /\b(parking|garage|car ?space|storage|land|plot)\b/i;
const bedsOk = (l) =>
  Number(l.beds) >= MIN_BEDS && Number(l.beds) <= MAX_BEDS && !(Number(l.beds) === 0 && NOT_A_HOME.test(l.title || ''));

function keep(l) {
  if (!Number.isFinite(l.pcm) || l.pcm <= 0 || l.pcm > CONFIG.maxPricePcm) return false;
  if (!bedsOk(l)) return false;
  if (l.shared) return false;
  if (EXCLUDE.test(`${l.title} ${l.summary}`)) return false;
  l.area = areaFor(l);
  return !!l.area;
}

// The same flat is often on Rightmove and OnTheMarket: merge when position and price match.
function mergeDuplicates(listings) {
  const merged = [];
  for (const l of listings) {
    const twin = merged.find(
      (m) =>
        m.source !== l.source &&
        Math.abs(m.pcm - l.pcm) <= 5 &&
        Math.abs(m.lat - l.lat) < 0.0006 &&
        Math.abs(m.lng - l.lng) < 0.0009,
    );
    if (twin) {
      twin.alsoOn = [...(twin.alsoOn || []), { source: l.source, url: l.url, key: key(l) }];
      twin.image ||= l.image;
      twin.listed ||= l.listed;
      twin.furnish ||= l.furnish;
    } else merged.push(l);
  }
  return merged;
}

const key = (l) => `${l.source}:${l.id}`;

const FURNISH_LABEL = {
  furnished: 'Furnished',
  part: 'Part furnished',
  flexible: 'Furnished or unfurnished',
  unfurnished: 'Unfurnished',
};
// Lower is better when sorting with "furnished": "prefer".
const FURNISH_RANK = { furnished: 0, flexible: 1, part: 2, null: 3, unfurnished: 4 };
const furnishRank = (l) => (CONFIG.furnished === 'any' ? 0 : FURNISH_RANK[l.furnish ?? 'null']);

// "require" drops listings that say they're unfurnished (ones that don't say are kept).
const furnishOk = (l) => CONFIG.furnished !== 'require' || l.furnish !== 'unfurnished';

// ---------------------------------------------------------------- output

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const money = (n) => '£' + Number(n).toLocaleString('en-GB');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

function writeDigest(listings, ranAt) {
  const furnishClass = (f) => (['furnished', 'part', 'flexible'].includes(f) ? 'f-yes' : f === 'unfurnished' ? 'f-no' : 'f-unk');
  const cards = listings
    .map((l, i) => {
      const badges = [
        l.isNew ? '<span class="b new">NEW</span>' : '',
        l.dropFrom ? `<span class="b drop">was ${money(l.dropFrom)}</span>` : '',
      ].join('');
      const links = [{ source: l.source, url: l.url }, ...(l.alsoOn || [])]
        .map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.source)}</a>`)
        .join(' · ');
      return `<article id="l${i}" data-i="${i}" data-pcm="${l.pcm}" data-f="${furnishClass(l.furnish)}" data-area="${esc(l.area)}" class="${l.isNew || l.dropFrom ? 'is-new' : ''}">
  ${l.image ? `<img src="${esc(l.image)}" alt="" loading="lazy">` : '<div class="noimg">No photo</div>'}
  <div class="body">
    <div class="top"><strong class="price">${money(l.pcm)} pcm</strong>${badges}</div>
    <div class="title">${esc(l.title)}</div>
    <div class="addr">${esc(l.address)}</div>
    <div><span class="chip ${furnishClass(l.furnish)}">${esc(FURNISH_LABEL[l.furnish] || 'Furnishing not stated')}</span></div>
    <div class="meta">${esc(l.area)}${l.agent ? ' · ' + esc(l.agent) : ''}${l.listed ? ' · listed ' + day(l.listed) : ''}${l.available ? ' · available ' + day(l.available) : ''}${l.label ? ' · ' + esc(l.label) : ''}</div>
    <div class="links">${links}</div>
  </div>
</article>`;
    })
    .join('\n');
  const newCount = listings.filter((l) => l.isNew || l.dropFrom).length;
  const furnishedCount = listings.filter((l) => furnishClass(l.furnish) === 'f-yes').length;
  const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  const pins = listings.map((l, i) => ({
    i, lat: l.lat, lng: l.lng, pcm: l.pcm, f: furnishClass(l.furnish), fresh: !!(l.isNew || l.dropFrom),
    title: l.title, address: l.address, furnish: FURNISH_LABEL[l.furnish] || 'Furnishing not stated',
    image: l.image, url: l.url, source: l.source,
  }));
  const cheapest = listings.length ? Math.min(...listings.map((l) => l.pcm)) : CONFIG.maxPricePcm;
  const priceMin = Math.min(Math.floor(cheapest / 100) * 100, CONFIG.maxPricePcm - 100);
  const areas = Object.entries(CONFIG.areas).map(([name, a]) => ({ name, polygon: a.polygon }));
  const areaToggles = areas
    .map(({ name }) => {
      const n = listings.filter((l) => l.area === name).length;
      return `<label class="ac"><input type="checkbox" value="${esc(name)}" checked> ${esc(name)} <span class="n">${n}</span></label>`;
    })
    .join('');
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Flat Hunt</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<style>
:root{--bg:#f6f5f2;--card:#fff;--text:#1d1d1f;--muted:#6b6b70;--line:#e3e1dc;--accent:#0a6c4f;--new:#d9480f;
  --fyes:#0a7d55;--funk:#5b6b85;--fno:#9a9aa0;--area:#2f5fb3}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--card:#1e1e21;--text:#ececef;--muted:#9a9aa2;--line:#2e2e33;--accent:#4cc79a;--new:#ff8a4c;
  --fyes:#2fae7d;--funk:#7d8db0;--fno:#6c6c73;--area:#7aa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
header{padding:20px 16px 12px;border-bottom:1px solid var(--line)}h1{margin:0 0 4px;font-size:22px}header p{margin:0;color:var(--muted)}
.bar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin-top:10px;font-size:14px}
.bar select{font:inherit;padding:4px 8px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--text)}
.key{display:flex;gap:12px;color:var(--muted);font-size:13px}.key span::before{content:"";display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px;vertical-align:-1px;background:var(--c)}
.wrap{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr)}
#map{position:sticky;top:0;height:100vh;border-right:1px solid var(--line)}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;padding:16px;align-content:start}
@media (max-width:820px){.wrap{display:block}#map{position:relative;height:55vh;border-right:0;border-bottom:1px solid var(--line)}}
article{background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;transition:box-shadow .2s,border-color .2s}
article.is-new{border-color:var(--new)}article.hl{box-shadow:0 0 0 3px var(--accent)}
article[data-f="f-no"]{opacity:.72}
img,.noimg{width:100%;aspect-ratio:3/2;object-fit:cover;display:block;background:var(--line)}
.noimg{display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:13px}
.body{padding:10px 12px 12px;display:flex;flex-direction:column;gap:3px}
.top{display:flex;align-items:center;gap:8px}.price{font-size:17px}
.b{font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;color:#fff;background:var(--new)}.b.drop{background:var(--accent)}
.title{font-weight:600}.addr,.meta{color:var(--muted);font-size:13px}
.chip{display:inline-block;font-size:12px;font-weight:600;padding:1px 7px;border-radius:999px;border:1px solid currentColor}
.chip.f-yes{color:var(--fyes)}.chip.f-unk{color:var(--funk)}.chip.f-no{color:var(--fno)}
.links{margin-top:4px}.links a{color:var(--accent);font-weight:600;text-decoration:none}
.pin{background:var(--c);color:#fff;font:700 12px/1 -apple-system,sans-serif;padding:4px 6px;border-radius:6px;white-space:nowrap;
  box-shadow:0 1px 3px rgba(0,0,0,.35);border:2px solid #fff;transform:translate(-50%,-100%);position:absolute;cursor:pointer}
.pin.fresh{border-color:var(--new)}.pin.hl{z-index:1000;outline:3px solid var(--accent)}
.leaflet-div-icon{background:none;border:0}
.pop{width:220px;font:13px/1.4 -apple-system,sans-serif}.pop img{width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:6px;margin-bottom:6px}
.pop b{font-size:15px}.pop a{font-weight:600}
.hidden{display:none!important}
.price-filter{display:flex;align-items:center;gap:10px;font-size:14px;flex:1 1 320px;max-width:520px}
.price-filter input{flex:1;accent-color:var(--accent);min-width:120px}
.price-filter output{font-weight:700;font-variant-numeric:tabular-nums;min-width:5.5em}
.areas{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px;font-size:13px}
.areas>b{font-weight:600;margin-right:4px;font-size:14px}
.ac{display:inline-flex;align-items:center;gap:5px;padding:3px 10px 3px 7px;border:1px solid var(--line);border-radius:999px;
  background:var(--card);cursor:pointer;user-select:none}
.ac input{accent-color:var(--accent);margin:0}
.ac .n{color:var(--muted);font-variant-numeric:tabular-nums}
.ac:not(:has(input:checked)){opacity:.55;text-decoration:line-through}
.areas button{font:inherit;padding:3px 10px;border-radius:999px;border:1px solid var(--line);background:none;color:var(--accent);cursor:pointer}
</style></head><body>
<header><h1>Flat hunt: ${BEDS_LABEL}s up to ${money(CONFIG.maxPricePcm)} pcm</h1>
<p>${listings.length} current matches (${furnishedCount} furnished) across ${esc(Object.keys(CONFIG.areas).join(', '))} · ${newCount} new or reduced this run · checked ${new Date(ranAt).toLocaleString('en-GB')}</p>
<div class="bar"><label class="price-filter">Max rent
  <input type="range" id="maxPrice" min="${priceMin}" max="${CONFIG.maxPricePcm}" step="25" value="${CONFIG.maxPricePcm}">
  <output id="maxPriceOut">${money(CONFIG.maxPricePcm)}</output></label>
<label>Show <select id="filter">
  <option value="all">All matches</option>
  <option value="notno">Hide unfurnished</option>
  <option value="yes">Furnished only</option>
</select></label><span id="count"></span>
<span class="key"><span style="--c:var(--fyes)">Furnished</span><span style="--c:var(--funk)">Not stated</span><span style="--c:var(--fno)">Unfurnished</span></span></div>
<div class="areas" id="areas"><b>Areas</b>${areaToggles}<button type="button" id="allAreas">All on</button></div>
</header>
<div class="wrap"><div id="map"></div>
<main>${cards || '<p>No matches right now.</p>'}</main></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<script>
const PINS = ${json(pins)};
const AREAS = ${json(areas)};
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const dark = matchMedia('(prefers-color-scheme: dark)').matches;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const markers = {};
const outlines = {};
let map;
if (window.L) {
  map = L.map('map', { scrollWheelZoom: true });
  // Esri street map: works from a local file with no API key.
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    attribution: 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
  }).addTo(map);
  const bounds = [];
  for (const a of AREAS) {
    outlines[a.name] = L.polygon(a.polygon, { color: css('--area'), weight: 2, dashArray: '6 6', fillOpacity: 0.05 })
      .bindTooltip(a.name, { sticky: true }).addTo(map);
    bounds.push(...a.polygon);
  }
  const colour = { 'f-yes': '--fyes', 'f-unk': '--funk', 'f-no': '--fno' };
  for (const p of PINS) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    const label = '£' + p.pcm.toLocaleString('en-GB');
    const icon = L.divIcon({ className: '', iconSize: [0, 0],
      html: '<div class="pin' + (p.fresh ? ' fresh' : '') + '" style="--c:var(' + colour[p.f] + ')">' + label + '</div>' });
    const m = L.marker([p.lat, p.lng], { icon, zIndexOffset: p.f === 'f-yes' ? 500 : p.f === 'f-no' ? 0 : 250 }).addTo(map);
    m.bindPopup('<div class="pop">' + (p.image ? '<img src="' + esc(p.image) + '" alt="">' : '') +
      '<b>£' + p.pcm.toLocaleString('en-GB') + ' pcm</b><br>' + esc(p.title) + '<br>' + esc(p.address) +
      '<br><i>' + esc(p.furnish) + '</i><br><a href="' + esc(p.url) + '" target="_blank" rel="noopener">View on ' + esc(p.source) + '</a></div>');
    m.on('click', () => {
      const card = document.getElementById('l' + p.i);
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('hl'); setTimeout(() => card.classList.remove('hl'), 1600);
    });
    markers[p.i] = m;
  }
  map.fitBounds(bounds, { padding: [20, 20] });
} else {
  document.getElementById('map').innerHTML = '<p style="padding:16px">Map needs an internet connection.</p>';
}
// Hovering a card highlights its pin.
document.querySelectorAll('article').forEach((card) => {
  const m = markers[card.dataset.i];
  if (!m) return;
  card.addEventListener('mouseenter', () => m.getElement()?.firstChild?.classList.add('hl'));
  card.addEventListener('mouseleave', () => m.getElement()?.firstChild?.classList.remove('hl'));
  card.querySelector('.title').style.cursor = 'pointer';
  card.querySelector('.title').addEventListener('click', () => { map.setView(m.getLatLng(), 16); m.openPopup(); });
});
const sel = document.getElementById('filter');
const slider = document.getElementById('maxPrice');
const sliderOut = document.getElementById('maxPriceOut');
const areaBoxes = [...document.querySelectorAll('#areas input')];
function apply() {
  const v = sel.value;
  const max = Number(slider.value);
  sliderOut.textContent = '£' + max.toLocaleString('en-GB');
  // Areas are stored as the ones turned OFF, so an area added later starts switched on.
  const off = areaBoxes.filter((b) => !b.checked).map((b) => b.value);
  for (const [name, poly] of Object.entries(outlines)) {
    poly.setStyle(off.includes(name) ? { opacity: 0.25, fillOpacity: 0 } : { opacity: 1, fillOpacity: 0.05 });
  }
  let shown = 0;
  document.querySelectorAll('article').forEach((card) => {
    const f = card.dataset.f;
    const ok = Number(card.dataset.pcm) <= max && !off.includes(card.dataset.area) &&
      (v === 'all' || (v === 'yes' ? f === 'f-yes' : f !== 'f-no'));
    card.classList.toggle('hidden', !ok);
    const m = markers[card.dataset.i];
    if (m && map) ok ? m.addTo(map) : m.remove();
    shown += ok;
  });
  document.getElementById('count').textContent = shown + ' shown';
  try {
    localStorage.setItem('flatFilter', v);
    localStorage.setItem('flatMaxPrice', max);
    localStorage.setItem('flatAreasOff', JSON.stringify(off));
  } catch {}
}
try {
  sel.value = localStorage.getItem('flatFilter') || 'all';
  const savedMax = Number(localStorage.getItem('flatMaxPrice'));
  if (savedMax) slider.value = Math.min(Math.max(savedMax, Number(slider.min)), Number(slider.max));
  const savedOff = JSON.parse(localStorage.getItem('flatAreasOff') || '[]');
  for (const b of areaBoxes) b.checked = !savedOff.includes(b.value);
} catch {}
sel.addEventListener('change', apply);
slider.addEventListener('input', apply);
areaBoxes.forEach((b) => b.addEventListener('change', apply));
document.getElementById('allAreas').addEventListener('click', () => { areaBoxes.forEach((b) => { b.checked = true; }); apply(); });
apply();
</script>
</body></html>`;
  writeFileSync(DIGEST_FILE, html);
}

function macNotify(title, message) {
  if (!CONFIG.notifyMac) return;
  const script = `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)} sound name "Glass"`;
  execFile('osascript', ['-e', script], () => {});
}

// Sends a Telegram message (as a photo with caption when there's an image).
async function telegram(text, image) {
  const { botToken, chatId } = CONFIG.telegram || {};
  if (!botToken || !chatId) return;
  const send = async (method, body) => {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, ...body }),
    });
    return res.json();
  };
  try {
    if (image) {
      const r = await send('sendPhoto', { photo: image, caption: text });
      if (r.ok) return;
    }
    const r = await send('sendMessage', { text });
    if (!r.ok) log(`Telegram failed: ${r.description}`);
  } catch (e) {
    log(`Telegram failed: ${e.message}`);
  }
}

// Uploads the map page to GitHub Pages (config.site.repo) so the link works from anywhere.
// The upload repo keeps a single commit, replaced on every run, so it never grows.
function run(cmd, args) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd: SITE_DIR, timeout: 120000 }, (e, out, err) =>
      e ? reject(new Error(`${cmd} ${args[0]}: ${(err || e.message).trim()}`)) : resolve(out)));
}

async function publishMap() {
  const repo = CONFIG.site?.repo;
  if (!repo) return;
  try {
    rmSync(SITE_DIR, { recursive: true, force: true });
    mkdirSync(SITE_DIR);
    copyFileSync(DIGEST_FILE, join(SITE_DIR, 'index.html'));
    writeFileSync(join(SITE_DIR, '.nojekyll'), '');
    await run('git', ['init', '-q', '-b', 'main']);
    await run('git', ['add', '-A']);
    await run('git', ['-c', 'user.name=Flat bot', '-c', 'user.email=flat-bot@users.noreply.github.com',
      'commit', '-q', '-m', 'Update flat map']);
    await run('git', ['push', '-q', '--force', `https://github.com/${repo}.git`, 'main']);
    return true;
  } catch (e) {
    log(`Map upload failed: ${e.message}`);
    return false;
  }
}

// ---------------------------------------------------------------- main

async function main() {
  if (process.argv.includes('--test-notify')) {
    macNotify('Flat bot', 'Test notification: alerts are working.');
    await telegram('Flat bot test: alerts are working.');
    return;
  }
  if (process.argv.includes('--publish')) {
    // Re-upload the current map page without searching (used by pages-setup.sh).
    if (!existsSync(DIGEST_FILE)) return console.error('No digest.html yet: run "node bot.mjs" first.');
    if (!CONFIG.site?.repo) return console.error('No "site" in config.json: run ./pages-setup.sh first.');
    if (!(await publishMap())) process.exitCode = 1;
    return;
  }

  const ranAt = Date.now();
  const raw = [];
  for (const [name, fn] of [['Rightmove', rightmove], ['OnTheMarket', onthemarket], ['OpenRent', openrent]]) {
    try {
      const got = await fn();
      log(`${name}: ${got.length} raw listings`);
      raw.push(...got);
    } catch (e) {
      log(`${name} failed: ${e.stack || e.message}`);
    }
  }

  // Drop exact repeats (one flat found via two overlapping regions), then filter and merge.
  const unique = [...new Map(raw.map((l) => [key(l), l])).values()];
  const firstRun = !existsSync(STATE_FILE);
  const seen = firstRun ? {} : JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  const candidates = unique.filter(keep);
  await openrentDetails(candidates, seen);
  const matches = mergeDuplicates(candidates.filter(postcodeOk)).filter(furnishOk);

  // Areas added to config.json since the last run: their current listings are saved quietly
  // (like a first run) instead of each arriving as a "new flat" alert.
  const knownAreas = new Set(seen._areas || Object.keys(CONFIG.areas));
  const addedAreas = firstRun ? [] : Object.keys(CONFIG.areas).filter((a) => !knownAreas.has(a));
  if (addedAreas.length) log(`new areas, saving their current listings without alerts: ${addedAreas.join(', ')}`);
  seen._areas = Object.keys(CONFIG.areas);

  const fresh = [];
  for (const l of matches) {
    const keys = [key(l), ...(l.alsoOn || []).map((a) => a.key)];
    const prev = keys.map((k) => seen[k]).find(Boolean);
    if (!prev) {
      const quiet = firstRun || addedAreas.includes(l.area);
      l.isNew = !quiet;
      if (!quiet) fresh.push(l);
    } else if (l.pcm < prev.pcm) {
      l.dropFrom = prev.pcm;
      fresh.push(l);
    }
    for (const k of keys) {
      seen[k] = {
        first: prev?.first || new Date(ranAt).toISOString(),
        pcm: l.pcm,
        last: new Date(ranAt).toISOString(),
        ...(l.source === 'OpenRent' && l.address ? { href: new URL(l.url).pathname } : {}),
      };
    }
  }

  matches.sort((a, b) =>
    (b.isNew || b.dropFrom ? 1 : 0) - (a.isNew || a.dropFrom ? 1 : 0) ||
    furnishRank(a) - furnishRank(b) ||
    String(b.listed || seen[key(b)]?.first || '').localeCompare(String(a.listed || seen[key(a)]?.first || '')),
  );

  fresh.sort((a, b) => furnishRank(a) - furnishRank(b));
  const furnishedCount = matches.filter((l) => ['furnished', 'part', 'flexible'].includes(l.furnish)).length;
  log(`${matches.length} matches (${furnishedCount} furnished), ${fresh.length} new or reduced${firstRun ? ' (first run: baseline saved)' : ''}`);

  if (DRY) {
    for (const l of matches) {
      const also = (l.alsoOn || []).map((a) => a.source).join(',');
      console.log(`${money(l.pcm).padStart(7)}  ${l.area.padEnd(16)} ${(l.source + (also ? '+' + also : '')).padEnd(22)} ${(FURNISH_LABEL[l.furnish] || '?').padEnd(25)} ${l.title} | ${l.address}  ${l.url}`);
    }
    const kw = unique.filter((l) => l.pcm <= CONFIG.maxPricePcm && bedsOk(l) && !l.shared && areaFor(l) && EXCLUDE.test(`${l.title} ${l.summary}`) && !EXCLUDE.test(l.title));
    if (kw.length) console.log(`\nDropped by keyword in description only: ${kw.map((l) => `${l.address} — "${(`${l.summary}`.match(EXCLUDE) || [])[0]}"`).join('; ')}`);
    const dropped = candidates.filter((l) => !postcodeOk(l));
    if (dropped.length) console.log(`\nDropped by postcode: ${dropped.map((l) => `${l.address} [${l.postcode}]`).join('; ')}`);
    return;
  }

  writeFileSync(STATE_FILE, JSON.stringify(seen, null, 1));
  writeDigest(matches, ranAt);
  writeFileSync(STATUS_FILE, JSON.stringify({ ranAt, matches: matches.length, furnished: furnishedCount, fresh: fresh.length }) + '\n');
  await publishMap();

  if (firstRun) {
    macNotify('Flat bot is running', `${matches.length} ${BEDS_LABEL}s under ${money(CONFIG.maxPricePcm)} right now. I'll alert you to new ones.`);
  } else if (fresh.length) {
    const first = fresh[0];
    macNotify(
      `${fresh.length} new flat${fresh.length > 1 ? 's' : ''} found`,
      `${money(first.pcm)} pcm · ${first.area} · ${FURNISH_LABEL[first.furnish] || 'furnishing not stated'} · ${first.address}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}`,
    );
    for (const l of fresh) {
      await telegram(`${l.dropFrom ? `Price drop (was ${money(l.dropFrom)})` : 'New'}: ${money(l.pcm)} pcm, ${l.title}, ${FURNISH_LABEL[l.furnish] || 'furnishing not stated'}\n${l.address} (${l.area})\n${l.url}`, l.image);
    }
  }
}

main().catch((e) => {
  log(`fatal: ${e.stack || e.message}`);
  process.exit(1);
});
