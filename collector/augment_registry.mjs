// augment_registry.mjs — 全站海克斯强化单一事实源（零副作用，供 mapping/adapters/derive/build 共同复用）
// 1) 动态选取 raw/datatft/_source 下最新 h5-data-cn-19-*.json（按 databaseUpdateTime → mtimeMs → 文件名降序），彻底消除硬编码文件名；
// 2) 统一 normAugKey / romanAugKey / AUGMENT_KEY_ALIASES（含 1/2/3 ↔ I/II/III、+ ↔ plus、II+ 精确别名）；
// 3) 并入 ssszhutft.com / tftanalytics.com 核实的 27 条补充档案（含 DA_Retribution 正义报复等已停用与 PBE 条目），
//    但若当前 h5 hexs19 已存在正式条目（如 DA_19_HundredPercentChanceOfSlay），绝不覆盖或重复。

import fs from 'node:fs';
import path from 'node:path';

export function findLatestH5Path(collectorDir) {
  const srcDir = path.join(collectorDir, 'raw', 'datatft', '_source');
  if (!fs.existsSync(srcDir)) throw new Error(`raw/datatft/_source not found: ${srcDir}`);
  const all = fs.readdirSync(srcDir).filter((f) => /^h5-data-cn-\d+-.*\.json$/i.test(f));
  const s19 = all.filter((f) => /^h5-data-cn-19-.*\.json$/i.test(f));
  const files = s19.length ? s19 : all;
  if (!files.length) throw new Error(`no h5-data-cn-*.json found in ${srcDir}`);
  const ranked = files.map((file) => {
    const full = path.join(srcDir, file);
    let mtimeMs = 0, dbTime = 0;
    try { mtimeMs = fs.statSync(full).mtimeMs; } catch {}
    try {
      const head = fs.readFileSync(full, 'utf8').slice(0, 4096);
      const m = head.match(/"databaseUpdateTime"\s*:\s*(\d+)/);
      if (m) dbTime = Number(m[1]) || 0;
    } catch {}
    return { file, full, mtimeMs, dbTime };
  }).sort((a, b) => (b.dbTime - a.dbTime) || (b.mtimeMs - a.mtimeMs) || b.file.localeCompare(a.file));
  return ranked[0].full;
}

export function loadLatestH5(collectorDir) {
  const full = findLatestH5Path(collectorDir);
  return { path: full, file: path.basename(full), doc: JSON.parse(fs.readFileSync(full, 'utf8')) };
}

export const normAugKey = (k) => String(k == null ? '' : k)
  .replace(/^S19_/i, '')
  .replace(/^DA_(?:19_)?/i, '')
  .replace(/^Commander_/i, '')
  .replace(/^PBE/i, '')
  .replace(/\.tft_set6.*$/i, '')
  .replace(/_tft_set6.*$/i, '')
  .replace(/_\d{6,}$/, '')
  .replace(/\+/g, 'plus')
  .toLowerCase()
  .replace(/[^a-z0-9]/g, '');

export const romanAugKey = (n) => String(n || '')
  .replace(/3(?=(plus)?$)/, 'iii')
  .replace(/2(?=(plus)?$)/, 'ii')
  .replace(/1(?=(plus)?$)/, 'i');

// 已核实的 1 对 1 异名 / 稀有度精确别名（优先级高于泛化 searchNames.US 匹配，防止 PandorasItems2 误落 IIMinus）
export const AUGMENT_KEY_ALIASES = new Map([
  ['forgesword', 'DA_Swordsmith'],
  ['forgerod', 'DA_Staffsmith'],
  ['componentquesttear', 'DA_FlowingTears'],
  ['componentquestbow', 'DA_BackupBows'],
  ['componentquestsword', 'DA_CarveAPath'],
  ['goldenticket', 'DA_PrismaticTicket'],
  ['traittree', 'DA_TheTraitTree'],
  ['traittreeplus', 'DA_TheTraitTreePlus'],
  ['ultrarapidfire', 'DA_URF'],
  ['magicrollminus', 'DA_SlightlyMagicRoll'],
  ['itemspiritvisage', 'DA_SpiritOfRedemption'],
  ['itemgargoylestoneplate', 'DA_SoloPlate'],
  ['cyberneticuplinkii', 'DA_CyberneticUplink_Gold'],
  ['cyberneticuplink2', 'DA_CyberneticUplink_Gold'],
  ['cyberneticimplantsii', 'DA_CyberneticImplants_Gold'],
  ['cyberneticimplants2', 'DA_CyberneticImplants_Gold'],
  ['cybernetic2', 'DA_CyberneticImplants_Gold'],
  ['portableforge2', 'DA_PortableForge'],
  ['radiantreliciii', 'DA_RadiantRelic'],
  ['levelup3', 'DA_LevelUp'],
  ['trade2', 'DA_TradeSector'],
  ['pandora1', 'DA_PandorasItemsI'],
  ['pandorasitems2', 'DA_PandorasItemsIIPlus'],
  ['pandorasitemsii', 'DA_PandorasItemsIIPlus'],
  ['pandorasradiantbox', 'DA_PandorasItemsIII'],
  ['urfsgrabbagii', 'DA_UrfsGrabBag'],
  ['earlylearning', 'DA_EarlyLearnings'],
  ['learningfromexperience2', 'DA_PatientStudy'],
  ['learningfromexperienceii', 'DA_PatientStudy'],
  ['armybuilding', 'DA_WeStickTogether'],
  ['bardplaybook1', 'DA_CaretakersAlly'],
  ['bardplaybooki', 'DA_CaretakersAlly'],
  ['highendsector', 'DA_ShoppingSpree'],
  ['awakenedsoul', 'DA_SoulAwakening'],
  ['marksman', 'DA_FocusedFire'],
  ['maxlevel10', 'DA_LevelUp'],
  ['gachaaddict', 'DA_PrismaticTicket'],
  ['allthatshimmers2b', 'DA_AllThatShimmers+'],
  // OP.GG 异名 ID 归并至官方 hexs19 唯一规范 ID
  ['dangerousduet', 'DA_StrangeDuet'],
  ['dangerousduetii', 'DA_StrangeDuetII'],
  ['dangerousduetiii', 'DA_StrangeDuetIII'],
  ['knowledgedownload', 'DA_KnowledgeDownloadI'],
  ['steamroll', 'DA_KeepingTempo'],
  ['vipaccess', 'DA_BlindBox'],
  ['vipaccessplus', 'DA_BlindBoxPlus'],
  ['vipaccessplusplus', 'DA_BlindBoxPlusPlus'],
  ['vipaccessii', 'DA_BlindBoxII'],
  ['vipaccessiiplus', 'DA_BlindBoxIIPlus'],
]);

// ssszhutft.com/augments.html（383 条）相对旧 h5 hexs19（357 条）多出的 27 条核实档案
// tier_idx: 0=白银, 1=黄金, 2=棱彩, -1=未定(PBE/双人作战档案)
// status: 'active' | 'retired' | 'pbe_preview' | 'pbe_archive'
export const AUGMENT_FALLBACK_LIST = [
  { hexId: 'DA_BronzeForLifeI', name_cn: '终身黄铜 I', name_en: 'Bronze For Life', round: [], tier_idx: 1, status: 'retired', desc: '每个已激活的黄铜级羁绊提供2.5%全队伤害增幅。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_BronzeForLifeII', name_cn: '终身黄铜 II', name_en: 'Bronze For Life II', round: [], tier_idx: 2, status: 'retired', desc: '每个已激活的黄铜级羁绊提供2.5%全队伤害增幅、2.5护甲和2.5魔抗。', note: 'ssszhutft.com 棱彩 · 已停用' },
  { hexId: 'DA_ChallengersGrace', name_cn: '挑战者的优雅', name_en: "Challenger's Grace", round: [], tier_idx: 1, status: 'retired', desc: '开战提供30%攻速，持续4秒；参与击杀后冲向下一个目标并重新获得此攻速。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_ClockworkAccelerator', name_cn: '发条增速器', name_en: 'Clockwork Accelerator', round: [], tier_idx: 1, status: 'retired', desc: '战斗中每3秒，全队增加12%攻速。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_CognitiveTax', name_cn: '认知税', name_en: 'Cognitive Tax', round: [], tier_idx: 0, status: 'retired', desc: '获得8金币和1经验值。', note: 'ssszhutft.com 白银 · 已停用' },
  { hexId: 'DA_CognitiveTaxPlus', name_cn: '认知税+', name_en: 'Cognitive Tax+', round: [], tier_idx: 0, status: 'retired', desc: '获得12金币和3经验值。', note: 'ssszhutft.com 白银 · 已停用' },
  { hexId: 'DA_ComponentBuffet', name_cn: '基础装备自助餐', name_en: 'Component Buffet', round: [], tier_idx: 0, status: 'retired', desc: '获得1个随机散件。原本掉落的散件改为4选1的基础装备锻造器。', note: 'ssszhutft.com 白银 · 已停用' },
  { hexId: 'DA_ExplosiveGrowth', name_cn: '爆炸式增长', name_en: 'Explosive Growth', round: [], tier_idx: 1, status: 'retired', desc: '现在及后续3个回合开始时，各获得7经验值。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_ExplosiveGrowthPlus', name_cn: '爆炸式增长+', name_en: 'Explosive Growth+', round: [], tier_idx: 1, status: 'retired', desc: '现在及后续3个回合开始时，各获得9经验值。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_GoingLong', name_cn: '遥遥领先', name_en: 'Going Long', round: [], tier_idx: 2, status: 'retired', desc: '立即获得10金币，不再获得利息。每场玩家对战后获得4经验值。', note: 'ssszhutft.com 棱彩 · 已停用' },
  { hexId: 'DA_KnowYourEnemy', name_cn: '了解你的敌人', name_en: 'Know Your Enemy', round: [], tier_idx: 1, status: 'retired', desc: '提前看到下一位对手。全队获得8%伤害增幅；双方存在相同的已激活羁绊时提高到15%。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_LoadedDice', name_cn: '灌铅骰子', name_en: 'Loaded Dice', round: [], tier_idx: 0, status: 'retired', desc: '骰子与硬币的结果更有利。掷骰获得对应点数的金币，再抛硬币，正面额外获得1金币。', note: 'ssszhutft.com 白银 · 已停用' },
  { hexId: 'DA_MaliciousMonetization', name_cn: '恶意货币化', name_en: 'Malicious Monetization', round: [], tier_idx: 1, status: 'retired', desc: '获得6金币；之后两个回合每击杀一名敌方弈子掉落2金币。', note: 'ssszhutft.com 黄金 · 已停用' },
  { hexId: 'DA_Retribution', name_cn: '正义报复', name_en: 'Retribution', round: ['3-2', '4-2'], tier_idx: 2, status: 'retired', desc: '获得2件正义之手。携带者可触发技能暴击，并获得15%暴击率。', note: 'ssszhutft.com 棱彩 · 已停用；tftanalytics.com 确认回合 3-2/4-2' },
  { hexId: 'DA_StandUnited', name_cn: '联合作战', name_en: 'Stand United', round: [], tier_idx: 0, status: 'retired', desc: '每激活一个非独有羁绊，全队增加1.5%攻击力和1.5%法术强度。', note: 'ssszhutft.com 白银 · 已停用' },
  { hexId: 'PBE_19_HundredPercentChanceOfSlay', name_cn: '100%的风头归我', name_en: null, round: ['2-1', '3-2', '4-2'], tier_idx: -1, status: 'pbe_preview', desc: '获得卡莎和伊芙琳。最强的卡莎攻击时，她和最强的伊芙琳各获得3%暴击率。达到100%后，伊芙琳可处决低于18%生命值的敌人。', note: 'ssszhutft.com 19.2 测试预览' },
  { hexId: 'PBE_CountingStars', name_cn: '数星星', name_en: 'Counting Stars', round: [], tier_idx: -1, status: 'pbe_archive', desc: '测试期间按三星弈子发放金币。11月23日美服补丁将其停用。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_ManagerCirclet', name_cn: '经纪人头环', name_en: 'Manager Circlet', round: [], tier_idx: -1, status: 'pbe_archive', desc: '测试服限定档案；该强化在美服11月19日的测试补丁中移除。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_HardCommit', name_cn: 'Hard Commit', name_en: 'Hard Commit', round: [], tier_idx: -1, status: 'pbe_archive', desc: '11月23日美服测试补丁将此强化停用。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_ExperiencedShopper', name_cn: '资深买家（双人作战）', name_en: 'Experienced Shopper', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战强化的测试记录。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_Diversification', name_cn: '多样化（双人作战）', name_en: 'Diversification', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_BulkShippingI', name_cn: 'Bulk Shipping I（双人作战）', name_en: 'Bulk Shipping I', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_BulkShippingII', name_cn: 'Bulk Shipping II（双人作战）', name_en: 'Bulk Shipping II', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_BulkShippingIII', name_cn: 'Bulk Shipping III（双人作战）', name_en: 'Bulk Shipping III', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_FastCannonII', name_cn: 'Fast Cannon II（双人作战）', name_en: 'Fast Cannon II', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
  { hexId: 'PBE_PartnersUnitedII', name_cn: 'Partners United II（双人作战）', name_en: 'Partners United II', round: [], tier_idx: -1, status: 'pbe_archive', desc: '双人作战模式测试记录，正式服奖池状态未核实。', note: 'ssszhutft.com 仅美测服档案' },
];

export function createAugmentRegistry(h5Doc) {
  const byHexId = new Map();
  const alias = new Map();
  const fallbackAlias = new Map();

  // 修正官方 hexs19 中漏标 +/++ 的同名阶段变体，确保 383 条目录无任何完全重名的不同条目
  const DISPLAY_CN_FIX = {
    DA_BlindBoxPlus: '盲盒+',
    DA_BlindBoxPlusPlus: '盲盒++',
    DA_BlindBoxIIPlus: '盲盒 II+',
  };
  const groups = (h5Doc && Array.isArray(h5Doc.hexs19)) ? h5Doc.hexs19 : [];
  groups.forEach((group, gi) => {
    for (const h of (group || [])) {
      if (!h || !h.hexId) continue;
      const fixedCn = DISPLAY_CN_FIX[h.hexId] || h.name || null;
      const entry = {
        hexId: h.hexId,
        name: fixedCn,
        name_cn: fixedCn,
        name_en: (h.searchNames?.US || [])[0] || null,
        round: Array.isArray(h.round) ? h.round.slice() : [],
        type: Array.isArray(h.type) ? h.type.slice() : [],
        tier_idx: gi,
        status: 'active',
        desc: h.desc || '',
        img: h.img || null,
        code: h.code || null,
        source: 'h5_hexs19',
      };
      byHexId.set(h.hexId, entry);
      const idn = normAugKey(h.hexId);
      if (idn && !alias.has(idn)) alias.set(idn, h.hexId);
      const idr = romanAugKey(idn);
      if (idr && !alias.has(idr)) alias.set(idr, h.hexId);
      for (const u of h.searchNames?.US || []) {
        const n = normAugKey(u);
        if (n && !alias.has(n)) alias.set(n, h.hexId);
        const nr = romanAugKey(n);
        if (nr && !alias.has(nr)) alias.set(nr, h.hexId);
      }
    }
  });

  // 合并补充档案（若 h5 已存在同 hexId 或同归一化键且为活跃正式条目，则跳过避免重复，如 DA_19_HundredPercentChanceOfSlay）
  for (const e of AUGMENT_FALLBACK_LIST) {
    if (byHexId.has(e.hexId)) continue;
    const n = normAugKey(e.hexId);
    const nr = romanAugKey(n);
    if (e.hexId === 'PBE_19_HundredPercentChanceOfSlay' && (alias.has(n) || byHexId.has('DA_19_HundredPercentChanceOfSlay'))) {
      // 正式 h5 已收录 DA_19_HundredPercentChanceOfSlay，仅把 PBE_ 别名指向正式条目，不再重复入库
      const officialId = byHexId.has('DA_19_HundredPercentChanceOfSlay') ? 'DA_19_HundredPercentChanceOfSlay' : alias.get(n);
      if (officialId && !alias.has('19hundredpercentchanceofslay')) alias.set('19hundredpercentchanceofslay', officialId);
      continue;
    }
    const full = {
      hexId: e.hexId,
      name: e.name_cn,
      name_cn: e.name_cn,
      name_en: e.name_en,
      round: Array.isArray(e.round) ? e.round.slice() : [],
      type: [],
      tier_idx: e.tier_idx,
      status: e.status,
      desc: e.desc || '',
      img: null,
      code: null,
      source: 'ssszhutft',
      note: e.note,
    };
    byHexId.set(e.hexId, full);
    if (n && !fallbackAlias.has(n)) fallbackAlias.set(n, full);
    if (nr && !fallbackAlias.has(nr)) fallbackAlias.set(nr, full);
    const en = e.name_en ? normAugKey(e.name_en) : '';
    if (en && !fallbackAlias.has(en)) fallbackAlias.set(en, full);
    const enr = en ? romanAugKey(en) : '';
    if (enr && !fallbackAlias.has(enr)) fallbackAlias.set(enr, full);
  }

  function match(rawKey) {
    if (rawKey == null) return null;
    const s = String(rawKey);
    if (byHexId.has(s)) return byHexId.get(s);
    if (byHexId.has(`DA_${s}`)) return byHexId.get(`DA_${s}`);
    const n = normAugKey(s);
    const nr = romanAugKey(n);
    const aliasHit = AUGMENT_KEY_ALIASES.get(n) || AUGMENT_KEY_ALIASES.get(nr) || alias.get(n) || alias.get(nr);
    if (aliasHit && byHexId.has(aliasHit)) return byHexId.get(aliasHit);
    return fallbackAlias.get(n) || fallbackAlias.get(nr) || null;
  }

  return { byHexId, alias, fallbackAlias, match };
}
