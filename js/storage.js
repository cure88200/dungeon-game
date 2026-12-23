/**
 * セーブデータ管理・実績アンロック・ジョブ別恒久育成モジュール (localStorage)
 */

import {
  GAME_CONFIG,
  DIFFICULTIES,
  JOBS,
  ACHIEVEMENTS,
  PERMANENT_UPGRADES,
  SHOP_ITEMS,
  CONSUMABLE_ITEMS,
  getInitialUnlockedIds,
} from './data.js?v=1.1.6';
import { extractSingleEmoji } from './emojis.js?v=1.1.6';

const SAVE_STORAGE_KEY = 'yuru_rogue_save_v1';
const SESSION_CLIENT_KEY = 'yuru_rogue_client_id_v1';
const DEVICE_CLIENT_KEY = 'yuru_rogue_device_client_id_v1';
const LAST_ROOM_SESSION_KEY = 'yuru_rogue_last_room_session_v1';
const ACTIVE_RUN_STORAGE_KEY = 'yuru_rogue_active_run_v1';

/** ランダムな短いIDを生成 */
function randomId(len = 8) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/** タブ（セッション）固有のクライアントIDを取得（同一ブラウザ別タブでのマルチテスト対応） */
export function getSessionClientId() {
  let cid = sessionStorage.getItem(SESSION_CLIENT_KEY);
  if (!cid) {
    cid = 'P-' + randomId(8);
    sessionStorage.setItem(SESSION_CLIENT_KEY, cid);
  }
  return cid;
}

/** ブラウザ終了やPWA再起動を跨いでも同一クライアントを識別する永続ID（2窓テストタブでは独立ID） */
export function getPersistentClientId(isGuestTestTab = false) {
  if (isGuestTestTab) {
    return getSessionClientId();
  }
  try {
    let did = localStorage.getItem(DEVICE_CLIENT_KEY);
    if (!did) {
      did = 'D-' + randomId(10);
      localStorage.setItem(DEVICE_CLIENT_KEY, did);
    }
    return did;
  } catch (_) {
    return getSessionClientId();
  }
}

/** ゲストが最後に参加していたルームとクライアントIDの対応を記録（誤終了後の元キャラ復帰用） */
export function saveLastRoomSession(roomCode, clientId, runId = '') {
  const cleanRoom = String(roomCode || '').trim().toUpperCase();
  const cleanCid = String(clientId || '').trim();
  if (!cleanRoom || !cleanCid) return null;
  const payload = {
    roomCode: cleanRoom,
    clientId: cleanCid,
    runId: String(runId || ''),
    savedAt: Date.now(),
  };
  try {
    localStorage.setItem(LAST_ROOM_SESSION_KEY, JSON.stringify(payload));
  } catch (_) {}
  return payload;
}

/** 指定ルーム（省略時は最新）の前回参加セッションを読み込む */
export function loadLastRoomSession(roomCode = '') {
  try {
    const raw = localStorage.getItem(LAST_ROOM_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.roomCode || !parsed.clientId) return null;
    const cleanRoom = String(roomCode || '').trim().toUpperCase();
    if (cleanRoom && String(parsed.roomCode).toUpperCase() !== cleanRoom) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

/** 前回参加ルームセッション記録を削除する */
export function clearLastRoomSession(roomCode = '') {
  try {
    if (!roomCode) {
      localStorage.removeItem(LAST_ROOM_SESSION_KEY);
      return;
    }
    const cur = loadLastRoomSession(roomCode);
    if (cur) {
      localStorage.removeItem(LAST_ROOM_SESSION_KEY);
    }
  } catch (_) {}
}

function createEmptyUpgrades() {
  return { hp: 0, atk: 0, spd: 0, luck: 0 };
}

function sanitizeUpgradeObj(obj) {
  return {
    hp: Math.max(0, Math.floor(Number(obj?.hp) || 0)),
    atk: Math.max(0, Math.floor(Number(obj?.atk) || 0)),
    spd: Math.max(0, Math.floor(Number(obj?.spd) || 0)),
    luck: Math.max(0, Math.floor(Number(obj?.luck) || 0)),
  };
}

/** デフォルトのセーブデータを生成 */
export function createDefaultSave() {
  const randNum = Math.floor(100 + Math.random() * 900);
  const initialAvatar =
    GAME_CONFIG.AVATARS[Math.floor(Math.random() * GAME_CONFIG.AVATARS.length)];

  const jobUpgrades = {};
  for (const jobId of Object.keys(JOBS)) {
    jobUpgrades[jobId] = createEmptyUpgrades();
  }

  return {
    version: 3,
    playerName: `冒険者${randNum}`,
    playerNameCustomized: false,
    avatar: initialAvatar,
    selectedJobId: 'swordmaster',
    preferredDifficulty: 'normal',
    gems: 20, // 初回から少し育成を試せるよう初期魔石を20付与
    potionStock: 3, // 初回から回復ポーション3個を所持して出撃可能
    itemStocks: sanitizeItemStocks(null, 3),
    jobUpgrades,
    stats: {
      totalKills: 0,
      maxFloor: 0,
      maxClearedFloor: 0,
      totalSkillsUsed: 0,
      totalDamage: 0,
      maxSingleDamage: 0,
      totalClears: 0,
      totalRuns: 0,
      birthstoneCompletes: 0,
    },
    unlockedIds: getInitialUnlockedIds(),
    completedAchievements: [],
    updatedAt: Date.now(),
  };
}

/** 各消費アイテムのストック数マップをサニタイズする（旧セーブ potionStock との互換保持） */
export function sanitizeItemStocks(rawStocks, legacyPotionStock = null) {
  const res = {};
  for (const [id, def] of Object.entries(CONSUMABLE_ITEMS)) {
    let val = rawStocks && typeof rawStocks === 'object' ? rawStocks[id] : undefined;
    if (val === undefined && id === 'potion' && legacyPotionStock !== null && legacyPotionStock !== undefined) {
      val = legacyPotionStock;
    }
    if (val === undefined) {
      val = def.initialStock || 0;
    }
    res[id] = Math.max(0, Math.floor(Number(val) || 0));
  }
  return res;
}

/** セーブデータの正規化・欠損補完（v1/v2セーブの後方互換含む） */
export function normalizeSaveData(raw) {
  const def = createDefaultSave();
  if (!raw || typeof raw !== 'object') return def;

  const initialIds = getInitialUnlockedIds();
  const mergedUnlocks = Array.from(
    new Set([...initialIds, ...(Array.isArray(raw.unlockedIds) ? raw.unlockedIds : [])])
  );
  const mergedAch = Array.from(
    new Set(Array.isArray(raw.completedAchievements) ? raw.completedAchievements : [])
  );

  // 絵文字アイコンの復元
  let resolvedAvatar = def.avatar;
  if (typeof raw.avatar === 'string' && raw.avatar.trim()) {
    resolvedAvatar = extractSingleEmoji(raw.avatar, def.avatar);
  } else if (
    typeof raw.avatarIdx === 'number' &&
    raw.avatarIdx >= 0 &&
    raw.avatarIdx < GAME_CONFIG.AVATARS.length
  ) {
    resolvedAvatar = GAME_CONFIG.AVATARS[raw.avatarIdx];
  }

  // ジョブIDの検証
  const candidateJob = typeof raw.selectedJobId === 'string' ? raw.selectedJobId : 'swordmaster';
  const jobDef = JOBS[candidateJob];
  const validJobId =
    jobDef && (jobDef.initialUnlocked || mergedUnlocks.includes(candidateJob))
      ? candidateJob
      : 'swordmaster';

  // 難易度の検証
  const validDifficulty = DIFFICULTIES[raw.preferredDifficulty]
    ? raw.preferredDifficulty
    : 'normal';

  // ジョブ別育成データの構築（旧共通 upgrades からの移行もサポート）
  const normalizedJobUpgrades = {};
  for (const jId of Object.keys(JOBS)) {
    normalizedJobUpgrades[jId] = sanitizeUpgradeObj(raw.jobUpgrades?.[jId]);
  }
  if (!raw.jobUpgrades && raw.upgrades && typeof raw.upgrades === 'object') {
    normalizedJobUpgrades[validJobId] = sanitizeUpgradeObj(raw.upgrades);
  }

  const resolvedName =
    typeof raw.playerName === 'string' && raw.playerName.trim()
      ? raw.playerName.trim().slice(0, 14)
      : def.playerName;
  const resolvedNameCustomized =
    raw.playerNameCustomized !== undefined
      ? Boolean(raw.playerNameCustomized)
      : !/^冒険者\d{3}$/.test(resolvedName);

  const normalizedItemStocks = sanitizeItemStocks(
    raw.itemStocks,
    raw.potionStock ?? def.potionStock
  );

  return {
    version: 3,
    playerName: resolvedName,
    playerNameCustomized: resolvedNameCustomized,
    avatar: resolvedAvatar,
    selectedJobId: validJobId,
    preferredDifficulty: validDifficulty,
    gems: Math.max(0, Math.floor(Number(raw.gems ?? def.gems) || 0)),
    potionStock: normalizedItemStocks.potion,
    itemStocks: normalizedItemStocks,
    jobUpgrades: normalizedJobUpgrades,
    stats: {
      totalKills: Math.max(0, Math.floor(Number(raw.stats?.totalKills) || 0)),
      maxFloor: Math.max(0, Math.floor(Number(raw.stats?.maxFloor) || 0)),
      maxClearedFloor: Math.max(0, Math.floor(Number(raw.stats?.maxClearedFloor) || 0)),
      totalSkillsUsed: Math.max(0, Math.floor(Number(raw.stats?.totalSkillsUsed) || 0)),
      totalDamage: Math.max(0, Math.floor(Number(raw.stats?.totalDamage) || 0)),
      maxSingleDamage: Math.max(0, Math.floor(Number(raw.stats?.maxSingleDamage) || 0)),
      totalClears: Math.max(0, Math.floor(Number(raw.stats?.totalClears) || 0)),
      totalRuns: Math.max(0, Math.floor(Number(raw.stats?.totalRuns) || 0)),
      birthstoneCompletes: Math.max(0, Math.floor(Number(raw.stats?.birthstoneCompletes) || 0)),
    },
    unlockedIds: mergedUnlocks,
    completedAchievements: mergedAch,
    updatedAt: Date.now(),
  };
}

/** 指定ジョブの強化レベルオブジェクトを取得する */
export function getJobUpgrades(save, jobId = 'swordmaster') {
  return sanitizeUpgradeObj(save?.jobUpgrades?.[jobId]);
}

/** 指定ジョブの合計強化レベルを取得する */
export function getJobTotalUpgradeLevel(save, jobId = 'swordmaster') {
  const u = getJobUpgrades(save, jobId);
  return u.hp + u.atk + u.spd + u.luck;
}

/** localStorage に既存のセーブデータが存在するか判定する（初回起動チェック用） */
export function hasExistingSaveData() {
  try {
    return Boolean(localStorage.getItem(SAVE_STORAGE_KEY));
  } catch (_) {
    return false;
  }
}

/** localStorage からセーブデータを読み込む */
export function loadSaveData() {
  try {
    const rawStr = localStorage.getItem(SAVE_STORAGE_KEY);
    if (!rawStr) {
      const fresh = createDefaultSave();
      saveDataToStorage(fresh);
      return fresh;
    }
    const parsed = JSON.parse(rawStr);
    return normalizeSaveData(parsed);
  } catch (err) {
    console.warn('セーブデータの読み込みに失敗したため初期化します:', err);
    const fresh = createDefaultSave();
    saveDataToStorage(fresh);
    return fresh;
  }
}

/** localStorage へセーブデータを保存する */
export function saveDataToStorage(saveObj) {
  const normalized = normalizeSaveData(saveObj);
  localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

/** セーブデータを完全リセットする（デバッグ・初期化用） */
export function resetSaveData() {
  const fresh = createDefaultSave();
  localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(fresh));
  clearActiveRunSnapshot();
  return fresh;
}

/**
 * 統計値を加算・更新し、実績アンロック判定を行う
 */
export function recordStatsAndCheckUnlocks(statDeltas = {}) {
  const save = loadSaveData();

  if (statDeltas.kills) save.stats.totalKills += statDeltas.kills;
  if (statDeltas.skillsUsed) save.stats.totalSkillsUsed += statDeltas.skillsUsed;
  if (statDeltas.damage) save.stats.totalDamage += Math.round(statDeltas.damage);
  if (statDeltas.maxDamage && statDeltas.maxDamage > (save.stats.maxSingleDamage || 0)) {
    save.stats.maxSingleDamage = Math.round(statDeltas.maxDamage);
  }
  if (statDeltas.clears) save.stats.totalClears += statDeltas.clears;
  if (statDeltas.runs) save.stats.totalRuns += statDeltas.runs;
  if (statDeltas.birthstoneCompletes) {
    save.stats.birthstoneCompletes = (save.stats.birthstoneCompletes || 0) + statDeltas.birthstoneCompletes;
  }
  if (statDeltas.floor && statDeltas.floor > save.stats.maxFloor) {
    save.stats.maxFloor = statDeltas.floor;
  }
  if (statDeltas.clearedFloor && statDeltas.clearedFloor > (save.stats.maxClearedFloor || 0)) {
    save.stats.maxClearedFloor = statDeltas.clearedFloor;
  }
  if (statDeltas.gems) {
    save.gems += Math.round(statDeltas.gems);
  }

  const newlyUnlocked = [];
  for (const ach of ACHIEVEMENTS) {
    if (save.completedAchievements.includes(ach.id)) continue;
    const currentVal = save.stats[ach.statKey] || 0;
    if (currentVal >= ach.targetValue) {
      save.completedAchievements.push(ach.id);
      if (ach.unlockId && !save.unlockedIds.includes(ach.unlockId)) {
        save.unlockedIds.push(ach.unlockId);
      }
      if (ach.rewardGems) {
        save.gems += ach.rewardGems;
      }
      newlyUnlocked.push({
        ...ach,
        achievedValue: currentVal,
      });
    }
  }

  const saved = saveDataToStorage(save);
  return { save: saved, newlyUnlocked };
}

/** 指定ジョブの恒久強化コスト倍率を取得する（例：剣士は 0.75 = 必要魔石 -25%） */
export function getJobUpgradeCostMul(jobId = null) {
  if (!jobId) return 1;
  const mul = Number(JOBS[jobId]?.upgradeCostMul);
  if (!Number.isFinite(mul) || mul <= 0) return 1;
  return mul;
}

/** 恒久育成のコスト計算（jobId 指定時はジョブ固有の割引倍率を適用） */
export function getUpgradeCost(upgradeDef, currentLevel, jobId = null) {
  const raw = upgradeDef.baseCost + upgradeDef.costStep * currentLevel;
  const mul = getJobUpgradeCostMul(jobId);
  if (mul === 1) return raw;
  return Math.max(1, Math.floor(raw * mul));
}

/** 指定レベルから count 段階まとめて強化する際の合計消費魔石を算出 */
export function getUpgradeBulkCost(upgradeDef, currentLevel, count = 1, jobId = null) {
  const cnt = Math.floor(Number(count) || 0);
  const cur = Math.max(0, Math.floor(Number(currentLevel) || 0));
  if (!upgradeDef || cnt <= 0 || cur + cnt > upgradeDef.maxLevel) return Infinity;
  let total = 0;
  for (let i = 0; i < cnt; i++) {
    total += getUpgradeCost(upgradeDef, cur + i, jobId);
  }
  return total;
}

/** Lv.0 から currentLevel までに累計投資された魔石数を算出 */
export function getUpgradeTotalSpentGems(upgradeDef, currentLevel, jobId = null) {
  const cur = Math.max(0, Math.floor(Number(currentLevel) || 0));
  if (!upgradeDef || cur <= 0) return 0;
  return getUpgradeBulkCost(upgradeDef, 0, Math.min(cur, upgradeDef.maxLevel), jobId);
}

/** 強化リセット時に返還される魔石数（累計消費の半分）を算出 */
export function getUpgradeRefundGems(upgradeDef, currentLevel, jobId = null) {
  return Math.floor(getUpgradeTotalSpentGems(upgradeDef, currentLevel, jobId) * 0.5);
}

/** 指定ジョブの恒久育成を count 段階（既定 1段階）購入する */
export function purchaseUpgrade(jobId, upgradeId, count = 1) {
  const save = loadSaveData();
  if (!JOBS[jobId]) {
    return { ok: false, reason: '不明なジョブです', save };
  }
  const def = PERMANENT_UPGRADES.find((u) => u.id === upgradeId);
  if (!def) return { ok: false, reason: '不明な強化項目です', save };

  const cnt = Math.max(1, Math.floor(Number(count) || 1));
  if (!save.jobUpgrades[jobId]) {
    save.jobUpgrades[jobId] = createEmptyUpgrades();
  }

  const curLv = save.jobUpgrades[jobId][upgradeId] || 0;
  if (curLv >= def.maxLevel) {
    return { ok: false, reason: '最大レベルに達しています', save };
  }
  if (curLv + cnt > def.maxLevel) {
    return { ok: false, reason: `最大レベル(${def.maxLevel})を超えるため強化できません`, save };
  }

  const cost = getUpgradeBulkCost(def, curLv, cnt, jobId);
  if (save.gems < cost) {
    return { ok: false, reason: '星屑の魔石が足りません', save };
  }

  save.gems -= cost;
  save.jobUpgrades[jobId][upgradeId] = curLv + cnt;
  const saved = saveDataToStorage(save);
  return { ok: true, save: saved, newLevel: curLv + cnt, cost, count: cnt };
}

/** 指定ジョブ・指定強化項目を Lv.0 にリセットし、累計消費魔石の半分を返還する */
export function resetJobUpgrade(jobId, upgradeId) {
  const save = loadSaveData();
  if (!JOBS[jobId]) {
    return { ok: false, reason: '不明なジョブです', save };
  }
  const def = PERMANENT_UPGRADES.find((u) => u.id === upgradeId);
  if (!def) return { ok: false, reason: '不明な強化項目です', save };

  if (!save.jobUpgrades[jobId]) {
    save.jobUpgrades[jobId] = createEmptyUpgrades();
  }

  const curLv = Math.max(0, Math.floor(Number(save.jobUpgrades[jobId][upgradeId]) || 0));
  if (curLv <= 0) {
    return { ok: false, reason: '強化レベルが 0 のためリセットできません', save };
  }

  const totalSpent = getUpgradeTotalSpentGems(def, curLv, jobId);
  const refundGems = getUpgradeRefundGems(def, curLv, jobId);
  save.jobUpgrades[jobId][upgradeId] = 0;
  save.gems = Math.max(0, Math.round(Number(save.gems) || 0)) + refundGems;
  const saved = saveDataToStorage(save);
  return { ok: true, save: saved, prevLevel: curLv, totalSpent, refundGems };
}

/** 拠点ショップで消費アイテムパックを購入する */
export function purchaseShopItem(shopItemId = 'potion_pack') {
  const save = loadSaveData();
  const pack = SHOP_ITEMS[shopItemId];
  if (!pack || !pack.itemId || !CONSUMABLE_ITEMS[pack.itemId]) {
    return { ok: false, reason: '存在しないショップ商品です。', save };
  }
  const cost = pack.costGems ?? 3;
  const qty = pack.packQuantity ?? 3;
  if (save.gems < cost) {
    return { ok: false, reason: `星屑の魔石が足りません（必要: ◆${cost}）`, save };
  }
  save.gems -= cost;
  save.itemStocks = sanitizeItemStocks(save.itemStocks, save.potionStock);
  save.itemStocks[pack.itemId] = (save.itemStocks[pack.itemId] || 0) + qty;
  save.potionStock = save.itemStocks.potion;
  const saved = saveDataToStorage(save);
  return { ok: true, save: saved, added: qty, cost, itemId: pack.itemId, shopItem: pack };
}

/** 拠点ショップで回復ポーション3個セットを購入する（後方互換ラッパー） */
export function purchasePotionPack() {
  return purchaseShopItem('potion_pack');
}

/** 地下ダンジョン出撃時に拠点ストックから各消費アイテムを最大持込数(各種3個)まで引き落とす */
export function consumeRunEntryItems(carryOverrideMap = null) {
  const save = loadSaveData();
  save.itemStocks = sanitizeItemStocks(save.itemStocks, save.potionStock);
  const brought = {};
  let changed = false;

  for (const [id, def] of Object.entries(CONSUMABLE_ITEMS)) {
    let cap = Math.max(0, Math.floor(Number(def.maxCarryPerRun) || 3));
    if (carryOverrideMap && typeof carryOverrideMap === 'object') {
      cap = Math.min(cap, Math.max(0, Math.floor(Number(carryOverrideMap[id]) || 0)));
    }
    const stock = Math.max(0, Math.floor(Number(save.itemStocks[id]) || 0));
    const take = Math.min(cap, stock);
    brought[id] = take;
    if (take > 0) {
      save.itemStocks[id] = stock - take;
      changed = true;
    }
  }

  save.potionStock = save.itemStocks.potion;
  if (changed) {
    saveDataToStorage(save);
  }
  return { brought, save: loadSaveData() };
}

/** 地下ダンジョン出撃時に拠点ストックから最大 maxCarry 個までポーションを引き落とす（後方互換） */
export function consumeRunEntryPotions(maxCarry = 3) {
  const save = loadSaveData();
  save.itemStocks = sanitizeItemStocks(save.itemStocks, save.potionStock);
  const cap = Math.max(0, Math.floor(Number(maxCarry) || 0));
  const stock = Math.max(0, Math.floor(Number(save.itemStocks.potion) || 0));
  const brought = Math.min(cap, stock);
  if (brought > 0) {
    save.itemStocks.potion = stock - brought;
    save.potionStock = save.itemStocks.potion;
    saveDataToStorage(save);
  }
  return { brought, save: loadSaveData() };
}

/** 地下ダンジョン帰還・終了時に未使用の消費アイテム群を拠点ストックへ返却・保存する */
export function returnUnusedItemsToStock(remainingItems = {}) {
  const save = loadSaveData();
  save.itemStocks = sanitizeItemStocks(save.itemStocks, save.potionStock);
  let changed = false;
  if (remainingItems && typeof remainingItems === 'object') {
    for (const id of Object.keys(CONSUMABLE_ITEMS)) {
      const safeRem = Math.max(0, Math.floor(Number(remainingItems[id]) || 0));
      if (safeRem > 0) {
        save.itemStocks[id] = (save.itemStocks[id] || 0) + safeRem;
        changed = true;
      }
    }
  }
  save.potionStock = save.itemStocks.potion;
  if (changed) {
    return saveDataToStorage(save);
  }
  return save;
}

/** 地下ダンジョン帰還・終了時に未使用のポーションを拠点ストックへ返却する（後方互換） */
export function returnUnusedPotionsToStock(remainingCount = 0) {
  return returnUnusedItemsToStock({ potion: remainingCount });
}

/** そのジョブの恒久育成＋ジョブ補正を反映したプレイヤー初期戦闘ステータスを算出 */
export function computePlayerBaseStats(upgrades = {}, jobId = 'swordmaster') {
  const base = GAME_CONFIG.BASE_PLAYER_STATS;
  const job = JOBS[jobId] || JOBS.swordmaster;
  const mods = job.statMods || { hpMul: 1, atkMul: 1, spdMul: 1, critAdd: 0, maxCritRate: 0.75 };

  const hpLv = Number(upgrades?.hp) || 0;
  const atkLv = Number(upgrades?.atk) || 0;
  const spdLv = Number(upgrades?.spd) || 0;
  const luckLv = Number(upgrades?.luck) || 0;

  const rawHp = (base.maxHp + hpLv * 15) * mods.hpMul;
  const rawAtk = (base.atk + atkLv * 3) * mods.atkMul;
  const rawSpd = (base.spd + spdLv * 2) * mods.spdMul;

  const maxCritRate = mods.maxCritRate ?? 0.75;
  const rawCritRate = Math.max(0, base.critRate + luckLv * 0.03 + (mods.critAdd || 0));
  const critOverflow = Math.max(0, rawCritRate - maxCritRate);
  const pureCritDmg = base.critDmg + (mods.critDmgAdd ?? (jobId === 'trickster' ? 0.35 : 0));
  const baseAccuracy = Math.max(0.5, (base.accuracy ?? 1.0) + (mods.accuracyAdd || 0));
  const jobGemBonusRatio = Math.max(0, Number(job.gemBonusAdd) || 0);

  return {
    maxHp: Math.max(10, Math.round(rawHp)),
    atk: Math.max(1, Math.round(rawAtk)),
    spd: Math.max(5, Math.round(rawSpd)),
    rawCritRate,
    maxCritRate,
    critOverflow,
    pureCritDmg,
    critRate: Math.min(maxCritRate, rawCritRate),
    critDmg: pureCritDmg + critOverflow * 0.5,
    evadeRate: Math.min(0.80, mods.evadeRate ?? base.evadeRate ?? 0.08),
    accuracy: baseAccuracy,
    jobGemBonusRatio,
    gemBonusRatio: luckLv * 0.1 + jobGemBonusRatio,
  };
}

/**
 * セーブデータのエクスポート
 */
export function exportSaveString(mode = 'json') {
  const save = loadSaveData();
  const jsonStr = JSON.stringify(save, null, mode === 'json' ? 2 : 0);
  if (mode === 'code') {
    const utf8Bytes = new TextEncoder().encode(jsonStr);
    let binary = '';
    utf8Bytes.forEach((b) => {
      binary += String.fromCharCode(b);
    });
    return 'YR1:' + btoa(binary);
  }
  return jsonStr;
}

/**
 * セーブデータのインポート（通常は圧縮引き継ぎコード専用。options.allowJson=true時のみ生JSONを受理）
 */
export function importSaveString(inputText, options = {}) {
  const { allowJson = false } = options;
  const trimmed = (inputText || '').trim();
  if (!trimmed) {
    throw new Error('セーブデータが空です。');
  }

  let jsonText = '';
  if (trimmed.startsWith('YR1:')) {
    const b64 = trimmed.slice(4).trim();
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    jsonText = new TextDecoder().decode(bytes);
  } else if (trimmed.startsWith('{')) {
    if (!allowJson) {
      throw new Error('通常モードでは圧縮引き継ぎコード（YR1:...）のみ読み込めます。');
    }
    jsonText = trimmed;
  } else {
    const binary = atob(trimmed);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    jsonText = new TextDecoder().decode(bytes);
  }

  const parsed = JSON.parse(jsonText);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('不正なデータ形式です。');
  }

  clearActiveRunSnapshot();
  return saveDataToStorage(parsed);
}

// ==================== 進行中ランの自動保存・復元（誤リロード／ブラウザ終了対策） ====================
const VALID_ACTIVE_RUN_PHASES = new Set([
  'battle',
  'reward',
  'pre_boss_event',
  'continue_choice',
  'result',
]);

function buildActiveRunSummary(mode, gameState, hostClientId, fallbackSummary = {}) {
  if (gameState && typeof gameState === 'object') {
    const players = Array.isArray(gameState.players) ? gameState.players : [];
    const humans = players.filter((p) => p && !p.isSummon);
    const mainPlayer =
      humans.find((p) => p.clientId === hostClientId) || humans[0] || fallbackSummary;
    const diffId = DIFFICULTIES[gameState.difficultyId]
      ? gameState.difficultyId
      : DIFFICULTIES[fallbackSummary.difficultyId]
        ? fallbackSummary.difficultyId
        : 'normal';
    const diffDef = DIFFICULTIES[diffId] || DIFFICULTIES.normal;
    return {
      difficultyId: diffId,
      difficultyLabel: gameState.difficultyLabel || diffDef.label || 'NORMAL',
      floor: Math.max(1, Math.floor(Number(gameState.floor) || 1)),
      phase: VALID_ACTIVE_RUN_PHASES.has(gameState.phase) ? gameState.phase : 'battle',
      playerName: String(mainPlayer?.name || fallbackSummary.playerName || '冒険者').slice(0, 14),
      playerAvatar: String(mainPlayer?.avatar || mainPlayer?.icon || fallbackSummary.playerAvatar || '🗡️'),
      playerJobId: JOBS[mainPlayer?.jobId]
        ? mainPlayer.jobId
        : JOBS[fallbackSummary.playerJobId]
          ? fallbackSummary.playerJobId
          : 'swordmaster',
      playerHp: Math.max(0, Math.round(Number(mainPlayer?.hp) || 0)),
      playerMaxHp: Math.max(1, Math.round(Number(mainPlayer?.maxHp) || 1)),
      humanCount: Math.max(1, humans.length),
      kills: Math.max(0, Math.floor(Number(gameState.runStats?.kills) || 0)),
    };
  }
  const diffId = DIFFICULTIES[fallbackSummary.difficultyId]
    ? fallbackSummary.difficultyId
    : 'normal';
  const diffDef = DIFFICULTIES[diffId] || DIFFICULTIES.normal;
  return {
    difficultyId: diffId,
    difficultyLabel: fallbackSummary.difficultyLabel || diffDef.label || 'NORMAL',
    floor: Math.max(1, Math.floor(Number(fallbackSummary.floor) || 1)),
    phase: VALID_ACTIVE_RUN_PHASES.has(fallbackSummary.phase) ? fallbackSummary.phase : 'battle',
    playerName: String(fallbackSummary.playerName || '冒険者').slice(0, 14),
    playerAvatar: String(fallbackSummary.playerAvatar || '🗡️'),
    playerJobId: JOBS[fallbackSummary.playerJobId] ? fallbackSummary.playerJobId : 'swordmaster',
    playerHp: Math.max(0, Math.round(Number(fallbackSummary.playerHp) || 0)),
    playerMaxHp: Math.max(1, Math.round(Number(fallbackSummary.playerMaxHp) || 1)),
    humanCount: Math.max(1, Math.floor(Number(fallbackSummary.humanCount) || 1)),
    kills: Math.max(0, Math.floor(Number(fallbackSummary.kills) || 0)),
  };
}

function validateActiveRunSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = raw.mode;
  if (mode !== 'solo' && mode !== 'host' && mode !== 'guest') return null;
  const hostClientId = typeof raw.hostClientId === 'string' ? raw.hostClientId.trim() : '';
  if (!hostClientId) return null;

  if (mode === 'solo' || mode === 'host') {
    const gs = raw.gameState;
    if (!gs || typeof gs !== 'object') return null;
    if (!VALID_ACTIVE_RUN_PHASES.has(gs.phase)) return null;
    if (!Array.isArray(gs.players) || gs.players.length === 0) return null;
    const humans = gs.players.filter((p) => p && !p.isSummon);
    if (humans.length === 0) return null;
    if (!Number.isFinite(Number(gs.floor)) || Number(gs.floor) < 1) return null;
    const diffId = DIFFICULTIES[raw.selectedDifficulty]
      ? raw.selectedDifficulty
      : DIFFICULTIES[gs.difficultyId]
        ? gs.difficultyId
        : 'normal';
    return {
      version: 1,
      savedAt: Number.isFinite(Number(raw.savedAt)) ? Number(raw.savedAt) : Date.now(),
      appVersion: String(raw.appVersion || GAME_CONFIG.APP_VERSION || ''),
      mode,
      roomCode: mode === 'host' ? String(raw.roomCode || '').trim() : '',
      runId: String(raw.runId || gs.runId || ''),
      hostClientId,
      selectedDifficulty: diffId,
      roomParticipants: Array.isArray(raw.roomParticipants) ? raw.roomParticipants : [],
      unionUnlockedIds: Array.isArray(raw.unionUnlockedIds) ? raw.unionUnlockedIds : [],
      unlockOwnersMap:
        raw.unlockOwnersMap && typeof raw.unlockOwnersMap === 'object' ? raw.unlockOwnersMap : {},
      localRunPotionsConsumed: Boolean(raw.localRunPotionsConsumed),
      runNewUnlocks: Array.isArray(raw.runNewUnlocks) ? raw.runNewUnlocks : [],
      summary: buildActiveRunSummary(mode, gs, hostClientId, raw.summary || {}),
      gameState: gs,
    };
  }

  // guest モード（再合流用メタデータ）
  const roomCode = typeof raw.roomCode === 'string' ? raw.roomCode.trim() : '';
  if (!roomCode) return null;
  const diffId = DIFFICULTIES[raw.selectedDifficulty]
    ? raw.selectedDifficulty
    : DIFFICULTIES[raw.summary?.difficultyId]
      ? raw.summary.difficultyId
      : 'normal';
  return {
    version: 1,
    savedAt: Number.isFinite(Number(raw.savedAt)) ? Number(raw.savedAt) : Date.now(),
    appVersion: String(raw.appVersion || GAME_CONFIG.APP_VERSION || ''),
    mode: 'guest',
    roomCode,
    runId: String(raw.runId || ''),
    hostClientId,
    selectedDifficulty: diffId,
    localRunPotionsConsumed: Boolean(raw.localRunPotionsConsumed),
    broughtItems:
      raw.broughtItems && typeof raw.broughtItems === 'object' ? raw.broughtItems : null,
    summary: buildActiveRunSummary('guest', null, hostClientId, raw.summary || {}),
    gameState: null,
  };
}

/** 進行中ランのスナップショットを localStorage へ保存する */
export function saveActiveRunSnapshot(snapshot) {
  const validated = validateActiveRunSnapshot({
    ...snapshot,
    savedAt: Date.now(),
    appVersion: GAME_CONFIG.APP_VERSION,
  });
  if (!validated) return null;
  try {
    localStorage.setItem(ACTIVE_RUN_STORAGE_KEY, JSON.stringify(validated));
    return validated;
  } catch (err) {
    console.warn('進行中ランの自動保存をスキップしました:', err);
    return null;
  }
}

/** localStorage に保存済みの進行中ランスナップショットを読み込む（破損時は自動破棄） */
export function loadActiveRunSnapshot() {
  try {
    const rawStr = localStorage.getItem(ACTIVE_RUN_STORAGE_KEY);
    if (!rawStr) return null;
    const parsed = JSON.parse(rawStr);
    const validated = validateActiveRunSnapshot(parsed);
    if (!validated) {
      clearActiveRunSnapshot();
      return null;
    }
    return validated;
  } catch (err) {
    console.warn('保存済みランデータの読み込みに失敗したため破棄します:', err);
    clearActiveRunSnapshot();
    return null;
  }
}

/** localStorage の進行中ランスナップショットを削除する */
export function clearActiveRunSnapshot() {
  try {
    localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
  } catch (_) {}
}

/** 保存済みの進行中ランデータが存在するか判定する */
export function hasActiveRunSnapshot() {
  return Boolean(loadActiveRunSnapshot());
}
