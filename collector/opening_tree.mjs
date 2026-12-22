// opening_tree.mjs — 从各源阵容描述/结构化数据自动生成「开局定阵」决策树
// 数据来源：
//   1) DataTFT 阵容策略原始响应（raw/datatft/<ver>/<tier>/<window>/strategies/*.json）：
//      open / core / earlyDesc / midDesc / finalDesc / tags / titleApi / conditions / tips
//   2) 当前 families-index / families / consensus / catalog（真实 family_id、评级、专属强化、竖羁绊）
// 输出：www/data/opening-tree.json(+.gz)。每个条件节点对应 2~4 套推荐阵容（一对多），同一阵容可出现在多个开局方向下。
// 每日构建位置：derive.mjs 的 deriveAll() 末尾调用（build/split 之后，随每日阵容数据一起刷新）。
// 独立手动重跑：node collector/opening_tree.mjs [--www=<www 根目录|data 目录>] [--collector=<collector 目录>]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

function normalizeWwwData(wwwOrData) {
  if (!wwwOrData) return null;
  const p = path.resolve(wwwOrData);
  if (exists(path.join(p, 'catalog.json'))) return p;
  if (exists(path.join(p, 'data', 'catalog.json'))) return path.join(p, 'data');
  return p;
}

function defaultWwwData(collectorDir) {
  const cands = [
    path.resolve(collectorDir, '..', 'www', 'data'),
    path.resolve(collectorDir, '..', '..', 'tft-site-hex', 'www', 'data'),
  ];
  for (const c of cands) if (exists(path.join(c, 'catalog.json'))) return c;
  return cands[0];
}

function findStrategiesDir(collectorDir, explicit) {
  if (explicit) return path.resolve(explicit);
  const base = path.join(collectorDir, 'raw', 'datatft');
  if (!exists(base)) return null;
  const found = [];
  const walk = (dir, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (e.name === 'strategies') {
        let n = 0, latest = 0;
        try {
          for (const f of fs.readdirSync(p)) {
            if (!f.endsWith('.json')) continue;
            n++;
            latest = Math.max(latest, fs.statSync(path.join(p, f)).mtimeMs);
          }
        } catch { /* ignore */ }
        if (n) found.push({ dir: p, n, latest });
        continue;
      }
      if (depth < 4) walk(p, depth + 1);
    }
  };
  walk(base, 0);
  found.sort((a, b) => b.n - a.n || b.latest - a.latest);
  return found[0] ? found[0].dir : null;
}

function writeJsonGz(filePath, obj) {
  const s = JSON.stringify(obj, null, 2) + '\n';
  fs.writeFileSync(filePath, s, 'utf8');
  fs.writeFileSync(filePath + '.gz', zlib.gzipSync(Buffer.from(s, 'utf8'), { level: 9 }));
}

const normText = (s) => String(s || '').toLowerCase();
const uniq = (arr) => [...new Set(arr.filter(Boolean))];

function baseNameParts(name) {
  return String(name || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
}

/* ---------- 信号规则（中文 + DataTFT 英文描述均覆盖） ---------- */

const RE = {
  phys: /\bAD\b|B\.?\s*F\.?\s*Sword|Recurve Bow|attack speed|physical items?|physical damage|AD items?|AD unit|AD bruiser|AD marksman|AD carry|AD pair|AD slots|AD equipment|物理|大剑|反曲弓|攻速|羊刀/i,
  magic: /\bAP\b|Needlessly Large Rod|Tear Of The Goddess|magic items?|magic damage|AP items?|AP unit|AP backline|AP pairs|AP core|法系|法术|大棒|眼泪|女神之泪|无用大棒/i,
  tearRod: /Tear Of The Goddess|Needlessly Large Rod|大棒|眼泪|女神之泪|无用大棒/i,
  glove: /Sparring Gloves|Jeweled Gauntlet|critical strike|crit\b|拳套|暴击/i,
  econ: /\becon(?:omy)?\b|economic|经济海克斯|经济强化|经济好|利息/i,
  combat: /combat augment|combat hex|battle augment|战力海克斯|战力强化|item[- ]based augment|item augment|item-related augment|装备海克斯|装备类强化/i,
  artifact: /artifact|artifacts|神器/i,
  guinsoo: /Guinsoo|鬼索|羊刀/i,
  rift: /Riftbeast|野怪|copies|shows up a lot|lots of .*?(units|copies)|来牌|牌多|开局.{0,12}(棋子多|牌多)/i,
  star2: /2-star|two-star|两星|二星|2星/i,
};

const ARTIFACT_ALIASES = {
  中亚悖论: '中娅悖论',
  巫妖: '巫妖之祸',
  护臂: '探索者的护臂',
  三相: '三相之力',
  连指: '连指手套',
};

// 常见英文/俗称羁绊映射（DataTFT 英文描述使用的称呼 → catalog trait key）
const TRAIT_ALIASES = {
  defender: 'DA_Bodyguard19',
  bodyguard: 'DA_Bodyguard19',
  vocalist: 'DA_Frontman19',
  vocalists: 'DA_Frontman19',
  'lead singer': 'DA_Frontman19',
  'main singer': 'DA_Frontman19',
  headliner: 'DA_Frontman19',
  pentakill: 'DA_Pentakill19',
  'five kills': 'DA_Pentakill19',
  'ionic spark': 'DA_IonicSpark19',
  ionic: 'DA_IonicSpark19',
  'sea song': 'DA_OceanSong19',
  'ocean song': 'DA_OceanSong19',
  'beach pop': 'DA_OceanSong19',
  kda: 'DA_KDA19',
  'k/da': 'DA_KDA19',
  genius: 'DA_Prodigy19',
  prodigy: 'DA_Prodigy19',
  jazz: 'DA_Jazz19',
  classical: 'DA_Virtuosos19',
  'classical music': 'DA_Virtuosos19',
  virtuosos: 'DA_Virtuosos19',
  demon: 'DA_DemonVision19',
  demons: 'DA_DemonVision19',
  rock: 'DA_DemonVision19',
  demonvision: 'DA_DemonVision19',
  slayer: 'DA_Mosher19',
  mosher: 'DA_Mosher19',
  arcanist: 'DA_Arcanist19',
  mage: 'DA_Arcanist19',
  mages: 'DA_Arcanist19',
  spellweaver: 'DA_Arcanist19',
  trickshot: 'DA_Trickshot19',
  encore: 'DA_Encore19',
  heartsteel: 'DA_Heartsteel19',
  'heart of steel': 'DA_Heartsteel19',
  renegade: 'DA_Renegade19',
  renegades: 'DA_Renegade19',
  'true damage': 'DA_TrueDamage19',
  choreographer: 'DA_Choreographer19',
  juggernaut: 'DA_Juggernaut19',
  juggernauts: 'DA_Juggernaut19',
  hyperpop: 'DA_GlitterBomb19',
  illbeats: 'DA_Illbeats19',
  gufeng: 'DA_Heavenscale19',
  'gu feng': 'DA_Heavenscale19',
  edm: 'DA_EDM19',
};

function containsWord(hay, word) {
  const w = String(word || '').toLowerCase().trim();
  if (!w) return false;
  if (/^[a-z0-9 ']+$/.test(w)) {
    const re = new RegExp('(?:^|[^a-z])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^a-z]|$)', 'i');
    return re.test(hay);
  }
  return hay.includes(w);
}

function buildTraitMentions(cat) {
  const out = {};
  for (const [key, tr] of Object.entries(cat.traits || {})) {
    if (!tr) continue;
    if (tr.name_cn && tr.name_cn.length >= 2) out[tr.name_cn] = key;
    if (tr.name_en && tr.name_en.length >= 3 && !/^[A-Z]{1,3}$/.test(tr.name_en)) out[String(tr.name_en).toLowerCase()] = key;
  }
  for (const [alias, key] of Object.entries(TRAIT_ALIASES)) out[alias] = key;
  return out;
}

function detectTraits(text, traitMentions, catTraits) {
  const hay = normText(text);
  const keys = new Set();
  for (const [name, key] of Object.entries(traitMentions)) {
    if (!catTraits[key]) continue;
    if (containsWord(hay, name)) keys.add(key);
  }
  return keys;
}

function matchItems(text, cat, types, aliases) {
  const hay = String(text || '');
  const hits = new Set();
  for (const [key, it] of Object.entries(cat.items || {})) {
    if (!it || (types && !types.includes(it.type))) continue;
    let hit = false;
    if (it.name_en && it.name_en.length >= 4) {
      const re = new RegExp('(?:^|[^A-Za-z])' + String(it.name_en).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^A-Za-z]|$)', 'i');
      if (re.test(hay)) hit = true;
    }
    if (!hit && it.name_cn && it.name_cn.length >= 2 && hay.includes(it.name_cn)) hit = true;
    if (hit) hits.add(key);
  }
  if (aliases) {
    for (const [alias, targetName] of Object.entries(aliases)) {
      if (!hay.includes(alias)) continue;
      for (const [key, it] of Object.entries(cat.items || {})) {
        if (it && it.name_cn === targetName) hits.add(key);
      }
    }
  }
  return [...hits];
}

function rollText(tags) {
  const arr = Array.isArray(tags) ? tags : [];
  if (arr.some((t) => /Fast\s*8/i.test(t))) return '速8运营';
  if (arr.some((t) => /速升8级/.test(t))) return '速8运营';
  if (arr.some((t) => /6级追三星/.test(t))) return '6级追三星';
  if (arr.some((t) => /Lvl\s*5/i.test(t))) return '5级慢D追三';
  if (arr.some((t) => /Lvl\s*6\/7/i.test(t))) return '6/7级慢D追三';
  if (arr.some((t) => /Lvl\s*7\/8/i.test(t))) return '7/8级慢D追三';
  if (arr.some((t) => /Lvl\s*6/i.test(t))) return '6级慢D追三';
  if (arr.some((t) => /Lvl\s*7/i.test(t))) return '7级慢D追三';
  return null;
}


const OPENING_SOURCE_ORDER = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
const TRAIT_CONDITIONS = [
  ['trait-ionic', 'DA_IonicSpark19', '离子火花开局', '3 离子过渡 / 7 离子成型'],
  ['trait-penta', 'DA_Pentakill19', '五杀乐队开局', '3 五杀过渡 / 7 五杀成型'],
  ['trait-bodyguard', 'DA_Bodyguard19', '护卫开局', '护卫牌多或有护卫转'],
  ['trait-juggernaut', 'DA_Juggernaut19', '主宰开局', '主宰牌多或有主宰转'],
  ['trait-kda', 'DA_KDA19', 'K/DA 开局', 'KDA 牌多或走 KDA 体系'],
];

function readJsonIfExists(p, fallback = null) {
  try { return exists(p) ? readJson(p) : fallback; } catch { return fallback; }
}

/* ---------- 海外源原始文件定位（本地 collector raw 优先，兼容旧缓存回退） ---------- */
function repoRootOf(collectorDir) {
  return path.resolve(collectorDir, '..', '..');
}

function loadTftAcademyRaw(collectorDir) {
  const roots = [collectorDir, repoRootOf(collectorDir)];
  const cands = [];
  for (const r of roots) {
    const p = path.join(r, 'raw', 'tftacademy', 'comps.json');
    if (exists(p)) cands.push(p);
  }
  const htmlDir = path.join(collectorDir, 'raw', 'tftacademy');
  if (exists(htmlDir)) {
    for (const f of fs.readdirSync(htmlDir)) if (/\.html?$/i.test(f)) cands.push(path.join(htmlDir, f));
  }
  for (const p of cands) {
    if (/\.json$/i.test(p)) {
      const j = readJsonIfExists(p, null);
      const guides = Array.isArray(j) ? j : (j && (j.guides || j.data));
      if (Array.isArray(guides) && guides.length) return { guides, path: p };
    } else {
      try {
        const html = fs.readFileSync(p, 'utf8');
        const re = /<script[^>]*>([\s\S]*?)<\/script>/g;
        let m;
        while ((m = re.exec(html)) !== null) {
          const b = m[1] || '';
          if (!b.includes('finalComp') || !b.includes('guides')) continue;
          try {
            const o = JSON.parse(b);
            let inner = o;
            if (o && typeof o.body === 'string') inner = JSON.parse(o.body);
            const gs = inner && inner.guides;
            if (Array.isArray(gs) && gs.length && gs.some((g) => g && g.finalComp)) return { guides: gs, path: p };
          } catch { /* try next script */ }
        }
      } catch { /* try next candidate */ }
    }
  }
  return { guides: [], path: null };
}

function loadMetatftRaw(collectorDir) {
  const roots = [collectorDir, repoRootOf(collectorDir)];
  const dirs = [];
  for (const r of roots) {
    const d = path.join(r, 'raw', 'metatft');
    if (exists(d)) dirs.push(d);
  }
  // 本地 .scratch 远端适配器缓存仅作最后回退
  const fallbackDir = path.join(repoRootOf(collectorDir), '.scratch', 'tft-adapters', 'remote', 'raw', 'metatft');
  if (exists(fallbackDir)) dirs.push(fallbackDir);
  const simDir = path.join(repoRootOf(collectorDir), '.scratch', 'tft-adapters', 'sim', 'raw', 'metatft');
  if (exists(simDir)) dirs.push(simDir);
  let dataFile = null, proFile = null;
  for (const d of dirs) {
    const files = fs.readdirSync(d).filter((f) => /^comps_data.*\.json$/i.test(f));
    if (!dataFile && files.length) dataFile = path.join(d, files.find((f) => f === 'comps_data.json') || files[0]);
    const pro = path.join(d, 'pro_augments.json');
    if (!proFile && exists(pro)) proFile = pro;
    if (dataFile && proFile) break;
  }
  const dataDoc = dataFile ? readJsonIfExists(dataFile, null) : null;
  const clusters = dataDoc && dataDoc.results && dataDoc.results.data && dataDoc.results.data.cluster_details || null;
  const proDoc = proFile ? readJsonIfExists(proFile, null) : null;
  const proComps = proDoc && proDoc.comps && typeof proDoc.comps === 'object' ? proDoc.comps : null;
  return { clusters, proComps, dataPath: dataFile, proPath: proFile };
}

function loadOpggRawPayload(collectorDir) {
  const cands = [
    path.join(collectorDir, 'raw', 'opgg', 'meta-trends-comps.html'),
    path.join(collectorDir, 'raw', '_fetch_probe', 'opgg', 'meta-trends-comps.html'),
  ];
  const p = cands.find((x) => exists(x));
  if (!p) return { comps: [], path: null };
  try {
    const html = fs.readFileSync(p, 'utf8');
    let stream = '';
    const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      try { stream += JSON.parse('"' + m[1] + '"'); } catch { /* skip fragment */ }
    }
    let from = 0;
    while (true) {
      const idx = stream.indexOf('"payload":', from);
      if (idx < 0) break;
      const st = stream.indexOf('{', idx + 10);
      if (st < 0) break;
      let depth = 0, end = -1, ins = false, esc = false;
      for (let i = st; i < stream.length; i++) {
        const ch = stream[i];
        if (ins) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') ins = false; }
        else if (ch === '"') ins = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
      }
      if (end > 0) {
        try {
          const payload = JSON.parse(stream.slice(st, end));
          if (payload && payload.tables && payload.value && Array.isArray(payload.value.comps)) {
            return { comps: payload.value.comps, path: p };
          }
        } catch { /* try next payload */ }
      }
      from = idx + 10;
    }
  } catch { /* ignore parse failure */ }
  return { comps: [], path: p };
}

function loadTacticsGroups(collectorDir) {
  const dir = path.join(collectorDir, 'raw', 'tactics');
  if (!exists(dir)) return { byCode: new Map(), path: null };
  const files = fs.readdirSync(dir).filter((f) => /^api_team-compositions_.*\.json$/i.test(f)).sort();
  const byCode = new Map();
  let pathUsed = null;
  for (const f of files) {
    const doc = readJsonIfExists(path.join(dir, f), null);
    if (!doc || !Array.isArray(doc.groups)) continue;
    pathUsed = path.join(dir, f);
    for (const g of doc.groups) {
      const code = g && g.full && g.full.code;
      if (code && !byCode.has(String(code))) byCode.set(String(code), g);
    }
  }
  return { byCode, path: pathUsed };
}

/* ---------- 多源信号分类（海克斯强化 / 核心装备 / 节奏） ---------- */
const ECON_AUG_CN_RE = /金币|经济|利息|经验|升级|福袋|投资|贸易|DD街区|刷新|商店|门票|贪财|金蛋|摇钱树|金鳞|赌约|对冲|基金|赏金|分红|储蓄|存款|理财|生日礼物|意外之礼|闪若金鳞|大买特买|赶海|金霖龙|黄金命运|黄金赌约|利滚利/i;
const ECON_AUG_KEY_RE = /Money|GainGold|GoldDestiny|GoldenDragon|GoldenEgg|GoldenGamble|GoldenTicket|Investment|HedgeFund|TradeSector|CommerceCore|LevelUp|ShoppingSpree|MoneyMonsoon|BirthdayPresent|BonusGift|AllThatShimmers|ShimmerscaleEssence|PrismaticTicket|RerollExe|SoloLeveling|EarlyLearnings|Oceansong19_EconAugment/i;
const ARTIFACT_AUG_KEY_RE = /PortableForge|LivingForge|NestingAnvils|LatentForge|ForgedInStrength|Artifact|神器|锻炉/i;
function classifyAugment(key, nameCn, nameEn, classHint) {
  const k = String(key || ''), cn = String(nameCn || ''), en = String(nameEn || ''), hint = String(classHint || '');
  if (/HeroAugment/i.test(k) || /专属/.test(hint + cn)) return 'hero';
  if (ARTIFACT_AUG_KEY_RE.test(k + ' ' + cn + ' ' + en) || /神器/.test(hint)) return 'artifact';
  if (hint === '经济') return 'econ';
  if (hint === '装备' || hint === '战力') return 'combat';
  const base = k.replace(/_(Gold|Silver|Prismatic)$/i, '').replace(/Plus+$/i, '');
  if (ECON_AUG_CN_RE.test(cn) || ECON_AUG_KEY_RE.test(base) || ECON_AUG_KEY_RE.test(en)) return 'econ';
  return 'combat';
}

const AD_ITEM_RE = /InfinityEdge|LastWhisper|Deathblade|GiantSlayer|Bloodthirster|SteraksGage|GuinsoosRageblade|KrakensFury|RedBuff|RunaansHurricane|Quicksilver|EdgeOfNight|HandOfJustice|SpearOfShojin|MortalReminder|RapidFirecannon|StatikkShiv|HextechGunblade|TitansResolve/i;
const AP_ITEM_RE = /RabadonsDeathcap|ArchangelsStaff|JeweledGauntlet|Morellonomicon|VoidStaff|BlueBuff|AdaptiveHelm|NashorsTooth|Crownguard|JeweledLotus|Guardbreaker/i;
function classifyEquip(rawKey) {
  const key = String(rawKey || '');
  const a = AD_ITEM_RE.test(key), p = AP_ITEM_RE.test(key);
  if (a && !p) return 'ad';
  if (p && !a) return 'ap';
  return 'other';
}

function translateTftAcademyStyle(style) {
  return String(style || '')
    .replace(/4-Cost/ig, '4费').replace(/3-Cost/ig, '3费').replace(/2-Cost/ig, '2费').replace(/1-Cost/ig, '1费')
    .replace(/Fast\s*8/ig, '速8').replace(/Fast\s*9/ig, '速9').replace(/Reroll/ig, '追三')
    .replace(/\s+/g, ' ').trim();
}
function metatftLevelZh(level) {
  const s = String(level || '').trim();
  const map = {
    'Fast 8': '速8', 'Fast 9': '速9', 'lvl 5': '5级慢D', 'lvl 6': '6级慢D', 'lvl 7': '7级D牌', 'Standard': '常规运营',
  };
  return map[s] || s;
}
function tacticsPaceZh(levels) {
  if (!Array.isArray(levels) || !levels.length) return '';
  let best = null;
  for (const row of levels) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const lv = Number(row[0]), n = Number(row[1]) || 0;
    if (!Number.isFinite(lv)) continue;
    if (!best || n > best.n) best = { lv, n };
  }
  return best ? best.lv + '级成型' : '';
}

/* ---------- 主生成器 ---------- */

export function buildOpeningTree({ wwwData, collectorDir = HERE, strategiesDir, log = () => {} } = {}) {
  const wd = normalizeWwwData(wwwData) || defaultWwwData(collectorDir);
  const famFullDoc = readJson(path.join(wd, 'families.json'));
  const famIdxDoc = readJson(path.join(wd, 'families-index.json'));
  const consDoc = exists(path.join(wd, 'consensus.json')) ? readJson(path.join(wd, 'consensus.json')) : {};
  const cat = readJson(path.join(wd, 'catalog.json'));
  const manifest = exists(path.join(wd, 'manifest.json')) ? readJson(path.join(wd, 'manifest.json')) : {};

  const famIdx = new Map((famIdxDoc.families || []).map((f) => [f.family_id, f]));
  const famFull = new Map((famFullDoc.families || []).map((f) => [f.family_id, f]));
  const rank = new Map((consDoc.ranking || []).map((r) => [r.family_id, r]));
  const catTraits = cat.traits || {};
  const traitMentions = buildTraitMentions(cat);

  // ---- DataTFT strategies ----
  const stratDir = findStrategiesDir(collectorDir, strategiesDir);
  const dfCompToFid = new Map();
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) if (v.source === 'datatft' && v.source_comp_id != null) dfCompToFid.set(String(v.source_comp_id), f.family_id);
  }
  const stratById = new Map();
  const stratByFid = new Map();
  let strategyCount = 0;
  if (stratDir && exists(stratDir)) {
    for (const fn of fs.readdirSync(stratDir).sort()) {
      if (!fn.endsWith('.json')) continue;
      let doc;
      try { doc = readJson(path.join(stratDir, fn)); } catch { continue; }
      const s = doc && doc.data ? doc.data : doc;
      if (!s || s.id == null) continue;
      strategyCount++;
      const fid = dfCompToFid.get(String(s.id));
      if (!fid) continue;
      stratById.set(String(s.id), s);
      stratByFid.set(fid, s);
    }
  }

  // ---- 每个家族的文本与信号 ----
  const infoByFid = new Map();
  function scoreOf(fid) {
    const r = rank.get(fid);
    return r && r.consensus_score != null ? Number(r.consensus_score) : -1;
  }
  function tierOf(score) { return score >= 80 ? 'S' : score >= 60 ? 'A' : score >= 40 ? 'B' : score >= 20 ? 'C' : 'D'; }
  function heroAugmentsOf(fid) {
    const out = [];
    const full = famFull.get(fid);
    for (const v of (full && full.variants) || []) {
      for (const a of v.augments || []) {
        if (!a || !/HeroAugment/i.test(String(a.key || ''))) continue;
        if (out.some((x) => x.key === a.key)) continue;
        const meta = (cat.augments || {})[a.key] || {};
        out.push({ key: a.key, name_cn: meta.name_cn || a.name_cn || a.name || a.key, name_en: meta.name_en || a.name || '' });
      }
    }
    return out;
  }
  for (const fid of famIdx.keys()) {
    const idx = famIdx.get(fid);
    const full = famFull.get(fid);
    const s = stratByFid.get(fid) || null;
    const textAll = s ? [s.open, s.core, s.earlyDesc, s.midDesc, s.finalDesc, s.title, (s.tags || []).join(' '), (s.tips || []).map((t) => t.description || '').join(' ')].join(' ') : '';
    // 开局条件只看 open + core（早期过渡/carousel 装备优先级只作辅助，不直接当开局信号，避免误分类）
    const openCore = s ? [s.open, s.core].join(' ') : '';
    const signals = {
      phys: RE.phys.test(openCore),
      magic: RE.magic.test(openCore),
      tearRod: RE.tearRod.test(openCore),
      glove: RE.glove.test(openCore),
      econ: RE.econ.test(openCore),
      combat: RE.combat.test(openCore),
      artifact: RE.artifact.test(openCore),
      guinsoo: RE.guinsoo.test(openCore),
      rift: RE.rift.test(openCore),
      star2: RE.star2.test(openCore),
      fast8: !!(s && (s.tags || []).some((t) => /Fast\s*8/i.test(t))),
    };
    const artifacts = s ? matchItems(textAll, cat, ['aoen'], ARTIFACT_ALIASES) : [];
    const commonMentioned = s ? matchItems(openCore, cat, ['common', 'part'], null) : [];
    const heroAug = heroAugmentsOf(fid);
    // 羁绊归属：家族主羁绊 + 竖羁绊 + DataTFT titleApi 中的羁绊键（来源权威，避免辅助过渡羁绊串组）
    const traits = new Set();
    if (idx && idx.primary_trait && idx.primary_trait.key) traits.add(idx.primary_trait.key);
    for (const v of (full && full.variants) || []) if (v.vertical_trait && v.vertical_trait.key) traits.add(v.vertical_trait.key);
    if (s && Array.isArray(s.titleApi)) {
      for (const k of s.titleApi) if (catTraits[k]) traits.add(k);
      for (const k of s.titleApi) {
        const t = catTraits[k];
        if (t && t.name_cn && traitMentions[t.name_cn]) traits.add(traitMentions[t.name_cn]);
      }
    }
    infoByFid.set(fid, { fid, idx, full, strat: s, signals, artifacts, commonMentioned, heroAug, traits, score: scoreOf(fid), tier: null, paces: {}, hasPos: ((full && full.variants) || []).some((v) => v.positioning && Array.isArray(v.positioning.units) && v.positioning.units.length > 0) });
  }

  const allFids = [...famIdx.keys()].filter((fid) => infoByFid.has(fid)).sort((a, b) => scoreOf(b) - scoreOf(a) || a.localeCompare(b));
  const SOURCE_SET = new Set(OPENING_SOURCE_ORDER);
  const condHits = new Map(); // condId -> Map<fid, Map<source, note>>
  function addHit(condId, fid, source, text) {
    if (!famIdx.has(fid) || !SOURCE_SET.has(source)) return;
    let m = condHits.get(condId);
    if (!m) { m = new Map(); condHits.set(condId, m); }
    let sm = m.get(fid);
    if (!sm) { sm = new Map(); m.set(fid, sm); }
    if (sm.has(source)) return;
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t) sm.set(source, t);
  }
  function hitCount(condId, fid) {
    const sm = condHits.get(condId) && condHits.get(condId).get(fid);
    return sm ? sm.size : 0;
  }
  function hitPool(condId) {
    return condHits.get(condId) ? [...condHits.get(condId).keys()] : [];
  }
  function familySources(fid) {
    const set = new Set();
    const full = famFull.get(fid);
    for (const v of (full && full.variants) || []) if (SOURCE_SET.has(v.source)) set.add(v.source);
    return OPENING_SOURCE_ORDER.filter((s) => set.has(s));
  }
  const hasHangul = (str) => /[\uac00-\ud7af]/.test(String(str || ''));
  function cleanAugLabel(label) {
    const t = String(label || '').trim();
    if (!t || !/[\u4e00-\u9fff]/.test(t)) return '';
    if (/[\uac00-\ud7af]/.test(t) || /[丶灬犭]/.test(t)) return '';
    if (/^[A-Za-z0-9_.:-]+$/.test(t)) return '';
    return t;
  }

  const itemByRaw = new Map();
  for (const [k, it] of Object.entries(cat.items || {})) {
    if (!it) continue;
    itemByRaw.set(k, it);
    for (const x of [it.raw_key, it.bridge_key, it.name_cn, it.name_en]) {
      if (x && !itemByRaw.has(x)) itemByRaw.set(x, it);
    }
  }
  for (const [alias, target] of Object.entries(cat.item_aliases || {})) {
    if (itemByRaw.has(alias)) continue;
    const it = (cat.items || {})[target] || itemByRaw.get(target);
    if (it) itemByRaw.set(alias, it);
  }
  const catAugs = cat.augments || {};
  const heroAugEntries = Object.entries(catAugs).filter(([k]) => /HeroAugment/i.test(k));
  function normalizeHeroAugMeta(key, meta) {
    const m = String(key || '').match(/^DA_(.+?)19_HeroAugment$/i);
    const token = m ? m[1] : null;
    const heroUnitKey = token ? ('DA_' + token + '19') : null;
    let hu = heroUnitKey ? ((cat.units || {})[heroUnitKey] || null) : null;
    if (!hu && heroUnitKey) {
      const low = heroUnitKey.toLowerCase();
      const hit = Object.keys(cat.units || {}).find((k) => k.toLowerCase() === low);
      if (hit) hu = (cat.units || {})[hit];
    }
    return {
      key,
      name_cn: (meta && (meta.name_cn || meta.name_en)) || key,
      name_en: (meta && meta.name_en) || '',
      img: (meta && meta.img) || null,
      heroUnitKey: hu ? (hu.da_key || heroUnitKey) : heroUnitKey,
      heroName: (hu && (hu.name_cn || hu.name_en)) || token || key,
    };
  }
  function resolveHeroAugment(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (catAugs[s] && /HeroAugment/i.test(s)) return normalizeHeroAugMeta(s, catAugs[s]);
    for (const [k, meta] of heroAugEntries) {
      if (k.toLowerCase() === s.toLowerCase()) return normalizeHeroAugMeta(k, meta);
    }
    const norm = s.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [k, meta] of heroAugEntries) {
      const kn = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (norm && (kn === norm || kn.includes(norm) || norm.includes(kn))) return normalizeHeroAugMeta(k, meta);
    }
    let token = null;
    const m = s.match(/^(?:S19_|DA_)?([A-Za-z0-9]+?)(?:_?19)?_?HeroAugment$/i);
    if (m) token = m[1];
    if (!token) { const m2 = s.match(/([A-Za-z0-9]+?)19_?HeroAugment/i); if (m2) token = m2[1]; }
    if (token) {
      const re = new RegExp('^DA_' + token + '19_HeroAugment$', 'i');
      const hit = heroAugEntries.find(([k]) => re.test(k));
      if (hit) return normalizeHeroAugMeta(hit[0], hit[1]);
    }
    return null;
  }
  function resolveEmblem(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    let it = itemByRaw.get(s) || (cat.items || {})[s] || null;
    if (!it && cat.item_aliases && cat.item_aliases[s]) it = (cat.items || {})[cat.item_aliases[s]] || null;
    if (it) {
      let tkey = it.emblemTraitKey || null;
      if (!tkey) {
        const m = String(it.key || '').match(/^DA_(.+?)19_Emblem$/i);
        if (m) {
          const want = m[1].toLowerCase().replace(/[^a-z0-9]/g, '');
          tkey = Object.keys(catTraits).find((k) => {
            const t = catTraits[k] || {};
            const kn = k.toLowerCase().replace(/^da_/, '').replace(/19$/, '').replace(/[^a-z0-9]/g, '');
            const en = String(t.name_en || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            return kn === want || (en && en === want);
          }) || null;
        }
      }
      if (tkey && catTraits[tkey]) return { itemKey: it.key, item: it, traitKey: tkey, trait: catTraits[tkey] };
    }
    const m = s.match(/emblem[-_ ]?([a-z0-9]+)/i);
    if (m) {
      const want = m[1].toLowerCase().replace(/[^a-z0-9]/g, '');
      for (const [k, it] of Object.entries(cat.items || {})) {
        if (!it || !it.emblemTraitKey || !catTraits[it.emblemTraitKey]) continue;
        const tr = catTraits[it.emblemTraitKey] || {};
        const en = String(tr.name_en || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const keyTok = String(it.emblemTraitKey).toLowerCase().replace(/^da_/, '').replace(/19$/, '').replace(/[^a-z0-9]/g, '');
        if (en === want || keyTok === want) return { itemKey: k, item: it, traitKey: it.emblemTraitKey, trait: tr };
      }
    }
    return null;
  }
  function emblemLabelOf(traitKey, trait) {
    const short = { DA_Pentakill19: '五杀转职', DA_Jazz19: '爵士转职', DA_KDA19: 'K/DA 转职' };
    if (short[traitKey]) return short[traitKey];
    return (trait && trait.name_cn ? trait.name_cn : traitKey) + '转职';
  }
  function heroAugLabelOf(aug) {
    const nm = String(aug.name_cn || '').trim();
    const compactName = nm && nm.length <= 6 && !/[，,。.!！?？\s]/.test(nm);
    return aug.heroName + ' · ' + (compactName ? nm : '专属强化');
  }
  function itemNameZh(key, fallback) {
    const it = itemByRaw.get(String(key || ''));
    return (it && (it.name_cn || it.name_en)) || fallback || String(key || '').replace(/^DA_|^TFT_Item_/i, '');
  }
  function itemCatOf(key, fallback) {
    const it = itemByRaw.get(String(key || ''));
    return classifyEquip(String(key || '') + ' ' + (it && it.key || '') + ' ' + (fallback || ''));
  }

  // ---------- 1) DataTFT：既有策略文本 open/core 提炼 ----------
  for (const fid of allFids) {
    const info = infoByFid.get(fid);
    if (!info.strat) continue;
    const sig = info.signals;
    if (sig.tearRod) addHit('ap-tear', fid, 'datatft', '开局描述：眼泪/大棒起手，适合法系散件开局。');
    if (sig.magic) addHit('ap-magic', fid, 'datatft', '开局描述：法系装备多或 AP 过渡，拿到法系散件可考虑。');
    if (sig.phys) addHit('phys-bf', fid, 'datatft', '开局描述：大剑/攻速等物理散件起手。');
    if (sig.guinsoo) addHit('phys-guinsoo', fid, 'datatft', '开局描述：鬼索的狂暴之刃起手可直接定阵。');
    if (sig.econ) addHit('hex-econ', fid, 'datatft', '开局描述：拿到经济海克斯 / 经济好时作为备选方向。');
    if (sig.combat || sig.artifact || info.artifacts.length) addHit('hex-combat', fid, 'datatft', '开局描述：拿到战力、装备或神器类海克斯时优先考虑。');
    if (sig.rift || sig.star2) addHit('start-rift', fid, 'datatft', '开局描述：野怪来牌多或 2 星核心开局。');
    if (info.artifacts.length || sig.artifact) addHit('start-artifact', fid, 'datatft', '海克斯拿到适合主C的神器即可定阵。');
    for (const [cid, tkey] of TRAIT_CONDITIONS) {
      if (info.traits.has(tkey)) addHit(cid, fid, 'datatft', 'DataTFT 体系归类：主羁绊/竖羁绊为「' + ((catTraits[tkey] && catTraits[tkey].name_cn) || tkey) + '」。');
    }
  }

  // ---------- 2) TFT Academy：tips(Stage 2) / augmentsTip / augmentTypes / carousel ----------
  const taRaw = loadTftAcademyRaw(collectorDir);
  const taByComp = new Map();
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) if (v.source === 'tftacademy' && v.source_comp_id) taByComp.set(String(v.source_comp_id), f.family_id);
  }
  let taMatched = 0;
  for (const g of taRaw.guides) {
    const fid = taByComp.get(String(g.compSlug || g.id || ''));
    if (!fid) continue;
    const info = infoByFid.get(fid);
    if (!info) continue;
    taMatched++;
    const styleZh = translateTftAcademyStyle(g.style);
    const diffZh = ({ EASY: '简单', MEDIUM: '中等', HARD: '困难' })[String(g.difficulty || '').toUpperCase()] || '';
    const suffix = (styleZh || diffZh) ? '（' + [styleZh, diffZh ? '难度' + diffZh : ''].filter(Boolean).join(' / ') + '）' : '';
    const tips = Array.isArray(g.tips) ? g.tips : [];
    const tips2 = (tips.find((t) => /stage\s*2/i.test(String(t && t.stage || ''))) || {}).tip || '';
    const tipsAll = tips.map((t) => (t && t.tip) || '').join(' ');
    const augTip = String(g.augmentsTip || '');
    const earlyText = [tips2, augTip, tipsAll].join(' ');
    const ta = (cond, text) => addHit(cond, fid, 'tftacademy', text + suffix);
    const types = new Set((g.augmentTypes || []).map((x) => String(x).toUpperCase()));
    if (types.has('ECON') || /\becon(?:omy)?\b/i.test(augTip + ' ' + tips2)) {
      const win = /\bwin\s*streak\b/i.test(tips2);
      ta('hex-econ', win ? '2-1 拿到经济海克斯且连胜优先考虑' : '推荐经济类海克斯，适合运营提速');
    }
    if (types.has('ITEMS') || types.has('COMBAT')) ta('hex-combat', '推荐装备 / 战力类海克斯强化');
    if (types.has('HERO') || /hero augment/i.test(earlyText)) ta('hex-hero', '英雄专属海克斯契合时再定阵');
    if (types.has('EMBLEM')) {
      for (const [cid, tkey] of TRAIT_CONDITIONS) {
        if (info.traits.has(tkey)) ta(cid, '有对应转职 / 纹章时优先考虑');
      }
    }
    const carousel = (g.carousel || []).map((x) => String(x && x.apiName || '')).filter(Boolean);
    const carSet = new Set(carousel);
    if (carSet.has('DA_Component_BFSword') || carSet.has('DA_Component_RecurveBow') || /\bAD\b|physical|attack damage/i.test(tips2 + ' ' + augTip)) {
      const streak = /win.?streak|strong AD opener/i.test(tips2);
      ta('phys-bf', streak ? '2 阶段用物理散件争取连胜，优先大剑 / 反曲弓' : '起手优先大剑 / 反曲弓等物理散件');
    }
    if (carSet.has('DA_Component_TearOfTheGoddess') || carSet.has('DA_Component_NeedlesslyLargeRod')) {
      ta('ap-tear', '起手优先眼泪 / 大棒，法系散件可定阵');
    }
    const gText = augTip + ' ' + tips2;
    if (carSet.has('DA_GuinsoosRageblade') || (/(?:can go|prioritize|need|build|make|good with|slam)[^.]{0,30}guinsoo|guinsoo[^.]{0,30}(?:bis|core|items?)/i.test(gText) && !/not\s+(?:go\s+)?(?:rageblade|guinsoo)|no\s+rageblade/i.test(gText))) {
      ta('phys-guinsoo', '羊刀（鬼索的狂暴之刃）起手优先');
    }
    if (/\bAP\b|magic items?|magic opener|AP opener|slam[^.]{0,20}\bAP\b/i.test(gText)) ta('ap-magic', '2 阶段用法系 / AP 过渡，优先法系装备');
    if (/artifact|portable forge|living forge|anvil/i.test(earlyText) || carousel.some((k) => /Artifact|ornn-/i.test(k))) ta('start-artifact', '神器 / 锻造类强化可提前定阵');
    if (/(?:2\*|2-star|two-star|upgraded opener|upgraded units)/i.test(gText)) ta('start-rift', '2 阶段用 2 星核心 / 强势过渡开局');
    if (styleZh && !info.paces.tftacademy) info.paces.tftacademy = styleZh;
  }

  // ---------- 3) TFT Labs：augment_guide / augment_priority / item_priority / deck_detail 韩文关键词 ----------
  const labsPath = path.join(collectorDir, 'raw', 'tftlabs', 'comps.json');
  const labsRawDoc = readJsonIfExists(labsPath, null);
  const labsArr = Array.isArray(labsRawDoc) ? labsRawDoc : (labsRawDoc && typeof labsRawDoc === 'object' ? Object.values(labsRawDoc) : []);
  const labsByKey = new Map();
  for (const c of labsArr) {
    if (!c) continue;
    if (c.id != null) labsByKey.set(String(c.id), c);
    if (c.slug) { labsByKey.set(String(c.slug), c); labsByKey.set('comp-' + String(c.slug), c); }
  }
  let labsMatched = 0;
  for (const f of famFullDoc.families || []) {
    const fid = f.family_id;
    const info = infoByFid.get(fid);
    if (!info) continue;
    const vars = (f.variants || []).filter((v) => v.source === 'tftlabs');
    let c = null;
    for (const v of vars) { c = labsByKey.get(String(v.source_comp_id)); if (c) break; }
    if (!c) continue;
    labsMatched++;
    const lab = (cond, text) => addHit(cond, fid, 'tftlabs', text);
    let dd = {};
    try { dd = JSON.parse(c.deck_detail_json || '{}') || {}; } catch { dd = {}; }
    const guideText = String(c.augment_guide || '');
    const deckText = [dd.key, dd.early].filter(Boolean).join(' ');
    const allText = guideText + ' ' + deckText;
    if (/영웅\s*증강|영증/.test(allText)) lab('hex-hero', '需要英雄专属强化才能成型');
    if (/유물/.test(allText)) lab('start-artifact', '有合适神器时优先考虑');
    if (/상징|문장/.test(allText)) {
      for (const [cid, tkey] of TRAIT_CONDITIONS) if (info.traits.has(tkey)) lab(cid, '有对应转职 / 纹章时优先考虑');
    }
    if (/돈\s*증강|돈이\s*많|경제\s*증강|연승을\s*위한\s*증강/.test(allText) || /돈/.test(guideText)) lab('hex-econ', '需要经济 / 金币类强化支撑');
    if (/전투\s*증강|전투\s*증강체/.test(allText) || /전투/.test(guideText)) lab('hex-combat', '需要战力类强化补强');
    if (/칼\s*칼|대검/.test(guideText)) lab('phys-bf', '装备优先大剑 / 物理装');
    let priArr = [];
    try { priArr = JSON.parse(c.augment_priority_json || '[]'); } catch { priArr = []; }
    if (Array.isArray(priArr) && priArr.length) {
      const zh = priArr.map((x) => ({ '돈': '经济', '아이템': '装备', '전투': '战力' }[x] || x)).filter(Boolean);
      const prio = zh.join(' > ');
      if (priArr[0] === '돈') lab('hex-econ', '海克斯优先级首位：经济（' + prio + '）');
      else if (priArr[0] === '아이템' || priArr[0] === '전투') lab('hex-combat', '海克斯优先级首位：' + zh[0] + '（' + prio + '）');
    }
    let ip = [];
    try { ip = JSON.parse(c.item_priority_json || '[]'); } catch { ip = []; }
    const topKeys = [];
    let topArtifact = false;
    for (const tok of (Array.isArray(ip[0]) ? ip[0] : [])) {
      if (!tok || tok.type !== 'item') continue;
      const k = String(tok.key || '');
      if (!k) continue;
      if (/^ornn-|artifact/i.test(k)) topArtifact = true;
      else topKeys.push(k);
    }
    const firstKey = topKeys[0] || '';
    if (topArtifact) lab('start-artifact', '起手装备优先神器');
    if (/NeedlesslyLargeRod/i.test(firstKey) || (/TearOfTheGoddess/i.test(firstKey) && !topKeys.some((k) => /BFSword|RecurveBow/i.test(k)))) lab('ap-tear', '起手装备优先眼泪 / 大棒');
    if (/BFSword|RecurveBow/i.test(firstKey)) lab('phys-bf', '起手装备优先大剑 / 反曲弓');
    if (/GuinsoosRageblade/i.test(firstKey)) lab('phys-guinsoo', '装备优先鬼索的狂暴之刃');
    const allItemRaw = JSON.stringify(ip || []);
    for (const [cid, tkey] of TRAIT_CONDITIONS) {
      if (!info.traits.has(tkey)) continue;
      const tr = catTraits[tkey] || {};
      const slug = String(tr.name_en || tkey).toLowerCase().replace(/[^a-z0-9]/g, '');
      if (slug && new RegExp('emblem-' + slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(allItemRaw)) lab(cid, '装备 / 纹章优先级含对应转职');
    }
  }

  // ---------- 4) MetaTFT：levelling 节奏 + Pro Augments（S 级 / 首梯队）分类 ----------
  const mtRaw = loadMetatftRaw(collectorDir);
  const mtByClusterFid = new Map();
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) if (v.source === 'metatft' && v.source_comp_id != null) mtByClusterFid.set(String(v.source_comp_id), f.family_id);
  }
  let mtMatched = 0, mtProMatched = 0;
  for (const [clusterId, fid] of mtByClusterFid.entries()) {
    const info = infoByFid.get(fid);
    if (!info) continue;
    const c = mtRaw.clusters && mtRaw.clusters[clusterId];
    if (c) {
      mtMatched++;
      const pace = metatftLevelZh(c.levelling);
      if (pace && !info.paces.metatft) info.paces.metatft = pace;
    }
    const pc = mtRaw.proComps && mtRaw.proComps[clusterId];
    if (pc && Array.isArray(pc.tiers) && pc.tiers.length) {
      const pickTier = pc.tiers.find((t) => /^S$/i.test(String(t && t.label || ''))) || pc.tiers[0];
      const items = (pickTier && Array.isArray(pickTier.items)) ? pickTier.items.slice() : [];
      if (items.length) {
        mtProMatched++;
        const groups = { econ: [], hero: [], artifact: [], combat: [] };
        for (const k of items) {
          const meta = catAugs[k] || {};
          const catg = classifyAugment(k, meta.name_cn, meta.name_en);
          const nm = cleanAugLabel(meta.name_cn || meta.name_en || '') || '';
          groups[catg].push(nm);
        }
        const tierLabel = String(pickTier.label || 'S');
        const proText = (arr) => { const nm = arr.filter(Boolean).slice(0, 2).join('、'); return nm ? ('：' + nm) : '。'; };
        if (groups.econ.length) addHit('hex-econ', fid, 'metatft', 'Pro Augments ' + tierLabel + ' 级推荐经济类强化' + proText(groups.econ));
        if (groups.hero.length) addHit('hex-hero', fid, 'metatft', 'Pro Augments ' + tierLabel + ' 级推荐专属强化' + proText(groups.hero));
        if (groups.artifact.length) addHit('start-artifact', fid, 'metatft', 'Pro Augments ' + tierLabel + ' 级推荐神器类强化' + proText(groups.artifact));
        if (groups.combat.length) addHit('hex-combat', fid, 'metatft', 'Pro Augments ' + tierLabel + ' 级推荐战力/装备类强化' + proText(groups.combat));
      }
    }
  }

  // ---------- 5) OP.GG：requirementBadges（英雄强化 / 转职需求） ----------
  const opRaw = loadOpggRawPayload(collectorDir);
  const opFidById = new Map();
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) if (v.source === 'opgg' && v.source_comp_id != null) opFidById.set(String(v.source_comp_id), f.family_id);
  }
  let opBadgeMatched = 0, opMatched = 0;
  for (const c of opRaw.comps) {
    const fid = opFidById.get(String(c && c.id || ''));
    if (!fid) continue;
    opMatched++;
    for (const b of (Array.isArray(c.requirementBadges) ? c.requirementBadges : [])) {
      if (!b) continue;
      if (b.type === 'augment') {
        const am = catAugs[b.key] || {};
        const nm = cleanAugLabel(am.name_cn || b.name || '');
        addHit('hex-hero', fid, 'opgg', nm ? ('阵容需求徽章：需要英雄专属强化「' + nm + '」。') : '阵容需求徽章：需要英雄专属强化。');
        opBadgeMatched++;
      } else if (b.type === 'emblem') {
        const tk = String(b.key || '').replace(/_Emblem$/i, '');
        const hit = TRAIT_CONDITIONS.find(([, tkey]) => tkey === tk);
        if (hit) {
          const tname = (catTraits[tk] && catTraits[tk].name_cn) || '';
          addHit(hit[0], fid, 'opgg', tname ? ('阵容需求徽章：需要「' + tname + '」转职。') : '阵容需求徽章：需要对应转职。');
          opBadgeMatched++;
        }
      }
    }
  }

  // ---------- 6) Tactics.tools：raw 核心装备统计 + 等级节奏（无开局文字 / 无强化字段） ----------
  const tacRaw = loadTacticsGroups(collectorDir);
  const tacByFid = new Map();
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) {
      if (v.source !== 'tactics' || !v.source_comp_id) continue;
      const g = tacRaw.byCode.get(String(v.source_comp_id));
      if (g) { tacByFid.set(f.family_id, g); break; }
    }
  }
  const tacMatched = tacByFid.size;
  let tacItemHits = 0;
  for (const [fid, g] of tacByFid.entries()) {
    const info = infoByFid.get(fid);
    if (!info || !g.full) continue;
    const pace = tacticsPaceZh(g.full.levels);
    if (pace) info.paces.tactics = pace;
    const carryKey = info.idx && info.idx.carry && info.idx.carry.unit_key;
    const ui = (g.full.unitItems || []).filter((x) => x && x.unitId === carryKey);
    if (!ui.length) continue;
    const w = new Map();
    for (const x of ui.slice().sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 8)) w.set(x.itemId, (w.get(x.itemId) || 0) + (Number(x.count) || 0));
    const top = [...w.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
    let ad = 0, ap = 0;
    const adN = [], apN = [];
    for (const k of top) {
      const c = itemCatOf(k);
      const nm = itemNameZh(k);
      if (c === 'ad') { ad++; adN.push(nm); }
      else if (c === 'ap') { ap++; apN.push(nm); }
    }
    if (ad >= 2 && ad > ap) { addHit('phys-bf', fid, 'tactics', '主C核心装备偏物理：' + adN.slice(0, 2).join('、')); tacItemHits++; }
    else if (ap >= 2 && ap > ad) { addHit('ap-magic', fid, 'tactics', '主C核心装备偏法系：' + apN.slice(0, 2).join('、')); tacItemHits++; }
  }

  // ---------- 7) 全部 7 源 variants：推荐强化清单（策展/Pro）+ 主C核心装备（所有 roster 已解析源） ----------
  const augGroups = new Map(); // fid|source|cat -> names[]
  const itemVotes = new Map(); // fid|source -> {ad, ap, adNames, apNames}
  const variantCountBySource = {};
  for (const f of famFullDoc.families || []) {
    for (const v of f.variants || []) variantCountBySource[v.source] = (variantCountBySource[v.source] || 0) + 1;
  }
  for (const f of famFullDoc.families || []) {
    const fid = f.family_id;
    const info = infoByFid.get(fid);
    if (!info) continue;
    for (const v of f.variants || []) {
      const src = v.source;
      if (!SOURCE_SET.has(src)) continue;
      for (const a of v.augments || []) {
        if (!a) continue;
        const key = String(a.key || a.hexId || '');
        const meta = catAugs[key] || {};
        const catg = classifyAugment(key, a.name_cn || meta.name_cn, a.name || a.name_en || meta.name_en, a.class);
        if (!catg) continue;
        let label = cleanAugLabel(a.name_cn || meta.name_cn || a.name || '');
        if (!label) label = cleanAugLabel(meta.name_cn || '');
        const gkey = fid + '|' + src + '|' + catg;
        let g = augGroups.get(gkey);
        if (!g) { g = []; augGroups.set(gkey, g); }
        if (label && !g.includes(label)) g.push(label);
      }
      if (src === 'datatft') continue;
      const carry = (info.idx && info.idx.carry) || {};
      const u = (v.roster || []).find((x) => x && ((carry.unit_key && x.unit_key === carry.unit_key) || (carry.name && x.name === carry.name)));
      if (!u) continue;
      const seen = new Set();
      const rawItems = [];
      for (const r of (u.items_resolved || [])) {
        const rk = r && (r.raw_key || r.raw || r.name_cn);
        if (rk && !seen.has(rk)) { seen.add(rk); rawItems.push({ key: rk, name: r.name_cn || r.name || null }); }
      }
      if (!rawItems.length) {
        for (const raw of (u.items || [])) {
          if (!raw || seen.has(raw)) continue;
          seen.add(raw);
          rawItems.push({ key: raw, name: null });
        }
      }
      for (const it of rawItems.slice(0, 4)) {
        const catg = itemCatOf(it.key, it.name);
        if (catg === 'other') continue;
        const nm = itemNameZh(it.key, it.name);
        const vkey = fid + '|' + src;
        let votes = itemVotes.get(vkey);
        if (!votes) { votes = { ad: 0, ap: 0, adNames: new Set(), apNames: new Set() }; itemVotes.set(vkey, votes); }
        if (catg === 'ad') { votes.ad++; votes.adNames.add(nm); }
        else if (catg === 'ap') { votes.ap++; votes.apNames.add(nm); }
      }
    }
  }
  const AUG_COND = { hero: 'hex-hero', econ: 'hex-econ', artifact: 'start-artifact', combat: 'hex-combat' };
  for (const [gkey, names] of augGroups.entries()) {
    const [fid, src, catg] = gkey.split('|');
    const nm = names.filter((x) => cleanAugLabel(x)).slice(0, 2).join('、');
    const label = nm ? '「' + nm + '」' : '';
    const text = !nm ? (catg === 'hero' ? '核心开关：英雄专属强化。'
      : catg === 'econ' ? '推荐强化含经济类海克斯。'
      : catg === 'artifact' ? '推荐强化含神器类强化。'
      : '推荐强化含战力 / 装备类强化。')
      : (catg === 'hero' ? ('核心开关：专属强化' + label + '。')
      : catg === 'econ' ? ('推荐强化含经济类' + label + '。')
      : catg === 'artifact' ? ('推荐强化含神器类' + label + '。')
      : ('推荐强化含战力 / 装备类' + label + '。'));
    addHit(AUG_COND[catg], fid, src, text);
  }
  for (const [vkey, votes] of itemVotes.entries()) {
    const [fid, src] = vkey.split('|');
    if (votes.ad >= 2 && votes.ad > votes.ap) {
      addHit('phys-bf', fid, src, '主C核心装备偏物理：' + [...votes.adNames].slice(0, 2).join('、'));
    } else if (votes.ap >= 2 && votes.ap > votes.ad) {
      addHit('ap-magic', fid, src, '主C核心装备偏法系：' + [...votes.apNames].slice(0, 2).join('、'));
    }
  }

  // ---------- 8) 特定羁绊条件：家族主羁绊/竖羁绊的结构化归属（补齐各源来源标注） ----------
  for (const [cid, tkey] of TRAIT_CONDITIONS) {
    const tr = catTraits[tkey];
    if (!tr) continue;
    const tname = tr.name_cn || tr.name_en || tkey;
    for (const fid of allFids) {
      const info = infoByFid.get(fid);
      if (!info || !info.traits.has(tkey)) continue;
      for (const src of familySources(fid)) addHit(cid, fid, src, '阵容归类为「' + tname + '」体系，可作开局过渡参考。');
    }
  }

  // ---------- 9) 特殊条件阵容：具体英雄专属强化 / 具体转职（严格映射，无法对应者不进专属分支）----------
  // 结构字段：hero_augment_key（各源适配器解析）/ required_emblems（各源适配器解析）。
  // 英雄强化必须与家族主 C（carry）一致，避免错配 deck 硬挂到错误专属分支；转职必须能解析到具体纹章/trait。
  const specialPools = { artifact: new Set(), other: new Set() };
  const specificHero = new Map();   // augKey -> { aug, fids:Set }
  const specificEmblem = new Map(); // traitKey -> { emblem, fids:Set }
  let unmatchedHeroSignals = 0, unmatchedEmblemSignals = 0;
  for (const fid of allFids) {
    const info = infoByFid.get(fid);
    const full = info && info.full;
    if (!full) continue;
    const carryKey = (full.carry && full.carry.unit_key) || (info.idx && info.idx.carry && info.idx.carry.unit_key) || null;
    const rosterKeys = new Set();
    for (const vv of full.variants || []) for (const u of vv.roster || []) if (u && u.unit_key) rosterKeys.add(u.unit_key);
    for (const v of full.variants || []) {
      const src = v.source;
      if (!SOURCE_SET.has(src)) continue;
      const reason = String(v.situational_reason || '').trim();
      // 英雄专属强化：只认显式 hero_augment_key / 英雄强化标记下的 HeroAugment 条目
      const heroRaw = [];
      if (v.hero_augment_key) heroRaw.push(v.hero_augment_key);
      const heroLike = v.hero_augment === true || /英雄强化|hero_augment/i.test(reason) || !!v.hero_augment_key;
      if (heroLike) {
        for (const a of v.augments || []) {
          if (a && /HeroAugment/i.test(String(a.key || a.name || ''))) heroRaw.push(a.key || a.name);
        }
      }
      const seenHero = new Set();
      for (const raw of heroRaw) {
        const aug = resolveHeroAugment(raw);
        if (!aug || seenHero.has(aug.key)) continue;
        seenHero.add(aug.key);
        const carryOk = carryKey && aug.heroUnitKey && String(carryKey).toLowerCase() === String(aug.heroUnitKey).toLowerCase();
        const rosterOk = !rosterKeys.size || rosterKeys.has(aug.heroUnitKey);
        if (!carryOk || !rosterOk) { unmatchedHeroSignals++; continue; }
        let g = specificHero.get(aug.key);
        if (!g) { g = { aug, fids: new Set() }; specificHero.set(aug.key, g); }
        g.fids.add(fid);
        addHit('hero-' + aug.key, fid, src, '阵容依赖英雄专属强化「' + aug.name_cn + '」（' + aug.heroName + '专属）。');
      }
      // 具体转职：只认显式 required_emblems，解析到具体纹章 trait；解析不了的计未匹配，不挂笼统分类
      const embRaw = Array.isArray(v.required_emblems) ? v.required_emblems : [];
      const seenEmb = new Set();
      for (const raw of embRaw) {
        const emb = resolveEmblem(raw);
        if (!emb) { unmatchedEmblemSignals++; continue; }
        if (seenEmb.has(emb.traitKey)) continue;
        seenEmb.add(emb.traitKey);
        let g = specificEmblem.get(emb.traitKey);
        if (!g) { g = { emblem: emb, fids: new Set() }; specificEmblem.set(emb.traitKey, g); }
        g.fids.add(fid);
        addHit('emblem-' + emb.traitKey, fid, src, '阵容需要「' + (emb.trait.name_cn || emb.traitKey) + '」转职（' + (emb.item.name_cn || emb.item.key) + '）。');
      }
      if (isSituationReasonArtifact(reason)) {
        specialPools.artifact.add(fid);
        addHit('start-artifact', fid, src, '特殊条件（' + reason + '）：拿到对应神器再定阵。');
      }
      if (reason && !/英雄强化|hero_augment|转职|纹章|emblem|神器|artifact/i.test(reason)) {
        specialPools.other.add(fid);
        addHit('special-other', fid, src, '特殊条件（' + reason + '）：满足前置条件时再考虑。');
      }
    }
  }
  function isSituationReasonArtifact(reason) { return /神器|artifact/i.test(String(reason || '')); }

  function variantIdOf(idx, opts = {}) {
    const vs = (idx && idx.variants) || [];
    if (!vs.length) return null;
    const pref = ['tftacademy', 'lolchess', 'tftlabs', 'tactics', 'opgg', 'metatft', 'datatft'];
    const full = opts.fid && infoByFid.get(opts.fid)?.full;
    const fvs = (full && full.variants) || [];
    const pickFrom = (arr) => {
      for (const src of pref) {
        const hit = arr.find((v) => v.source === src && v.variant_id);
        if (hit) return hit.variant_id;
      }
      return arr[0] && arr[0].variant_id || null;
    };
    if (opts.kind === 'hero' && opts.augmentKey) {
      const hit = fvs.filter((v) => {
        const keys = [v.hero_augment_key];
        for (const a of v.augments || []) if (a && /HeroAugment/i.test(String(a.key || a.name || ''))) keys.push(a.key || a.name);
        return keys.some((k) => { const r = resolveHeroAugment(k); return r && r.key === opts.augmentKey; });
      });
      if (hit.length) return pickFrom(hit);
    }
    if (opts.kind === 'emblem' && opts.traitKey) {
      const hit = fvs.filter((v) => (v.required_emblems || []).some((raw) => { const e = resolveEmblem(raw); return e && e.traitKey === opts.traitKey; }));
      if (hit.length) return pickFrom(hit);
    }
    return pickFrom(vs);
  }

  function makeCompNode(fid, condId, condLabel, opts = {}) {
    const info = infoByFid.get(fid);
    const idx = info && info.idx;
    if (!idx) return null;
    const s = info.strat;
    const roll = rollText(s && s.tags);
    const arts = (info.artifacts || []).map((k) => (cat.items[k] && (cat.items[k].name_cn || cat.items[k].name_en)) || k);
    const hero = info.heroAug && info.heroAug[0];
    const tags = [];
    if (roll) tags.push(roll);
    if (opts.highlightTrait && catTraits[opts.highlightTrait]) tags.push(catTraits[opts.highlightTrait].name_cn);
    if (opts.kind === 'hero') tags.push('专属：' + (opts.augmentName || (hero && hero.name_cn) || '英雄强化'));
    if (arts.length && opts.kind === 'artifact') tags.push('神器：' + arts.slice(0, 2).join('/'));
    if (opts.kind === 'emblem') tags.push(opts.emblemLabel || '需特定转职');
    if (opts.kind === 'special') tags.push('特殊条件');
    if (!tags.length && idx.primary_trait && idx.primary_trait.name) tags.push(idx.primary_trait.name);
    if (!roll && info.paces && info.paces.metatft && opts.kind !== 'trait') tags.push(info.paces.metatft);

    let notes = [];
    const sm = condHits.get(condId) && condHits.get(condId).get(fid);
    if (sm) {
      for (const src of OPENING_SOURCE_ORDER) {
        if (!sm.has(src)) continue;
        let txt = sm.get(src);
        const pace = info.paces && info.paces[src];
        if (pace && (src === 'metatft' || src === 'tactics') && !txt.includes(pace)) txt += '（' + pace + '）';
        notes.push({ source: src, text: txt });
      }
    }
    if (!notes.length) {
      const fallback = [];
      if (opts.kind === 'hero' && (opts.augmentName || hero)) fallback.push('核心开关：专属强化「' + (opts.augmentName || hero.name_cn) + '」。');
      if (opts.kind === 'artifact') fallback.push('海克斯拿到适合的神器即可定阵' + (arts.length ? '（' + arts.slice(0, 3).join('、') + '）' : '') + '。');
      if (opts.kind === 'emblem') fallback.push(opts.emblemLabel ? ('需要「' + opts.emblemLabel + '」对应纹章才能成型。') : '需要对应转职 / 纹章才能成型。');
      if (opts.kind === 'special') fallback.push('需满足特定前置条件（如情境 / 高上限限定）时再考虑此阵容。');
      if (opts.kind === 'econ') fallback.push('开局拿到经济类海克斯 / 经济好时，把它作为备选方向之一。');
      if (opts.kind === 'combat') fallback.push('开局拿到战力、装备或神器类海克斯时优先考虑。');
      if (!fallback.length) fallback.push('开局满足「' + condLabel + '」时可优先考虑此阵容。');
      const srcs = familySources(fid);
      notes = (srcs.length ? srcs.slice(0, 3) : ['datatft']).map((src) => ({ source: src, text: fallback[0] }));
    }
    const sources = uniq(notes.map((n) => n.source));
    const uniqTexts = [];
    for (const n of notes) if (!uniqTexts.includes(n.text)) uniqTexts.push(n.text);
    const note = uniqTexts.slice(0, 2).join(' ');
    return {
      type: 'comp',
      id: condId + '__' + fid,
      family_id: fid,
      variant_id: variantIdOf(idx, { ...opts, fid }),
      title: idx.display_name || fid,
      note: note || ('开局满足「' + condLabel + '」时可优先考虑此阵容。'),
      tags: uniq(tags).slice(0, 3),
      sources,
      source_notes: notes.slice(0, 7),
    };
  }

  function pickComps(condId, condLabel, fids, max = 3, opts = {}) {
    const out = [];
    for (const fid of fids) {
      if (out.length >= max) break;
      if (out.some((n) => n.family_id === fid)) continue;
      const n = makeCompNode(fid, condId, condLabel, opts);
      if (n) out.push(n);
    }
    return out;
  }
  // 多样性选择：共识分优先，多源命中略加权；同一阵容最多出现 2~4 次（按条件类型），避免少数高分阵容霸占。
  const usage = new Map();
  const fill = (condId, condLabel, poolFids, max = 3, opts = {}) => {
    const priority = new Set(opts.priorityFids || []);
    const posBonus = (fid) => (opts.preferPos === false ? 0 : (infoByFid.get(fid)?.hasPos ? 3 : 0));
    const sorted = uniq(poolFids).sort((a, b) => {
      const pa = priority.has(a) ? 1 : 0, pb = priority.has(b) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return (scoreOf(b) + hitCount(condId, b) * 4 + posBonus(b)) - (scoreOf(a) + hitCount(condId, a) * 4 + posBonus(a)) || a.localeCompare(b);
    });
    const cap = opts.maxOcc || 2;
    const chosen = [];
    while (chosen.length < max && sorted.length) {
      let bestI = -1, bestVal = -Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const fid = sorted[i];
        const u = usage.get(fid) || 0;
        if (u >= cap) continue;
        const val = scoreOf(fid) + hitCount(condId, fid) * 4 + posBonus(fid) - u * (opts.penalty != null ? opts.penalty : 24) + (priority.has(fid) ? 1000 : 0);
        if (val > bestVal) { bestVal = val; bestI = i; }
      }
      if (bestI < 0) break;
      chosen.push(sorted.splice(bestI, 1)[0]);
    }
    const minComps = opts.minComps != null ? opts.minComps : 2;
    if (chosen.length < minComps) {
      for (const fid of poolFids) { if (chosen.length >= minComps) break; if (!chosen.includes(fid)) chosen.push(fid); }
    }
    const comps = pickComps(condId, condLabel, chosen, max, opts);
    if (comps.length < minComps) return null;
    for (const c of comps) usage.set(c.family_id, (usage.get(c.family_id) || 0) + 1);
    return comps;
  };

  function condition(id, label, sublabel, branch, iconType, iconRef, children, minChildren = 2) {
    if (!children || children.length < (minChildren || 2)) return null;
    return { type: 'condition', id, label, sublabel, branch, iconType, iconRef, children };
  }

  // ---------- 生成条件节点：特羁绊 → 专属 → 装备 / 海克斯 / 来牌 / 神器 ----------
  const traitConds = [];
  for (const [cid, tkey, label, sub] of TRAIT_CONDITIONS) {
    const tr = catTraits[tkey];
    if (!tr) continue;
    const structural = allFids.filter((fid) => infoByFid.get(fid).traits.has(tkey));
    const comps = fill(cid, label, uniq([...hitPool(cid), ...structural]), 3, { kind: 'trait', highlightTrait: tkey });
    const c = condition(cid, label, sub, 'green', 'trait', tkey, comps);
    if (c) traitConds.push(c);
  }

  // 具体英雄专属强化条件（每个条件只挂真正依赖该强化且主C匹配的家族，允许 1 套）
  const bestScoreOf = (fids) => Math.max(-1, ...fids.map((fid) => scoreOf(fid)));
  const heroCondEntries = [...specificHero.values()].map((g) => ({ ...g, label: heroAugLabelOf(g.aug) }))
    .sort((a, b) => b.fids.size - a.fids.size || bestScoreOf([...b.fids]) - bestScoreOf([...a.fids]) || a.label.localeCompare(b.label));
  const heroConds = [];
  for (const g of heroCondEntries) {
    const id = 'hero-' + g.aug.key;
    const sub = '需要英雄专属强化「' + g.aug.name_cn + '」';
    const max = Math.min(4, g.fids.size);
    const comps = fill(id, g.label, [...g.fids], max, {
      kind: 'hero', augmentKey: g.aug.key, augmentName: g.aug.name_cn, penalty: 0, maxOcc: 30, priorityFids: [...g.fids], minComps: 1,
    });
    const c = condition(id, g.label, sub, 'cyan', 'augment', g.aug.key, comps, 1);
    if (c) heroConds.push(c);
  }
  // 具体转职条件（每个条件只挂真正需要该纹章的家族，允许 1 套）
  const emblemCondEntries = [...specificEmblem.entries()].map(([traitKey, g]) => ({ traitKey, ...g, label: emblemLabelOf(traitKey, g.emblem.trait) }))
    .sort((a, b) => b.fids.size - a.fids.size || bestScoreOf([...b.fids]) - bestScoreOf([...a.fids]) || a.label.localeCompare(b.label));
  const emblemConds = [];
  for (const g of emblemCondEntries) {
    const id = 'emblem-' + g.traitKey;
    const sub = '需要「' + (g.emblem.trait.name_cn || g.traitKey) + '」转职纹章（' + (g.emblem.item.name_cn || g.emblem.item.key) + '）';
    const max = Math.min(4, g.fids.size);
    const comps = fill(id, g.label, [...g.fids], max, {
      kind: 'emblem', traitKey: g.traitKey, emblemLabel: g.label, penalty: 0, maxOcc: 30, priorityFids: [...g.fids], minComps: 1,
    });
    const c = condition(id, g.label, sub, 'green', 'equip', g.emblem.itemKey, comps, 1);
    if (c) emblemConds.push(c);
  }
  const specialOtherPool = hitPool('special-other');
  const artifactPool = hitPool('start-artifact');
  const specialOther = fill('special-other', '特殊条件限定', specialOtherPool, Math.max(2, specialPools.other.size), { kind: 'special', penalty: 0, maxOcc: 30, priorityFids: [...specialPools.other], minComps: 1 });
  const apTear = fill('ap-tear', '眼泪 / 大棒起手', hitPool('ap-tear'), 4, { kind: 'ap' });
  const apMagic = fill('ap-magic', '法系装备多 / 2星法核', hitPool('ap-magic'), 4, { kind: 'ap' });
  const physBf = fill('phys-bf', '大剑 / 攻速起手', hitPool('phys-bf'), 3, { kind: 'phys' });
  const physGuinsoo = fill('phys-guinsoo', '野怪掉鬼索的狂暴之刃', hitPool('phys-guinsoo'), 3, { kind: 'phys' });
  const hexCombat = fill('hex-combat', '战力 / 装备海克斯', hitPool('hex-combat'), 5, { kind: 'combat' });
  const hexEcon = fill('hex-econ', '经济海克斯', hitPool('hex-econ'), 5, { kind: 'econ' });
  const startRift = fill('start-rift', '野怪来牌多 / 2星核心', hitPool('start-rift'), 5, { kind: 'rift', maxOcc: 4 });
  const startArtifact = fill('start-artifact', '开局神器（适配主C）', artifactPool, Math.max(4, specialPools.artifact.size + 3), { kind: 'artifact', penalty: 0, maxOcc: 30, priorityFids: [...specialPools.artifact] });

  const branches = [
    {
      type: 'condition', id: 'phys', label: '物理装', sublabel: '大剑 / 攻速 / 羊刀起手', branch: 'gold', iconType: 'equip', iconRef: 'DA_Component_BFSword',
      children: [condition('phys-bf', '大剑 / 攻速起手', '物理散件或反曲弓开局', 'gold', 'equip', 'DA_Component_BFSword', physBf),
        condition('phys-guinsoo', '野怪掉鬼索的狂暴之刃', '羊刀起手直接定阵', 'gold', 'equip', 'DA_GuinsoosRageblade', physGuinsoo)].filter(Boolean),
    },
    {
      type: 'condition', id: 'ap', label: '法装', sublabel: '眼泪 / 大棒起手', branch: 'violet', iconType: 'equip', iconRef: 'DA_Component_NeedlesslyLargeRod',
      children: [condition('ap-tear', '眼泪 / 大棒起手', '法系散件或 AP 过渡开局', 'violet', 'equip', 'DA_Component_TearOfTheGoddess', apTear),
        condition('ap-magic', '法系装备多 / 2星法核', 'AP 装备多，前后排都能稳血', 'violet', 'equip', 'DA_RabadonsDeathcap', apMagic)].filter(Boolean),
    },
    {
      type: 'condition', id: 'hex', label: '海克斯开局', sublabel: '经济 / 战力 / 具体英雄专属强化', branch: 'cyan', iconType: 'svg', iconRef: 'hex-prism',
      children: [condition('hex-econ', '经济海克斯', '经济、升级或快速上人口', 'cyan', 'augment', 'DA_MoneyHungry_NotBroken', hexEcon),
        condition('hex-combat', '战力 / 装备海克斯', '战力强化、装备强化或神器', 'cyan', 'augment', 'DA_DeadlierBlades', hexCombat),
        ...heroConds,
        condition('special-other', '特殊条件限定', 'TFT Academy X 级等情境限定', 'cyan', 'svg', 'hex-prism', specialOther)].filter(Boolean),
    },
    {
      type: 'condition', id: 'trait', label: '特定羁绊开局', sublabel: '开局羁绊牌多 / 具体转职起手', branch: 'green', iconType: 'trait', iconRef: 'DA_IonicSpark19',
      children: [...traitConds, ...emblemConds].filter(Boolean),
    },
    {
      type: 'condition', id: 'entry', label: '开局来牌 / 神器', sublabel: '野怪掉落、2星核心与神器', branch: 'crimson', iconType: 'equip', iconRef: 'DA_Artifact_Dawncore',
      children: [condition('start-rift', '野怪来牌多 / 2星核心', '野怪或开局来牌多、对子多', 'crimson', 'svg', 'gold-stars', startRift),
        condition('start-artifact', '开局神器（适配主C）', '海克斯拿到适合的神器可直接定阵', 'crimson', 'equip', 'DA_Artifact_Dawncore', startArtifact)].filter(Boolean),
    },
  ].filter((b) => b.children && b.children.length);

  const lolRawPath = path.join(collectorDir, 'raw', 'lolchess', 'meta.json');
  const relRaw = (p) => p ? path.relative(repoRootOf(collectorDir), p).replace(/\\/g, '/') : null;
  const lolRawDoc = readJsonIfExists(lolRawPath, null);
  const lolDecks = lolRawDoc && lolRawDoc.getGuideDecks && Array.isArray(lolRawDoc.getGuideDecks.guideDecks) ? lolRawDoc.getGuideDecks.guideDecks.length : 0;
  const sourceCoverage = {
    datatft: { raw: relRaw(stratDir), records: strategyCount, matched: stratByFid.size, fields: 'strategies.open/core/earlyDesc/midDesc/finalDesc/tags/titleApi' },
    tftacademy: { raw: relRaw(taRaw.path), records: taRaw.guides.length, matched: taMatched, fields: 'tips(Stage 2)/augmentsTip/augmentTypes/carousel/earlyComp/style' },
    tftlabs: { raw: relRaw(labsPath), records: labsArr.length, matched: labsMatched, fields: 'deck_detail_json/augment_guide/augment_priority_json/item_priority_json' },
    metatft: { raw: relRaw(mtRaw.dataPath), records: mtRaw.clusters ? Object.keys(mtRaw.clusters).length : 0, matched: mtMatched, pro_augments: mtRaw.proComps ? Object.keys(mtRaw.proComps).length : 0, pro_augments_matched: mtProMatched, fields: 'levelling/top_itemNames/builds + pro_augments S 梯队' },
    opgg: { raw: relRaw(opRaw.path), records: opRaw.comps.length, matched: opMatched, badges_matched: opBadgeMatched, fields: 'requirementBadges(augment/emblem) + roster 核心装备（无开局文字）' },
    tactics: { raw: relRaw(tacRaw.path), records: tacRaw.byCode.size, matched: tacMatched, unit_items_hits: tacItemHits, fields: 'levels/unitItems（augments 为空，无开局文字）' },
    lolchess: { raw: relRaw(exists(lolRawPath) ? lolRawPath : null), records: lolDecks, variants: variantCountBySource.lolchess || 0, fields: 'guideDecks 仅 tier/slots/augments（无开局文字/条件）；采用推荐强化 + 核心装备名单' },
  };
  const variantCountsOut = {};
  for (const s of OPENING_SOURCE_ORDER) if (variantCountBySource[s]) variantCountsOut[s] = variantCountBySource[s];
  const tree = {
    schema_version: 3,
    set: 19,
    title: '开局定阵决策树',
    updated_at: new Date().toISOString(),
    generated_from: {
      source: 'DataTFT strategies + TFT Academy tips/augmentTypes/carousel + TFT Labs gameplan/priority + MetaTFT Pro Augments/levelling + OP.GG requirement badges + Tactics core items/levels + LoLCHESS curated augments + 7-source families/consensus/catalog',
      strategies_dir: stratDir ? path.relative(path.dirname(wd), stratDir).replace(/\\/g, '/') : null,
      datatft_strategies: strategyCount,
      mapped_strategies: stratByFid.size,
      sources: OPENING_SOURCE_ORDER,
      source_coverage: sourceCoverage,
      variant_counts_by_source: variantCountsOut,
      specific_conditions: {
        hero: heroConds.map((c) => ({ id: c.id, label: c.label, iconRef: c.iconRef, comps: c.children.length })),
        emblem: emblemConds.map((c) => ({ id: c.id, label: c.label, iconRef: c.iconRef, comps: c.children.length })),
        unmatched_hero_signals: unmatchedHeroSignals,
        unmatched_emblem_signals: unmatchedEmblemSignals,
      },
      note: '由 collector/opening_tree.mjs 每日随阵容数据自动生成；多源开局条件/强化/核心装备信号按 family_id 合并去重，说明为中文信号提炼，不复述源站攻略全文；未提供开局文字的源不编造文字条件。',
    },
    root: {
      type: 'root', id: 'start', label: '开局', sublabel: '装备 · 海克斯 · 羁绊 · 来牌/神器', iconType: 'svg', iconRef: 'root-compass',
      children: branches,
    },
  };

  // 聚合节点 sources（条件/根节点取子树来源并集）
  function collectSources(n) {
    const set = new Set(Array.isArray(n.sources) ? n.sources : []);
    if (n.type !== 'comp') for (const c of n.children || []) for (const s of collectSources(c)) set.add(s);
    n.sources = OPENING_SOURCE_ORDER.filter((s) => set.has(s));
    return n.sources;
  }
  collectSources(tree.root);

  // 校验所有 family_id 均存在、sources 非空、统计
  let condCount = 0, compCount = 0, leavesFids = new Set(), multiSourceComps = 0;
  const seenIds = new Set();
  const compsBySource = {};
  (function walk(n) {
    if (!n || !n.id) throw new Error('opening_tree: node missing id');
    if (seenIds.has(n.id)) throw new Error('opening_tree: duplicate node id ' + n.id);
    seenIds.add(n.id);
    if (n.type === 'condition') condCount++;
    if (n.type === 'comp') {
      if (!famIdx.has(n.family_id)) throw new Error('opening_tree: unknown family_id ' + n.family_id);
      if (!Array.isArray(n.sources) || !n.sources.length) throw new Error('opening_tree: comp missing sources ' + n.id);
      if (!Array.isArray(n.source_notes) || !n.source_notes.length) throw new Error('opening_tree: comp missing source_notes ' + n.id);
      if (n.sources.length > 1) multiSourceComps++;
      for (const s of n.sources) compsBySource[s] = (compsBySource[s] || 0) + 1;
      compCount++; leavesFids.add(n.family_id);
    }
    (n.children || []).forEach(walk);
  })(tree.root);
  const cfgs = Object.keys(condHits).map((cid) => [cid, hitPool(cid).length]);

  writeJsonGz(path.join(wd, 'opening-tree.json'), tree);
  log(`opening_tree branches=${branches.length} conditions=${condCount} comps=${compCount} families=${leavesFids.size} multi_source=${multiSourceComps} strategies=${stratByFid.size} source_comps=${JSON.stringify(compsBySource)}`);
  return {
    branches: branches.length, conditions: condCount, comps: compCount, families: leavesFids.size, multi_source_comps: multiSourceComps,
    strategies: stratByFid.size, comps_by_source: compsBySource, source_coverage: sourceCoverage, path: path.join(wd, 'opening-tree.json'),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const argOf = (name) => { const hit = args.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : undefined; };
  const res = buildOpeningTree({
    wwwData: argOf('www'),
    collectorDir: argOf('collector') ? path.resolve(argOf('collector')) : HERE,
    strategiesDir: argOf('strategies'),
    log: console.log,
  });
  console.log('opening_tree ok', JSON.stringify(res));
}
