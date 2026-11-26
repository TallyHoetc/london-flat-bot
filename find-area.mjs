#!/usr/bin/env node
// Looks up everything config.json needs for a new area:
//   node find-area.mjs "Clapham"
// Prints the Rightmove region IDs, whether OnTheMarket and OpenRent know the name, the postcode
// districts around it, and a rough outline. The outline is only a starting point: check it on
// the map (open digest.html after a run) and adjust the corners if it cuts off streets you want.

const name = process.argv.slice(2).join(' ').trim();
if (!name) {
  console.error('Usage: node find-area.mjs "Area name"   e.g. node find-area.mjs "Notting Hill"');
  process.exit(1);
}
const city = process.env.CITY || 'London';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
// OpenStreetMap asks scripts to name themselves rather than pretend to be a browser.
const OSM_UA = 'london-flat-bot/1.0 (https://github.com/TallyHoetc/london-flat-bot)';
const get = (url, ua = UA, extra = {}) => fetch(url, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(20000), ...extra });
const round = (n) => Math.round(n * 10000) / 10000;
const slug = name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

console.log(`\n== ${name}\n`);

// Rightmove: region IDs for "rightmoveRegions".
try {
  const r = await (await get(`https://los.rightmove.co.uk/typeahead?query=${encodeURIComponent(name)}&limit=10`)).json();
  const regions = (r.matches || []).filter((m) => m.type === 'REGION');
  console.log('Rightmove regions (pick the one in the right city):');
  for (const m of regions) console.log(`  "${m.displayName.split(',')[0]}": "${m.id}"    ${m.displayName}`);
  if (!regions.length) console.log('  none found: try a nearby or bigger area name');
} catch (e) {
  console.log(`Rightmove lookup failed: ${e.message}`);
}

// OnTheMarket: a slug either has a results page (200) or not (404).
try {
  const res = await get(`https://www.onthemarket.com/to-rent/property/${slug}/`);
  console.log(`\nOnTheMarket slug "${slug}": ${res.ok ? 'works, add it to "onthemarketSlugs"' : `not found (${res.status}): try a nearby area name`}`);
} catch (e) {
  console.log(`\nOnTheMarket check failed: ${e.message}`);
}

// OpenRent: a search term that returns listings.
try {
  const term = `${name}, ${city}`;
  const html = await (await get(`https://www.openrent.co.uk/properties-to-rent/?term=${encodeURIComponent(term)}`)).text();
  const ids = (html.match(/PROPERTYIDS\s*=\s*\[([^\]]*)\]/) || [])[1] || '';
  const n = ids.split(',').filter((s) => s.trim()).length;
  // An unrecognised name falls back to the whole country, so a huge count means "not found".
  const verdict = !n ? 'no listings found' : n > 3000 ? `${n} listings: OpenRent probably doesn't know this name, try another` : `${n} listings, add it to "openrentTerms"`;
  console.log(`OpenRent term "${term}": ${verdict}`);
} catch (e) {
  console.log(`OpenRent check failed: ${e.message}`);
}

// Location and outline from OpenStreetMap.
let centre = null;
let outline = null;
try {
  const q = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&polygon_geojson=1&polygon_threshold=0.0008&countrycodes=gb&q=${encodeURIComponent(`${name}, ${city}`)}`;
  const [place] = await (await get(q, OSM_UA)).json();
  if (!place) throw new Error('place not found');
  centre = [Number(place.lat), Number(place.lon)];
  let ring;
  const g = place.geojson;
  if (g?.type === 'Polygon') ring = g.coordinates[0];
  if (g?.type === 'MultiPolygon') ring = g.coordinates.sort((a, b) => b[0].length - a[0].length)[0][0];
  if (ring && ring.length >= 4) {
    // Thin the outline to about 12 corners so it stays readable in config.json.
    const step = Math.max(1, Math.floor((ring.length - 1) / 12));
    outline = ring.slice(0, -1).filter((_, i) => i % step === 0).map(([lng, lat]) => [round(lat), round(lng)]);
    console.log(`\nOutline from OpenStreetMap's boundary for "${place.display_name}":`);
  } else {
    // Only a point is known: use a box about 1.4 km across.
    const [lat, lng] = centre;
    const dLat = 0.0065;
    const dLng = 0.01;
    outline = [[lat + dLat, lng - dLng], [lat + dLat, lng + dLng], [lat - dLat, lng + dLng], [lat - dLat, lng - dLng]].map(([a, b]) => [round(a), round(b)]);
    console.log(`\nOpenStreetMap only has a point for "${place.display_name}", so this is a box around it.`);
    console.log('Reshape it to follow the real streets, roads or river edges of the area:');
  }
  console.log(`  "${name}": { "polygon": ${JSON.stringify(outline).replace(/,/g, ', ')} }`);
} catch (e) {
  console.log(`\nLocation lookup failed: ${e.message}`);
}

// Postcode districts inside the outline, sampled on a 3 x 3 grid, for "postcodeAreas".
if (outline) {
  try {
    const lats = outline.map((p) => p[0]);
    const lngs = outline.map((p) => p[1]);
    const counts = {};
    for (const fy of [0.2, 0.5, 0.8]) {
      for (const fx of [0.2, 0.5, 0.8]) {
        const lat = Math.min(...lats) + fy * (Math.max(...lats) - Math.min(...lats));
        const lng = Math.min(...lngs) + fx * (Math.max(...lngs) - Math.min(...lngs));
        const r = await (await get(`https://api.postcodes.io/postcodes?lat=${lat}&lon=${lng}&radius=500&limit=30`)).json();
        for (const p of r.result || []) counts[p.outcode] = (counts[p.outcode] || 0) + 1;
      }
    }
    const list = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    console.log('\nPostcode districts inside that outline (most common first; very small counts can be data errors):');
    console.log(`  ${list.map(([pc, n]) => `${pc} (${n})`).join(', ') || 'none found'}`);
    console.log(`  Add the ones that belong to this area to "postcodeAreas", e.g. "${list[0]?.[0] || 'SW4'}": "${name}".`);
  } catch (e) {
    console.log(`\nPostcode lookup failed: ${e.message}`);
  }
}
console.log('');
