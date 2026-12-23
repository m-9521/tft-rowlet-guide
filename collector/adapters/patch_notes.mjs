// 版本更新公告/热修采集：国服官网大版本 + 不停机更新公告 + Riot EN MID-PATCH UPDATES
// 产物：www/data/patch-notes.json (+ .gz)；本地缓存：collector/cache/patch_notes/cache.json
// 用法：
//   node adapters/patch_notes.mjs               # 联网增量更新（旧版本走缓存；只检查最新 2 个大版本 Riot 热修 + 国服热修列表）
//   node adapters/patch_notes.mjs --dry-run     # 零网络：仅读取缓存与现有产物，打印统计，不写文件
//   node adapters/patch_notes.mjs --refresh-riot # 强制重抓最近 2 个大版本的 Riot 页（默认也抓，抓失败保留缓存）
// 退出码：0=成功或已保留旧产物 fallback；1=无缓存且无旧产物可取

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(HERE, '..');
const SITE_ROOT = path.resolve(COLLECTOR, '..');
const WWW_DATA = path.join(SITE_ROOT, 'www', 'data');
const OUT_FILE = path.join(WWW_DATA, 'patch-notes.json');
const GZ_FILE = OUT_FILE + '.gz';
const MANIFEST_FILE = path.join(WWW_DATA, 'manifest.json');
const CACHE_DIR = path.join(COLLECTOR, 'cache', 'patch_notes');
const CACHE_FILE = path.join(CACHE_DIR, 'cache.json');
const CATALOG_FILES = [path.join(WWW_DATA, 'catalog.json'), path.join(SITE_ROOT, '..', 'tft-site-hex', 'www', 'data', 'catalog.json')];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const QQ_MAJOR_LIST = 'https://lol.qq.com/gicp/news/663/2/1983/';
const QQ_HOTFIX_API = 'https://apps.game.qq.com/cmc/zmMcnTargetContentList?r0=json&page=';
const QQ_HOTFIX_INFO = 'https://apps.game.qq.com/cmc/zmMcnContentInfo?r0=json&source=web_pc&type=0&docid=';
const RIOT_TAG_URL = 'https://teamfighttactics.leagueoflegends.com/en-us/news/tags/patch-notes/';
const RIOT_MAJOR_URL = (p) => `https://teamfighttactics.leagueoflegends.com/en-us/news/game-updates/teamfight-tactics-patch-${String(p).replace('.', '-')}/`;
const MAX_MAJORS = 12;
const PARSER_VERSION = 2;
const HOTFIX_TITLE_RE = /不停机更新|热更|平衡性/;
const PATCH_LETTERS = 'bcdefghijklmnopqrstuvwxyz';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');

const STATS = {
  requests: 0,
  warnings: [],
  failures: [],
  major_list_items: 0,
  majors_from_cache: 0,
  majors_fetched: 0,
  hotfix_list_scanned: 0,
  hotfix_candidates: 0,
  hotfix_fetched: 0,
  hotfix_from_cache: 0,
  riot_pages_fetched: 0,
  riot_pages_from_cache: 0,
  riot_blocks: 0,
  riot_blocks_matched: 0,
  riot_blocks_fallback: 0,
  fallback_preserved_old_output: false,
};

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readIf = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unique = (arr) => [...new Set(arr)];

// ---------------- HTTP ----------------
async function fetchBuffer(url, { encoding = 'utf-8', timeoutMs = 40000, retries = 2, headers = {} } = {}) {
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      STATS.requests++;
      const res = await fetch(url, {
        signal: ac.signal,
        redirect: 'follow',
        headers: { 'User-Agent': UA, 'Accept': '*/*', 'Referer': 'https://lol.qq.com/', ...headers },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      if (!res.ok) {
        const e = new Error(`HTTP ${res.status}`);
        e.status = res.status;
        throw e;
      }
      const text = encoding === 'gbk' ? new TextDecoder('gbk').decode(buf) : buf.toString(encoding);
      return { text, bytes: buf.length, status: res.status };
    } catch (e) {
      lastErr = e;
      if (i < retries) await sleep(600 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('fetch failed');
}

// ---------------- HTML DOM (tiny, dependency-free) ----------------
const ENTITY_MAP = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…',
  middot: '·', bull: '•', rarr: '→', larr: '←', rArr: '⇒', times: '×', divide: '÷',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', frac12: '½', frac14: '¼',
};
function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);?/g, (m, k) => {
    if (k[0] === '#') {
      const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      if (Number.isFinite(n)) { try { return String.fromCodePoint(n); } catch { return m; } }
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, k) ? ENTITY_MAP[k] : m;
  });
}
const VOID_TAGS = new Set(['img', 'br', 'meta', 'link', 'input', 'hr', 'source', 'wbr', 'area', 'base', 'col', 'embed', 'param', 'track']);
function parseDom(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const addText = (raw) => {
    if (!raw) return;
    const t = decodeEntities(raw);
    if (!t) return;
    const cur = top();
    const last = cur.children[cur.children.length - 1];
    if (last && last.tag === '#text') last.text += t;
    else cur.children.push({ tag: '#text', text: t });
  };
  const src = String(html || '');
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/([a-zA-Z0-9:-]+)\s*>|<([a-zA-Z0-9:-]+)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      const tag = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs = {};
      const attrStr = m[3] || '';
      const are = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let am;
      while ((am = are.exec(attrStr))) {
        attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '');
      }
      const node = { tag, attrs, children: [] };
      top().children.push(node);
      if (!VOID_TAGS.has(tag)) stack.push(node);
    } else if (m[4]) {
      addText(m[4]);
    }
  }
  return root;
}
function nodeText(node, { skipTags = new Set(), brNewline = true } = {}) {
  if (!node) return '';
  if (node.tag === '#text') return node.text;
  if (skipTags.has(node.tag)) return '';
  if (node.tag === 'br') return brNewline ? '\n' : ' ';
  if (node.tag === 'img' || node.tag === 'script' || node.tag === 'style') return '';
  let s = '';
  for (const ch of node.children) s += nodeText(ch, { skipTags, brNewline });
  return s;
}
function findAll(node, pred, out = []) {
  for (const ch of node.children || []) {
    if (ch.tag === '#text') continue;
    if (pred(ch)) out.push(ch);
    findAll(ch, pred, out);
  }
  return out;
}
function findByAttr(node, attr, val) {
  if (node.attrs && node.attrs[attr] === val) return node;
  for (const ch of node.children || []) {
    if (ch.tag === '#text') continue;
    const r = findByAttr(ch, attr, val);
    if (r) return r;
  }
  return null;
}
function cleanText(s) {
  return decodeEntities(String(s == null ? '' : s))
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\r/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*→\s*/g, ' → ')
    .replace(/\s*⇒\s*/g, ' → ')
    .replace(/\s*->\s*/g, ' → ')
    .replace(/\s*>>\s*/g, ' → ')
    .replace(/\s+([，。；：！？、）])/g, '$1')
    .trim();
}
function cleanChangeText(s) {
  let t = cleanText(s);
  t = t.replace(/^[●○■·•▪◦]\s*/, '');
  t = t.replace(/^[\s—–-]+/, '').trim();
  return t;
}
function stripBrackets(s) {
  let t = cleanText(s).replace(/^[【\[]\s*/, '').replace(/\s*[】\]]$/, '');
  return t.trim();
}
function cleanSubject(s) {
  let t = cleanText(s).replace(/\s*[\/／]\s*$/, '').replace(/\s*[：:]\s*$/, '').trim();
  if (/^【[\s\S]*】$/.test(t) || /^\[[\s\S]*\]$/.test(t)) t = t.slice(1, -1).trim();
  t = t.replace(/\s*[：:]\s*$/, '');
  return t.trim();
}
function splitBrLines(node) {
  return nodeText(node, { brNewline: true }).split('\n').map((x) => cleanText(x)).filter(Boolean);
}
function ownTextOf(li) {
  let s = '';
  for (const ch of li.children || []) {
    if (ch.tag === 'ul' || ch.tag === 'ol') continue;
    if (ch.tag === 'br') { s += '\n'; continue; }
    if (ch.tag === 'img') continue;
    if (ch.tag === '#text') { s += ch.text; continue; }
    s += ownTextOf(ch);
  }
  return s;
}
function directChildLists(node) {
  const out = [];
  const walk = (n) => {
    for (const ch of n.children || []) {
      if (ch.tag === '#text') continue;
      if (ch.tag === 'ul' || ch.tag === 'ol') { out.push(ch); continue; }
      if (ch.tag === 'li') { walk(ch); continue; }
      walk(ch);
    }
  };
  walk(node);
  return out;
}
const directLis = (ul) => (ul.children || []).filter((c) => c.tag === 'li');
function extractArticle(html) {
  const cleaned = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const dom = parseDom(cleaned);
  const art = findByAttr(dom, 'id', 'article');
  return { dom, article: art || dom };
}

// ---------------- catalog / aliases ----------------
const MANUAL_CN_ALIASES = {
  '酒桶': '古拉加斯', '羊刀': '鬼索的狂暴之刃', '大棒': '无用大棒', '大帽': '灭世者的死亡之帽',
  '帽子': '灭世者的死亡之帽', '法爆': '珠光护手', '无尽': '无尽之刃', '青龙刀': '朔极之矛',
  '饮血': '饮血剑', '巨杀': '巨人杀手', '轻语': '最后的轻语', '反曲弓': '反曲之弓',
  '反曲': '反曲之弓', '大剑': '暴风大剑', '眼泪': '女神之泪', '水滴': '女神之泪',
  '锁甲': '锁子甲', '斗篷': '负极斗篷', '腰带': '巨人腰带', '铲子': '金铲铲',
  '鬼书': '莫雷洛秘典', '正义': '正义之手', '正义之手': '正义之手', '泰坦': '泰坦的坚决',
  '日炎': '日炎斗篷', '龙牙': '巨龙之爪', '反甲': '棘刺背心', '板甲': '石像鬼石板甲',
  '蓝buff': '蓝霸符', '红buff': '红霸符', '男枪': '格雷福斯', '女枪': '厄运小姐',
  '卡牌': '崔斯特', '瞎子': '李青', '劲夫': '瑟提', '狐狸': '阿狸', '大头': '黑默丁格',
};
const EN_EXTRA = {
  "Kai'Sa": '卡莎', 'Kai’Sa': '卡莎', "K'Sante": '奎桑提', 'KSante': '奎桑提',
  'Nunu & Willump': '努努和威朗普', 'Nunu and Willump': '努努和威朗普', 'Nunu': '努努和威朗普',
  'Dr. Mundo': '蒙多医生', 'Twisted Fate': '崔斯特', 'Lee Sin': '李青', 'Renata Glasc': '烈娜塔·戈拉斯克',
  'Miss Fortune': '厄运小姐', 'Double Up': '双人作战', 'Mundo': '蒙多医生',
};
function normalizeCnKey(s) {
  return String(s || '').replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')').replace(/：/g, ':').trim();
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function loadCatalog() {
  let cat = null, used = null;
  for (const p of CATALOG_FILES) {
    try { if (fs.existsSync(p)) { cat = readJson(p); used = p; break; } } catch { /* ignore */ }
  }
  if (!cat) {
    STATS.warnings.push('catalog.json 不存在：英中名映射与别名将受限');
    cat = { units: {}, traits: {}, items: {}, augments: {} };
  }
  const maps = {
    unit: new Map(), trait: new Map(), item: new Map(), augment: new Map(),
    cnByKind: { unit: new Map(), trait: new Map(), item: new Map(), augment: new Map() },
    cnAny: new Map(), unitByKey: new Map(), traitByKey: new Map(), itemByKey: new Map(),
  };
  const addCn = (kind, meta) => {
    const k = normalizeCnKey(meta.cn);
    if (!k) return;
    const arr = maps.cnAny.get(k) || [];
    arr.push(meta); maps.cnAny.set(k, arr);
    if (!maps.cnByKind[kind].has(k)) maps.cnByKind[kind].set(k, meta);
  };
  const addEn = (en, meta) => {
    if (!en) return;
    const k = normalizeCnKey(en).toLowerCase();
    if (k && !maps.enMap.has(k)) maps.enMap.set(k, meta);
  };
  maps.enMap = new Map();
  const unitMetaByKey = new Map();
  for (const [key, u] of Object.entries(cat.units || {})) {
    const meta = { kind: 'unit', cn: u.name_cn, en: u.name_en || null, chessId: u.chessId, cost: u.cost, icon: u.icon, key };
    maps.unit.set(key, meta); unitMetaByKey.set(key, meta);
    if (u.chessId != null) maps.unitByKey.set(String(u.chessId), meta);
    addCn('unit', meta);
    if (u.name_en) {
      addEn(u.name_en, meta);
      addEn(u.name_en.replace(/([a-z])([A-Z])/g, '$1 $2'), meta);
    }
  }
  const traitMetaByKey = new Map();
  for (const [key, t] of Object.entries(cat.traits || {})) {
    const meta = { kind: 'trait', cn: t.name_cn, en: t.name_en || null, key, icon: t.icon };
    maps.trait.set(key, meta); traitMetaByKey.set(key, meta);
    addCn('trait', meta); addEn(t.name_en, meta);
  }
  const itemMetaByKey = new Map();
  for (const [key, it] of Object.entries(cat.items || {})) {
    if (!it.name_cn) continue;
    const meta = { kind: 'item', cn: it.name_cn, en: it.name_en || null, key: it.key || key, equipId: it.equipId, icon: it.icon };
    maps.item.set(meta.key, meta); itemMetaByKey.set(meta.key, meta);
    addCn('item', meta); addEn(it.name_en, meta);
  }
  const augMetaByKey = new Map();
  for (const [key, a] of Object.entries(cat.augments || {})) {
    if (!a.name_cn) continue;
    const meta = { kind: 'augment', cn: a.name_cn, en: a.name_en || null, key: a.hexId || key, img: a.img };
    maps.augment.set(meta.key, meta); augMetaByKey.set(meta.key, meta);
    addCn('augment', meta); addEn(a.name_en, meta);
  }
  // aliases: English / internal alias keys -> canonical CN
  const aliases = {};
  const addAlias = (k, v) => {
    const key = String(k || '').trim().toLowerCase();
    if (!key || !v) return;
    if (/^(da_|tft\d|tft_|tft\d*\s|__)/i.test(key)) return;
    if (key.length < 2) return;
    aliases[key] = v;
  };
  for (const [k, v] of Object.entries(MANUAL_CN_ALIASES)) aliases[k.toLowerCase()] = v;
  for (const [k, v] of Object.entries(EN_EXTRA)) aliases[k.toLowerCase()] = v;
  for (const meta of maps.cnAny.values()) {
    for (const m of meta) {
      if (m.en) aliases[m.en.toLowerCase()] = m.cn;
    }
  }
  for (const [k, v] of Object.entries(cat.unit_aliases || {})) {
    const m = unitMetaByKey.get(v);
    if (m) addAlias(k, m.cn);
  }
  for (const [k, v] of Object.entries(cat.trait_aliases || {})) {
    const m = traitMetaByKey.get(v);
    if (m) addAlias(k, m.cn);
  }
  for (const [k, v] of Object.entries(cat.item_aliases || {})) {
    const m = itemMetaByKey.get(v);
    if (m) addAlias(k, m.cn);
  }
  // English replacement patterns: build from aliases that contain Latin letters
  const enPairs = [];
  const seenEn = new Set();
  const pushEn = (phrase, cn) => {
    const raw = String(phrase || '').trim();
    if (!raw || !/[A-Za-z]/.test(raw)) return;
    if (/^(da_|tft\d|tft_|tft\d*\s)/i.test(raw)) return;
    const key = raw.toLowerCase();
    if (seenEn.has(key)) return;
    seenEn.add(key);
    enPairs.push({ raw, cn });
  };
  for (const [k, cn] of Object.entries(aliases)) pushEn(k, cn);
  for (const [k, v] of Object.entries(cat.unit_aliases || {})) {
    const m = unitMetaByKey.get(v); if (!m) continue;
    if (/[A-Za-z]/.test(k) && !/^(DA_|TFT)/i.test(k)) pushEn(k, m.cn);
  }
  for (const [k, v] of Object.entries(cat.trait_aliases || {})) {
    const m = traitMetaByKey.get(v); if (!m) continue;
    if (/[A-Za-z]/.test(k) && !/^(DA_|TFT)/i.test(k)) pushEn(k, m.cn);
  }
  enPairs.sort((a, b) => b.raw.length - a.raw.length);
  const enRegexes = enPairs.map(({ raw, cn }) => {
    let pat = escapeRe(raw).replace(/'/g, "['’]").replace(/ /g, '\\s+');
    const re = new RegExp(`(?<![A-Za-z0-9])${pat}(?![A-Za-z0-9])`, 'i');
    return { re, cn, raw };
  });
  // CN entity names sorted length desc for scanning
  const cnNames = [];
  for (const [k, metas] of maps.cnAny.entries()) {
    // choose representative; prefer unit/trait/item over augment for scanning
    const order = ['unit', 'trait', 'item', 'augment'];
    metas.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    if (k.length >= 2) cnNames.push({ key: k, cn: metas[0].cn, meta: metas[0] });
  }
  cnNames.sort((a, b) => b.key.length - a.key.length);
  maps.cnNames = cnNames;
  maps.aliases = aliases;
  maps.enPairs = enPairs;
  maps.enRegexes = enRegexes;
  maps.usedCatalog = used;
  maps.catalogGeneratedAt = (cat && cat.generated_at) || null;
  return maps;
}

function metaForSubject(subject, category, maps) {
  if (!subject) return null;
  const cleaned = cleanSubject(subject);
  if (!cleaned) return null;
  const prefer = {
    '羁绊': 'trait', '装备': 'item', '弈子': 'unit', '强化符文': 'augment',
  }[category] || null;
  const candidates = [];
  const tryKey = (s) => normalizeCnKey(s).toLowerCase();
  const lookupKind = (kind, q) => maps.cnByKind[kind].get(q) || null;
  const queries = [cleaned];
  const noParen = cleaned.replace(/[（(].*?[)）]/g, '').trim();
  if (noParen && noParen !== cleaned) queries.push(noParen);
  const colonBase = cleaned.split(/[：:]/)[0].trim();
  if (colonBase && colonBase !== cleaned) queries.push(colonBase);
  if (prefer) {
    for (const q of queries) { const m = lookupKind(prefer, normalizeCnKey(q)); if (m) return m; }
  }
  for (const kind of ['unit', 'trait', 'item', 'augment']) {
    if (kind === prefer) continue;
    for (const q of queries) { const m = lookupKind(kind, normalizeCnKey(q)); if (m) return m; }
  }
  // prefix match against entity names (e.g. 金币收集者(神器) / 五杀乐队和离子火花)
  for (const kind of ['unit', 'trait', 'item', 'augment']) {
    if (prefer && kind !== prefer) continue;
    for (const q of queries) {
      const key = normalizeCnKey(q);
      for (const [nameKey, meta] of maps.cnByKind[kind]) {
        if (nameKey.length >= 2 && key.startsWith(nameKey)) return meta;
      }
    }
  }
  // scan full string for any catalog name
  const hit = findCnEntities(cleaned, maps, 1);
  return hit.length ? hit[0].meta : null;
}
function findCnEntities(text, maps, limit = 5) {
  const key = normalizeCnKey(text);
  const out = [];
  const seen = new Set();
  for (const item of maps.cnNames) {
    if (item.key.length < 2) continue;
    if (key.includes(item.key) && !seen.has(item.meta.cn)) {
      seen.add(item.meta.cn); out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}
function compactMeta(meta) {
  if (!meta) return null;
  if (meta.kind === 'unit') return { kind: 'unit', chessId: meta.chessId, cost: meta.cost, icon: meta.icon || null };
  if (meta.kind === 'trait') return { kind: 'trait', key: meta.key, icon: meta.icon || null };
  if (meta.kind === 'item') return { kind: 'item', equipId: meta.equipId, icon: meta.icon || null };
  if (meta.kind === 'augment') return { kind: 'augment', img: meta.img || null };
  return null;
}
function translateEnNames(text, maps) {
  let s = String(text || '');
  let changed = false;
  for (const { re, cn } of maps.enRegexes) {
    if (re.test(s)) {
      s = s.replace(new RegExp(re.source, 'gi'), cn);
      changed = true;
    }
  }
  return { text: cleanText(s), changed };
}
function matchFirstEnEntity(text, maps) {
  let best = null;
  for (const { re, cn, raw } of maps.enRegexes) {
    const m = re.exec(text);
    if (m && m.index === 0) { return { raw: m[0], cn, index: 0, length: m[0].length }; }
    if (m && (!best || m.index < best.index || (m.index === best.index && m[0].length > best.length))) {
      best = { raw: m[0], cn, index: m.index, length: m[0].length };
    }
  }
  return best;
}

// ---------------- direction & entries ----------------
function directionOf(text) {
  const t = String(text || '');
  if (!t.includes('→')) return 'neutral';
  const parts = t.split('→');
  const l = parts[0], r = parts.slice(1).join('→');
  const nums = (s) => (s.match(/-?\d+(?:[.,]\d+)?/g) || []).map((x) => parseFloat(x.replace(/,/g, ''))).filter(Number.isFinite);
  const L = nums(l), R = nums(r);
  if (!L.length || !R.length) return 'neutral';
  const n = Math.min(L.length, R.length);
  for (let i = 0; i < n; i++) {
    if (R[i] > L[i]) return 'up';
    if (R[i] < L[i]) return 'down';
  }
  if (R[0] > L[0]) return 'up';
  if (R[0] < L[0]) return 'down';
  return 'neutral';
}
function makeChange(text, devNote = null) {
  const t = cleanChangeText(text);
  const c = { text: t, direction: directionOf(t) };
  void devNote;
  return c;
}
const GENERIC_SUBJECT_RE = /^(通用|系统机制|其他|双人作战|平衡性调整|版本要闻|新强化符文|新开场奇遇|已回归的奇遇|已移除的奇遇|已调整的奇遇|热修平衡)$/;
const SAID_GENERIC = new Set(['通用', '系统机制', '其他', '平衡性调整']);

function extractSubjectFromText(text, category, maps) {
  const cleaned = cleanText(text);
  const brackets = [...cleaned.matchAll(/【([^】]{1,30})】/g)].map((m) => m[1].trim()).filter((b) => b && !/^\d+$/.test(b));
  for (const b of brackets) {
    const meta = metaForSubject(b, category, maps);
    if (meta) return meta.cn;
  }
  if (brackets.length) return brackets[0];
  const hits = findCnEntities(cleaned, maps, 6);
  if (hits.length) return hits[0].cn;
  return '通用';
}

function splitSubjectChange(text, category, maps) {
  // returns {subject, change} for flat bullet lines
  const raw = cleanChangeText(text);
  if (!raw) return null;
  const prefer = { '羁绊': 'trait', '装备': 'item', '弈子': 'unit', '强化符文': 'augment' }[category] || null;
  const meta = metaForSubject(raw, category, maps);
  const arrow = raw.includes('→');
  if (arrow) {
    // 3星【X】技能伤害：...
    let m = raw.match(/^(\d+星)【([^】]+)】(.*)$/);
    if (m) {
      const subj = m[2].trim();
      return { subject: subj, change: `${m[1]}${cleanChangeText(m[3])}` };
    }
    m = raw.match(/^【([^】]+)】(.*)$/);
    if (m) {
      const subj = m[1].trim();
      let rest = cleanChangeText(m[2]).replace(/^[：:]\s*/, '');
      if (!rest) rest = raw;
      return { subject: subj, change: rest };
    }
    // longest catalog name prefix (e.g. 金币收集者(神器)金币几率：...)
    for (const item of maps.cnNames) {
      if (item.key.length < 2) continue;
      const normRaw = normalizeCnKey(raw);
      if (normRaw.startsWith(item.key)) {
        // find actual prefix length in raw: approximate by locating name text
        const pos = raw.replace(/\s+/g, '').toLowerCase().indexOf(item.key.toLowerCase());
        if (pos === 0) {
          let idx = 0, seen = 0;
          const compactTarget = item.key.length;
          for (let i = 0; i < raw.length; i++) {
            if (/\s/.test(raw[i])) continue;
            seen++; idx = i + 1;
            if (seen >= compactTarget) break;
          }
          let rest = raw.slice(idx).replace(/^[（(][^）)]{0,8}[）)]/, '').trim();
          // 保留 (神器) 之类后缀在 subject 上
          const suffixMatch = raw.slice(idx).match(/^[（(][^）)]{0,8}[）)]/);
          const subject = suffixMatch ? raw.slice(0, idx) + suffixMatch[0] : raw.slice(0, idx);
          rest = rest.replace(/^[：:]\s*/, '');
          if (rest) return { subject: subject.trim(), change: rest };
        }
      }
    }
    const colonIdx = raw.indexOf('：');
    if (colonIdx > 0 && colonIdx <= 18) {
      const subj = raw.slice(0, colonIdx).replace(/[（(].*?[)）]$/, '').trim();
      const rest = raw.slice(colonIdx + 1).trim();
      if (subj && rest) return { subject: subj, change: rest };
    }
    return { subject: meta ? meta.cn : extractSubjectFromText(raw, category, maps), change: raw };
  }
  // no arrow: bracket prefix `【合奏】：...`
  let m = raw.match(/^【([^】]+)】[：:]\s*(.+)$/);
  if (m) return { subject: m[1].trim(), change: cleanChangeText(m[2]).replace(/^[：:]\s*/, '') };
  if (raw.includes('：')) {
    const idx = raw.indexOf('：');
    const head = raw.slice(0, idx).trim();
    const rest = raw.slice(idx + 1).trim();
    if (head.length <= 16 && rest && !/[。！？；]/.test(head)) return { subject: head.replace(/^【|】$/g, ''), change: rest };
  }
  return { subject: meta ? meta.cn : extractSubjectFromText(raw, category, maps), change: raw };
}

// ---------------- generic nested list parsing ----------------
const GROUP_LABEL_RE = /^(新强化符文|棱彩任务|英雄强化符文|强化符文|弈子|神器|光明武器|装备|羁绊|奇遇|开场奇遇|系统改动|大型改动|小型改动|双人作战|BUG修复|回归|新开场奇遇|已回归的奇遇|已移除的奇遇|已调整的奇遇|\d费|3星\d费|\d费弈子|\d+费及以上弈子?|【XXX之环】与【XXX之冕】(符文)?|【XXX之环】与【XXX之冕】)$/;
function isGroupLabel(own) {
  const t = cleanSubject(own);
  return !t || GROUP_LABEL_RE.test(t);
}
function collectDescendantChanges(ul, prefix) {
  const out = [];
  for (const li of directLis(ul)) {
    const own = cleanSubject(ownTextOf(li));
    const lists = directChildLists(li);
    if (lists.length) {
      const nextPrefix = own ? prefix.concat([own.replace(/[：:]$/g, '')]) : prefix;
      out.push(...collectDescendantChanges(lists[0], nextPrefix));
    } else {
      const txt = cleanGroupLeafText(ownTextOf(li));
      if (!txt) continue;
      const full = prefix.length ? `${prefix.join('：')}：${txt}` : txt;
      out.push(makeChange(full));
    }
  }
  return out;
}
function cleanGroupLeafText(s) {
  let t = cleanText(s);
  t = t.replace(/^[●○■·•▪◦]\s*/, '').replace(/\s*[\/／]\s*$/, '');
  return t;
}

function makeFlatEntry(text, categoryCtx, maps, groupPath, defaultSubject) {
  const raw = cleanChangeText(text);
  if (!raw) return null;
  const category = categoryCtx || '其他';
  if (category === 'BUG修复') {
    return { subject: extractSubjectFromText(raw, category, maps), changes: [makeChange(raw)] };
  }
  const sp = splitSubjectChange(raw, category, maps);
  if (sp) return { subject: sp.subject || defaultSubject || '通用', changes: [makeChange(sp.change)] };
  return { subject: defaultSubject || extractSubjectFromText(raw, category, maps), changes: [makeChange(raw)] };
}

function parseNestedEntries(ul, category, maps, groupPath = [], ctx = {}) {
  const entries = [];
  for (const li of directLis(ul)) {
    const own = cleanSubject(ownTextOf(li));
    const lists = directChildLists(li);
    if (!lists.length) {
      const e = makeFlatEntry(ownTextOf(li), category, maps, groupPath, groupPath[groupPath.length - 1] || null);
      if (e) entries.push({ ...e, _groupPath: groupPath.slice() });
      continue;
    }
    const childUl = lists[0];
    const childLis = directLis(childUl);
    const nestedDepth = childLis.some((l) => directChildLists(l).length > 0);
    if (isGroupLabel(own)) {
      const label = cleanSubject(own) || '';
      const nextPath = label ? groupPath.concat([label]) : groupPath;
      entries.push(...parseNestedEntries(childUl, category, maps, nextPath, ctx));
    } else if (!nestedDepth) {
      const subj = own;
      const changes = [];
      for (const cl of childLis) {
        const clists = directChildLists(cl);
        if (clists.length) {
          changes.push(...collectDescendantChanges(cl, []));
        } else {
          const txt = cleanGroupLeafText(ownTextOf(cl));
          if (txt) changes.push(makeChange(txt));
        }
      }
      if (changes.length) entries.push({ subject: subj, changes, _groupPath: groupPath.slice() });
    } else {
      // subject with sub-grouped changes (e.g. 真实伤害 → B面 / 大触打击乐 → 金币产出)
      const changes = collectDescendantChanges(childUl, []);
      if (changes.length) entries.push({ subject: own, changes, _groupPath: groupPath.slice() });
    }
  }
  return entries;
}

function parseFlatListEntries(ul, category, maps, ctx) {
  const entries = [];
  const lis = directLis(ul);
  const hasNested = lis.some((l) => directChildLists(l).length > 0);
  if (hasNested) return parseNestedEntries(ul, category, maps, [], ctx);
  for (const li of lis) {
    const raw = cleanChangeText(ownTextOf(li));
    if (!raw) continue;
    if (category === 'BUG修复') {
      entries.push({ subject: extractSubjectFromText(raw, category, maps), changes: [makeChange(raw)] });
    } else if (ctx.combineSubject && ctx.combineSubject !== '__none__') {
      const subj = ctx.combineSubject;
      entries.push({ subject: subj, changes: [makeChange(raw)] });
    } else {
      const e = makeFlatEntry(raw, category, maps, [], ctx.defaultSubject || null);
      if (e) entries.push(e);
    }
  }
  return entries;
}

function assignDevNotes(entries, noteParagraphs) {
  if (!entries || !entries.length) return [];
  const leftovers = [];
  const normalized = [];
  for (const n of noteParagraphs) {
    const t = cleanText(n);
    if (t) normalized.push(t);
  }
  for (let text of normalized) {
    // 1) prefix before colon matches entry subject or subject appears in prefix
    const ci = text.search(/[：:]/);
    let matched = false;
    if (ci > 0) {
      const prefix = text.slice(0, ci).replace(/^【|】$/g, '').trim();
      if (prefix.length <= 28 && !/[。！？；，]/.test(prefix)) {
        for (const e of entries) {
          const s = cleanSubject(e.subject);
          if (!s || SAID_GENERIC.has(s) || s === '通用') continue;
          const sBase = s.replace(/[（(].*?[)）]/g, '').trim();
          if (!sBase) continue;
          if (prefix.includes(sBase) || sBase.includes(prefix)) {
            e.dev_note = e.dev_note ? `${e.dev_note} ${text}` : text;
            matched = true;
          }
        }
      }
    }
    if (matched) continue;
    // 2) text begins with 【subject】 or subject：...
    for (const e of entries) {
      const s = cleanSubject(e.subject);
      if (!s || SAID_GENERIC.has(s)) continue;
      const sBase = s.replace(/[（(].*?[)）]/g, '').trim();
      if (!sBase) continue;
      if (text.startsWith('【' + sBase) || text.startsWith(sBase + '：') || text.startsWith(sBase + ':')) {
        e.dev_note = e.dev_note ? `${e.dev_note} ${text}` : text;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    leftovers.push(text);
  }
  const meaningful = entries.filter((e) => !SAID_GENERIC.has(cleanSubject(e.subject)));
  if (leftovers.length) {
    if (meaningful.length === 1 && !meaningful[0].dev_note) meaningful[0].dev_note = leftovers.join(' ');
    else if (entries.length === 1 && !entries[0].dev_note) entries[0].dev_note = leftovers.join(' ');
  }
  return leftovers;
}

// ---------------- QQ major parsing ----------------
function mapRawHeading(top, sub) {
  const s = cleanText(sub || '');
  const t = cleanText(top || '');
  const cat0 = { category: '其他', type: s || t || '其他' };
  if (/BUG修复|已知问题/.test(t) || /BUG修复/.test(s)) {
    if (/已知问题/.test(t) || /已知问题/.test(s)) return { category: '系统机制', type: '已知问题', rawGroup: t };
    return { category: 'BUG修复', type: 'BUG修复', rawGroup: t };
  }
  if (/^小型改动/.test(t)) return { category: '__SMALL__', type: s || '小型改动', rawGroup: t };
  if (/^双人作战/.test(t)) return { category: '双人作战', type: s || '双人作战', rawGroup: t };
  if (s) {
    if (/^已?(回归|调整|移除)?的?强化符文/.test(s) || /^新强化符文/.test(s)) return { category: '强化符文', type: s, rawGroup: t };
    if (/^已?(回归|调整|移除)?的?神器/.test(s) || /^光明武器/.test(s) || /^装备/.test(s)) return { category: '装备', type: s, rawGroup: t };
    if (/^羁绊/.test(s)) return { category: '羁绊', type: s, rawGroup: t };
    if (/^弈子/.test(s)) { const m = s.match(/：?\s*(1费|2费|3费|4费|5费及以上)/); return { category: '弈子', type: m ? m[1] : s.replace(/^弈子[：:]\s*/, ''), rawGroup: t }; }
  }
  if (/^个性化道具/.test(t) || /个性化道具/.test(t)) return { category: '__SKIP__', type: t, rawGroup: t };
  if (/^(系统改动)/.test(t)) {
    if (/开场奇遇/.test(s)) return { category: '开场奇遇', type: '开场奇遇', rawGroup: t };
    return { category: '系统机制', type: s || '系统机制', rawGroup: t };
  }
  if (/^大型改动/.test(t) || /^小型改动/.test(t)) {
    if (/开场奇遇|^奇遇$/.test(s)) return { category: '开场奇遇', type: s, rawGroup: t };
    if (/^羁绊/.test(s)) return { category: '羁绊', type: '羁绊', rawGroup: t };
    if (/^弈子/.test(s)) {
      const m = s.match(/：?\s*(1费|2费|3费|4费|5费及以上)/);
      const type = m ? m[1] : (s.replace(/^弈子[：:]\s*/, '') || '弈子');
      return { category: '弈子', type, rawGroup: t };
    }
    if (/^强化符文/.test(s)) return { category: '强化符文', type: '强化符文', rawGroup: t };
    if (/^装备/.test(s)) return { category: '装备', type: '装备', rawGroup: t };
    if (/^神器/.test(s)) return { category: '装备', type: '神器', rawGroup: t };
    if (/^光明武器/.test(s)) return { category: '装备', type: '光明武器', rawGroup: t };
    return { category: '其他', type: s || '其他', rawGroup: t };
  }
  return cat0;
}

function parseQqMajorDetail(html, meta, maps) {
  const { article } = extractArticle(html);
  const nodes = article.children || [];
  const sections = [];
  let cur = null; // { rawGroup, rawSub, info, nodes: [] }
  let rawGroup = '';
  let rawSub = '';
  let started = false;
  const GAMEPLAY_H3 = /^(系统改动|大型改动|小型改动|双人作战|BUG修复|已知问题)/;
  const flushCur = () => {
    if (!cur) return;
    const info = mapRawHeading(cur.rawGroup, cur.rawSub);
    if (info.category === '__SKIP__') { cur = null; return; }
    const built = buildMajorSection(cur.nodes, info, maps);
    for (const sec of built) {
      if (sec.entries && sec.entries.length) sections.push(sec);
    }
    cur = null;
  };
  for (const node of nodes) {
    if (node.tag === '#text') continue;
    if (node.tag === 'h3') {
      flushCur();
      rawSub = '';
      const h3t = cleanText(nodeText(node, { skipTags: new Set(['img']) }));
      if (!started) {
        if (!GAMEPLAY_H3.test(h3t)) { cur = null; continue; }
        started = true;
      }
      rawGroup = h3t;
      // 单 h3 作为分节（BUG修复 / 双人作战 / 小型改动）时也开启 cur，后续内容挂到它下面
      cur = { rawGroup, rawSub: '', nodes: [] };
    } else if (node.tag === 'h4') {
      if (!started) continue;
      flushCur();
      rawSub = cleanText(nodeText(node, { skipTags: new Set(['img']) }));
      cur = { rawGroup, rawSub, nodes: [] };
    } else if (node.tag === 'h2') {
      flushCur();
    } else if (cur) {
      cur.nodes.push(node);
    }
  }
  flushCur();
  return sections;
}

function buildMajorSection(nodes, info, maps) {
  const { category, type } = info;
  if (category === '__SMALL__') {
    return buildSmallChangesSection(nodes, maps);
  }
  if (category === '其他' && !/系统|机制|奇遇|双人|BUG/.test(type)) {
    // 仍保留可解析的条目，但避免纯宣传/无关板块：只在存在结构化条目时保留
  }
  const entries = [];
  const notes = [];
  const catForParse = category;
  // collect blocks with lookahead
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node || node.tag === '#text' || node.tag === 'img') continue;
    if (node.tag === 'blockquote') {
      const ps = findAll(node, (n) => n.tag === 'p');
      if (ps.length) for (const p of ps) { const t = cleanText(nodeText(p)); if (t) notes.push(t); }
      else { const t = cleanText(nodeText(node)); if (t) notes.push(t); }
      continue;
    }
    if (node.tag === 'p') {
      const rawText = cleanText(nodeText(node, { skipTags: new Set(['img']) }));
      const hasImg = findAll(node, (n) => n.tag === 'img').length > 0;
      if (!rawText && !hasImg) continue;
      // unit-style p with img + 【name】 + <br> changes
      if (hasImg && /【[^】]+】/.test(rawText)) {
        const lines = splitBrLines(node).map((x) => x.replace(/^【([^】]+)】/, '【$1】'));
        // first line might contain subject and change if no br
        const merged = [];
        for (const ln of lines) merged.push(ln);
        let subj = '';
        let restLines = [];
        if (merged.length && /^【[^】]+】/.test(merged[0])) {
          subj = cleanSubject(merged[0]);
          // first line may be 【name】only, or 【name】 + something
          const after = merged[0].replace(/^【[^】]+】\s*/, '');
          if (after) restLines.push(after);
          restLines.push(...merged.slice(1));
        } else {
          const m = merged.join(' ').match(/【([^】]+)】/);
          if (m) { subj = m[1]; }
          restLines = merged;
        }
        if (subj) {
          const changes = [];
          // combine label-only lines ending with ： with next
          for (let k = 0; k < restLines.length; k++) {
            let ln = cleanChangeText(restLines[k]);
            if (!ln) continue;
            if (/[：:]$/.test(ln) && k + 1 < restLines.length) { ln = ln + cleanChangeText(restLines[k + 1]); k++; }
            changes.push(makeChange(ln));
          }
          if (changes.length) entries.push({ subject: subj, changes });
          continue;
        }
      }
      const next = nodes[i + 1];
      const next2 = nodes[i + 2];
      const isLabel = /[：:]\s*$/.test(rawText) || (rawText.length <= 12 && next && next.tag === 'ul');
      const nextIsUl = next && next.tag === 'ul';
      const nextIsP = next && next.tag === 'p';
      const next2IsUl = next2 && next2.tag === 'ul';
      // bracketed subject p + ul (19.1 装备/光明武器/强化符文)
      if (nextIsUl && /^【[^】]+】[：:]?$/.test(rawText)) {
        const subj = cleanSubject(rawText).replace(/[：:]\s*$/, '');
        const lis = directLis(next);
        const nested = lis.some((l) => directChildLists(l).length > 0);
        if (!nested) {
          let weStartedSubject = subj;
          let curChanges = [];
          let curEntry = null;
          const pushCur = () => {
            if (curEntry && curEntry.changes.length) entries.push(curEntry);
            curEntry = null;
          };
          curEntry = { subject: weStartedSubject, changes: curChanges };
          for (const li of lis) {
            const lt = cleanChangeText(ownTextOf(li));
            if (!lt) continue;
            // pure bracketed subject used as separator (19.1 圣盾使的誓约 → 【水银】)
            if (/^【[^】]+】$/.test(lt)) {
              pushCur();
              curEntry = { subject: stripBrackets(lt), changes: [] };
              continue;
            }
            curEntry.changes.push(makeChange(lt));
          }
          pushCur();
          i++; // consume ul
          continue;
        } else {
          const subEntries = parseNestedEntries(next, catForParse, maps, [], {});
          if (subEntries.length) {
            // tag group with subject
            entries.push(...subEntries.map((e) => ({ ...e, subject: e.subject || subj })));
          }
          i++;
          continue;
        }
      }
      // label p + optional intro p + flat ul: 每次升级所需经验值： / PVE： / 高级贷款 etc
      if (isLabel && (nextIsUl || (nextIsP && next2IsUl && /[：:]\s*$/.test(rawText)))) {
        const labelRaw = cleanSubject(rawText.replace(/[：:]\s*$/, ''));
        let intro = null;
        let ulNode = null;
        if (nextIsUl) ulNode = next;
        else { intro = cleanText(nodeText(next)); ulNode = next2; }
        if (labelRaw || intro) {
          const lis = directLis(ulNode);
          const nested = lis.some((l) => directChildLists(l).length > 0);
          if (nested) {
            const sub = parseNestedEntries(ulNode, catForParse, maps, [], {});
            if (labelRaw && labelRaw.length <= 14) for (const e of sub) e.dev_note = e.dev_note ? `${e.dev_note} ${intro || ''}`.trim() : (intro || null);
            entries.push(...sub);
          } else if (/^(回归|已回归的奇遇)$/.test(labelRaw) && lis.length && lis.every((l) => /^【[^】]+】$/.test(cleanChangeText(ownTextOf(l))))) {
            for (const li of lis) {
              const subj = stripBrackets(cleanChangeText(ownTextOf(li)));
              entries.push({ subject: subj, changes: [makeChange(labelRaw)] });
            }
          } else {
            const subj = labelRaw && labelRaw.length <= 16 && !/以下/.test(labelRaw) ? labelRaw : (type || category || '通用');
            const changes = [];
            for (const li of lis) {
              const lt = cleanChangeText(ownTextOf(li));
              if (lt) changes.push(makeChange(lt));
            }
            if (changes.length || intro) entries.push({ subject: subj, dev_note: intro || null, changes: changes.length ? changes : [] });
          }
        }
        i += nextIsUl ? 1 : 2;
        continue;
      }
      // short label p followed by nested ul entries (e.g. 新开场奇遇： / 已回归的奇遇：)
      if (nextIsUl && isLabel) {
        const label = cleanSubject(rawText.replace(/[：:]\s*$/, ''));
        const sub = parseNestedEntries(next, catForParse, maps, [], {});
        entries.push(...sub.map((e) => ({ ...e, _groupPath: e._groupPath || [] })));
        void label;
        i++;
        continue;
      }
      // standard paragraph: entry or note
      if (category === 'BUG修复') {
        entries.push({ subject: extractSubjectFromText(rawText, category, maps), changes: [makeChange(rawText)] });
      } else {
        // Paragraph could be standalone change (e.g. 19.1 强化符文 对于【拳击课程】...)
        const sp = splitSubjectChange(rawText, category, maps);
        if (sp && sp.change && sp.change !== rawText && sp.subject && !SAID_GENERIC.has(sp.subject) && rawText.length > 12) {
          entries.push({ subject: sp.subject, changes: [makeChange(sp.change)] });
        } else if (rawText.length > 0) {
          notes.push(rawText);
        }
      }
      continue;
    }
    if (node.tag === 'ul' || node.tag === 'ol') {
      const lis = directLis(node);
      const nested = lis.some((l) => directChildLists(l).length > 0);
      if (nested) {
        entries.push(...parseNestedEntries(node, catForParse, maps, [], {}));
      } else if (category === 'BUG修复') {
        for (const li of lis) {
          const raw = cleanChangeText(ownTextOf(li));
          if (raw) entries.push({ subject: extractSubjectFromText(raw, category, maps), changes: [makeChange(raw)] });
        }
      } else if (category === '系统机制' || category === '开场奇遇' || category === '双人作战' || category === '其他') {
        for (const li of lis) {
          const raw = cleanChangeText(ownTextOf(li));
          if (!raw) continue;
          const subj = extractSubjectFromText(raw, category, maps);
          entries.push({ subject: subj !== '通用' ? subj : (type || category || '通用'), changes: [makeChange(raw)] });
        }
      } else {
        const e = parseFlatListEntries(node, catForParse, maps, {});
        entries.push(...e);
      }
      continue;
    }
    // other nodes: ignore images/tables text? parse strong/p standalone paragraphs
    if (node.tag === 'p' || node.tag === 'div') {
      const t = cleanText(nodeText(node));
      if (t) notes.push(t);
    }
  }
  // assign dev notes: blockquote paragraphs already in notes; but notes also contains standalone paragraphs that may be changes (kept separate)
  const leftover = assignDevNotes(entries, notes);
  const section = { category, type };
  const bqNotes = notes.filter((n) => !leftover.includes(n));
  // Only keep section-level dev_note from blockquote-like intro paragraphs when not attached;
  if (!entries.length && notes.length) return [];
  if (category === '其他' && (type === '其他' || type === '版本要闻')) return [];
  for (const e of entries) {
    delete e._groupPath;
    if (e.changes && e.changes.length) e.changes = e.changes.filter((c) => c && c.text);
  }
  const cleanEntries = entries.filter((e) => e.changes && e.changes.length)
    .filter((e) => !(e.subject === '已移除的奇遇' && e.changes.every((c) => c.text === '没有奇遇')));
  if (!cleanEntries.length) return [];
  if (category === '其他') return [];
  // move section-level generic intro to first entry? keep extra section note only if meaningful
  const out = { category, type, entries: cleanEntries };
  return [out];
}

function buildSmallChangesSection(nodes, maps) {
  const all = [];
  let notes = [];
  for (const node of nodes) {
    if (!node || node.tag === '#text') continue;
    if (node.tag === 'blockquote') {
      const t = cleanText(nodeText(node));
      if (t) notes.push(t);
      continue;
    }
    if (node.tag === 'ul' || node.tag === 'ol') {
      all.push(...parseNestedEntries(node, '小型改动', maps, [], {}));
    } else if (node.tag === 'p') {
      const hasImg = findAll(node, (n) => n.tag === 'img').length > 0;
      if (!hasImg) { const t = cleanText(nodeText(node)); if (t) notes.push(t); }
    }
  }
  // bucket by group path
  const buckets = new Map();
  const bucketFor = (gp) => {
    const pathStr = gp.join(' / ');
    let cat = '其他', type = '小型改动';
    if (/强化符文|之环|之冕/.test(pathStr)) { cat = '强化符文'; type = '小型改动'; }
    else if (/弈子/.test(pathStr)) {
      cat = '弈子';
      const last = gp[gp.length - 1] || '';
      type = /费/.test(last) ? last : '小型改动';
    } else if (/装备|神器/.test(pathStr)) { cat = '装备'; type = '小型改动'; }
    else if (/羁绊/.test(pathStr)) { cat = '羁绊'; type = '小型改动'; }
    else if (/强化符文/.test(pathStr)) { cat = '强化符文'; type = '小型改动'; }
    const key = cat + '||' + type;
    if (!buckets.has(key)) buckets.set(key, { category: cat, type, entries: [] });
    return buckets.get(key);
  };
  for (const e of all) {
    const gp = e._groupPath || [];
    const b = bucketFor(gp);
    delete e._groupPath;
    b.entries.push(e);
  }
  const sections = [];
  for (const b of buckets.values()) {
    if (!b.entries.length) continue;
    // assign generic notes to single-entry buckets only
    assignDevNotes(b.entries, notes);
    b.entries = b.entries.filter((e) => e.changes && e.changes.length);
    if (b.entries.length) sections.push(b);
  }
  return sections;
}

// ---------------- QQ list / hotfix ----------------
function parseQqMajorList(html) {
  const { dom } = extractArticle(html);
  const anchors = findAll(dom, (n) => n.tag === 'a' && /\/gicp\/news\/662\/\d+\.html/.test(n.attrs.href || ''));
  const out = [];
  const seen = new Set();
  for (const a of anchors) {
    const title = cleanText(nodeText(a));
    if (!title.includes('云顶之弈版本更新公告')) continue;
    const pm = title.match(/^(\d+\.\d+)(?:\+\d+)?\s*云顶之弈版本更新公告/);
    if (!pm) continue;
    const patch = pm[1];
    if (seen.has(patch)) continue;
    seen.add(patch);
    let href = a.attrs.href || '';
    if (href.startsWith('//')) href = 'https:' + href;
    else if (href.startsWith('/')) href = 'https://lol.qq.com' + href;
    out.push({ patch, title, url: href });
  }
  return out;
}

function parseQqMajorDate(html) {
  const m = html.match(/class="art-time"[^>]*data="([^"]+)"/) || html.match(/class="art-time"[^>]*>\s*(\d{4}-\d{2}-\d{2})/);
  return m ? m[1].slice(0, 10) : null;
}
function parseQqMajorTitle(html) {
  const m = html.match(/<h1[^>]*class="art-tit"[^>]*>([\s\S]*?)<\/h1>/);
  return m ? cleanText(m[1].replace(/<[^>]+>/g, '')) : null;
}

function parseCmcHotfixList(json) {
  const res = (json && json.data && json.data.result) || [];
  return res.map((r) => ({
    newsId: r.iNewsId || null,
    docId: r.iDocID || r.iDocId || r.iNewsId || null,
    title: cleanText(r.sTitle || ''),
    created: String(r.sCreated || r.sIdxTime || ''),
    published_at: String(r.sCreated || r.sIdxTime || '').slice(0, 10),
    url: r.iDocID ? `https://lol.qq.com/news/detail.shtml?docid=${r.iDocID}` : (r.sRedirectURL || ''),
  })).filter((x) => x.docId && x.title);
}

function cleanHotfixHeading(text) {
  return cleanText(text).replace(/^[【\[]|[】\]]$/g, '').replace(/[：:]\s*$/, '').trim();
}
function hotfixHeadingInfo(heading) {
  const h = cleanText(heading);
  if (/^羁绊$/.test(h)) return { category: '羁绊', type: '热修平衡' };
  if (/^(平衡性调整|平衡调整)$/.test(h)) return { category: '__BALANCE__', type: '热修平衡' };
  if (/^BUG修复|^BUG 修复/.test(h) || /BUG修复/.test(h)) return { category: 'BUG修复', type: 'BUG修复' };
  if (/^强化符文|^海克斯/.test(h)) return { category: '强化符文', type: '强化符文' };
  if (/^装备|^神器/.test(h)) return { category: '装备', type: '装备' };
  let m = h.match(/^(1费|2费|3费|4费|5费及以上)(弈子|英雄)?$/);
  if (m) return { category: '弈子', type: m[1] };
  m = h.match(/^(\d费及以上弈子?|\d费弈子?)$/);
  if (m) return { category: '弈子', type: m[1].replace(/弈子?/g, '') };
  return null;
}

function parseQqHotfixContent(contentHtml, record, maps) {
  const cleaned = String(contentHtml || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const dom = parseDom(cleaned);
  // paragraphs in order
  const paras = findAll(dom, (n) => n.tag === 'p');
  const lines = [];
  for (const p of paras) {
    const t = cleanText(nodeText(p));
    if (!t) continue;
    const strong = findAll(p, (n) => n.tag === 'strong').length > 0;
    lines.push({ text: t, strong });
  }
  // also handle top-level text/li if no p
  const rawSections = [];
  let cur = null;
  for (const ln of lines) {
    if (/^亲爱的召唤师/.test(ln.text) || /^感谢您对《英雄联盟》/.test(ln.text)) continue;
    const hinfo = hotfixHeadingInfo(ln.text);
    if (hinfo && (ln.strong || ln.text.length <= 10)) {
      cur = { heading: ln.text, info: hinfo, lines: [] };
      rawSections.push(cur);
      continue;
    }
    // 1204: headings inside strong span may be plain text with strong inherited? strong detection above
    if (!cur) {
      // 平衡性调整 heading might be detected by exact text even if strong nested weird
      const hi = hotfixHeadingInfo(ln.text);
      if (hi && ln.text.length <= 12) { cur = { heading: ln.text, info: hi, lines: [] }; rawSections.push(cur); continue; }
      cur = { heading: '', info: { category: '系统机制', type: '热修说明' }, lines: [] };
      rawSections.push(cur);
    }
    cur.lines.push(ln.text);
  }
  const sections = [];
  for (const rs of rawSections) {
    const cat = rs.info.category;
    if (cat === '__BALANCE__') {
      const entries = [];
      for (const line of rs.lines) {
        if (!/^[·•●○■▪◦]/.test(line)) continue;
        const raw = cleanChangeText(line);
        if (!raw) continue;
        const sp = splitSubjectChange(raw, '其他', maps);
        if (!sp) continue;
        const meta = metaForSubject(sp.subject, '其他', maps);
        const inferred = meta ? ({ unit: '弈子', trait: '羁绊', item: '装备', augment: '强化符文' }[meta.kind] || '其他') : '其他';
        entries.push({ subject: sp.subject, changes: [makeChange(sp.change)], _inferredCat: inferred });
      }
      if (!entries.length) continue;
      const buckets = new Map();
      for (const e of entries) {
        const c = e._inferredCat || '其他';
        const type = c === '其他' ? '热修平衡' : '热修平衡';
        const key = c + '||' + type;
        if (!buckets.has(key)) buckets.set(key, { category: c, type, entries: [] });
        delete e._inferredCat;
        buckets.get(key).entries.push(e);
      }
      for (const b of buckets.values()) sections.push(b);
      continue;
    }
    const { category, type } = rs.info;
    const entries = [];
    const notes = [];
    const isBug = category === 'BUG修复';
    const balanceLike = ['羁绊', '弈子', '强化符文', '装备'].includes(category);
    let curEntry = null;
    const pushCur = () => {
      if (curEntry && curEntry.changes.length) entries.push(curEntry);
      curEntry = null;
    };
    for (const rawLine of rs.lines) {
      const text = cleanText(rawLine);
      if (!text) continue;
      const bm = text.match(/^([●○■·•▪◦])\s*(.*)$/);
      if (!bm) {
        if (isBug) {
          // paragraph bug fix entry (e.g. 修复了1个BUG...)
          if (/^修复|^.*BUG/.test(text) && text.length > 6) entries.push({ subject: extractSubjectFromText(text, category, maps), changes: [makeChange(text)] });
          else notes.push(text);
        } else {
          notes.push(text);
        }
        continue;
      }
      const mark = bm[1];
      const body = cleanChangeText(bm[2]);
      if (!body) continue;
      if (isBug) {
        entries.push({ subject: extractSubjectFromText(body, category, maps), changes: [makeChange(body)] });
        continue;
      }
      if (mark === '●' || mark === '•') {
        const looksLikeSubject = balanceLike && !body.includes('→') && !/[。；!?！？]/.test(body) && (body.length <= 36) && (!body.includes('：') || /^[^：:]{1,16}[：:][^：:]{1,24}$/.test(body) && !/\d/.test(body.split(/[：:]/)[1] || ''));
        if (looksLikeSubject) {
          pushCur();
          curEntry = { subject: cleanSubject(body), changes: [] };
        } else {
          pushCur();
          const sp = splitSubjectChange(body, category, maps);
          if (sp) entries.push({ subject: sp.subject, changes: [makeChange(sp.change)] });
        }
      } else if (mark === '○') {
        if (!curEntry) {
          const sp = splitSubjectChange(body, category, maps);
          if (sp) { curEntry = { subject: sp.subject, changes: [makeChange(sp.change)] }; pushCur(); }
          continue;
        }
        const last = curEntry.changes[curEntry.changes.length - 1];
        if (last && /[：:]$/.test(last.text)) {
          last.text = cleanChangeText(last.text + body);
          last.direction = directionOf(last.text);
        } else {
          curEntry.changes.push(makeChange(body));
        }
      } else if (mark === '■') {
        if (curEntry) {
          const last = curEntry.changes[curEntry.changes.length - 1];
          if (last && /[：:]$/.test(last.text)) {
            last.text = cleanChangeText(last.text + body);
            last.direction = directionOf(last.text);
          } else curEntry.changes.push(makeChange(body));
        }
      } else if (mark === '·') {
        pushCur();
        const sp = splitSubjectChange(body, category, maps);
        if (sp) entries.push({ subject: sp.subject, changes: [makeChange(sp.change)] });
      }
    }
    pushCur();
    assignDevNotes(entries, notes);
    const cleanEntries = entries.filter((e) => e.changes && e.changes.length);
    if (cleanEntries.length) sections.push({ category, type, entries: cleanEntries });
  }
  return sections;
}

function classifyHotfixKind(sections) {
  const cats = new Set();
  for (const s of sections) for (const e of s.entries || []) cats.add(s.category);
  const hasBug = [...cats].some((c) => c === 'BUG修复');
  const hasBalance = [...cats].some((c) => c !== 'BUG修复' && c !== '其他' && c !== '系统机制');
  if (hasBug && hasBalance) return 'mixed';
  if (hasBug) return 'bugfix';
  if (hasBalance) return 'balance';
  return 'other';
}

// ---------------- Riot parsing ----------------
const MONTHS = { JANUARY: 1, FEBRUARY: 2, MARCH: 3, APRIL: 4, MAY: 5, JUNE: 6, JULY: 7, AUGUST: 8, SEPTEMBER: 9, OCTOBER: 10, NOVEMBER: 11, DECEMBER: 12 };
const MONTH_RE = /^(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)\s+(\d{1,2})(?:ST|ND|RD|TH)?$/i;
function riotDateFromTitle(title, yearHint, majorMonth) {
  const m = String(title || '').trim().match(MONTH_RE);
  if (!m) return null;
  const mon = MONTHS[m[1].toUpperCase()];
  const day = Number(m[2]);
  let year = yearHint;
  if (majorMonth && mon < majorMonth - 6) year += 1;
  return { iso: `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`, month: mon, day, year };
}
function addDaysIso(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function daysBetweenIso(a, b) {
  const t1 = Date.parse(a + 'T00:00:00Z'), t2 = Date.parse(b + 'T00:00:00Z');
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round(Math.abs(t2 - t1) / 86400000);
}
function signedDaysBetweenIso(fromIso, toIso) {
  const t1 = Date.parse(fromIso + 'T00:00:00Z'), t2 = Date.parse(toIso + 'T00:00:00Z');
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round((t2 - t1) / 86400000);
}
function riotHeadingInfo(title) {
  const t = cleanText(title).toUpperCase();
  if (/^[\d\s]*COST\s*(UNITS|UNIT)/.test(t) || /COST.*UNITS?/.test(t)) {
    const m = t.match(/(\d)\s*-?\s*COST/);
    const type = m ? `${m[1]}费` : '弈子';
    if (/5\s*-?\s*COST/.test(t)) return { category: '弈子', type: '5费及以上' };
    return { category: '弈子', type };
  }
  if (/TRAITS?/.test(t)) return { category: '羁绊', type: '羁绊' };
  if (/AUGMENTS?/.test(t)) return { category: '强化符文', type: '强化符文' };
  if (/ITEMS?/.test(t)) return { category: '装备', type: '装备' };
  if (/BUG\s*FIX/.test(t)) return { category: 'BUG修复', type: 'BUG修复' };
  if (/KNOWN\s*ISSUES?/.test(t)) return { category: '系统机制', type: '已知问题' };
  if (/BALANCE/.test(t)) return { category: '__BALANCE__', type: '热修平衡' };
  if (/SYSTEM|GAME\s*FLOW|MECHANIC/.test(t)) return { category: '系统机制', type: '系统机制' };
  return null;
}
function riotSplitFlatEntry(line, category, maps) {
  const raw = cleanChangeText(line);
  if (!raw) return null;
  const first = matchFirstEnEntity(raw, maps);
  const arrow = raw.includes('→');
  if (category === 'BUG修复') {
    const subj = first ? first.cn : '通用';
    const tr = translateEnNames(raw, maps);
    return { subject: subj, changes: [makeChange(tr.text)], _unmapped: !first };
  }
  if (arrow) {
    if (first && first.index === 0) {
      let rest = raw.slice(first.length).replace(/^\s*(?:'s|’s)?\s*/, '');
      rest = rest.replace(/^[：:]\s*/, '');
      const tr = translateEnNames(rest, maps);
      return { subject: first.cn, changes: [makeChange(tr.text)], _unmapped: false };
    }
    const ci = raw.indexOf(':');
    if (ci > 0 && ci <= 40) {
      const head = raw.slice(0, ci);
      const rest = raw.slice(ci + 1);
      const hf = matchFirstEnEntity(head, maps);
      const subj = hf ? hf.cn : cleanText(head);
      const tr = translateEnNames(rest, maps);
      return { subject: subj, changes: [makeChange(tr.text)], _unmapped: !hf };
    }
    const tr = translateEnNames(raw, maps);
    return { subject: first ? first.cn : '通用', changes: [makeChange(tr.text)], _unmapped: !first };
  }
  const tr = translateEnNames(raw, maps);
  if (first && first.index === 0 && raw.length < 120) {
    let rest = raw.slice(first.length).replace(/^\s*(?:'s|’s)?\s*/, '').replace(/^[：:]\s*/, '');
    if (rest) {
      const tr2 = translateEnNames(rest, maps);
      return { subject: first.cn, changes: [makeChange(tr2.text)], _unmapped: false };
    }
  }
  return { subject: first ? first.cn : '通用', changes: [makeChange(tr.text)], _unmapped: !first };
}
function riotParseListEntries(ul, category, maps, groupPath = []) {
  const entries = [];
  for (const li of directLis(ul)) {
    const ownRaw = cleanText(ownTextOf(li));
    const lists = directChildLists(li);
    if (!lists.length) {
      const e = riotSplitFlatEntry(ownRaw, category, maps);
      if (e) entries.push({ ...e, _groupPath: groupPath.slice() });
      continue;
    }
    const childUl = lists[0];
    const childLis = directLis(childUl);
    const nestedDepth = childLis.some((l) => directChildLists(l).length > 0);
    if (!nestedDepth) {
      const first = matchFirstEnEntity(ownRaw, maps);
      const subj = first ? first.cn : cleanText(ownRaw).replace(/[：:]\s*$/, '');
      const changes = [];
      for (const cl of childLis) {
        const txt = cleanGroupLeafText(ownTextOf(cl));
        if (!txt) continue;
        const tr = translateEnNames(txt, maps);
        changes.push(makeChange(tr.text));
      }
      if (changes.length) entries.push({ subject: subj, changes, _unmapped: !first, _groupPath: groupPath.slice() });
    } else {
      // fallback recurse groups
      for (const cl of childLis) {
        const sub = riotParseListEntries({ ...childUl, children: [cl] }, category, maps, groupPath);
        entries.push(...sub);
      }
    }
  }
  return entries;
}
function parseRiotBodyHtml(bodyHtml, maps) {
  const cleaned = String(bodyHtml || '').replace(/<meta[^>]*>/gi, '');
  const dom = parseDom(cleaned);
  const sections = [];
  let cur = null; // { info, notes:[], entries:[] }
  const flush = () => {
    if (!cur) return;
    const info = cur.info || { category: '其他', type: '热修' };
    if (info.category === '__BALANCE__') {
      // infer categories per entry
      const buckets = new Map();
      for (const e of cur.entries) {
        const meta = metaForSubject(e.subject, '其他', maps);
        const cat = meta ? ({ unit: '弈子', trait: '羁绊', item: '装备', augment: '强化符文' }[meta.kind] || '系统机制') : '系统机制';
        const key = cat + '||热修平衡';
        if (!buckets.has(key)) buckets.set(key, { category: cat, type: '热修平衡', entries: [] });
        buckets.get(key).entries.push(e);
      }
      for (const b of buckets.values()) {
        assignDevNotes(b.entries, cur.notes);
        sections.push(b);
      }
      cur = null;
      return;
    }
    assignDevNotes(cur.entries, cur.notes);
    // carry generic notes as section dev_note if single entry lacks
    const cleanEntries = cur.entries.filter((e) => e.changes && e.changes.length);
    if (cleanEntries.length) {
      const sec = { category: info.category, type: info.type, entries: cleanEntries };
      sections.push(sec);
    }
    cur = null;
  };
  const ensureCur = () => { if (!cur) cur = { info: { category: '其他', type: '热修' }, notes: [], entries: [] }; return cur; };
  for (const node of dom.children || []) {
    if (node.tag === '#text') continue;
    if (node.tag === 'h1' || node.tag === 'h2' || node.tag === 'h3' || node.tag === 'h4') {
      const title = cleanText(nodeText(node));
      const info = riotHeadingInfo(title);
      if (info) { flush(); cur = { info, notes: [], entries: [] }; }
      continue;
    }
    if (node.tag === 'p') {
      const t = cleanText(nodeText(node));
      if (!t) continue;
      const info = riotHeadingInfo(t);
      if (info && t.length <= 40) { flush(); cur = { info, notes: [], entries: [] }; continue; }
      const tr = translateEnNames(t, maps);
      // check subject-prefix dev note after translating
      ensureCur().notes.push(tr.text);
      continue;
    }
    if (node.tag === 'ul' || node.tag === 'ol') {
      const c = ensureCur();
      const listEntries = riotParseListEntries(node, c.info.category, maps, []);
      c.entries.push(...listEntries);
      continue;
    }
    if (node.tag === 'blockquote') {
      const t = cleanText(nodeText(node));
      if (t) ensureCur().notes.push(translateEnNames(t, maps).text);
    }
  }
  flush();
  return sections;
}
function parseRiotPage(html, majorPatch) {
  const m = String(html || '').match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Riot 页面缺少 __NEXT_DATA__');
  const j = JSON.parse(m[1]);
  const frags = [];
  const walk = (o) => {
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    if (o && typeof o === 'object') {
      if (o.fragmentId === 'MID-PATCH UPDATES') frags.push(o);
      for (const v of Object.values(o)) walk(v);
    }
  };
  walk(j);
  if (!frags.length) return { blocks: [], major_url: RIOT_MAJOR_URL(majorPatch), fragments: 0 };
  const frag = frags[0];
  const rawChanges = [];
  for (const ch of frag.characters || []) {
    for (const c of ch.changes || []) {
      if (c && c.title && c.description && typeof c.description.body === 'string') rawChanges.push({ title: cleanText(c.title), body: c.description.body });
    }
  }
  const blocks = [];
  let cur = null;
  for (const rc of rawChanges) {
    const dm = rc.title.match(MONTH_RE);
    if (dm) {
      if (cur) blocks.push(cur);
      cur = { date_title: rc.title, rawDate: dm, bodies: [{ title: null, body: rc.body }] };
    } else if (cur) {
      cur.bodies.push({ title: rc.title, body: rc.body });
    }
  }
  if (cur) blocks.push(cur);
  return { blocks, major_url: RIOT_MAJOR_URL(majorPatch), fragments: frags.length };
}

// ---------------- versions & merge ----------------
function patchKey(a, b) {
  const pa = String(a || '').match(/^(\d+)\.(\d+)([a-z]?)$/i);
  const pb = String(b || '').match(/^(\d+)\.(\d+)([a-z]?)$/i);
  const A = pa ? [Number(pa[1]), Number(pa[2]), pa[3] || ''] : [0, 0, ''];
  const B = pb ? [Number(pb[1]), Number(pb[2]), pb[3] || ''] : [0, 0, ''];
  if (A[0] !== B[0]) return A[0] - B[0];
  if (A[1] !== B[1]) return A[1] - B[1];
  return A[2] < B[2] ? -1 : A[2] > B[2] ? 1 : 0;
}
function entitySetOfNode(node, maps) {
  const set = new Set();
  for (const sec of node.sections || []) {
    for (const e of sec.entries || []) {
      const subj = cleanSubject(e.subject);
      if (subj && !SAID_GENERIC.has(subj) && subj !== '通用') set.add(subj);
      const txt = [subj, e.dev_note || '', ...(e.changes || []).map((c) => c.text)].join(' ');
      for (const hit of findCnEntities(txt, maps, 12)) set.add(hit.meta.cn);
    }
  }
  return set;
}
function numericTokensOfNode(node) {
  const set = new Set();
  for (const sec of node.sections || []) {
    for (const e of sec.entries || []) {
      for (const c of e.changes || []) {
        const text = String((c && c.text) || '');
        const matches = text.match(/\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+/g);
        if (matches) {
          for (const tok of matches) set.add(tok);
        }
      }
    }
  }
  return set;
}
function matchScore(cnNode, riotNode, maps) {
  // date window: Riot 日期按美西→北京时间近似 +1 天，常规比较 ±1 天；国服跨周末/延迟公告放宽至滞后 6 天（需更高内容重合阈值）
  const cnDate = cnNode.published_at;
  const riotDate = riotNode.published_at;
  const lagDays = signedDaysBetweenIso(riotDate, cnDate);
  const shifted = addDaysIso(riotDate, 1);
  const diff = daysBetweenIso(shifted, cnDate);
  if (lagDays < -1 || lagDays > 6) return { ok: false, diff, lag_days: lagDays };
  const A = entitySetOfNode(cnNode, maps), B = entitySetOfNode(riotNode, maps);
  let inter = 0;
  const common = [];
  for (const x of A) if (B.has(x)) { inter++; common.push(x); }
  const ratio = inter / Math.max(1, Math.min(A.size, B.size));
  const numA = numericTokensOfNode(cnNode), numB = numericTokensOfNode(riotNode);
  let numInter = 0;
  for (const tok of numA) if (numB.has(tok)) numInter++;
  const ok = diff <= 1
    ? (inter >= 1 && (ratio >= 0.25 || inter >= 3))
    : ((inter >= 2 && ratio >= 0.5) || (inter >= 1 && numInter >= 2));
  return {
    ok,
    diff,
    lag_days: lagDays,
    inter,
    num_inter: numInter,
    ratio: Number(ratio.toFixed(2)),
    common: common.slice(0, 8),
    cn_size: A.size,
    riot_size: B.size,
  };
}
function mergeSameSubject(sections) {
  for (const sec of sections) {
    const out = [];
    const bySubject = new Map();
    for (const e of sec.entries || []) {
      const s = cleanSubject(e.subject);
      if (!s || s === '通用' || SAID_GENERIC.has(s) || s === '已知问题') { out.push(e); continue; }
      if (bySubject.has(s)) {
        const prev = bySubject.get(s);
        prev.changes = prev.changes.concat((e.changes || []).filter((c) => c && c.text));
        if (e.dev_note && !prev.dev_note) prev.dev_note = e.dev_note;
        else if (e.dev_note && prev.dev_note && !prev.dev_note.includes(e.dev_note)) prev.dev_note += ' ' + e.dev_note;
        if (!prev.subject_meta && e.subject_meta) prev.subject_meta = e.subject_meta;
      } else {
        const copy = { ...e, changes: (e.changes || []).slice() };
        bySubject.set(s, copy);
        out.push(copy);
      }
    }
    sec.entries = out;
  }
  return sections;
}
function stabilizeSections(sections, maps) {
  mergeSameSubject(sections);
  for (const sec of sections) {
    for (const e of sec.entries || []) {
      const s = cleanSubject(e.subject);
      e.subject = s || '通用';
      if (e.changes) {
        for (const c of e.changes) {
          c.text = cleanChangeText(c.text);
          if (!c.direction) c.direction = directionOf(c.text);
        }
        e.changes = e.changes.filter((c) => c.text);
      }
      const meta = metaForSubject(e.subject, sec.category, maps);
      if (meta) e.subject_meta = compactMeta(meta);
      else delete e.subject_meta;
    }
    sec.entries = (sec.entries || []).filter((e) => e.changes && e.changes.length);
  }
  return sections.filter((s) => s.entries.length);
}
function countEntries(node) {
  return (node.sections || []).reduce((n, s) => n + (s.entries || []).length, 0);
}
function buildMajorFallbackIfEmpty(majorCache, maps) {
  // placeholder no-op
  return majorCache;
}

// ---------------- main ----------------
async function main() {
  const maps = loadCatalog();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  let cache = { version: 1, pv: PARSER_VERSION, majors: {}, qq_hotfixes: {}, riot_mid: {} };
  if (fs.existsSync(CACHE_FILE)) {
    try {
      const c = readJson(CACHE_FILE);
      if (c.pv === PARSER_VERSION) {
        cache = { version: 1, pv: PARSER_VERSION, majors: c.majors || {}, qq_hotfixes: c.qq_hotfixes || {}, riot_mid: c.riot_mid || {}, ...c };
      } else {
        STATS.warnings.push('解析器版本变化，旧缓存重抓');
      }
    } catch (e) {
      STATS.warnings.push(`缓存读取失败，重新开始：${e.message}`);
    }
  }
  let oldOutput = null;
  try { if (fs.existsSync(OUT_FILE)) oldOutput = readJson(OUT_FILE); } catch { /* ignore */ }

  if (DRY) {
    const summary = summarizeCache(cache, oldOutput, maps);
    console.log('[done]', JSON.stringify({
      source: 'patch_notes', mode: 'dry_run', api_requests: 0,
      catalog_used: maps.usedCatalog, catalog_generated_at: maps.catalogGeneratedAt,
      ...summary, warnings: STATS.warnings,
    }, null, 2));
    return;
  }

  // 1) QQ major list (latest 2 pages → take latest MAX_MAJORS major announcements)
  let majorItems = [];
  const listFetched = [];
  try {
    for (let page = 1; page <= 2; page++) {
      const r = await fetchBuffer(`${QQ_MAJOR_LIST}${page}.html`, { encoding: 'gbk' });
      listFetched.push(...parseQqMajorList(r.text));
      if (page === 1) {
        // if page1 already has enough S19 + older majors, still fetch page2 only when needed
      }
      if (listFetched.length >= MAX_MAJORS) break;
    }
  } catch (e) {
    STATS.failures.push({ step: 'qq_major_list', error: e.message });
    STATS.warnings.push(`国服大版本列表抓取失败（${e.message}），沿用缓存`);
  }
  const seenP = new Set();
  majorItems = listFetched.filter((x) => { if (seenP.has(x.patch)) return false; seenP.add(x.patch); return true; }).slice(0, MAX_MAJORS);
  STATS.major_list_items = majorItems.length;

  if (!majorItems.length && Object.keys(cache.majors).length) {
    majorItems = Object.values(cache.majors)
      .sort((a, b) => (a.published_at < b.published_at ? 1 : a.published_at > b.published_at ? -1 : patchKey(b.patch, a.patch)))
      .slice(0, MAX_MAJORS)
      .map((n) => ({ patch: n.patch, title: n.title, url: n.source_url }));
    STATS.majors_from_cache += majorItems.length;
  }

  // 2) fetch missing major details
  for (const item of majorItems) {
    const cached = cache.majors[item.patch];
    if (cached && cached.source_url === item.url && countEntries(cached) > 0) {
      STATS.majors_from_cache++;
      // 保留缓存；但若旧节点缺少 published_at 则尝试重抓
      if (cached.published_at) continue;
    }
    try {
      const r = await fetchBuffer(item.url, { encoding: 'gbk' });
      const title = parseQqMajorTitle(r.text) || item.title;
      const published_at = parseQqMajorDate(r.text);
      const sections = stabilizeSections(parseQqMajorDetail(r.text, { patch: item.patch, title, published_at }, maps), maps);
      if (!published_at) STATS.warnings.push(`${item.patch} 详情未解析到发布日期，跳过`);
      if (!sections.length || !published_at) { STATS.warnings.push(`${item.patch} 详情未解析出有效条目`); continue; }
      cache.majors[item.patch] = {
        patch: item.patch,
        parent_patch: null,
        is_hotfix: false,
        published_at,
        title,
        source: 'lol_qq',
        source_url: item.url,
        sections,
        entry_count: sections.reduce((n, s) => n + s.entries.length, 0),
        fetched_at: new Date().toISOString(),
      };
      STATS.majors_fetched++;
      await sleep(250);
    } catch (e) {
      STATS.failures.push({ step: 'qq_major_detail', patch: item.patch, error: e.message });
      if (cached) STATS.warnings.push(`${item.patch} 详情抓取失败（${e.message}），沿用缓存节点`);
      else STATS.warnings.push(`${item.patch} 详情抓取失败（${e.message}），跳过该版本`);
    }
  }
  // prune majors beyond MAX_MAJORS? keep cache all but output only latest MAX_MAJORS by date
  const majorNodes = Object.values(cache.majors).filter((n) => n && n.published_at && n.sections && n.sections.length);
  majorNodes.sort((a, b) => (a.published_at < b.published_at ? 1 : a.published_at > b.published_at ? -1 : patchKey(b.patch, a.patch)));
  if (!majorNodes.length) {
    // total failure: keep old output
    if (oldOutput && fs.existsSync(OUT_FILE)) {
      ensureGz(OUT_FILE);
      syncManifestPatchNotes(oldOutput);
      STATS.fallback_preserved_old_output = true;
      STATS.warnings.push('无缓存大版本可用，保留既有 patch-notes.json');
      console.log('[done]', JSON.stringify({ source: 'patch_notes', mode: 'live', api_requests: STATS.requests, fallback: true, catalog_used: maps.usedCatalog, catalog_generated_at: maps.catalogGeneratedAt, ...summarizeOutput(oldOutput), warnings: STATS.warnings, failures: STATS.failures }, null, 2));
      return;
    }
    throw new Error('无法获取任何大版本公告，且无旧产物可保留');
  }
  const latestMajorPatch = majorNodes[0].patch;
  const scopeMajor = (majorNodes.filter((n) => /^19\./.test(n.patch)).sort((a, b) => (a.published_at < b.published_at ? -1 : 1))[0]) || majorNodes[majorNodes.length - 1];
  const hotfixSince = scopeMajor.published_at;
  const firstMajorDateByPatch = new Map(majorNodes.map((n) => [n.patch, n.published_at]));

  // 3) QQ hotfix announcement list (CMC target=24)
  let hotfixItems = [];
  try {
    let stop = false;
    for (let page = 1; page <= 5 && !stop; page++) {
      const r = await fetchBuffer(`${QQ_HOTFIX_API}${page}&num=50&target=24&source=web_pc`, { encoding: 'utf-8' });
      let j;
      try { j = JSON.parse(r.text); } catch { throw new Error('CMC JSON 解析失败'); }
      const rows = parseCmcHotfixList(j);
      STATS.hotfix_list_scanned += rows.length;
      for (const row of rows) {
        if (row.published_at && row.published_at < hotfixSince) { stop = true; continue; }
        if (!HOTFIX_TITLE_RE.test(row.title)) continue;
        hotfixItems.push(row);
      }
      if (rows.length < 50) stop = true;
      await sleep(150);
    }
  } catch (e) {
    STATS.failures.push({ step: 'qq_hotfix_list', error: e.message });
    STATS.warnings.push(`国服热修公告列表抓取失败（${e.message}），沿用缓存热修`);
  }
  const seenDoc = new Set();
  hotfixItems = hotfixItems.filter((x) => { if (seenDoc.has(x.docId)) return false; seenDoc.add(x.docId); return true; });
  STATS.hotfix_candidates = hotfixItems.length;
  // cached hotfixes also considered
  for (const [docId, h] of Object.entries(cache.qq_hotfixes)) {
    if (h && h.published_at >= hotfixSince && h.sections && h.sections.length && !hotfixItems.some((x) => x.docId === docId)) {
      // only inject cached ones if their title still qualifies; hotfix listed items that fell off page 1 are retained via cache
      hotfixItems.push({ docId, title: h.title, published_at: h.published_at, url: h.source_url, cached: true });
    }
  }
  for (const item of hotfixItems) {
    const cached = cache.qq_hotfixes[item.docId];
    if (cached && cached.sections && cached.sections.length && cached.title === item.title) { STATS.hotfix_from_cache++; continue; }
    if (item.cached) { STATS.hotfix_from_cache++; continue; }
    try {
      const r = await fetchBuffer(`${QQ_HOTFIX_INFO}${encodeURIComponent(item.docId)}`, { encoding: 'utf-8' });
      let j; try { j = JSON.parse(r.text); } catch { throw new Error('CMC 详情 JSON 解析失败'); }
      const res = j && j.data && j.data.result;
      if (!res || !res.sContent) throw new Error('CMC 详情无内容');
      const fullTitle = cleanText(res.sTitle || item.title);
      const content = String(res.sContent);
      if (!content.includes('云顶之弈')) { STATS.warnings.push(`热修公告 ${item.docId} 正文不含云顶之弈，忽略`); continue; }
      const published_at = String(res.sCreated || item.published_at || '').slice(0, 10);
      const sections = stabilizeSections(parseQqHotfixContent(content, { ...item, title: fullTitle, published_at }, maps), maps);
      if (!sections.length) { STATS.warnings.push(`热修公告 ${item.docId} 未解析出条目`); continue; }
      cache.qq_hotfixes[item.docId] = {
        docId: item.docId, title: fullTitle, published_at, published_time: String(res.sCreated || ''),
        source_url: item.url || `https://lol.qq.com/news/detail.shtml?docid=${item.docId}`,
        content_sha: sha1(content),
        content_html: content,
        sections,
        hotfix_kind: classifyHotfixKind(sections),
        fetched_at: new Date().toISOString(),
      };
      STATS.hotfix_fetched++;
      await sleep(200);
    } catch (e) {
      STATS.failures.push({ step: 'qq_hotfix_detail', docId: item.docId, error: e.message });
      if (cached) STATS.warnings.push(`热修公告 ${item.docId} 详情抓取失败（${e.message}），沿用缓存`);
      else STATS.warnings.push(`热修公告 ${item.docId} 详情抓取失败（${e.message}），跳过`);
    }
  }

  // 4) Riot latest 2 majors MID-PATCH UPDATES
  const latestTwo = majorNodes.slice(0, 2);
  let riotLinks = [];
  try {
    const r = await fetchBuffer(RIOT_TAG_URL, { encoding: 'utf-8' });
    const re = /href="(\/en-us\/news\/game-updates\/teamfight-tactics-patch-(\d+)-(\d+)\/?)"/g;
    let m; const seen = new Set();
    while ((m = re.exec(r.text))) {
      const patch = `${m[2]}.${m[3]}`;
      if (seen.has(patch)) continue; seen.add(patch);
      riotLinks.push({ patch, url: 'https://teamfighttactics.leagueoflegends.com' + m[1].replace(/\/?$/, '/') });
    }
  } catch (e) {
    STATS.failures.push({ step: 'riot_tag_page', error: e.message });
    STATS.warnings.push(`Riot 补丁列表抓取失败（${e.message}），按最新 2 个大版本拼 URL`);
  }
  riotLinks.sort((a, b) => patchKey(b.patch, a.patch));
  for (const maj of latestTwo) {
    const link = riotLinks.find((x) => x.patch === maj.patch);
    const url = link ? link.url : RIOT_MAJOR_URL(maj.patch);
    const cachedRiot = cache.riot_mid[maj.patch];
    if (!args.includes('--refresh-riot') && cachedRiot && cachedRiot.url === url && cachedRiot.blocks && cachedRiot.blocks.length && Date.now() - Date.parse(cachedRiot.fetched_at || 0) < 6 * 3600 * 1000) {
      STATS.riot_pages_from_cache++;
      continue;
    }
    // 每次运行都检查最新 2 个大版本 Riot 页；失败则保留缓存
    try {
      const r = await fetchBuffer(url, { encoding: 'utf-8' });
      const parsed = parseRiotPage(r.text, maj.patch);
      const yearHint = Number((maj.published_at || '').slice(0, 4)) || new Date().getFullYear();
      const majorMonth = Number((maj.published_at || '').slice(5, 7)) || 12;
      const blocks = [];
      for (const b of parsed.blocks) {
        const d = riotDateFromTitle(b.date_title, yearHint, majorMonth);
        if (!d) continue;
        let bodyHtml = '';
        for (const part of b.bodies) {
          if (part.title) bodyHtml += `<h2>${part.title}</h2>`;
          bodyHtml += part.body || '';
        }
        // 如果同一 block 内直接有 date change body + following headings，再解析
        const sections = stabilizeSections(parseRiotBodyHtml(bodyHtml, maps), maps);
        if (!sections.length) continue;
        blocks.push({
          date_title: b.date_title, published_at: d.iso,
          sections,
          entry_count: sections.reduce((n, s) => n + s.entries.length, 0),
        });
      }
      cache.riot_mid[maj.patch] = {
        url, fetched_at: new Date().toISOString(),
        date_titles: (parsed.blocks || []).map((b) => b.date_title),
        blocks,
      };
      STATS.riot_pages_fetched++;
      await sleep(300);
    } catch (e) {
      STATS.failures.push({ step: 'riot_major', patch: maj.patch, error: e.message });
      if (cachedRiot) STATS.warnings.push(`Riot ${maj.patch} 热修页抓取失败（${e.message}），沿用缓存`);
      else STATS.warnings.push(`Riot ${maj.patch} 热修页抓取失败（${e.message}），该版本暂无 Riot 热修`);
    }
  }

  // 5) merge: CN hotfix candidates + Riot blocks → dedup & fallback
  const cnCandidates = [];
  for (const [docId, h] of Object.entries(cache.qq_hotfixes)) {
    if (!h || !h.sections || !h.sections.length || !h.published_at) continue;
    if (h.published_at < hotfixSince) continue;
    // parent major: latest major with published_at <= hotfix date (tie: major publish date <= hotfix date)
    let parent = null;
    for (const mj of majorNodes) {
      if (mj.published_at <= h.published_at && (!parent || mj.published_at > parent.published_at)) parent = mj;
    }
    if (!parent) { STATS.warnings.push(`热修 ${h.title} 找不到所属大版本，跳过`); continue; }
    cnCandidates.push({
      kind: 'cn', parent: parent.patch, published_at: h.published_at, title: h.title,
      source: 'lol_qq', source_url: h.source_url, sections: h.sections,
      hotfix_kind: h.hotfix_kind || classifyHotfixKind(h.sections),
      docId, _time: h.published_time || '',
    });
  }
  const riotCandidates = [];
  for (const [majorPatch, rmid] of Object.entries(cache.riot_mid)) {
    if (!rmid || !Array.isArray(rmid.blocks)) continue;
    // only majors we collected or latest 2; keep cached older riot hotfixes too
    const majorNode = cache.majors[majorPatch];
    for (const b of rmid.blocks) {
      if (!b.published_at || !b.sections || !b.sections.length) continue;
      const year = majorNode && majorNode.published_at ? Number(majorNode.published_at.slice(0, 4)) : new Date().getFullYear();
      riotCandidates.push({
        kind: 'riot', parent: majorPatch, published_at: b.published_at, date_title: b.date_title,
        source: 'riot_en', source_url: rmid.url,
        title: `${majorPatch} Mid-Patch Updates · ${b.date_title.replace(/\b([A-Z]+)\b/g, (m) => m[0] + m.slice(1).toLowerCase())}`,
        sections: b.sections,
        source_note: '来自 Riot 官方英文热修',
        _year: year,
        entry_count: b.entry_count,
      });
    }
  }
  STATS.riot_blocks = riotCandidates.length;
  const matchedRiot = new Set();
  for (const cn of cnCandidates) {
    const cnNodeForMatch = { published_at: cn.published_at, sections: cn.sections };
    let best = null;
    for (const rc of riotCandidates) {
      if (rc.parent !== cn.parent || matchedRiot.has(rc)) continue;
      const m = matchScore(cnNodeForMatch, rc, maps);
      if (!m.ok) continue;
      const scoreRatio = m.inter / Math.max(1, m.riot_size);
      const bestRatio = best ? (best.m.inter / Math.max(1, best.m.riot_size)) : -1;
      if (!best || scoreRatio > bestRatio || (scoreRatio === bestRatio && (m.inter > best.m.inter || (m.inter === best.m.inter && m.diff < best.m.diff)))) {
        best = { rc, m };
      }
    }
    if (best) {
      matchedRiot.add(best.rc);
      STATS.riot_blocks_matched++;
      cn.cross_refs = cn.cross_refs || [];
      cn.cross_refs.push({
        source: 'riot_en', label: 'Riot 官方英文原帖', url: best.rc.source_url,
        date: best.rc.published_at, date_title: best.rc.date_title, dedup_score: best.m,
      });
      cn.riot_match = best.m;
    }
  }
  // unmatched Riot blocks -> fallback nodes
  for (const rc of riotCandidates) {
    if (matchedRiot.has(rc)) continue;
    STATS.riot_blocks_fallback++;
    const suffix = (rc.date_title.match(/\d+/) || [''])[0];
    const normalizedTitle = rc.title.replace(/Mid-Patch Updates.*/, `Mid-Patch Updates · 12月${suffix}日（Riot 官方英文）`);
    cnCandidates.push({
      kind: 'riot',
      parent: rc.parent,
      published_at: rc.published_at,
      title: normalizedTitle,
      source: 'riot_en',
      source_url: rc.source_url,
      sections: rc.sections,
      source_note: '来自 Riot 官方英文热修',
      hotfix_kind: classifyHotfixKind(rc.sections),
      unmapped_en_text: true,
      _date_title: rc.date_title,
    });
  }
  // group by parent, chronological, assign letters
  const byParent = new Map();
  for (const c of cnCandidates) {
    if (!byParent.has(c.parent)) byParent.set(c.parent, []);
    byParent.get(c.parent).push(c);
  }
  const hotfixNodes = [];
  for (const [parent, list] of byParent.entries()) {
    list.sort((a, b) => {
      if (a.published_at !== b.published_at) return a.published_at < b.published_at ? -1 : 1;
      if (a._time !== b._time) return (a._time || '') < (b._time || '') ? -1 : 1;
      return a.source === 'lol_qq' ? -1 : 1;
    });
    list.forEach((c, idx) => {
      const letter = PATCH_LETTERS[idx] || `h${idx}`;
      const patchId = `${parent}${letter}`;
      const finalTitle = c.source === 'riot_en'
        ? `${patchId} 热修 · ${c._date_title || c.title}（Riot 官方英文）`
        : c.title;
      const finalUrl = c.source === 'riot_en'
        ? String(c.source_url || '').replace(/#.*$/, '') + '#MID-PATCH%20UPDATES'
        : c.source_url;
      const node = {
        patch: patchId,
        parent_patch: parent,
        is_hotfix: true,
        published_at: c.published_at,
        title: finalTitle,
        source: c.source,
        source_url: finalUrl,
        sections: c.sections,
        hotfix_kind: c.hotfix_kind || 'other',
        entry_count: countEntries(c),
      };
      if (c.cross_refs && c.cross_refs.length) node.cross_refs = c.cross_refs;
      if (c.source_note) node.source_note = c.source_note;
      if (c.unmapped_en_text) node.unmapped_en_text = true;
      if (c.docId) node.doc_id = c.docId;
      if (c._date_title) node.en_date_title = c._date_title;
      if (c.riot_match) node.riot_match = c.riot_match;
      hotfixNodes.push(node);
    });
  }

  // 6) major nodes (latest MAX_MAJORS) + attach Riot major link cross-ref for fetched ones
  const outMajors = [];
  for (const mj of majorNodes.slice(0, MAX_MAJORS)) {
    const node = {
      patch: mj.patch, parent_patch: null, is_hotfix: false,
      published_at: mj.published_at, title: mj.title, source: mj.source || 'lol_qq',
      source_url: mj.source_url, sections: mj.sections,
      entry_count: countEntries(mj),
    };
    const rmid = cache.riot_mid[mj.patch];
    if (rmid && rmid.url) node.cross_refs = [{ source: 'riot_en', label: 'Riot 官方英文公告', url: rmid.url }];
    outMajors.push(node);
  }
  const allNodes = [...outMajors, ...hotfixNodes].sort((a, b) => {
    if (a.published_at !== b.published_at) return a.published_at < b.published_at ? 1 : -1;
    return patchKey(b.patch, a.patch);
  });
  // check duplicate patch ids
  const seenPatch = new Set();
  const finalNodes = [];
  for (const n of allNodes) {
    if (seenPatch.has(n.patch)) { STATS.warnings.push(`重复版本号 ${n.patch}，保留先出现的节点`); continue; }
    seenPatch.add(n.patch); finalNodes.push(n);
  }
  const latestPatch = finalNodes[0] ? finalNodes[0].patch : latestMajorPatch;

  const majorCount = finalNodes.filter((n) => !n.is_hotfix).length;
  const hotfixCount = finalNodes.filter((n) => n.is_hotfix).length;
  const totalEntries = finalNodes.reduce((n, x) => n + countEntries(x), 0);
  const out = {
    generated_at: new Date().toISOString(),
    set: 19,
    latest_patch: latestPatch,
    latest_major: outMajors[0] ? outMajors[0].patch : null,
    scope_note: `国服大版本公告取最近 ${MAX_MAJORS} 个版本（本地缓存旧版本）；国服不停机更新公告自 ${hotfixSince} 起扫描；Riot 仅检查最近 2 个大版本的 MID-PATCH UPDATES；同日期窗口（Riot 美西日期折算北京时间 ±1 天）且改动目标相同的热修优先用国服中文正文并附 Riot 英文链接；国服未发布的新热修由 Riot 英文补齐并标注「来自 Riot 官方英文热修」。`,
    stats: {
      versions: finalNodes.length, majors: majorCount, hotfixes: hotfixCount, entries: totalEntries,
      hotfix_scope_since: hotfixSince,
      riot_matched: STATS.riot_blocks_matched, riot_fallback: STATS.riot_blocks_fallback,
    },
    sources: {
      lol_qq_major_list: QQ_MAJOR_LIST + '1.html',
      lol_qq_hotfix_api: 'https://apps.game.qq.com/cmc/zmMcnTargetContentList (target=24 公告)',
      riot_patch_notes: RIOT_TAG_URL,
    },
    aliases: maps.aliases,
    patches: finalNodes,
  };
  // strip internal fields
  for (const n of out.patches) {
    delete n.riot_match;
    for (const sec of n.sections || []) {
      for (const e of sec.entries || []) {
        delete e._groupPath; delete e._inferredCat; delete e._unmapped;
        if (!Object.prototype.hasOwnProperty.call(e, 'dev_note')) e.dev_note = null;
        for (const c of e.changes || []) {
          if (!c.direction) c.direction = directionOf(c.text || '');
        }
      }
    }
  }
  fs.mkdirSync(WWW_DATA, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out), 'utf8');
  ensureGz(OUT_FILE);
  syncManifestPatchNotes(out);
  // save cache without raw HTML? keep raw content for hotfix cache? content_html can be big; retain hashed content? need reparse? keep for offline fallback? already sections; remove content_html to shrink cache
  const cacheOut = { ...cache, pv: PARSER_VERSION, updated_at: new Date().toISOString() };
  for (const h of Object.values(cacheOut.qq_hotfixes)) { if (h && h.content_html) delete h.content_html; }
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheOut), 'utf8');

  const summary = {
    versions: finalNodes.length, majors: majorCount, hotfixes: hotfixCount, entries: totalEntries, latest_patch: latestPatch,
    catalog_used: maps.usedCatalog, catalog_generated_at: maps.catalogGeneratedAt,
    nodes: finalNodes.map((n) => ({ patch: n.patch, is_hotfix: n.is_hotfix, parent: n.parent_patch, date: n.published_at, source: n.source, entries: n.entry_count, sections: n.sections.length, cross_refs: (n.cross_refs || []).map((c) => c.url) })),
    ...STATS,
  };
  console.log('[done]', JSON.stringify({ source: 'patch_notes', mode: 'live', api_requests: STATS.requests, ...summary }, null, 2));
}

function ensureGz(file) {
  try {
    if (!fs.existsSync(file)) return;
    fs.writeFileSync(file + '.gz', zlib.gzipSync(fs.readFileSync(file), { level: 9 }));
  } catch (e) { STATS.warnings.push(`生成 .gz 失败：${e.message}`); }
}
function buildPatchNotesSummary(pn) {
  const nodes = Array.isArray(pn && pn.patches) ? pn.patches : [];
  const invalid = nodes.filter((n) => !n || !n.patch || !n.published_at || !n.source || !n.source_url || !Array.isArray(n.sections)).map((n) => (n && n.patch) || '?');
  return {
    file: 'data/patch-notes.json',
    generated_at: (pn && pn.generated_at) || null,
    latest_patch: (pn && pn.latest_patch) || null,
    latest_major: (pn && pn.latest_major) || null,
    versions: nodes.length,
    majors: nodes.filter((n) => !n.is_hotfix).length,
    hotfixes: nodes.filter((n) => n.is_hotfix).length,
    entries: nodes.reduce((n, x) => n + (Number.isFinite(x.entry_count) ? x.entry_count : (x.sections || []).reduce((m, s) => m + ((s.entries || []).length), 0)), 0),
    valid: invalid.length === 0,
    invalid_nodes: invalid.slice(0, 5),
  };
}
function syncManifestPatchNotes(pn, { outFile = OUT_FILE, manifestFile = MANIFEST_FILE } = {}) {
  if (!pn || !fs.existsSync(manifestFile)) return false;
  try {
    const prevText = readIf(manifestFile);
    const man = JSON.parse(prevText);
    man.patch_notes = buildPatchNotesSummary(pn);
    if (fs.existsSync(outFile)) {
      const outBytes = fs.statSync(outFile).size;
      if (Array.isArray(man.outputs)) {
        if (!man.outputs.includes('patch-notes.json')) man.outputs.push('patch-notes.json');
      } else {
        man.outputs = man.outputs || {};
        man.outputs['patch-notes.json'] = { bytes: outBytes };
      }
    }
    const nextText = JSON.stringify(man, null, 2) + '\n';
    if (prevText !== nextText) fs.writeFileSync(manifestFile, nextText, 'utf8');
    ensureGz(manifestFile);
    return true;
  } catch (e) {
    STATS.warnings.push(`同步 manifest.json 失败：${e.message}`);
    return false;
  }
}
function summarizeOutput(out) {
  const nodes = (out && out.patches) || [];
  return {
    versions: nodes.length,
    majors: nodes.filter((n) => !n.is_hotfix).length,
    hotfixes: nodes.filter((n) => n.is_hotfix).length,
    entries: nodes.reduce((n, x) => n + (x.entry_count || countEntries(x)), 0),
    latest_patch: out && out.latest_patch || null,
    nodes: nodes.map((n) => ({ patch: n.patch, is_hotfix: !!n.is_hotfix, parent: n.parent_patch || null, date: n.published_at, source: n.source, entries: n.entry_count || countEntries(n), sections: (n.sections || []).length })),
  };
}
function summarizeCache(cache, oldOutput, maps) {
  const majors = Object.values(cache.majors || {}).filter((n) => n && n.sections && n.sections.length);
  if (majors.length) {
    return {
      cache: { majors: majors.length, hotfixes: Object.keys(cache.qq_hotfixes || {}).length, riot_pages: Object.keys(cache.riot_mid || {}).length },
      majors: majors.map((n) => ({ patch: n.patch, date: n.published_at, entries: countEntries(n) })),
      old_output: oldOutput ? summarizeOutput(oldOutput) : null,
    };
  }
  if (oldOutput) return { cache: { majors: 0 }, old_output: summarizeOutput(oldOutput) };
  return { cache: { majors: 0 }, old_output: null };
}

export { loadCatalog, translateEnNames, buildPatchNotesSummary, syncManifestPatchNotes };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    // 任一致命异常：尽量保留旧产物并生成 .gz
    try {
      if (fs.existsSync(OUT_FILE)) {
        ensureGz(OUT_FILE);
        try { syncManifestPatchNotes(readJson(OUT_FILE)); } catch { /* ignore */ }
        STATS.fallback_preserved_old_output = true;
        console.error('[fallback]', e.message || e);
        console.log('[done]', JSON.stringify({ source: 'patch_notes', mode: 'live', fallback: true, error: String(e.message || e), warnings: STATS.warnings }, null, 2));
        process.exitCode = 0;
        return;
      }
    } catch { /* ignore */ }
    console.error('[FATAL]', e.stack || e.message);
    process.exitCode = 1;
  });
}
