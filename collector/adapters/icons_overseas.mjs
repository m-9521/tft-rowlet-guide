// Best-effort icon localisation for overseas sources (B).
// Builds key -> icon URL maps from snapshots already on disk (no page CDNs are linked by the site;
// files are copied into collector/icons-overseas/ and referenced via manifest.json).
//   units: op.gg card avatars + tactics face images
//   items: op.gg item icons + tactics item icons
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'icons-overseas');
fs.mkdirSync(path.join(OUT, 'units'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'items'), { recursive: true });

const s19 = fs.readFileSync(path.join(ROOT, 'raw', 'tactics', 's19_data.js'), 'utf8');
const data19 = JSON.parse(s19.match(/JSON\.parse\(`([\s\S]*?)`\)/)[1]);
const nameToKey = {};
for (const [k, v] of Object.entries(data19.units)) nameToKey[v.name] = k;

const unitUrl = {}, itemUrl = {};
const unesc = s => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

// op.gg (authoritative key + image pairing)
const opgg = fs.readFileSync(path.join(ROOT, 'raw', 'opgg', 'meta-trends-comps.html'), 'utf8');
for (const m of opgg.matchAll(/meta-trends\/champion\/(DA_[A-Za-z0-9_]+)\?(?:(?!meta-trends\/champion)[\s\S]){0,400}?src="(https:\/\/c-tft-api\.op\.gg[^"]+)"/g)) {
  if (!unitUrl[m[1]]) unitUrl[m[1]] = unesc(m[2]).replace(/&amp;/g, '&');
}
for (const m of opgg.matchAll(/meta-trends\/item\/(DA_[A-Za-z0-9_]+)\?(?:(?!meta-trends\/item)[\s\S]){0,400}?src="(https:\/\/c-tft-api\.op\.gg[^"]+)"/g)) {
  if (!itemUrl[m[1]]) itemUrl[m[1]] = unesc(m[2]);
}

// tactics face/item images (alt carries display name)
const dom = JSON.parse(fs.readFileSync(path.join(ROOT, 'raw', 'tactics', 'cards_dom.json'), 'utf8'));
for (const card of dom) {
  for (const u of card.units) {
    const key = nameToKey[unesc(u.name)];
    if (key && !unitUrl[key]) unitUrl[key] = u.src.replace(/w=\d+/, 'w=107');
  }
  for (const it of card.items) {
    const k = 'DA_' + it.name.replace(/[' ]/g, '');
    void k; // item key resolution below from src
  }
}
// tactics items: relate via src filename -> data19 item key (slug compare)
const itemBySlug = {};
for (const [k, v] of Object.entries(data19.items)) itemBySlug[v.name.toLowerCase().replace(/[^a-z0-9]/g, '')] = k;
for (const m of fs.readFileSync(path.join(ROOT, 'raw', 'tactics', 'team-compositions.html'), 'utf8').matchAll(/img\/items_s14\/(DA_[A-Za-z0-9_]+)\.png["'][^>]*alt="([^"]*)"/g)) {
  const key = m[1];
  if (!itemUrl[key]) itemUrl[key] = `https://ap.tft.tools/img/items_s14/${key}.png`;
}

// tftlabs uses Riot championKey names; map them to the DA_* key via normalised display names
const nameNorm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const keyByNorm = {};
for (const [k, v] of Object.entries(data19.units)) keyByNorm[nameNorm(v.name)] = k;
const toDA = k => {
  if (k.startsWith('DA_')) return k;
  const n = nameNorm(k);
  if (keyByNorm[n]) return keyByNorm[n];
  const cand = Object.keys(data19.units).find(x => nameNorm(x.replace(/^DA_/, '').replace(/19(_Indie)?$/, '')) === n);
  return cand || null;
};
const faceUrl = key => `https://ap.tft.tools/img/s99/face/da_${key.replace(/^DA_/, '').toLowerCase()}.jpg?w=107`;

const usedUnits = new Set(), usedItems = new Set();
for (const f of ['tactics.json', 'opgg.json', 'tftlabs.json']) {
  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'normalized', f), 'utf8'));
  for (const r of rows) {
    for (const u of r.roster) usedUnits.add(u.unit_key);
    for (const u of r.roster) for (const it of u.items) usedItems.add(it);
  }
}
const regFile = path.join(ROOT, 'normalized', 'opgg_regions.json');
if (fs.existsSync(regFile)) {
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  for (const r of reg.regions) for (const o of r.observations) {
    for (const u of o.roster) usedUnits.add(u.unit_key);
    for (const u of o.roster) for (const it of u.items) usedItems.add(it);
  }
}

const manifest = { generated_at: '2026-12-10T17:30:00+08:00', units: {}, items: {}, missing: { units: [], items: [] } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function grab(url, file) {
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 200) throw new Error('too small ' + buf.length);
      fs.writeFileSync(file, buf);
      return buf.length;
    } catch (e) { await sleep(400); }
  }
  return 0;
}

let okU = 0, okI = 0;
const unitFolder = {};
for (const srcKey of [...usedUnits].sort()) {
  const key = toDA(srcKey) || srcKey;
  const url = unitUrl[key] || (key.startsWith('DA_') ? faceUrl(key) : null);
  if (!url) { manifest.missing.units.push(srcKey); continue; }
  const ext = url.includes('.webp') ? 'webp' : url.includes('.png') ? 'png' : 'jpg';
  const rel = `units/${key}.${ext}`;
  const n = fs.existsSync(path.join(OUT, rel)) && fs.statSync(path.join(OUT, rel)).size > 200
    ? fs.statSync(path.join(OUT, rel)).size
    : await grab(url, path.join(OUT, rel));
  if (n > 0) { unitFolder[srcKey] = key; manifest.units[srcKey] = { key, file: rel, bytes: n, source_url: url }; okU++; }
  else manifest.missing.units.push(srcKey);
  await sleep(120);
}
for (const name of [...usedItems].sort()) {
  // resolve item key by name -> data19 key; else by matching normalized name in URLs
  let key = Object.entries(data19.items).find(([, v]) => v.name === name)?.[0];
  if (!key) key = Object.keys(itemUrl).find(k => data19.items[k] && data19.items[k].name === name);
  const url = key ? (itemUrl[key] || `https://ap.tft.tools/img/items_s14/${key}.png`) : null;
  if (!url) { manifest.missing.items.push(name); continue; }
  const ext = url.includes('.webp') ? 'webp' : url.includes('.png') ? 'png' : 'jpg';
  const rel = `items/${key}.${ext}`;
  const n = await grab(url, path.join(OUT, rel));
  if (n > 0) { manifest.items[name] = { key, file: rel, bytes: n, source_url: url }; okI++; } else manifest.missing.items.push(name);
  await sleep(120);
}
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1), 'utf8');
console.log('units ok', okU, 'missing', manifest.missing.units.length, '| items ok', okI, 'missing', manifest.missing.items.length);