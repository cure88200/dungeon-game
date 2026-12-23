/**
 * CTB（行動ゲージ制）バトルエンジン ＆ ローグライト進行ロジック
 * ホスト権威（Host-Authoritative）方式で動作し、純粋なJSON状態を管理する
 */

import {
  GAME_CONFIG,
  DIFFICULTIES,
  JOBS,
  SKILLS,
  RELICS,
  SUMMONS,
  CONSUMABLE_ITEMS,
  MERCHANT_OFFER_CONFIG,
  PRE_BOSS_CHEST_TEMPLATES,
  ENEMIES,
  FLOOR_ENCOUNTERS,
  UNIQUE_ENEMY_KEYS,
  BOSS_ENCOUNTERS,
  BASIC_ATTACK_SKILL_IDS,
  BIRTHSTONE_RING_IDS,
  formatFloorLabel,
} from './data.js?v=1.1.7';
import { computePlayerBaseStats } from './storage.js?v=1.1.7';
import { extractSingleEmoji } from './emojis.js?v=1.1.7';

/**
 * 命中率と回避率から最終命中確率を算出する（回避100%無敵防止のため最低10%命中を保証）
 * 最終命中率 = clamp(攻撃側命中率 - 防御側回避率, 0.10, 1.00)
 */
export function resolveHitChance(attackerAccuracy = 1.0, defenderEvadeRate = 0) {
  const acc = Number(attackerAccuracy);
  const eva = Number(defenderEvadeRate);
  const minHit = GAME_CONFIG.MIN_HIT_CHANCE ?? 0.10;
  const raw = (Number.isFinite(acc) ? acc : 1.0) - (Number.isFinite(eva) ? eva : 0);
  return Math.max(minHit, Math.min(1.0, raw));
}

/** 回復適用時の最大HP上限（司祭のみ最大HPの150%までオーバーヒール可能／回復不可ユニットは現在HP上限） */
export function getUnitHealCap(target, targetMaxHp, healer = null) {
  const prevHp = Math.max(0, Number(target?.hp) || 0);
  if (target?.unhealable) {
    return prevHp;
  }
  const safeMax = Math.max(1, Number(targetMaxHp) || Number(target?.maxHp) || 1);
  const ratio = GAME_CONFIG.PRIEST_OVERHEAL_CAP_RATIO || 1.5;
  const targetCap = healer?.jobId === 'saintpriest' ? Math.round(safeMax * ratio) : safeMax;
  // 既にオーバーヒールされている超過分を非司祭の回復で誤って削らないよう prevHp で保護
  return Math.max(prevHp, targetCap);
}

/** 対象ユニットへ回復を適用し、実回復量・オーバーヒール有無・上限を返す */
function applyHealToUnit(unit, unitMaxHp, rawHeal, healer = null) {
  const prevHp = Math.max(0, Number(unit?.hp) || 0);
  if (unit?.unhealable) {
    return { heal: 0, overhealed: false, cap: prevHp };
  }
  const safeMax = Math.max(1, Number(unitMaxHp) || Number(unit?.maxHp) || 1);
  const cap = getUnitHealCap(unit, safeMax, healer);
  const nextHp = Math.min(cap, prevHp + Math.max(0, Math.round(Number(rawHeal) || 0)));
  unit.hp = nextHp;
  return {
    heal: Math.max(0, nextHp - prevHp),
    overhealed: nextHp > safeMax,
    cap,
  };
}

const BASIC_ATTACK_SKILL_SET = new Set(BASIC_ATTACK_SKILL_IDS);

/** 指定スキルIDが誕生石シリーズ対象の通常攻撃スキルか判定する */
export function isBasicAttackSkill(skillId) {
  return BASIC_ATTACK_SKILL_SET.has(skillId);
}

/** プレイヤーが所持している誕生石の指輪（12種）のユニーク種類数を返す */
export function getBirthstoneRingCount(player) {
  const relics = player?.relics || {};
  let cnt = 0;
  for (const id of BIRTHSTONE_RING_IDS) {
    if ((relics[id] || 0) >= 1) cnt += 1;
  }
  return cnt;
}

/** プレイヤーが誕生石の指輪12種すべてを揃えているか（「十二の星環」発動状態か）判定する */
export function hasCompletedBirthstoneRings(player) {
  if (!player || player.isSummon) return false;
  return getBirthstoneRingCount(player) >= BIRTHSTONE_RING_IDS.length;
}

/** 敵に付与されているデバフの種類数を数える（猛毒の触媒用） */
export function countEnemyDebuffTypes(enemy) {
  if (!enemy || !Array.isArray(enemy.buffs)) return 0;
  const types = new Set();
  for (const b of enemy.buffs) {
    if (!b) continue;
    const isDebuff =
      b.isDebuff ||
      b.type === 'poison' ||
      b.type === 'curse_charm' ||
      b.type === 'acc_down' ||
      b.type === 'spd_down' ||
      b.type === 'atk_down' ||
      b.type === 'def_down' ||
      (typeof b.spdMulDelta === 'number' && b.spdMulDelta < 0) ||
      (typeof b.atkMulDelta === 'number' && b.atkMulDelta < 0) ||
      (typeof b.healTakenMul === 'number' && b.healTakenMul < 1);
    if (isDebuff) {
      types.add(b.buffKey || b.type || 'debuff');
    }
  }
  return types.size;
}

/**
 * プレイヤーの現在状態（コピー済みスキル・騎士特性・召喚士の召喚状況・十二の星環など）を加味して実効スキル定義を返す
 */
export function getEffectiveSkillForActor(actor, skillId, state = null) {
  const base = SKILLS[skillId];
  if (!base) return null;
  if (skillId === 'arcana_mimic' && actor?.copiedSkill && actor.copiedSkill.remainingTurns > 0) {
    const c = actor.copiedSkill;
    const descParts = [
      `【複製残${c.remainingTurns}T・威力強化】${c.sourceEnemyName || '敵'}からコピーした『${c.name}』を発動！`,
      c.targetType === 'enemy_all' ? '敵全体に' : '敵単体に',
      `ATK×${Number(c.power || 1).toFixed(2)} ダメージ`,
      c.delayAmount ? `＋行動ゲージ-${c.delayAmount}遅延` : '',
      c.selfBuff ? `＋${c.selfBuff.name}` : '',
    ].filter(Boolean);
    return {
      ...base,
      id: 'arcana_mimic',
      name: `[複製] ${c.name}`,
      icon: c.icon || '🪞',
      category: `コピー残${c.remainingTurns}T`,
      targetType: c.targetType || 'enemy_single',
      power: c.power ?? 1.0,
      delayAmount: c.delayAmount || 0,
      selfBuff: c.selfBuff ? { ...c.selfBuff } : null,
      gaugeCost: c.gaugeCost ?? 95,
      cooldown: 0,
      sfx: c.sfx || 'attack',
      isCopiedSkill: true,
      description: descParts.join(' '),
    };
  }
  if (actor && isBasicAttackSkill(skillId) && hasCompletedBirthstoneRings(actor)) {
    return {
      ...base,
      targetType: 'enemy_all',
      category: `${base.category}・十二の星環`,
      isBirthstoneAoE: true,
      description: `【✨十二の星環：全体化】${String(base.description || '').replace(/敵単体に/g, '敵全体に')}`,
    };
  }
  if (actor?.jobId === 'aegisknight') {
    if (skillId === 'guard') {
      return {
        ...base,
        selfBuff: {
          type: 'guard',
          buffKey: 'guard',
          name: '防御(被ダメ-50% 残4T)',
          baseLabel: '防御(被ダメ-50%)',
          value: 0.5,
          turns: 4,
        },
        description:
          '【騎士特性】4ターンの間被ダメージを50%軽減し、行動ゲージを35残して素早く次ターンを迎える。',
      };
    }
    if (skillId === 'fortress') {
      return {
        ...base,
        selfGuardTurns: 4,
        description:
          '味方全員に次の手番まで被ダメージ50%軽減の守護障壁を張り、自身の軽減は4ターン継続＆ゲージ20残す！',
      };
    }
  }
  if (actor && Array.isArray(state?.players)) {
    if (base.summonKey && SUMMONS[base.summonKey]) {
      const summonDef = SUMMONS[base.summonKey];
      const hpCostPct = Math.round((base.selfHpCostRatio || 0) * 100);
      const castPrefix = base.castTurns ? `${base.castTurns}T詠唱` : '即時';
      const postEffect = base.attackSummary || `ATK×${Number(base.power || 1).toFixed(2)} の攻撃！`;
      const aliveNormalSummons = state.players.filter(
        (p) =>
          p.isSummon &&
          !p.isDoll &&
          !isUnitPendantSummon(p) &&
          !isUnitPartnerCarbuncle(p, actor) &&
          p.ownerId === actor.id &&
          p.alive &&
          p.hp > 0
      );
      const existingSame = state.players.find(
        (p) =>
          p.isSummon &&
          !p.isDoll &&
          p.ownerId === actor.id &&
          p.summonKey === base.summonKey &&
          p.alive &&
          p.hp > 0
      );
      if (existingSame) {
        return {
          ...base,
          name: `[再共鳴] ${base.name}`,
          category: `${castPrefix}・再共鳴強化`,
          description: `【再共鳴（召喚中）】HP${hpCostPct}%消費＋${
            base.castTurns ? `${base.castTurns}ターン詠唱後、` : ''
          }召喚中の${summonDef.name}を HP全快＆ATK+35%(2T)＆ゲージ+70加速 し、${postEffect}`,
        };
      }
      if (aliveNormalSummons.length >= 2) {
        const oldest = aliveNormalSummons[0];
        return {
          ...base,
          category: `${castPrefix}・入替召喚`,
          description: `【${castPrefix}・入替召喚】HP${hpCostPct}%消費＋最古の召喚獣（${oldest.name}）と入れ替えて${summonDef.name}を顕現させ、${postEffect}`,
        };
      }
    }
    if (skillId === 'summon_order') {
      const mySummons = state.players.filter(
        (p) => p.isSummon && p.ownerId === actor.id && p.alive && p.hp > 0
      );
      const atkPct = Math.round((base.summonBuff?.value || 0.45) * 100);
      const hasteAmt = base.summonHasteAmount || 85;
      if (mySummons.length === 0) {
        return {
          ...base,
          name: '[緊急召喚] サモンオーダー',
          category: '緊急召喚・超加速',
          description: `【召喚不在時】💎 カーバンクルを即座に召喚し、ATK+${atkPct}%(2T)＆行動ゲージ +${hasteAmt} 大幅加速！`,
        };
      }
      const names = mySummons.map((s) => `${s.icon}${s.name}`).join('・');
      return {
        ...base,
        category: '召喚号令・全体加速',
        description: `召喚中の味方（${names}）全員のATK+${atkPct}%(2T)＆行動ゲージ +${hasteAmt} 大幅加速！`,
      };
    }
  }
  return base;
}

/** バフ名末尾の「 残XT」表記を取り除き、由来判定用の基礎ラベルを返す */
function stripBuffTurnLabel(name) {
  return typeof name === 'string' ? name.replace(/\s*残\d+T$/, '').trim() : '';
}

/** 2つのバフが同一スキル／同一効果由来かを判定する（別種バフの重ねがけ許可と既存長ターン保護用） */
function isSameBuffSource(existing, incoming) {
  if (!existing || !incoming) return false;
  if (existing.buffKey && incoming.buffKey) {
    return existing.buffKey === incoming.buffKey;
  }
  if (existing.type !== incoming.type) return false;
  const baseA = existing.baseLabel || stripBuffTurnLabel(existing.name);
  const baseB = incoming.baseLabel || stripBuffTurnLabel(incoming.name);
  if (baseA && baseB) return baseA === baseB;
  return true;
}

/**
 * ユニットへバフを付与・重ねがけする共通ヘルパー。
 * 異なるスキルや効果由来のバフは同カテゴリ(type)でも上書きせず共存させ、同一由来のもののみ更新する。
 */
function applyUnitBuff(target, rawBuff, sourceKey = null, opts = {}) {
  if (!target || !rawBuff) return { buff: null, applied: false };
  target.buffs = target.buffs || [];
  const baseLabel = rawBuff.baseLabel || stripBuffTurnLabel(rawBuff.name);
  const buffKey =
    rawBuff.buffKey || sourceKey || (baseLabel ? `${rawBuff.type}:${baseLabel}` : rawBuff.type);
  const nextBuff = { ...rawBuff, buffKey };

  const existingIdx = target.buffs.findIndex((b) => isSameBuffSource(b, nextBuff));
  if (existingIdx >= 0) {
    const existing = target.buffs[existingIdx];
    if (!opts.forceReplace && (existing.turns || 1) > (nextBuff.turns || 1)) {
      // 既に残ターンの長い同一バフ（騎士の4T軽減など）を短い効果で短縮上書きしない
      return { buff: existing, applied: false };
    }
    target.buffs[existingIdx] = nextBuff;
    return { buff: nextBuff, applied: true };
  }
  target.buffs.push(nextBuff);
  return { buff: nextBuff, applied: true };
}

/**
 * 連続遅延時の減衰率（同一の敵へ連続付与するほど効果が減少し、敵の手番が来たら100%へリセット）
 */
export const DELAY_DECAY_FACTORS = [1.0, 0.60, 0.35, 0.15, 0.0];

/**
 * 現在の連続遅延回数に応じた実効遅延量と減衰率を計算する（純粋関数）
 * resistPierceRatio（例: 魔術師の 0.50）が指定された場合、耐性による減衰分をその割合だけ貫通する
 */
export function computeDecayedDelay(rawDelay, currentStacks = 0, resistPierceRatio = 0) {
  const raw = Math.max(0, Math.round(Number(rawDelay) || 0));
  if (raw <= 0) {
    return { appliedDelay: 0, rawDelay: 0, decayPct: 100, resisted: false, pierced: false };
  }
  const idx = Math.min(
    DELAY_DECAY_FACTORS.length - 1,
    Math.max(0, Math.floor(Number(currentStacks) || 0))
  );
  const baseFactor = DELAY_DECAY_FACTORS[idx];
  const pierce = Math.max(0, Math.min(1, Number(resistPierceRatio) || 0));
  const effectiveFactor = baseFactor + (1 - baseFactor) * pierce;
  const appliedDelay = Math.round(raw * effectiveFactor);
  return {
    appliedDelay,
    rawDelay: raw,
    decayPct: Math.round(effectiveFactor * 100),
    resisted: appliedDelay === 0,
    pierced: pierce > 0 && baseFactor < 1,
  };
}

/**
 * 敵ユニットに減衰付きで行動ゲージ遅延を付与し、耐性スタックを進める
 */
function applyDelayWithDecay(target, rawDelay, resistPierceRatio = 0) {
  const res = computeDecayedDelay(rawDelay, target.delayStacks || 0, resistPierceRatio);
  if (res.rawDelay > 0) {
    if (res.appliedDelay > 0) {
      target.gauge = Math.max(0, target.gauge - res.appliedDelay);
    }
    target.delayStacks = (target.delayStacks || 0) + 1;
  }
  return res;
}

/**
 * パーティの育成・成長度合いと保有レリック量から、敵の適応スケーリング倍率を算出する
 * （未育成時は1.00固定、育成するほど爽快感＝無双優位を残しつつ連打ワンパン化を防止）
 */
export function computePartyAdaptiveScaling(
  humanPlayers = [],
  diff = DIFFICULTIES.normal,
  floor = 1,
  isBossFloor = false
) {
  const base = GAME_CONFIG.BASE_PLAYER_STATS;
  const exps = diff?.playerScaleExp || { hp: 0.74, atk: 0.68, spd: 0.58 };
  const interval = diff?.bossInterval || GAME_CONFIG.BOSS_INTERVAL || 10;
  const inCycleFloor = ((Math.max(1, floor) - 1) % interval) + 1;

  let offenseSum = 0;
  let hpSum = 0;
  let spdSum = 0;
  const count = humanPlayers.length || 1;

  for (const p of humanPlayers) {
    const job = JOBS[p.jobId] || JOBS.swordmaster;
    const mods = job.statMods || { hpMul: 1, atkMul: 1, spdMul: 1, critAdd: 0 };
    const defHp = Math.max(10, Math.round(base.maxHp * (mods.hpMul || 1)));
    const defAtk = Math.max(1, Math.round(base.atk * (mods.atkMul || 1)));
    const defSpd = Math.max(5, Math.round(base.spd * (mods.spdMul || 1)));

    const hpRatio = Math.max(1, (p.baseMaxHp || defHp) / defHp);
    const atkRatio = Math.max(1, (p.baseAtk || defAtk) / defAtk);
    const spdRatio = Math.max(1, (p.baseSpd || defSpd) / defSpd);
    const rawCrit = p.rawBaseCritRate ?? p.baseCritRate ?? base.critRate;
    const critGrowth =
      1 + Math.max(0, rawCrit - (base.critRate + (mods.critAdd || 0))) * 0.55;
    const totalRelics = Object.values(p.relics || {}).reduce(
      (s, v) => s + Math.max(0, Number(v) || 0),
      0
    );
    const relicOffenseMul = 1 + Math.min(0.6, totalRelics * 0.025);
    const relicHpMul = 1 + Math.min(0.4, totalRelics * 0.015);

    hpSum += hpRatio * relicHpMul;
    offenseSum += atkRatio * critGrowth * relicOffenseMul;
    spdSum += spdRatio;
  }

  const avgHpGrowth = hpSum / count;
  const avgOffenseGrowth = offenseSum / count;
  const avgSpdGrowth = spdSum / count;

  let hpAdaptMul = Math.pow(avgOffenseGrowth, exps.hp);
  const atkAdaptMul = Math.pow(avgHpGrowth, exps.atk);
  const spdAdaptMul = Math.pow(avgSpdGrowth, exps.spd);

  // 雑魚序盤は無双感、ボス戦・深層はギリギリの戦略戦になるよう波をつける
  if (avgOffenseGrowth > 1.05 || avgHpGrowth > 1.05) {
    if (isBossFloor) {
      hpAdaptMul *= 1.12;
    } else if (inCycleFloor <= 2) {
      hpAdaptMul *= 0.88;
    }
  }

  const targetHpMul = Number(Math.max(1, hpAdaptMul).toFixed(3));
  const targetAtkMul = Number(Math.max(1, atkAdaptMul).toFixed(3));
  const targetSpdMul = Number(Math.max(1, spdAdaptMul).toFixed(3));
  const initialHpMul = Number((1 + (targetHpMul - 1) * 0.5).toFixed(3));
  const initialAtkMul = Number((1 + (targetAtkMul - 1) * 0.5).toFixed(3));
  const initialSpdMul = Number((1 + (targetSpdMul - 1) * 0.5).toFixed(3));

  return {
    hpMul: targetHpMul,
    atkMul: targetAtkMul,
    spdMul: targetSpdMul,
    targetHpMul,
    targetAtkMul,
    targetSpdMul,
    initialHpMul,
    initialAtkMul,
    initialSpdMul,
    currentHpMul: initialHpMul,
    currentAtkMul: initialAtkMul,
    currentSpdMul: initialSpdMul,
    rampRatio: 0,
    rampSteps: 0,
    rampMaxSteps: isBossFloor ? 5 : 4,
    powerRating: Number(((avgOffenseGrowth + avgHpGrowth + avgSpdGrowth) / 3).toFixed(2)),
  };
}

/**
 * 戦闘中の敵行動に応じて戦力適応スケーリングの残り50%を段階的に反映する
 */
function advanceAdaptiveScalingInBattle(state) {
  const adapt = state?.adaptiveScaling;
  if (!adapt || (adapt.powerRating || 0) <= 1.05) return false;

  const targetHpMul = adapt.targetHpMul ?? adapt.hpMul ?? 1;
  const targetAtkMul = adapt.targetAtkMul ?? adapt.atkMul ?? 1;
  const targetSpdMul = adapt.targetSpdMul ?? adapt.spdMul ?? 1;
  const initHpMul = adapt.initialHpMul ?? 1 + (targetHpMul - 1) * 0.5;
  const initAtkMul = adapt.initialAtkMul ?? 1 + (targetAtkMul - 1) * 0.5;
  const initSpdMul = adapt.initialSpdMul ?? 1 + (targetSpdMul - 1) * 0.5;

  const maxSteps = Math.max(1, Math.floor(Number(adapt.rampMaxSteps) || 5));
  if ((adapt.rampSteps || 0) >= maxSteps) return false;

  const prevHpMul = adapt.currentHpMul ?? initHpMul;
  const prevAtkMul = adapt.currentAtkMul ?? initAtkMul;
  const prevSpdMul = adapt.currentSpdMul ?? initSpdMul;
  const prevRatio = Math.min(1, Math.max(0, Number(adapt.rampRatio) || 0));

  const nextSteps = Math.min(maxSteps, (adapt.rampSteps || 0) + 1);
  const nextRatio = Math.min(1, nextSteps / maxSteps);
  adapt.rampSteps = nextSteps;
  adapt.rampRatio = Number(nextRatio.toFixed(3));

  const nextHpMul = Number((initHpMul + (targetHpMul - initHpMul) * nextRatio).toFixed(3));
  const nextAtkMul = Number((initAtkMul + (targetAtkMul - initAtkMul) * nextRatio).toFixed(3));
  const nextSpdMul = Number((initSpdMul + (targetSpdMul - initSpdMul) * nextRatio).toFixed(3));
  adapt.currentHpMul = nextHpMul;
  adapt.currentAtkMul = nextAtkMul;
  adapt.currentSpdMul = nextSpdMul;

  for (const enemy of state.enemies || []) {
    if (!enemy.alive || enemy.hp <= 0) continue;
    const basePreHp = Number(enemy.preAdaptMaxHp) || Math.max(1, Math.round(enemy.maxHp / (prevHpMul || 1)));
    const basePreAtk = Number(enemy.preAdaptAtk) || Math.max(1, Math.round(enemy.baseAtk / (prevAtkMul || 1)));
    const basePreSpd = Number(enemy.preAdaptSpd) || Math.max(5, Math.round(enemy.baseSpd / (prevSpdMul || 1)));
    const oldMaxHp = Math.max(1, enemy.maxHp || 1);
    const newMaxHp = Math.max(1, Math.round(basePreHp * nextHpMul));
    if (newMaxHp > oldMaxHp) {
      enemy.maxHp = newMaxHp;
      enemy.hp = Math.min(newMaxHp, Math.max(1, Math.round((enemy.hp * newMaxHp) / oldMaxHp)));
    }
    enemy.baseAtk = Math.max(enemy.baseAtk || 1, Math.round(basePreAtk * nextAtkMul));
    enemy.baseSpd = Math.max(enemy.baseSpd || 5, Math.round(basePreSpd * nextSpdMul));
  }

  if (prevRatio === 0 || (prevRatio < 0.5 && nextRatio >= 0.5) || nextRatio >= 1) {
    const adaptPct = Math.round((0.5 + nextRatio * 0.5) * 100);
    appendBattleLog(
      state,
      `⚖️ 戦況適応（${adaptPct}%）：敵が戦闘に適応し強化された！（現在 HP×${nextHpMul.toFixed(
        2
      )} / ATK×${nextAtkMul.toFixed(2)} / SPD×${nextSpdMul.toFixed(2)}）`,
      'system'
    );
  }
  return true;
}

/**
 * 戦闘テンポ設定（通常 / 倍速 / 超速）
 */
export const BATTLE_SPEED_MODES = {
  normal: {
    id: 'normal',
    label: '通常',
    icon: '▶',
    enemyTurnMs: 1200,
    allyAutoTurnMs: 950,
    seqActionLeadMs: 550,
    seqImpactStepMs: 500,
    seqTailWaitMs: 450,
  },
  fast: {
    id: 'fast',
    label: '倍速',
    icon: '⏩',
    enemyTurnMs: 700,
    allyAutoTurnMs: 550,
    seqActionLeadMs: 260,
    seqImpactStepMs: 230,
    seqTailWaitMs: 220,
  },
  turbo: {
    id: 'turbo',
    label: '超速',
    icon: '⏭',
    enemyTurnMs: 320,
    allyAutoTurnMs: 250,
    seqActionLeadMs: 120,
    seqImpactStepMs: 100,
    seqTailWaitMs: 100,
  },
};

/**
 * 行動と結果の表示方式（順番：行動→対象結果を順次演出 / 同時：即座に一括表示）
 */
export const ACTION_DISPLAY_MODES = {
  sequential: {
    id: 'sequential',
    label: '順番',
    icon: '📋',
  },
  simultaneous: {
    id: 'simultaneous',
    label: '同時',
    icon: '⚡',
  },
};

/**
 * マルチプレイ参加者リストの投票からゲームスピード＆表示順の採用値を多数決で決定する
 * - ゲームスピード：引き分け時はより速い方（超速: turbo > 倍速: fast > 通常: normal）を優先
 * - 行動/結果表示：引き分け時は「同時表示(simultaneous)」優先
 */
export function resolveRoomBattlePreferences(participants = []) {
  const active = (participants || []).filter((p) => !p.disconnected);
  let speedTurbo = 0;
  let speedFast = 0;
  let speedNormal = 0;
  let dispSim = 0;
  let dispSeq = 0;

  for (const p of active) {
    if (p.prefSpeed === 'turbo') speedTurbo += 1;
    else if (p.prefSpeed === 'fast') speedFast += 1;
    else speedNormal += 1;

    if (p.prefDisplayMode === 'simultaneous') dispSim += 1;
    else dispSeq += 1;
  }

  const maxSpeedVotes = Math.max(speedTurbo, speedFast, speedNormal);
  const tiedTopCount =
    (speedTurbo === maxSpeedVotes ? 1 : 0) +
    (speedFast === maxSpeedVotes ? 1 : 0) +
    (speedNormal === maxSpeedVotes ? 1 : 0);
  const speed =
    speedTurbo === maxSpeedVotes ? 'turbo' : speedFast === maxSpeedVotes ? 'fast' : 'normal';
  const displayMode = dispSim >= dispSeq ? 'simultaneous' : 'sequential';

  return {
    speed,
    displayMode,
    speedVotes: {
      turbo: speedTurbo,
      fast: speedFast,
      normal: speedNormal,
      isTie: active.length > 0 && tiedTopCount > 1,
    },
    displayVotes: {
      simultaneous: dispSim,
      sequential: dispSeq,
      isTie: active.length > 0 && dispSim === dispSeq,
    },
    activeCount: active.length,
  };
}

/** ユニットの実効ステータス（ジョブ特性・レリック・バフ・回避率込み）を計算する */
export function getEffectiveStats(unit) {
  if (unit.side === 'enemy') {
    let atkMul = 1;
    let spdMul = 1;
    let evadeAdd = 0;
    let accAdd = 0;
    let healTakenMul = 1;
    for (const b of unit.buffs || []) {
      if (b.type === 'atk_up') atkMul += b.value;
      if (b.type === 'spd_up') spdMul += b.value;
      if (b.spdMulDelta) spdMul += b.spdMulDelta;
      if (b.type === 'spd_down' && b.value) spdMul -= b.value;
      if (b.type === 'evade_up') evadeAdd += b.value || 0;
      if (b.evadeBonus) evadeAdd += b.evadeBonus;
      if (b.type === 'acc_up') accAdd += b.value || 0;
      if (b.type === 'acc_down') accAdd -= Math.abs(b.value || 0);
      if (b.accuracyBonus) accAdd += b.accuracyBonus;
      if (typeof b.healTakenMul === 'number') {
        healTakenMul *= Math.max(0.1, b.healTakenMul);
      }
    }
    spdMul = Math.max(0.35, spdMul);
    const defEnemy = ENEMIES[unit.enemyKey];
    const baseEnemyEvade = unit.baseEvadeRate ?? defEnemy?.evadeRate ?? 0;
    const baseEnemyAcc = unit.baseAccuracy ?? defEnemy?.baseAccuracy ?? 1.0;
    const maxEvade = GAME_CONFIG.MAX_EVADE_RATE ?? 0.90;
    return {
      maxHp: unit.maxHp,
      atk: Math.max(1, Math.round(unit.baseAtk * atkMul)),
      spd: Math.max(5, Math.round(unit.baseSpd * spdMul)),
      rawCritRate: 0.05,
      maxCritRate: 0.95,
      critOverflow: 0,
      critRate: 0.05,
      critDmg: 1.4,
      evadeRate: Math.min(maxEvade, Math.max(0, baseEnemyEvade + evadeAdd)),
      accuracy: Math.max(0.5, baseEnemyAcc + accAdd),
      lifesteal: 0,
      bonusDelayOnHit: 0,
      extraSkillDelay: 0,
      extraSkillHaste: 0,
      featherChance: 0,
      tricksterChance: 0,
      turnRegenRatio: 0,
      passiveDmgReduction: 0,
      guardMul: 1,
      guardDmgReduction: 0,
      totalDmgReduction: 0,
      healTakenMul: Math.max(0.1, healTakenMul),
      damageBonusMul: 1,
      bossDamageBonus: 0,
      killGrowthStacks: 0,
      killGrowthHpBonus: 0,
      killGrowthAtkBonus: 0,
      relicGemBonus: 0,
      jobGemBonus: 0,
    };
  }

  // プレイヤーユニットの場合：レリックのスタック効果・バフ・ジョブ固有パッシブを計算
  const relics = unit.relics || {};
  const powerCnt = relics.relic_power_ring || 0;
  const swiftCnt = relics.relic_swift_boots || 0;
  const vitalCnt = relics.relic_vital_heart || 0;
  const luckyDiceCnt = relics.relic_lucky_dice || 0;
  const ironCnt = relics.relic_iron_plate || 0;
  const focusCharmCnt = relics.relic_focus_charm || 0;
  const bucklerCnt = relics.relic_brass_buckler || 0;
  const scoutCapeCnt = relics.relic_scout_cape || 0;
  const vampCnt = relics.relic_vamp_fang || 0;
  const lensCnt = relics.relic_skill_lens || 0;
  const gloveCnt = relics.relic_assassin_glove || 0;
  const guardianCnt = relics.relic_guardian_emblem || 0;
  const idolCnt = relics.relic_berserk_idol || 0;
  const bloodChaliceCnt = relics.relic_blood_chalice || 0;
  const goldPouchCnt = relics.relic_gold_pouch || 0;
  const thornCnt = relics.relic_counter_thorn || 0;
  const quiverCnt = relics.relic_quick_quiver || 0;
  const cloakCnt = relics.relic_phantom_cloak || 0;
  const mirrorCnt = relics.relic_mirror_feather || 0;
  const regenCnt = relics.relic_regen_orb || 0;
  const echoCnt = relics.relic_echo_stone || 0;
  const gearCnt = relics.relic_chrono_gear || 0;
  const featherCnt = relics.relic_twin_feather || 0;
  const critCnt = relics.relic_crit_lens || 0;
  const dodgeSandalCnt = relics.relic_dodge_sandal || 0;
  const tomeCnt = relics.relic_mystic_tome || 0;
  const moonCnt = relics.relic_moon_pendant || 0;
  const rageCnt = relics.relic_rage_gauntlet || 0;
  const bellCnt = relics.relic_miracle_bell || 0;
  const crimsonCnt = relics.relic_crimson_heart || 0;
  const tempestCnt = relics.relic_tempest_core || 0;
  const prismCnt = relics.relic_infinity_prism || 0;
  const crownCnt = relics.relic_abyss_crown || 0;
  const chronosCnt = relics.relic_chronos_eye || 0;
  const seraphCnt = relics.relic_seraph_wing || 0;
  const overloadCnt = relics.relic_overload_core || 0;
  // v1.1.0 新規レリック
  const afterglowCnt = relics.relic_afterglow_watch || 0;
  const rosaryCnt = relics.relic_silent_rosary || 0;
  const improvDiceCnt = relics.relic_improv_dice || 0;
  const pactCnt = relics.relic_double_edged_pact || 0;
  const lastStandCnt = relics.relic_last_stand_charm || 0;
  const venomCatCnt = relics.relic_venom_catalyst || 0;
  const mirageMantleCnt = relics.relic_mirage_mantle || 0;
  const thornSealCnt = relics.relic_thorn_seal || 0;
  const bondCollarCnt = relics.relic_bond_collar || 0;
  const beaconCnt = relics.relic_comrade_beacon || 0;
  const strawDollCnt = relics.relic_straw_doll || 0;

  const ringBonus = unit.ringFloorBonus || {};
  const ringHpPct = Math.min(0.50, Math.max(0, Number(ringBonus.hpPct) || 0));
  const ringAtkPct = Math.min(0.60, Math.max(0, Number(ringBonus.atkPct) || 0));
  const ringAccPct = Math.min(0.60, Math.max(0, Number(ringBonus.accPct) || 0));
  const ringCritPct = Math.min(0.40, Math.max(0, Number(ringBonus.critPct) || 0));
  const ringDebuffResist = Math.min(0.75, Math.max(0, Number(ringBonus.debuffResist) || 0));
  const ringChargeDmgRed = Math.min(0.60, Math.max(0, Number(ringBonus.chargeDmgRed) || 0));
  const ringNextSpecialDmg = Math.min(0.60, Math.max(0, Number(ringBonus.nextSpecialDmgPct) || 0));

  const jobDef = !unit.isSummon ? JOBS[unit.jobId] : null;
  const killCfg = jobDef?.killGrowth || null;
  const rawKillStacks = Math.max(0, Math.floor(Number(unit.runKillStacks) || 0));
  const killGrowthStacks = killCfg
    ? killCfg.maxStacks != null
      ? Math.min(Math.max(0, Math.floor(Number(killCfg.maxStacks))), rawKillStacks)
      : rawKillStacks
    : 0;
  const killGrowthHpBonus = killCfg ? killGrowthStacks * (Number(killCfg.hpPerKill) || 0) : 0;
  const killGrowthAtkBonus = killCfg ? killGrowthStacks * (Number(killCfg.atkPerKill) || 0) : 0;
  const bossDamageBonus = Math.max(0, Number(jobDef?.bossDamageBonus) || 0);
  const jobGemBonus = Math.max(0, Number(jobDef?.gemBonusAdd) || 0);
  const delayResistPierce = Math.max(0, Math.min(1, Number(jobDef?.delayResistPierce) || 0));

  const pactHpFactor = pactCnt > 0 ? Math.max(0.20, Math.pow(0.75, pactCnt)) : 1;
  const hpMul =
    (1 +
      killGrowthHpBonus +
      ringHpPct +
      vitalCnt * 0.25 +
      guardianCnt * 0.16 +
      bucklerCnt * 0.12 +
      goldPouchCnt * 0.05 +
      thornCnt * 0.14 +
      bellCnt * 0.10 +
      crimsonCnt * 0.30 +
      prismCnt * 0.12 +
      crownCnt * 0.20) *
    pactHpFactor;
  const resolvedMaxHp = Math.max(1, Math.round(unit.baseMaxHp * hpMul));

  let atkMul =
    1 +
    killGrowthAtkBonus +
    ringAtkPct +
    powerCnt * 0.20 +
    idolCnt * 0.15 +
    scoutCapeCnt * 0.08 +
    bloodChaliceCnt * 0.12 +
    goldPouchCnt * 0.05 +
    rageCnt * 0.24 +
    crimsonCnt * 0.25 +
    prismCnt * 0.12 +
    crownCnt * 0.20;
  let spdMul =
    1 +
    swiftCnt * 0.16 +
    focusCharmCnt * 0.06 +
    cloakCnt * 0.08 +
    gloveCnt * 0.10 +
    goldPouchCnt * 0.05 +
    quiverCnt * 0.14 +
    bellCnt * 0.10 +
    tempestCnt * 0.25 +
    prismCnt * 0.12 +
    crownCnt * 0.20 +
    chronosCnt * 0.22;
  let evadeAdd =
    cloakCnt * 0.12 +
    mirrorCnt * 0.10 +
    scoutCapeCnt * 0.06 +
    dodgeSandalCnt * 0.14 +
    moonCnt * 0.08 +
    tempestCnt * 0.15 +
    seraphCnt * 0.16;
  let critAdd =
    ringCritPct +
    critCnt * 0.10 +
    luckyDiceCnt * 0.04 +
    focusCharmCnt * 0.03 +
    gloveCnt * 0.04 +
    mirrorCnt * 0.05 +
    tomeCnt * 0.04 +
    prismCnt * 0.07 +
    overloadCnt * 0.08;
  let critDmgAdd =
    Math.max(0, Number(unit.mirageCritDmgBonus) || 0) +
    critCnt * 0.40 +
    luckyDiceCnt * 0.15 +
    idolCnt * 0.22 +
    thornCnt * 0.15 +
    rageCnt * 0.30 +
    overloadCnt * 0.45;

  let accuracyAdd = ringAccPct;
  let dmgRedAdd = 0;
  let guardMul = 1.0;
  let hasGuardBuff = false;
  let hasAtkUpBuff = false;
  for (const b of unit.buffs || []) {
    if (b.type === 'atk_up') {
      atkMul += b.value;
      hasAtkUpBuff = true;
    }
    if (b.type === 'spd_up') spdMul += b.value;
    if (b.type === 'late_join_debuff') {
      atkMul += b.atkMulDelta || 0;
      spdMul += b.spdMulDelta || 0;
    }
    if (b.type === 'evade_up') evadeAdd += b.value || 0;
    if (b.evadeBonus) evadeAdd += b.evadeBonus;
    if (b.type === 'crit_up' || b.critBonus) critAdd += b.critBonus ?? b.value ?? 0;
    if (b.critDmgBonus) critDmgAdd += b.critDmgBonus;
    if (b.type === 'acc_up') accuracyAdd += b.value || 0;
    if (b.accuracyBonus) accuracyAdd += b.accuracyBonus;
    if (b.dmgReduction) dmgRedAdd += b.dmgReduction;
    if (b.type === 'guard') {
      hasGuardBuff = true;
      const red = Math.max(0, Math.min(0.9, Number(b.value ?? 0.5) || 0));
      guardMul *= 1 - red;
    }
  }
  if (hasGuardBuff) {
    // 聖盾・絶対挑発の完全無敵と差別化するため、ガード系バフ重複による軽減上限は85%とする
    guardMul = Math.max(0.15, guardMul);
  }

  // ジョブ固有パッシブ：剣士『剣気集中』（攻撃バフ中さらに+15%）
  if (unit.jobId === 'swordmaster' && hasAtkUpBuff) {
    atkMul += 0.15;
  }

  // ジョブ固有パッシブ：狂戦士『狂戦士の血』（減少HP割合に応じて最大+55%攻撃力UP）
  if (unit.jobId === 'berserker' && resolvedMaxHp > 0) {
    const curHp = Math.max(0, Math.min(resolvedMaxHp, unit.hp ?? resolvedMaxHp));
    const missingRatio = 1 - curHp / resolvedMaxHp;
    atkMul += missingRatio * 0.55;
  }

  atkMul = Math.max(0.25, atkMul);
  spdMul = Math.max(0.35, spdMul);

  const isChrono = unit.jobId === 'chronomancer';
  const isKnight = unit.jobId === 'aegisknight';
  const isTrickster = unit.jobId === 'trickster';
  const fallbackEvade = unit.isSummon
    ? (SUMMONS[unit.summonKey]?.evadeRate ?? 0.1)
    : (JOBS[unit.jobId]?.statMods?.evadeRate ?? 0.08);
  const baseFeatherChance = featherCnt > 0 ? 0.30 + (featherCnt - 1) * 0.15 : 0;

  // ジョブごとの最大会心率（超過分の50%を会心ダメージへ換算）
  const maxCrit =
    unit.maxCritRate ??
    (unit.isSummon ? 0.85 : (JOBS[unit.jobId]?.statMods?.maxCritRate ?? 0.75));
  const rawCritBase = unit.rawBaseCritRate ?? unit.baseCritRate ?? 0.08;
  const rawTotalCrit = Math.max(0, rawCritBase + critAdd);
  const critOverflow = Math.max(0, rawTotalCrit - maxCrit);
  const baseCritDmgPure = unit.baseCritDmgPure ?? unit.baseCritDmg ?? 1.5;
  const baseAcc =
    unit.baseAccuracy ??
    (unit.isSummon
      ? 1.0
      : Math.max(
          0.5,
          (GAME_CONFIG.BASE_PLAYER_STATS.accuracy ?? 1.0) +
            (JOBS[unit.jobId]?.statMods?.accuracyAdd || 0)
        ));

  const maxEvade = GAME_CONFIG.MAX_EVADE_RATE ?? 0.90;
  const rawEvadeRate = Math.max(0, (unit.baseEvadeRate ?? fallbackEvade) + evadeAdd);
  const evadeRate = Math.min(maxEvade, rawEvadeRate);
  const evadeOverflow = Math.max(0, rawEvadeRate - maxEvade);
  const evadeOverflowRatio = GAME_CONFIG.EVADE_OVERFLOW_DMG_RED_RATIO ?? 0.50;
  const evadeOverflowCap = GAME_CONFIG.EVADE_OVERFLOW_DMG_RED_CAP ?? 0.25;
  const evadeOverflowDmgRed = Math.min(
    evadeOverflowCap,
    Number((evadeOverflow * evadeOverflowRatio).toFixed(4))
  );

  const castDmgReduction = unit.pendingCast ? Math.min(0.60, rosaryCnt * 0.03) : 0;
  const passiveDmgRed = Math.min(
    0.75,
    (isKnight ? 0.15 : 0) +
      dmgRedAdd +
      castDmgReduction +
      evadeOverflowDmgRed +
      ironCnt * 0.07 +
      guardianCnt * 0.08 +
      bucklerCnt * 0.04 +
      thornCnt * 0.06
  );

  return {
    maxHp: resolvedMaxHp,
    atk: unit.noAction ? 0 : Math.max(1, Math.round(unit.baseAtk * atkMul)),
    spd: unit.noAction ? 0 : Math.max(5, Math.round(unit.baseSpd * spdMul)),
    rawCritRate: rawTotalCrit,
    maxCritRate: maxCrit,
    critOverflow,
    critRate: Math.min(maxCrit, rawTotalCrit),
    critDmg: baseCritDmgPure + critDmgAdd + critOverflow * 0.5,
    rawEvadeRate,
    maxEvadeRate: maxEvade,
    evadeOverflow,
    evadeOverflowDmgRed,
    evadeRate,
    accuracy: Math.max(0.5, baseAcc + accuracyAdd),
    lifesteal: vampCnt * 0.15 + crimsonCnt * 0.10 + bloodChaliceCnt * 0.08,
    bonusDelayOnHit: gearCnt * 12 + tempestCnt * 10 + chronosCnt * 14,
    extraSkillDelay: gearCnt * 15 + chronosCnt * 12 + (isChrono ? 15 : 0),
    extraSkillHaste: isChrono ? 15 : 0,
    delayResistPierce,
    featherChance: Math.min(0.85, baseFeatherChance + prismCnt * 0.18 + bellCnt * 0.12 + seraphCnt * 0.22),
    tricksterChance: isTrickster ? 0.22 : 0,
    turnRegenRatio: crownCnt * 0.10 + regenCnt * 0.06 + moonCnt * 0.05 + seraphCnt * 0.08,
    passiveDmgReduction: passiveDmgRed,
    castDmgReduction,
    guardMul,
    guardDmgReduction: 1 - guardMul,
    totalDmgReduction: 1 - guardMul * (1 - passiveDmgRed),
    healTakenMul: unit.unhealable ? 0 : 1,
    damageBonusMul:
      1 +
      lensCnt * 0.12 +
      echoCnt * 0.18 +
      quiverCnt * 0.08 +
      tomeCnt * 0.22 +
      overloadCnt * 0.28 +
      pactCnt * 0.35,
    bossDamageBonus,
    killGrowthStacks,
    killGrowthHpBonus,
    killGrowthAtkBonus,
    relicGemBonus: goldPouchCnt * 0.15,
    jobGemBonus,
    afterglowGauge: afterglowCnt * 10,
    improvDiceChance: Math.min(0.75, improvDiceCnt * 0.15),
    venomCatalystBonus: venomCatCnt * 0.12,
    mirageMantleCnt,
    thornSealRatio: thornSealCnt * 0.06,
    bondCollarRatio: bondCollarCnt * 0.03,
    comradeBeaconBonus: beaconCnt * 0.02,
    strawDollGauge: strawDollCnt * 10,
    hasLastStandCharm: lastStandCnt > 0,
    debuffResist: ringDebuffResist,
    chargeDmgReduction: ringChargeDmgRed,
    nextSpecialDmgBonus: ringNextSpecialDmg,
    nextAttackDmgBonus: Math.max(0, Number(unit.nextAttackDmgBonus) || 0),
    birthstoneComplete: hasCompletedBirthstoneRings(unit),
  };
}

/** 参加者プロフィールから探索開始時の持ち込み消費アイテムマップを構築する */
function buildPlayerInitialItems(p) {
  const items = {};
  const srcItems = p?.items || p?.plannedItems || null;
  for (const [id, def] of Object.entries(CONSUMABLE_ITEMS)) {
    const cap = def.maxCarryPerRun ?? 3;
    let raw = srcItems && srcItems[id] !== undefined ? srcItems[id] : undefined;
    if (raw === undefined && id === 'potion') {
      raw = p?.potions ?? p?.plannedPotions ?? 0;
    }
    const safeVal = Math.min(cap, Math.max(0, Math.floor(Number(raw) || 0)));
    if (id === 'potion' || safeVal > 0) {
      items[id] = safeVal;
    }
  }
  return items;
}

/** 参加者プロフィールからバトル用の人間プレイヤーユニットを構築する */
function createHumanPlayerObject(p, idx = 0) {
  const jobId = JOBS[p.jobId] ? p.jobId : 'swordmaster';
  const jobDef = JOBS[jobId];
  const base = computePlayerBaseStats(p.upgrades, jobId);
  const resolvedIcon = p.avatar
    ? extractSingleEmoji(p.avatar, jobDef.icon)
    : GAME_CONFIG.AVATARS[p.avatarIdx ?? idx % GAME_CONFIG.AVATARS.length];
  const initialItems = buildPlayerInitialItems(p);

  return {
    id: p.clientId,
    clientId: p.clientId,
    name: p.name,
    icon: resolvedIcon,
    jobId: jobDef.id,
    jobName: jobDef.name,
    side: 'player',
    hp: base.maxHp,
    maxHp: base.maxHp,
    baseMaxHp: base.maxHp,
    baseAtk: base.atk,
    baseSpd: base.spd,
    rawBaseCritRate: base.rawCritRate,
    maxCritRate: base.maxCritRate,
    baseCritDmgPure: base.pureCritDmg,
    baseCritRate: base.critRate,
    baseCritDmg: base.critDmg,
    baseEvadeRate: base.evadeRate,
    baseAccuracy: base.accuracy ?? 1.0,
    gemBonusRatio: base.gemBonusRatio || 0,
    gauge: 0,
    alive: true,
    freeTurnActive: false,
    pendingCast: null,
    copiedSkill: null,
    aimStacks: 0,
    runKillStacks: 0,
    ringFloorBonus: {},
    berserkerGutsUsed: false,
    lastStandUsed: false,
    strawDollGutsUsed: false,
    mirageDodgeStacks: 0,
    mirageCritDmgBonus: 0,
    nextAttackDmgBonus: 0,
    aquamarineStacks: 0,
    potions: initialItems.potion || 0,
    items: initialItems,
    broughtItems: { ...initialItems },
    droppedItems: {},
    skills: [...jobDef.starterSkills],
    cooldowns: {},
    buffs: [],
    relics: {},
    rewardsReceivedCount: 0,
  };
}

/** 新規地下ダンジョンランの初期ゲーム状態を生成する（ホスト側で実行） */
export function createRunState(
  participants,
  unionUnlockedIds,
  unlockOwnersMap = {},
  difficultyId = 'normal'
) {
  const diff = DIFFICULTIES[difficultyId] || DIFFICULTIES.normal;
  const bossInterval = diff.bossInterval || GAME_CONFIG.BOSS_INTERVAL || 10;

  const players = participants.map((p, idx) => createHumanPlayerObject(p, idx));
  const hostClientId =
    participants.find((p) => p?.isHost)?.clientId || players[0]?.clientId || null;

  const state = {
    runId: `RUN-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    phase: 'battle', // 'battle' | 'reward' | 'pre_boss_event' | 'continue_choice' | 'result'
    difficultyId: diff.id,
    difficultyLabel: diff.label,
    hostClientId,
    floor: 1,
    maxReachedFloor: 1,
    backtrackCount: 0,
    bossInterval,
    bossesDefeated: 0,
    loopCount: 0,
    lastBossReward: false,
    continueVotes: {},
    preBossEvent: null,
    playerRunGemsSpent: {},
    playerRunGemsBonus: {},
    turnCount: 0,
    activeUnitId: null,
    players,
    enemies: [],
    timeline: [],
    unionUnlockedIds: Array.from(new Set(unionUnlockedIds)),
    unlockOwnersMap,
    rewardChoices: {},
    rewardSelections: {},
    rewardPicksTotal: {},
    rewardPicksDone: {},
    rewardPickHistory: {},
    rewardBaselineMaxRewards: 0,
    resultSummary: null,
    logs: [],
    actionSeq: 0,
    lastActionEvent: null,
    runStats: {
      kills: 0,
      turns: 0,
      victory: false,
    },
  };

  setupFloorBattle(state, 1, { isInitialStart: true });
  return state;
}

/** 地下ダンジョン進行中のルームへ途中参加者を合流させる（合流階層に応じたデバフ付与） */
export function addLateJoinerToRun(state, participant) {
  if (!state || state.phase === 'result' || !participant?.clientId) {
    return { ok: false, reason: '現在は途中合流できません。' };
  }

  const humans = getHumanPlayers(state);
  if (humans.some((p) => p.clientId === participant.clientId)) {
    return { ok: false, alreadyInParty: true };
  }

  const newPlayer = createHumanPlayerObject(participant, humans.length);
  const floor = Math.max(1, Number(state.floor) || 1);
  const floorSteps = floor - 1;
  const hpRatio = floor <= 1 ? 0.9 : Math.max(0.55, Number((1 - floorSteps * 0.07).toFixed(2)));

  newPlayer.hp = Math.max(1, Math.round(newPlayer.maxHp * hpRatio));
  newPlayer.gauge = 0;

  let atkPenalty = 0;
  let spdPenalty = 0;
  if (floor >= 2) {
    atkPenalty = Math.min(0.32, Number((0.08 + floorSteps * 0.04).toFixed(2)));
    spdPenalty = Math.min(0.25, Number((0.06 + floorSteps * 0.03).toFixed(2)));
    newPlayer.buffs.push({
      type: 'late_join_debuff',
      name: `深層酔い(${formatFloorLabel(floor)}合流 ATK-${Math.round(atkPenalty * 100)}%/SPD-${Math.round(spdPenalty * 100)}%)`,
      atkMulDelta: -atkPenalty,
      spdMulDelta: -spdPenalty,
      turns: 1,
      persistentFloor: true,
    });
  }

  state.players.push(newPlayer);

  if (newPlayer.jobId === 'summoner' && state.phase === 'battle') {
    const spawned = spawnSummonForOwner(state, newPlayer, 'carbuncle');
    if (spawned?.unit) {
      spawned.unit.hp = Math.max(1, Math.round(spawned.unit.maxHp * hpRatio));
    }
  }

  if (state.phase === 'reward') {
    state.rewardChoices = state.rewardChoices || {};
    state.rewardPicksTotal = state.rewardPicksTotal || {};
    state.rewardPicksDone = state.rewardPicksDone || {};
    state.rewardPickHistory = state.rewardPickHistory || {};
    const existingMax = Math.max(
      Number(state.rewardBaselineMaxRewards) || 0,
      ...humans.map((p) => {
        const pickedThisFloor = Math.max(
          0,
          Math.floor(Number(state.rewardPicksDone?.[p.clientId]) || 0)
        );
        return Math.max(0, getPlayerRewardCount(p) - pickedThisFloor);
      })
    );
    state.rewardBaselineMaxRewards = existingMax;
    const newRewardCount = getPlayerRewardCount(newPlayer);
    state.rewardPicksTotal[newPlayer.clientId] = existingMax > newRewardCount ? 2 : 1;
    state.rewardPicksDone[newPlayer.clientId] = 0;
    state.rewardPickHistory[newPlayer.clientId] = [];
    state.rewardChoices[newPlayer.clientId] = buildRewardChoicesForPlayer(
      state,
      newPlayer,
      Boolean(state.lastBossReward)
    );
  } else if (state.phase === 'pre_boss_event' && state.preBossEvent?.kind === 'merchant') {
    for (const offer of state.preBossEvent.offers || []) {
      offer.stockByPlayer = offer.stockByPlayer || {};
      offer.stockByPlayer[newPlayer.clientId] = Math.max(1, Number(offer.initialStock) || 1);
      offer.boughtByPlayer = offer.boughtByPlayer || {};
      offer.boughtByPlayer[newPlayer.clientId] = 0;
    }
  } else if (state.phase === 'battle') {
    state.timeline = predictTimeline(state);
  }

  if (floor >= 2) {
    appendBattleLog(
      state,
      `🚪 ${newPlayer.icon} ${newPlayer.name}が ${formatFloorLabel(floor)} に途中参加！（合流デバフ: HP${Math.round(
        hpRatio * 100
      )}% / ATK-${Math.round(atkPenalty * 100)}%・SPD-${Math.round(spdPenalty * 100)}% ※次階層で解消）`,
      'system'
    );
  } else {
    appendBattleLog(
      state,
      `🚪 ${newPlayer.icon} ${newPlayer.name}が ${formatFloorLabel(1)} に途中参加！（HP90%・ゲージ0から合流）`,
      'system'
    );
  }

  return { ok: true, player: newPlayer, hpRatio, atkPenalty, spdPenalty };
}

/** 召喚ユニットを除いたプレイヤー本体のみを取得する */
export function getHumanPlayers(state) {
  return (state.players || []).filter((p) => !p.isSummon);
}

/** マルチプレイで先に力尽き、他に生存中の味方がいるため後方支援へ下がっている状態かを判定する */
export function isUnitInRearSupport(state, unit) {
  if (!state || !unit || unit.isSummon) return false;
  if (unit.alive && (Number(unit.hp) || 0) > 0) return false;
  const humans = getHumanPlayers(state);
  if (humans.length < 2) return false;
  return humans.some((p) => p.id !== unit.id && p.alive && (Number(p.hp) || 0) > 0);
}

/**
 * パーティの誰かが敵を撃破した際のラン内累積成長（例：剣士の最大HP+3%・ATK+3%／上限なし）を適用する
 * 将来的に全ジョブへ展開しやすいよう JOBS[jobId].killGrowth を参照する
 */
function applyPartyEnemyDefeatGrowth(state, impacts = null, defeatedCount = 1) {
  const count = Math.max(0, Math.floor(Number(defeatedCount) || 0));
  if (!state || count <= 0) return;

  for (const p of getHumanPlayers(state)) {
    const killCfg = JOBS[p.jobId]?.killGrowth;
    if (!killCfg) continue;
    const hpPerKill = Math.max(0, Number(killCfg.hpPerKill) || 0);
    const atkPerKill = Math.max(0, Number(killCfg.atkPerKill) || 0);
    if (hpPerKill <= 0 && atkPerKill <= 0) continue;

    const prevStacks = Math.max(0, Math.floor(Number(p.runKillStacks) || 0));
    const maxStacks =
      killCfg.maxStacks != null ? Math.max(0, Math.floor(Number(killCfg.maxStacks))) : null;
    const nextStacks =
      maxStacks != null ? Math.min(maxStacks, prevStacks + count) : prevStacks + count;
    if (nextStacks <= prevStacks) continue;

    const oldEff = getEffectiveStats(p);
    const oldMaxHp = Math.max(1, Number(oldEff.maxHp) || Number(p.maxHp) || 1);
    p.runKillStacks = nextStacks;
    const newEff = getEffectiveStats(p);
    const newMaxHp = Math.max(1, Number(newEff.maxHp) || oldMaxHp);
    p.maxHp = newMaxHp;

    let hpGain = 0;
    if (p.alive && p.hp > 0 && newMaxHp > oldMaxHp) {
      hpGain = newMaxHp - oldMaxHp;
      applyHealToUnit(p, newMaxHp, hpGain, p);
    }

    const hpPct = Math.round(nextStacks * hpPerKill * 100);
    const atkPct = Math.round(nextStacks * atkPerKill * 100);
    const growthLabel =
      hpPct > 0 && atkPct > 0 && hpPct === atkPct
        ? `HP/ATK+${atkPct}%`
        : [hpPct > 0 ? `HP+${hpPct}%` : '', atkPct > 0 ? `ATK+${atkPct}%` : '']
            .filter(Boolean)
            .join('・');
    if (Array.isArray(impacts)) {
      impacts.push({
        targetId: p.id,
        targetName: p.name,
        killGrowthStacks: nextStacks,
        buffName: `⚔️討伐成長×${nextStacks}(${growthLabel})`,
      });
    }
    appendBattleLog(
      state,
      `⚔️ ${p.name}の『討伐成長』×${nextStacks}！（探索中 ${growthLabel}${
        hpGain > 0 ? `／HP+${hpGain}` : ''
      }）`,
      'buff'
    );
  }
}

/** ガーネットのペンダント由来の召喚獣かどうかを判定する（旧セーブデータ互換のため summonKey も併せて確認） */
function isUnitPendantSummon(unit) {
  return Boolean(unit && (unit.isPendantSummon || unit.summonKey === 'pendant_carbuncle'));
}

/** 召喚士の初期契約相棒カーバンクルかどうかを判定する（通常契約召喚上限とは別枠で維持） */
function isUnitPartnerCarbuncle(unit, owner = null) {
  if (!unit || !unit.isSummon || unit.isDoll || isUnitPendantSummon(unit)) return false;
  if (unit.summonKey !== 'carbuncle') return false;
  return !owner || owner.jobId === 'summoner';
}

/** 召喚獣（または身代わり人形）を生成・配置する（召喚士の相棒カーバンクル・ペンダント召喚は各別枠／人形は複数召喚可能） */
function spawnSummonForOwner(state, owner, summonKey, opts = {}) {
  const def = SUMMONS[summonKey];
  if (!def || !owner) return null;

  const isDoll = Boolean(def.isDoll);
  const isPendantResonance = Boolean(opts.pendantResonance);
  const isPendantSummon = Boolean(def.isPendantSummon || summonKey === 'pendant_carbuncle');
  const effOwner = getEffectiveStats(owner);
  const maxHp = Math.max(def.minHp || 20, Math.round(effOwner.maxHp * def.hpScale));
  const atk = isDoll ? 0 : Math.max(8, Math.round(effOwner.atk * def.atkScale));
  const spd = isDoll ? 0 : Math.max(12, Math.round(def.spd + Math.max(0, effOwner.spd - 22) * 0.45));

  if (!isDoll) {
    // 既に同種の生存召喚がいる場合は再共鳴してHP全快＆強力バフ＆加速（ガーネットのペンダントはペンダント召喚獣のみを対象に即行動＆3T強化）
    const existingSame = state.players.find(
      (p) =>
        p.isSummon &&
        !p.isDoll &&
        p.ownerId === owner.id &&
        p.summonKey === summonKey &&
        p.alive &&
        p.hp > 0
    );
    if (existingSame) {
      const existingDef = SUMMONS[existingSame.summonKey] || def;
      const resMaxHp = Math.max(
        existingDef.minHp || 20,
        Math.round(effOwner.maxHp * existingDef.hpScale)
      );
      const resAtk = Math.max(8, Math.round(effOwner.atk * existingDef.atkScale));
      const resSpd = Math.max(
        12,
        Math.round(existingDef.spd + Math.max(0, effOwner.spd - 22) * 0.45)
      );
      existingSame.baseMaxHp = resMaxHp;
      existingSame.baseAtk = resAtk;
      existingSame.baseSpd = resSpd;
      if (opts.allowWhileOwnerInRear) {
        existingSame.allowWhileOwnerInRear = true;
      }
      const effSummon = getEffectiveStats(existingSame);
      existingSame.maxHp = effSummon.maxHp;
      existingSame.hp = existingSame.maxHp;
      if (isPendantResonance) {
        existingSame.persistAcrossFloors = true;
        existingSame.isPendantSummon = true;
        existingSame.freeTurnActive = true;
        existingSame.gauge = 150;
        applyUnitBuff(
          existingSame,
          { type: 'atk_up', name: 'ガーネット共鳴(ATK+35%)', value: 0.35, turns: 3 },
          'garnet_resonate',
          { forceReplace: true }
        );
        appendBattleLog(
          state,
          `${existingDef.icon} ${existingSame.name} がガーネット共鳴でHP全快＆即行動＆ATK+35%(3T)！！`,
          'buff'
        );
      } else {
        existingSame.gauge = Math.min(150, existingSame.gauge + 70);
        applyUnitBuff(
          existingSame,
          { type: 'atk_up', name: '再共鳴(ATK+35%)', value: 0.35, turns: 2 },
          'summon_resonate'
        );
        appendBattleLog(
          state,
          `${def.icon} ${def.name} が再共鳴し、HP全快＆ATK+35%＆ゲージ+70加速！`,
          'buff'
        );
      }
      return { unit: existingSame, refreshed: true, immediateAction: isPendantResonance };
    }

    // 戦闘不能の同オーナー召喚を片付ける（身代わり人形も残骸を整理）
    state.players = state.players.filter(
      (p) => !(p.isSummon && p.ownerId === owner.id && (!p.alive || p.hp <= 0))
    );

    // ガーネットのペンダント召喚・召喚士の相棒カーバンクルは通常召喚枠とは別枠のため、通常召喚上限チェックから除外する
    if (!isPendantSummon && !(owner.jobId === 'summoner' && summonKey === 'carbuncle')) {
      const maxNormalSummons = owner.jobId === 'summoner' ? 2 : 1;
      const ownerAliveSummons = state.players.filter(
        (p) =>
          p.isSummon &&
          !p.isDoll &&
          !isUnitPendantSummon(p) &&
          !isUnitPartnerCarbuncle(p, owner) &&
          p.ownerId === owner.id &&
          p.alive &&
          p.hp > 0
      );
      if (ownerAliveSummons.length >= maxNormalSummons) {
        const oldest = ownerAliveSummons[0];
        state.players = state.players.filter((p) => p.id !== oldest.id);
        appendBattleLog(
          state,
          `${oldest.icon} ${oldest.name} は召喚上限(${maxNormalSummons}体)により入れ替わりで帰還した。`,
          'system'
        );
      }
    }
  } else {
    // 戦闘不能になった人形残骸を整理
    state.players = state.players.filter(
      (p) => !(p.isSummon && p.ownerId === owner.id && (!p.alive || p.hp <= 0))
    );
  }

  const existingDolls = isDoll
    ? state.players.filter((p) => p.isSummon && p.isDoll && p.ownerId === owner.id && p.alive && p.hp > 0)
    : [];
  const unitName = isDoll && existingDolls.length > 0 ? `${def.name} #${existingDolls.length + 1}` : def.name;

  state.summonSeq = (state.summonSeq || 0) + 1;
  const summonUnit = {
    id: `SUM-${owner.id}-${summonKey}-${state.summonSeq}`,
    clientId: '',
    isSummon: true,
    isDoll,
    isPendantSummon,
    allowWhileOwnerInRear: Boolean(opts.allowWhileOwnerInRear),
    noAction: Boolean(def.noAction),
    unhealable: Boolean(def.unhealable),
    persistAcrossFloors: Boolean(def.persistAcrossFloors || opts.persistAcrossFloors),
    tauntWeight: def.tauntWeight || 0,
    summonKey: def.id,
    ownerId: owner.id,
    ownerClientId: owner.clientId,
    ownerName: owner.name,
    name: unitName,
    icon: def.icon,
    jobId: isDoll ? 'doll' : 'summon',
    jobName: isDoll ? '身代わり人形' : '召喚獣',
    side: 'player',
    hp: maxHp,
    maxHp,
    baseMaxHp: maxHp,
    baseAtk: atk,
    baseSpd: spd,
    baseCritRate: isDoll ? 0 : 0.10,
    baseCritDmg: 1.5,
    baseEvadeRate: def.evadeRate ?? 0.1,
    gauge: isDoll ? 0 : Math.min(100, def.initialGauge ?? 50),
    alive: true,
    freeTurnActive: false,
    skills: [],
    cooldowns: {},
    buffs: [],
    relics: {},
  };

  // 召喚主および既存召喚の直後に配置する
  const ownerIdx = state.players.findIndex((p) => p.id === owner.id);
  let insertAt = ownerIdx >= 0 ? ownerIdx + 1 : state.players.length;
  while (
    insertAt < state.players.length &&
    state.players[insertAt].isSummon &&
    state.players[insertAt].ownerId === owner.id
  ) {
    insertAt += 1;
  }
  state.players.splice(insertAt, 0, summonUnit);

  appendBattleLog(
    state,
    isDoll
      ? `${def.icon} ${owner.name}が『${unitName}』を召喚した！（HP ${maxHp} / ヘイト極大・行動なし・回復不可）`
      : `${def.icon} ${owner.name}が『${unitName}』を召喚した！（HP ${maxHp} / ATK ${atk} / SPD ${spd}${
          summonUnit.persistAcrossFloors ? '・階層跨ぎ維持' : ''
        }）`,
    'buff'
  );
  return { unit: summonUnit, refreshed: false, immediateAction: false };
}

/**
 * 同一アイコンの敵が複数体いる場合に、生存・撃破済みを含む敵一覧から安定した識別アルファベット(A/B/C...)を返す
 */
export function resolveEnemyTimelineLetters(enemies = []) {
  const result = new Map();
  if (!Array.isArray(enemies) || enemies.length === 0) return result;

  const byIcon = new Map();
  for (const e of enemies) {
    if (!e || !e.id) continue;
    const iconKey = String(e.icon || '');
    if (!byIcon.has(iconKey)) byIcon.set(iconKey, []);
    byIcon.get(iconKey).push(e);
  }

  for (const group of byIcon.values()) {
    if (group.length <= 1) {
      result.set(group[0].id, '');
      continue;
    }
    const used = new Set();
    const assigned = new Map();
    for (const e of group) {
      const explicit = typeof e.letterTag === 'string' ? e.letterTag.trim().toUpperCase() : '';
      const fromName = typeof e.name === 'string' ? e.name.match(/\s([A-Z])$/)?.[1] || '' : '';
      const candidate = /^[A-Z]$/.test(explicit) ? explicit : fromName;
      if (candidate && !used.has(candidate)) {
        used.add(candidate);
        assigned.set(e.id, candidate);
      }
    }
    let nextCode = 65; // 'A'
    for (const e of group) {
      if (assigned.has(e.id)) {
        result.set(e.id, assigned.get(e.id));
        continue;
      }
      while (nextCode <= 90 && used.has(String.fromCharCode(nextCode))) {
        nextCode += 1;
      }
      const ch = nextCode <= 90 ? String.fromCharCode(nextCode) : String(nextCode - 64);
      used.add(ch);
      result.set(e.id, ch);
      nextCode += 1;
    }
  }
  return result;
}

/** 戦闘中の増援・分裂で小型敵ユニットを1体生成して追加する（最大同時4体まで） */
function spawnReinforcementEnemy(state, enemyKey, opts = {}) {
  const def = ENEMIES[enemyKey];
  if (!def || !state) return null;
  const aliveCount = (state.enemies || []).filter((e) => e && e.alive && e.hp > 0).length;
  if (aliveCount >= 4) return null;

  const meta = state.floorScalingMeta || {};
  const diff = DIFFICULTIES[state.difficultyId] || DIFFICULTIES.normal;
  const floor = Math.max(1, Number(state.floor) || 1);
  const floorStep = floor - 1;
  const interval = state.bossInterval || GAME_CONFIG.BOSS_INTERVAL || 10;
  const loopIndex = meta.loopIndex ?? Math.floor((floor - 1) / interval);
  const partySize = Math.max(1, getHumanPlayers(state).length);
  const preAdaptHpScale =
    meta.preAdaptHpScale ??
    diff.enemyHpMul *
      (1 + floorStep * 0.24 + loopIndex * 0.30) *
      (1 + (partySize - 1) * 0.65);
  const preAdaptAtkScale =
    meta.preAdaptAtkScale ??
    diff.enemyAtkMul *
      (1 + floorStep * 0.14 + loopIndex * 0.16) *
      (1 + (partySize - 1) * 0.12);
  const preAdaptSpdScale =
    meta.preAdaptSpdScale ?? diff.enemySpdMul * (1 + Math.floor(floorStep / 3) * 0.05);
  const adapt = state.adaptiveScaling || {};
  const adaptCurHpMul = adapt.currentHpMul ?? adapt.hpMul ?? 1;
  const adaptCurAtkMul = adapt.currentAtkMul ?? adapt.atkMul ?? 1;
  const adaptCurSpdMul = adapt.currentSpdMul ?? adapt.spdMul ?? 1;

  const preAdaptMaxHp = Math.max(1, Math.round(def.baseHp * preAdaptHpScale));
  const preAdaptAtk = Math.max(1, Math.round(def.baseAtk * preAdaptAtkScale));
  const preAdaptSpd = Math.max(5, Math.round(def.baseSpd * preAdaptSpdScale));
  const scaledHp = Math.max(
    1,
    Math.round((opts.overrideHp != null ? opts.overrideHp : preAdaptMaxHp * adaptCurHpMul))
  );
  const scaledAtk = Math.max(1, Math.round(preAdaptAtk * adaptCurAtkMul));
  const scaledSpd = Math.max(5, Math.round(preAdaptSpd * adaptCurSpdMul));

  state.enemySpawnSeq = (state.enemySpawnSeq || 0) + 1;
  const sameKeyExisting = (state.enemies || []).filter((e) => e.enemyKey === enemyKey);
  let letterTag = '';
  if (sameKeyExisting.length === 1) {
    const first = sameKeyExisting[0];
    if (!/\s[A-Z]$/.test(String(first.name || ''))) {
      first.name = `${first.name} A`;
    }
    if (!first.letterTag) {
      first.letterTag = 'A';
    }
    letterTag = 'B';
  } else if (sameKeyExisting.length > 1) {
    letterTag = String.fromCharCode(65 + (sameKeyExisting.length % 26));
  }
  const suffix = letterTag ? ` ${letterTag}` : '';
  const unit = {
    id: `E-${floor}-SUM-${state.enemySpawnSeq}-${enemyKey}`,
    enemyKey,
    name: `${def.name}${suffix}`,
    letterTag,
    icon: def.icon,
    isBoss: false,
    isSummonedMinion: true,
    side: 'enemy',
    hp: scaledHp,
    maxHp: scaledHp,
    preAdaptMaxHp,
    preAdaptAtk,
    preAdaptSpd,
    baseAtk: scaledAtk,
    baseSpd: scaledSpd,
    baseEvadeRate: def.evadeRate ?? 0,
    baseAccuracy: def.baseAccuracy ?? 1.0,
    roleTag: def.roleTag || null,
    gauge: 20,
    alive: true,
    isCharging: false,
    counterStance: false,
    delayStacks: 0,
    buffs: [],
    aiTurnCount: 0,
  };
  state.enemies.push(unit);
  return unit;
}

function pickWeightedEnemy(entries) {
  let total = 0;
  for (const [, w] of entries) total += w;
  let r = Math.random() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r <= 0) return key;
  }
  return entries[entries.length - 1][0];
}

function shuffleInPlace(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function pickDistinctUniqueEnemies(count) {
  if (count <= 0) return [];
  const pool = [...UNIQUE_ENEMY_KEYS];
  shuffleInPlace(pool);
  return pool.slice(0, Math.min(count, pool.length));
}

function buildNormalEnemies(count, weights, allowGolem, golemChance) {
  if (count <= 0) return [];
  const result = [];
  for (let i = 0; i < count; i++) {
    result.push(pickWeightedEnemy(weights));
  }
  if (allowGolem && Math.random() < golemChance) {
    const slot = Math.floor(Math.random() * result.length);
    result[slot] = 'golem';
  }
  return result;
}

/**
 * 階層帯とパーティ人数に応じた動的ランダムエンカウント編成を生成する
 * - 1〜9層: 通常敵のみ（1〜3層はゴーレムなし、4層以降は最大1体まで）
 * - 10〜20層(非ボス): ユニーク強敵 0〜1体 ＋ 通常敵（ゴーレムは最大1体まで）
 * - 21〜30層(非ボス): ユニーク強敵 1〜2体 ＋ 通常敵（ゴーレムは最大1体まで）
 * - 31層以降(非ボス): ユニーク強敵 2〜3体 ＋ 通常敵（ゴーレムは最大1体まで）
 */
export function generateFloorEncounterPattern(floor, partySize = 1) {
  const safeFloor = Math.max(1, Math.floor(Number(floor) || 1));
  const safeParty = Math.max(1, Math.floor(Number(partySize) || 1));
  let totalCount = 2;
  let uniqueCount = 0;
  let normalWeights = [
    ['slime', 65],
    ['goblin', 35],
  ];
  let allowGolem = false;
  let golemChance = 0;

  if (safeFloor === 1) {
    totalCount = safeParty >= 3 ? 2 : Math.random() < 0.45 ? 1 : 2;
    normalWeights = [
      ['slime', 65],
      ['goblin', 35],
    ];
  } else if (safeFloor === 2) {
    totalCount = safeParty >= 3 ? (Math.random() < 0.5 ? 3 : 2) : 2;
    normalWeights = [
      ['slime', 45],
      ['goblin', 45],
      ['wisp', 10],
    ];
  } else if (safeFloor === 3) {
    totalCount = safeParty >= 3 ? 3 : Math.random() < 0.45 ? 2 : 3;
    normalWeights = [
      ['slime', 35],
      ['goblin', 40],
      ['wisp', 25],
    ];
  } else if (safeFloor === 4) {
    totalCount = safeParty >= 3 ? (Math.random() < 0.5 ? 4 : 3) : Math.random() < 0.35 ? 2 : 3;
    normalWeights = [
      ['slime', 25],
      ['goblin', 40],
      ['wisp', 35],
    ];
    allowGolem = true;
    golemChance = 0.40;
  } else if (safeFloor <= 9) {
    totalCount = safeParty >= 3 ? (Math.random() < 0.70 ? 4 : 3) : Math.random() < 0.20 ? 4 : 3;
    normalWeights = [
      ['slime', 22],
      ['goblin', 40],
      ['wisp', 38],
    ];
    allowGolem = true;
    golemChance = 0.45;
  } else if (safeFloor <= 20) {
    totalCount = safeParty >= 3 ? 4 : Math.random() < 0.55 ? 4 : 3;
    uniqueCount = Math.random() < 0.60 ? 1 : 0;
    normalWeights = [
      ['slime', 20],
      ['goblin', 40],
      ['wisp', 40],
    ];
    allowGolem = true;
    golemChance = 0.35;
  } else if (safeFloor <= 30) {
    totalCount = safeParty >= 3 ? 4 : Math.random() < 0.70 ? 4 : 3;
    uniqueCount = Math.random() < 0.55 ? 2 : 1;
    normalWeights = [
      ['slime', 18],
      ['goblin', 40],
      ['wisp', 42],
    ];
    allowGolem = true;
    golemChance = 0.35;
  } else {
    totalCount = safeParty >= 3 ? 4 : Math.random() < 0.85 ? 4 : 3;
    uniqueCount = totalCount <= 3 ? 2 : Math.random() < 0.50 ? 3 : 2;
    normalWeights = [
      ['slime', 15],
      ['goblin', 40],
      ['wisp', 45],
    ];
    allowGolem = true;
    golemChance = 0.35;
  }

  const clampedUnique = Math.min(uniqueCount, Math.max(0, totalCount - 1));
  const uniques = pickDistinctUniqueEnemies(clampedUnique);
  const normals = buildNormalEnemies(
    totalCount - uniques.length,
    normalWeights,
    allowGolem,
    golemChance
  );
  return shuffleInPlace([...uniques, ...normals]);
}

/** 指定階層のバトルをセットアップする（階層が深くなるほど敵数・強さが段階的に増加） */
export function setupFloorBattle(state, floor, options = {}) {
  const isBacktrack = Boolean(options?.isBacktrack);
  const isInitialStart =
    options?.isInitialStart ??
    (!isBacktrack &&
      floor === 1 &&
      !(Number(state.maxClearedFloor) > 0) &&
      !(Number(state.runStats?.turns) > 0));
  const isFloorTransition = !isInitialStart;

  state.floor = floor;
  state.maxReachedFloor = Math.max(Number(state.maxReachedFloor) || 1, floor);
  state.phase = 'battle';
  state.lastBossReward = false;
  state.rewardChoices = {};
  state.rewardSelections = {};
  state.rewardPicksTotal = {};
  state.rewardPicksDone = {};
  state.rewardPickHistory = {};
  state.rewardBaselineMaxRewards = 0;
  state.continueVotes = {};

  // 部屋を跨いで維持される召喚ユニット（身代わり人形・ガーネットのペンダントのカーバンクル等）はHPを引き継いで残す
  const persistedSummons = (state.players || []).filter(
    (p) => p.isSummon && p.persistAcrossFloors && p.alive && p.hp > 0
  );
  state.players = getHumanPlayers(state);

  const diff = DIFFICULTIES[state.difficultyId] || DIFFICULTIES.normal;
  const interval = state.bossInterval || GAME_CONFIG.BOSS_INTERVAL || 10;
  const loopIndex = Math.floor((floor - 1) / interval);
  const isBossFloor = floor % interval === 0;

  const humanPlayers = getHumanPlayers(state);
  const partySize = Math.max(1, humanPlayers.length);
  const floorStep = floor - 1;
  const adaptive = computePartyAdaptiveScaling(humanPlayers, diff, floor, isBossFloor);
  state.adaptiveScaling = adaptive;

  // 階層進行＋パーティ人数＋プレイヤー成長適応スケーリング（開幕時は適応上昇分の半分を適用し、残りは戦闘中に漸増）
  const preAdaptHpScale =
    diff.enemyHpMul *
    (1 + floorStep * 0.24 + loopIndex * 0.30) *
    (1 + (partySize - 1) * 0.65);
  const preAdaptAtkScale =
    diff.enemyAtkMul *
    (1 + floorStep * 0.14 + loopIndex * 0.16) *
    (1 + (partySize - 1) * 0.12);
  const preAdaptSpdScale = diff.enemySpdMul * (1 + Math.floor(floorStep / 3) * 0.05);
  state.floorScalingMeta = { preAdaptHpScale, preAdaptAtkScale, preAdaptSpdScale, loopIndex };
  const adaptCurHpMul = adaptive.currentHpMul ?? adaptive.hpMul;
  const adaptCurAtkMul = adaptive.currentAtkMul ?? adaptive.atkMul;
  const adaptCurSpdMul = adaptive.currentSpdMul ?? adaptive.spdMul;

  let chosenPattern;
  if (isBossFloor) {
    chosenPattern = [...(BOSS_ENCOUNTERS[diff.id] || BOSS_ENCOUNTERS.normal)];
    // 2周目以降のボスは護衛が増強される
    if (loopIndex >= 1 && chosenPattern.length < 3) {
      chosenPattern.push(loopIndex >= 2 ? 'golem' : 'goblin');
    }
  } else {
    chosenPattern = generateFloorEncounterPattern(floor, partySize);
  }

  adaptive.rampMaxSteps = isBossFloor ? 5 : Math.min(6, Math.max(4, chosenPattern.length * 2));

  const nameCounts = {};
  chosenPattern.forEach((eid) => {
    nameCounts[eid] = (nameCounts[eid] || 0) + 1;
  });
  const nameUsed = {};

  state.enemies = chosenPattern.map((enemyKey, idx) => {
    const def = ENEMIES[enemyKey];
    nameUsed[enemyKey] = (nameUsed[enemyKey] || 0) + 1;
    const letterTag =
      nameCounts[enemyKey] > 1 ? String.fromCharCode(64 + nameUsed[enemyKey]) : '';
    const suffix = letterTag ? ` ${letterTag}` : '';
    const bossDepthLabel = def.isBoss && loopIndex >= 1 ? ` [深度Lv.${loopIndex + 1}]` : '';

    const preAdaptMaxHp = Math.max(1, Math.round(def.baseHp * preAdaptHpScale));
    const preAdaptAtk = Math.max(1, Math.round(def.baseAtk * preAdaptAtkScale));
    const preAdaptSpd = Math.max(5, Math.round(def.baseSpd * preAdaptSpdScale));
    const scaledHp = Math.max(1, Math.round(preAdaptMaxHp * adaptCurHpMul));
    const scaledAtk = Math.max(1, Math.round(preAdaptAtk * adaptCurAtkMul));
    const scaledSpd = Math.max(5, Math.round(preAdaptSpd * adaptCurSpdMul));
    return {
      id: `E-${floor}-${idx}-${enemyKey}`,
      enemyKey,
      name: `${def.name}${bossDepthLabel}${suffix}`,
      letterTag,
      icon: def.icon,
      isBoss: !!def.isBoss,
      side: 'enemy',
      hp: scaledHp,
      maxHp: scaledHp,
      preAdaptMaxHp,
      preAdaptAtk,
      preAdaptSpd,
      baseAtk: scaledAtk,
      baseSpd: scaledSpd,
      baseEvadeRate: def.evadeRate ?? 0,
      baseAccuracy: def.baseAccuracy ?? 1.0,
      roleTag: def.roleTag || null,
      gauge: Math.floor(Math.random() * 28) + idx * 8,
      alive: true,
      isCharging: false,
      counterStance: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    };
  });

  const floorHealSummaries = [];
  state.players.forEach((p, idx) => {
    p.ringFloorBonus = {};
    p.berserkerGutsUsed = false;
    p.lastStandUsed = false;
    p.strawDollGutsUsed = false;
    p.mirageDodgeStacks = 0;
    p.mirageCritDmgBonus = 0;
    p.nextAttackDmgBonus = 0;
    p.aquamarineStacks = 0;

    const eff = getEffectiveStats(p);
    p.maxHp = eff.maxHp;
    if (!p.alive) {
      p.alive = true;
      p.hp = Math.max(1, Math.round(p.maxHp * 0.45));
      floorHealSummaries.push({ id: p.id, name: p.name, heal: p.hp, revived: true });
    } else if (isFloorTransition) {
      const healRes = applyHealToUnit(p, p.maxHp, Math.round(p.maxHp * 0.22), p);
      if (healRes.heal > 0) {
        floorHealSummaries.push({ id: p.id, name: p.name, heal: healRes.heal, revived: false });
      }
    } else {
      p.hp = p.maxHp;
    }

    const openingCnt = p.relics?.relic_opening_dash || 0;
    const lensCnt = p.relics?.relic_skill_lens || 0;
    const echoCnt = p.relics?.relic_echo_stone || 0;
    const sandalCnt = p.relics?.relic_dodge_sandal || 0;
    p.gauge = Math.min(
      100,
      15 + idx * 6 + openingCnt * 35 + lensCnt * 10 + echoCnt * 20 + sandalCnt * 18
    );
    p.freeTurnActive = false;
    p.pendingCast = null;
    p.copiedSkill = null;
    p.aimStacks = 0;
    p.buffs = [];
    if (floor <= 3) {
      p.buffs.push({
        type: 'early_blessing',
        name: '序盤の加護(被ダメ-20%・命中+10%)',
        dmgReduction: 0.20,
        accuracyBonus: 0.10,
        turns: 1,
        persistentFloor: true,
      });
    }
    p.cooldowns = {};
  });

  state.floorTransitionEvent =
    isFloorTransition && floorHealSummaries.length > 0
      ? { seq: (state.actionSeq || 0) + 1, floor, heals: floorHealSummaries, isBacktrack }
      : null;

  // 部屋を跨いで維持される召喚（身代わり人形・ガーネットのペンダントのカーバンクル等）を各オーナー直後へ再配置
  const keptDolls = [];
  const keptCarbuncles = [];
  const aliveHumanIds = new Set(
    getHumanPlayers(state)
      .filter((hp) => hp.alive && hp.hp > 0)
      .map((hp) => hp.id)
  );
  for (const su of persistedSummons) {
    if (su.ownerId && !aliveHumanIds.has(su.ownerId)) continue;
    // 回復可能な階層跨ぎ召喚獣（カーバンクル等）は階層移動休息回復も反映しつつステータス同期
    if (!su.isDoll && !su.unhealable && isFloorTransition) {
      const ownerObj = state.players.find((hp) => hp.id === su.ownerId);
      const suDef = SUMMONS[su.summonKey];
      if (ownerObj && suDef) {
        const effOwn = getEffectiveStats(ownerObj);
        su.baseMaxHp = Math.max(suDef.minHp || 20, Math.round(effOwn.maxHp * suDef.hpScale));
        su.baseAtk = Math.max(8, Math.round(effOwn.atk * suDef.atkScale));
        su.baseSpd = Math.max(12, Math.round(suDef.spd + Math.max(0, effOwn.spd - 22) * 0.45));
        su.maxHp = su.baseMaxHp;
      }
      su.buffs = [];
      su.freeTurnActive = false;
      su.gauge = Math.min(100, SUMMONS[su.summonKey]?.initialGauge ?? 50);
      applyHealToUnit(su, su.maxHp, Math.round(su.maxHp * 0.22), su);
    }
    const ownerIdx = state.players.findIndex((p) => p.id === su.ownerId);
    let insertAt = ownerIdx >= 0 ? ownerIdx + 1 : state.players.length;
    while (
      insertAt < state.players.length &&
      state.players[insertAt].isSummon &&
      state.players[insertAt].ownerId === su.ownerId
    ) {
      insertAt += 1;
    }
    state.players.splice(insertAt, 0, su);
    if (su.isDoll) keptDolls.push(su);
    else keptCarbuncles.push(su);
  }

  // 召喚士固有パッシブ『精霊契約』：バトル開始時にカーバンクルを自動召喚する（ペンダント召喚のカーバンクル(魔導)とは別枠で召喚）
  for (const p of humanPlayers) {
    if (p.jobId === 'summoner' && p.alive) {
      const alreadyHasCarbuncle = state.players.some(
        (su) =>
          su.isSummon &&
          !su.isDoll &&
          su.ownerId === p.id &&
          su.summonKey === 'carbuncle' &&
          su.alive &&
          su.hp > 0
      );
      if (!alreadyHasCarbuncle) {
        spawnSummonForOwner(state, p, 'carbuncle');
      }
    }
  }

  const nextBossFloor = (loopIndex + 1) * interval;
  const floorLabel = formatFloorLabel(floor);
  const nextBossLabel = formatFloorLabel(nextBossFloor);
  const floorTitle = isBossFloor
    ? `🔥 [${diff.label}] ${floorLabel} — 節目ボス出現！！（撃破でレアドロップ）`
    : `⚔️ [${diff.label}] ${floorLabel} — 戦闘開始！（次のボス: ${nextBossLabel}）`;
  appendBattleLog(state, floorTitle, 'system');
  if (isFloorTransition && keptDolls.length > 0) {
    appendBattleLog(
      state,
      `🧸 身代わり人形 ×${keptDolls.length}体は壊れずに ${floorLabel} へ引き継がれた！（回復不可）`,
      'system'
    );
  }
  if (isFloorTransition && keptCarbuncles.length > 0) {
    appendBattleLog(
      state,
      `🦊 ガーネットの契約カーバンクル ×${keptCarbuncles.length}体が ${floorLabel} へ同行した！`,
      'system'
    );
  }
  if (isFloorTransition && floorHealSummaries.length > 0) {
    const healLine = floorHealSummaries
      .map((x) => `${x.name} +${x.heal}HP${x.revived ? '(蘇生)' : ''}`)
      .join(' / ');
    appendBattleLog(
      state,
      `💚 階層踏破回復（${isBacktrack ? '移動休息' : '前階クリア休息'}）：${healLine}`,
      'heal'
    );
  }
  if (floor <= 3) {
    appendBattleLog(state, '🛡️ [序盤の加護] B1F〜B3Fの間は味方全員の被ダメージ-20%＆命中率+10%！', 'buff');
  }
  if (adaptive.powerRating > 1.05) {
    const initHp = adaptive.currentHpMul ?? adaptive.hpMul;
    const initAtk = adaptive.currentAtkMul ?? adaptive.atkMul;
    appendBattleLog(
      state,
      `📈 戦力適応スケーリング（パーティ戦力 ${adaptive.powerRating.toFixed(
        2
      )}x）：開幕50%反映 HP×${initHp.toFixed(2)}（最大×${adaptive.hpMul.toFixed(
        2
      )}） / ATK×${initAtk.toFixed(2)}（最大×${adaptive.atkMul.toFixed(2)}）`,
      'system'
    );
  }

  advanceToNextTurn(state);
}

/** 戦闘ログを追加（最大60件保持） */
export function appendBattleLog(state, text, logType = 'normal') {
  state.logs.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    text,
    logType,
  });
  if (state.logs.length > 60) {
    state.logs.splice(0, state.logs.length - 60);
  }
}

/** 全生存ユニット配列を取得 */
function getAliveUnits(state) {
  return [...state.players, ...state.enemies].filter((u) => u.alive && u.hp > 0);
}

/** 行動ターンを持つ生存ユニットか判定（身代わり人形など行動しないデコイを除外／マルチ後方支援者は含める） */
function canUnitTakeTurn(unit, state = null) {
  if (!unit || unit.noAction) return false;
  if (unit.alive && unit.hp > 0) return true;
  return Boolean(state && isUnitInRearSupport(state, unit));
}

/** IDからユニットを検索 */
export function findUnitById(state, unitId) {
  return (
    state.players.find((p) => p.id === unitId) ||
    state.enemies.find((e) => e.id === unitId) ||
    null
  );
}

/**
 * 行動ゲージを進め、次に行動権（gauge >= 100）を得るユニットを決定する
 */
export function advanceToNextTurn(state) {
  const aliveHumans = getHumanPlayers(state).filter((p) => p.alive && p.hp > 0);
  const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);

  if (aliveHumans.length === 0 || alivePlayers.length === 0 || aliveEnemies.length === 0) {
    state.activeUnitId = null;
    state.timeline = [];
    return null;
  }

  // 二回行動（freeTurnActive）中のユニットがいれば即座にそのユニットの連続手番にする
  const freeActor = alivePlayers.find((p) => p.freeTurnActive && !p.noAction);
  if (freeActor) {
    freeActor.freeTurnActive = false;
    state.activeUnitId = freeActor.id;
    state.turnCount += 1;
    state.runStats.turns += 1;
    state.timeline = predictTimeline(state);
    return freeActor;
  }

  const rearSupportPlayers = getHumanPlayers(state).filter((p) => isUnitInRearSupport(state, p));
  const actingUnits = [...alivePlayers, ...rearSupportPlayers, ...aliveEnemies].filter((u) =>
    canUnitTakeTurn(u, state)
  );
  if (actingUnits.length === 0) {
    state.activeUnitId = null;
    state.timeline = [];
    return null;
  }

  const readyNow = actingUnits.filter((u) => u.gauge >= 100);
  if (readyNow.length === 0) {
    let minDt = Infinity;
    for (const u of actingUnits) {
      const spd = Math.max(1, getEffectiveStats(u).spd);
      const dt = (100 - u.gauge) / spd;
      if (dt < minDt) minDt = dt;
    }
    if (Number.isFinite(minDt) && minDt > 0) {
      for (const u of actingUnits) {
        const spd = Math.max(1, getEffectiveStats(u).spd);
        u.gauge = Math.min(160, u.gauge + spd * minDt);
      }
    }
  }

  actingUnits.sort((a, b) => {
    if (Math.abs(b.gauge - a.gauge) > 0.001) return b.gauge - a.gauge;
    if (a.side !== b.side) return a.side === 'player' ? -1 : 1;
    return getEffectiveStats(b).spd - getEffectiveStats(a).spd;
  });

  const nextActor = actingUnits[0];
  state.activeUnitId = nextActor.id;
  state.turnCount += 1;
  state.runStats.turns += 1;

  onUnitTurnStart(state, nextActor);

  state.timeline = predictTimeline(state);
  return nextActor;
}

/** ユニットの手番が回ってきた瞬間の処理 */
function onUnitTurnStart(state, unit) {
  if (unit.side === 'enemy') {
    // 敵のターンが来たら連続遅延耐性と反撃態勢をリセット
    unit.delayStacks = 0;
    unit.counterStance = false;
    if (unit.buffs && unit.buffs.length > 0) {
      unit.buffs = unit.buffs.flatMap((b) => {
        // 猛毒(poison)は敵ターン処理冒頭、turnEndDecay(煙幕の命中ダウン等)は敵行動終了時に減衰する
        if (b.type === 'poison' || b.turnEndDecay) return [b];
        const rem = Math.floor(Number(b.turns) || 1);
        if (rem <= 1) return [];
        const nextTurns = rem - 1;
        const nextName = b.baseLabel ? `${b.baseLabel} 残${nextTurns}T` : b.name;
        return [{ ...b, turns: nextTurns, name: nextName }];
      });
    }
  }
  if (unit.buffs && unit.buffs.length > 0) {
    unit.buffs = unit.buffs.flatMap((b) => {
      if (
        b.type === 'invincible_taunt' ||
        b.type === 'invincible_shield' ||
        b.type === 'diamond_guard' ||
        b.clearOnOwnTurnStart
      ) {
        return [];
      }
      if (b.type === 'guard' || b.turnStartDecay) {
        const rem = Math.floor(Number(b.turns) || 1);
        if (rem <= 1) return [];
        const nextTurns = rem - 1;
        if (Array.isArray(b.evadeSteps) && b.evadeSteps.length > 0) {
          const totalSteps = b.evadeSteps.length;
          const stepIdx = Math.min(totalSteps - 1, Math.max(0, totalSteps - nextTurns));
          const nextEvade = Number(b.evadeSteps[stepIdx]) || 0;
          const nextPct = Math.round(nextEvade * 100);
          const prefix = b.stepLabelPrefix || '煙幕';
          return [
            {
              ...b,
              value: nextEvade,
              turns: nextTurns,
              name: `${prefix}(回避+${nextPct}% 残${nextTurns}T)`,
            },
          ];
        }
        const nextName = b.baseLabel ? `${b.baseLabel} 残${nextTurns}T` : b.name;
        return [{ ...b, turns: nextTurns, name: nextName }];
      }
      return [b];
    });
  }

  if (unit.cooldowns) {
    for (const skId of Object.keys(unit.cooldowns)) {
      if (unit.cooldowns[skId] > 0) {
        unit.cooldowns[skId] -= 1;
        if (unit.cooldowns[skId] <= 0) delete unit.cooldowns[skId];
      }
    }
  }

  if (unit.side === 'player' && unit.alive && unit.hp > 0) {
    const eff = getEffectiveStats(unit);
    // 星喰みの覇王冠／再生の宝珠のリジェネ（司祭自身は150%までオーバーヒール可能）
    if (eff.turnRegenRatio > 0) {
      const regenRes = applyHealToUnit(
        unit,
        eff.maxHp,
        Math.max(1, Math.round(eff.maxHp * eff.turnRegenRatio)),
        unit
      );
      if (regenRes.heal > 0) {
        appendBattleLog(
          state,
          `💚 ${unit.name}は再生の力でHPが ${regenRes.heal} 回復した！${regenRes.overhealed ? '（オーバーヒール！）' : ''}`,
          'heal'
        );
      }
    }

    // 司祭固有パッシブ『聖なる祈り』：最もHP割合が低い味方を8%回復（回復不可の人形は除外・最大HP150%まで超過回復）
    if (unit.jobId === 'saintpriest') {
      const eligibleAllies = state.players.filter((p) => {
        if (!p.alive || p.hp <= 0 || p.unhealable) return false;
        const pEff = getEffectiveStats(p);
        return p.hp < getUnitHealCap(p, pEff.maxHp, unit);
      });
      if (eligibleAllies.length > 0) {
        eligibleAllies.sort(
          (a, b) => a.hp / getEffectiveStats(a).maxHp - b.hp / getEffectiveStats(b).maxHp
        );
        const target = eligibleAllies[0];
        const tMax = getEffectiveStats(target).maxHp;
        target.maxHp = tMax;
        const prayRes = applyHealToUnit(
          target,
          tMax,
          Math.max(1, Math.round(tMax * 0.08)),
          unit
        );
        if (prayRes.heal > 0) {
          appendBattleLog(
            state,
            `🌿 [聖なる祈り] ${unit.name}の祈りで ${target.name} のHPが ${prayRes.heal} 回復した！${prayRes.overhealed ? '（オーバーヒール！）' : ''}`,
            'heal'
          );
        }
      }
    }
  }
}

function applyPreviewSkillToSimUnits(simUnits, actorSim, skill, targetId) {
  if (!actorSim || !skill) return;
  const targets = resolveSimTargets(simUnits, actorSim, skill, targetId);
  for (const t of targets) {
    if (t.side === 'enemy') {
      let rawDelay = 0;
      if (skill.power > 0 && actorSim.bonusDelayOnHit > 0) {
        rawDelay += actorSim.bonusDelayOnHit;
      }
      if (skill.delayAmount) {
        rawDelay += skill.delayAmount + actorSim.extraSkillDelay;
      }
      if (rawDelay > 0) {
        const dRes = computeDecayedDelay(
          rawDelay,
          t.delayStacks || 0,
          actorSim.delayResistPierce || 0
        );
        if (dRes.appliedDelay > 0) {
          t.gauge = Math.max(0, t.gauge - dRes.appliedDelay);
        }
        t.delayStacks = (t.delayStacks || 0) + 1;
      }
    }
    if (skill.hasteAmount && t.side === 'player' && t.id !== actorSim.id) {
      const totalHaste = skill.hasteAmount + actorSim.extraSkillHaste;
      t.gauge = Math.min(150, t.gauge + totalHaste);
    }
  }
  if (skill.summonHasteAmount) {
    for (const su of simUnits) {
      if (su.isSummon && su.ownerId === actorSim.id) {
        su.gauge = Math.min(150, su.gauge + skill.summonHasteAmount);
      }
    }
  }
}

/**
 * 行動順タイムラインを先読みシミュレーションする（向こう9手番分）
 */
export function predictTimeline(state, previewAction = null, count = 9) {
  const enemyLetterMap = resolveEnemyTimelineLetters(state.enemies || []);
  const rearSupportUnits = getHumanPlayers(state).filter((p) => isUnitInRearSupport(state, p));
  const simUnits = [...getAliveUnits(state), ...rearSupportUnits]
    .filter((u) => canUnitTakeTurn(u, state))
    .map((u) => {
      const eff = getEffectiveStats(u);
      const isRearSupport = isUnitInRearSupport(state, u);
      return {
        id: u.id,
        name: u.name,
        icon: u.icon,
        letterTag: u.side === 'enemy' ? enemyLetterMap.get(u.id) || '' : '',
        side: u.side,
        isSummon: !!u.isSummon,
        isRearSupport,
        ownerId: u.ownerId || null,
        isBoss: !!u.isBoss,
        isCharging: !!u.isCharging,
        isCasting: Boolean(u.pendingCast),
        pendingCastSkillId: u.pendingCast?.skillId || null,
        pendingCastItemId: u.pendingCast?.itemId || null,
        pendingCastTargetId: u.pendingCast?.targetId || null,
        pendingCastRemTurns: Math.max(1, Math.floor(Number(u.pendingCast?.remainingTurns) || 1)),
        gauge: u.gauge,
        spd: Math.max(1, eff.spd),
        delayStacks: u.delayStacks || 0,
        bonusDelayOnHit: eff.bonusDelayOnHit || 0,
        extraSkillDelay: eff.extraSkillDelay || 0,
        extraSkillHaste: eff.extraSkillHaste || 0,
        delayResistPierce: eff.delayResistPierce || 0,
        freeTurnSim: false,
      };
    });

  if (simUnits.length === 0) return [];

  if (previewAction?.itemId === 'curse_charm') {
    const itemDef = CONSUMABLE_ITEMS.curse_charm;
    const enemySim =
      simUnits.find((u) => u.side === 'enemy' && u.id === previewAction.targetId) ||
      simUnits.find((u) => u.side === 'enemy');
    const enemyOrig = enemySim ? (state.enemies || []).find((e) => e.id === enemySim.id) : null;
    if (enemySim && enemyOrig && itemDef) {
      const simCopy = { ...enemyOrig, buffs: [...(enemyOrig.buffs || [])] };
      applyUnitBuff(
        simCopy,
        {
          type: 'curse_charm',
          buffKey: 'curse_charm',
          name: '呪詛プレビュー',
          spdMulDelta: -(itemDef.spdDownRatio ?? 0.25),
          healTakenMul: itemDef.healTakenMul ?? 0.40,
          turns: itemDef.curseTurns ?? 5,
        },
        'curse_charm',
        { forceReplace: true }
      );
      enemySim.spd = Math.max(1, getEffectiveStats(simCopy).spd);
    }
  }

  const resolveSimCastTurnMeta = (unit) => {
    const isCasting = Boolean(unit.isCasting && (unit.pendingCastSkillId || unit.pendingCastItemId));
    if (!isCasting) return { isCastRelease: false, isCastContinue: false };
    const rem = Math.max(1, Math.floor(Number(unit.pendingCastRemTurns) || 1));
    return {
      isCastRelease: rem <= 1,
      isCastContinue: rem > 1,
    };
  };
  const stepSimAfterCastTurn = (unit) => {
    const rem = Math.max(1, Math.floor(Number(unit.pendingCastRemTurns) || 1));
    if (unit.pendingCastItemId) {
      const itemDef = CONSUMABLE_ITEMS[unit.pendingCastItemId];
      if (rem > 1) {
        unit.pendingCastRemTurns = rem - 1;
        unit.gauge = Math.max(-30, unit.gauge - (itemDef?.castGaugeCost ?? 85));
        return;
      }
      unit.gauge = Math.max(-75, unit.gauge - 95);
      unit.isCasting = false;
      unit.pendingCastSkillId = null;
      unit.pendingCastItemId = null;
      unit.pendingCastTargetId = null;
      unit.pendingCastRemTurns = 1;
      return;
    }
    const cSkill = SKILLS[unit.pendingCastSkillId];
    if (rem > 1) {
      unit.pendingCastRemTurns = rem - 1;
      unit.gauge = Math.max(-30, unit.gauge - (cSkill?.castGaugeCost ?? 90));
      return;
    }
    applyPreviewSkillToSimUnits(simUnits, unit, cSkill, unit.pendingCastTargetId);
    unit.gauge = Math.max(-75, unit.gauge - (cSkill?.gaugeCost ?? 100));
    unit.isCasting = false;
    unit.pendingCastSkillId = null;
    unit.pendingCastItemId = null;
    unit.pendingCastTargetId = null;
    unit.pendingCastRemTurns = 1;
  };

  const result = [];
  const activeSim = simUnits.find((u) => u.id === state.activeUnitId) || null;
  const isItemPreview = Boolean(previewAction?.itemId);
  const activeActorOrigin = activeSim
    ? (state.players || []).find((u) => u.id === activeSim.id)
    : null;
  const isPendantCastPreview =
    previewAction?.itemId === 'garnet_pendant' &&
    activeSim &&
    activeActorOrigin &&
    activeActorOrigin.jobId !== 'summoner';

  if (isPendantCastPreview) {
    const itemDef = CONSUMABLE_ITEMS.garnet_pendant;
    result.push({
      unitId: activeSim.id,
      name: activeSim.name,
      icon: activeSim.icon,
      letterTag: activeSim.letterTag || '',
      side: activeSim.side,
      isRearSupport: Boolean(activeSim.isRearSupport),
      isBoss: activeSim.isBoss,
      isCharging: activeSim.isCharging,
      isCasting: true,
      isCurrent: true,
      gaugeNow: Math.round(activeSim.gauge),
    });
    activeSim.gauge = Math.max(-30, activeSim.gauge - (itemDef?.castGaugeCost ?? 85));
    activeSim.isCasting = true;
    activeSim.pendingCastItemId = 'garnet_pendant';
    activeSim.pendingCastSkillId = null;
    activeSim.pendingCastTargetId = activeSim.id;
    activeSim.pendingCastRemTurns = Math.max(1, Math.floor(Number(itemDef?.castTurnsOtherJob) || 1));
  } else if ((!previewAction || isItemPreview) && activeSim) {
    const castMeta = resolveSimCastTurnMeta(activeSim);
    result.push({
      unitId: activeSim.id,
      name: activeSim.name,
      icon: activeSim.icon,
      letterTag: activeSim.letterTag || '',
      side: activeSim.side,
      isRearSupport: Boolean(activeSim.isRearSupport),
      isBoss: activeSim.isBoss,
      isCharging: activeSim.isCharging,
      isCasting: Boolean(activeSim.isCasting),
      isCastRelease: castMeta.isCastRelease,
      isCastContinue: castMeta.isCastContinue,
      isCurrent: true,
      gaugeNow: Math.round(activeSim.gauge),
    });
    if (activeSim.isCasting && (activeSim.pendingCastSkillId || activeSim.pendingCastItemId)) {
      stepSimAfterCastTurn(activeSim);
    } else {
      activeSim.gauge = Math.max(0, activeSim.gauge - 100);
    }
  } else if (previewAction && !isItemPreview && activeSim && previewAction.actorId === activeSim.id) {
    const actorOrigin = activeActorOrigin;
    const skill = getEffectiveSkillForActor(actorOrigin, previewAction.skillId, state);
    if (skill) {
      const willCastStart = (skill.castTurns || 0) > 0;
      result.push({
        unitId: activeSim.id,
        name: activeSim.name,
        icon: activeSim.icon,
        letterTag: activeSim.letterTag || '',
        side: activeSim.side,
        isRearSupport: Boolean(activeSim.isRearSupport),
        isBoss: activeSim.isBoss,
        isCharging: activeSim.isCharging,
        isCasting: willCastStart,
        isCurrent: true,
        gaugeNow: Math.round(activeSim.gauge),
      });

      if (willCastStart) {
        activeSim.gauge = Math.max(-30, activeSim.gauge - (skill.castGaugeCost ?? 90));
        activeSim.isCasting = true;
        activeSim.pendingCastSkillId = skill.id;
        activeSim.pendingCastItemId = null;
        activeSim.pendingCastTargetId = previewAction.targetId;
        activeSim.pendingCastRemTurns = Math.max(1, Math.floor(Number(skill.castTurns) || 1));
      } else {
        if (skill.freeTurn) {
          activeSim.freeTurnSim = true;
          if (skill.selfHasteAmount) {
            activeSim.gauge = Math.min(145, activeSim.gauge + skill.selfHasteAmount);
          }
          if (skill.selfBuff?.type === 'spd_up') {
            activeSim.spd = Math.max(5, Math.round(activeSim.spd * (1 + (skill.selfBuff.value || 0))));
          }
        } else {
          let nextG = activeSim.gauge - (skill.gaugeCost ?? 100);
          if (skill.hasteAmount && skill.targetType === 'ally_all') {
            nextG += skill.hasteAmount + activeSim.extraSkillHaste;
          }
          activeSim.gauge = Math.max(-75, nextG);
        }
        applyPreviewSkillToSimUnits(simUnits, activeSim, skill, previewAction.targetId);
      }
    }
  }

  while (result.length < count) {
    const freeU = simUnits.find((u) => u.freeTurnSim);
    if (freeU) {
      freeU.freeTurnSim = false;
      result.push({
        unitId: freeU.id,
        name: freeU.name,
        icon: freeU.icon,
        letterTag: freeU.letterTag || '',
        side: freeU.side,
        isRearSupport: Boolean(freeU.isRearSupport),
        isBoss: freeU.isBoss,
        isCharging: freeU.isCharging,
        isCasting: freeU.isCasting,
        isCurrent: false,
        isBonusTurn: true,
        gaugeNow: 100,
      });
      freeU.gauge = Math.max(0, freeU.gauge - 100);
      continue;
    }

    let ready = simUnits.filter((u) => u.gauge >= 100);
    if (ready.length === 0) {
      let minDt = Infinity;
      for (const u of simUnits) {
        const dt = (100 - u.gauge) / u.spd;
        if (dt < minDt) minDt = dt;
      }
      for (const u of simUnits) {
        u.gauge += u.spd * minDt;
      }
      ready = simUnits.filter((u) => u.gauge >= 99.999);
    }

    ready.sort((a, b) => {
      if (Math.abs(b.gauge - a.gauge) > 0.001) return b.gauge - a.gauge;
      if (a.side !== b.side) return a.side === 'player' ? -1 : 1;
      return b.spd - a.spd;
    });

    const pick = ready[0];
    if (!pick) break;

    const pickCastMeta = resolveSimCastTurnMeta(pick);
    result.push({
      unitId: pick.id,
      name: pick.name,
      icon: pick.icon,
      letterTag: pick.letterTag || '',
      side: pick.side,
      isRearSupport: Boolean(pick.isRearSupport),
      isBoss: pick.isBoss,
      isCharging: pick.isCharging,
      isCasting: Boolean(pick.isCasting && (pick.pendingCastSkillId || pick.pendingCastItemId)),
      isCastRelease: pickCastMeta.isCastRelease,
      isCastContinue: pickCastMeta.isCastContinue,
      isCurrent: false,
      gaugeNow: Math.round(pick.gauge),
    });

    if (pick.isCasting && (pick.pendingCastSkillId || pick.pendingCastItemId)) {
      stepSimAfterCastTurn(pick);
    } else {
      pick.gauge = Math.max(0, pick.gauge - 100);
      if (pick.side === 'enemy') {
        pick.delayStacks = 0;
      }
    }
  }

  return result;
}

function resolveSimTargets(simUnits, actor, skill, targetId) {
  if (skill.targetType === 'self') return [actor];
  if (skill.targetType === 'enemy_all') return simUnits.filter((u) => u.side === 'enemy');
  if (skill.targetType === 'ally_all') {
    return simUnits.filter((u) => u.side === 'player' && !u.isRearSupport);
  }
  if (skill.targetType === 'enemy_single') {
    const found = simUnits.find((u) => u.id === targetId && u.side === 'enemy');
    return found ? [found] : simUnits.filter((u) => u.side === 'enemy').slice(0, 1);
  }
  if (skill.targetType === 'ally_single') {
    const found = simUnits.find(
      (u) => u.id === targetId && u.side === 'player' && !u.isRearSupport
    );
    if (found) return [found];
    if (!actor.isRearSupport) return [actor];
    return simUnits.filter((u) => u.side === 'player' && !u.isRearSupport).slice(0, 1);
  }
  return [];
}

/**
 * 自分のターン中に消費アイテムを使用する
 * （回復ポーション / 鷹の羽 / 呪いの札 / 身代わり人形 / ガーネットのペンダント）
 */
export function useBattleConsumable(state, clientId, itemId, targetId) {
  if (!state || state.phase !== 'battle') {
    return { ok: false, reason: '現在は戦闘フェーズではありません。' };
  }

  const itemDef = CONSUMABLE_ITEMS[itemId];
  if (!itemDef) {
    return { ok: false, reason: '存在しない消費アイテムです。' };
  }

  const actor = state.players.find((p) => !p.isSummon && p.clientId === clientId);
  const isRearSupport = isUnitInRearSupport(state, actor);
  if (!actor || (!actor.alive && !isRearSupport)) {
    return { ok: false, reason: '行動可能なキャラクターがいません。' };
  }
  if (state.activeUnitId !== actor.id) {
    return { ok: false, reason: 'まだあなたの手番ではありません。' };
  }
  if (actor.pendingCast) {
    return { ok: false, reason: '詠唱中は使用できません。' };
  }

  actor.items = actor.items || {};
  if (itemId === 'potion' && actor.items.potion === undefined) {
    actor.items.potion = Math.max(0, Math.floor(Number(actor.potions) || 0));
  }
  const currentCount = Math.max(0, Math.floor(Number(actor.items[itemId]) || 0));
  if (currentCount <= 0) {
    return { ok: false, reason: `${itemDef.name}が残っていません。` };
  }

  let sfx = 'buff';
  let impacts = [];
  let extraRes = {};
  let isPotionUse = false;
  let isSummonCall = false;

  if (itemId === 'potion') {
    const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
    const target = alivePlayers.find((p) => p.id === targetId) || (isRearSupport ? alivePlayers[0] : actor);
    if (!target || !target.alive || target.hp <= 0) {
      return { ok: false, reason: '回復可能な味方がいません。' };
    }
    if (target.unhealable) {
      return { ok: false, reason: `${target.name}は回復できません。` };
    }
    const targetEff = getEffectiveStats(target);
    target.maxHp = targetEff.maxHp;

    const isPriestActor = actor.jobId === 'saintpriest';
    const maxAllowed = isPriestActor ? getUnitHealCap(target, target.maxHp, actor) : target.maxHp;
    if (target.hp >= maxAllowed) {
      return {
        ok: false,
        reason: isPriestActor
          ? `${target.name}のオーバーヒールが上限(150%)に達しています。`
          : `${target.name}のHPはすでに満タンです。`,
      };
    }

    const entryBaseHp = target.baseMaxHp || target.maxHp;
    const rawHealAmt = Math.max(1, Math.round(entryBaseHp * (itemDef.healBaseHpRatio ?? 0.2)));
    const healRes = applyHealToUnit(target, target.maxHp, rawHealAmt, actor);
    const healAmt = healRes.heal;
    actor.items.potion = currentCount - 1;
    actor.potions = actor.items.potion;

    isPotionUse = true;
    sfx = 'heal';
    extraRes = { healAmt };
    impacts = [
      {
        targetId: target.id,
        targetName: target.name,
        heal: healAmt,
        overhealed: healRes.overhealed,
        overhealCap: healRes.cap,
      },
    ];
    appendBattleLog(
      state,
      `🧪 ${actor.name}はポーションを使用（ターン消費なし）！ ${target.name}のHPが ${healAmt} 回復した！${
        healRes.overhealed ? '（オーバーヒール！）' : ''
      }（残 ${actor.potions}個）`,
      'heal'
    );
  } else if (itemId === 'hawk_feather') {
    const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
    const target = alivePlayers.find((p) => p.id === targetId) || (isRearSupport ? alivePlayers[0] : actor);
    if (!target || !target.alive || target.hp <= 0) {
      return { ok: false, reason: '対象となる味方がいません。' };
    }
    const alreadyActive = (target.buffs || []).some((b) => b.buffKey === 'item_hawk_feather');
    if (alreadyActive) {
      return { ok: false, reason: `すでに${target.name}には「鷹の羽」の効果が発動中です。` };
    }
    const critBonus = itemDef.critUpBonus ?? 0.40;
    const accBonus = itemDef.accUpBonus ?? 0.40;
    const turns = itemDef.critUpTurns ?? 1;
    const critPct = Math.round(critBonus * 100);
    const accPct = Math.round(accBonus * 100);
    applyUnitBuff(
      target,
      {
        type: 'crit_up',
        buffKey: 'item_hawk_feather',
        name: `鷹の羽(会心+${critPct}%・命中+${accPct}%)`,
        value: critBonus,
        critBonus,
        accuracyBonus: accBonus,
        turns,
      },
      'item_hawk_feather',
      { forceReplace: true }
    );
    actor.items[itemId] = currentCount - 1;
    sfx = 'buff';
    impacts = [
      {
        targetId: target.id,
        targetName: target.name,
        buffName: `会心+${critPct}%・命中+${accPct}% (${turns}T)`,
      },
    ];
    appendBattleLog(
      state,
      `🪶 ${actor.name}は『${itemDef.name}』を使用（ターン消費なし）！ ${target.name}の会心率+${critPct}%・命中率+${accPct}% (${turns}T)！（残 ${actor.items[itemId]}個）`,
      'buff'
    );
  } else if (itemId === 'curse_charm') {
    const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);
    const target = aliveEnemies.find((e) => e.id === targetId) || aliveEnemies[0];
    if (!target) {
      return { ok: false, reason: '対象の敵がいません。' };
    }
    const spdDown = itemDef.spdDownRatio ?? 0.25;
    const healMul = itemDef.healTakenMul ?? 0.40;
    const turns = itemDef.curseTurns ?? 5;
    const spdPct = Math.round(spdDown * 100);
    const healRedPct = Math.round((1 - healMul) * 100);
    const baseLabel = `呪詛(SPD-${spdPct}%・被回復-${healRedPct}%)`;
    applyUnitBuff(
      target,
      {
        type: 'curse_charm',
        buffKey: 'curse_charm',
        name: `${baseLabel} 残${turns}T`,
        baseLabel,
        spdMulDelta: -spdDown,
        healTakenMul: healMul,
        turns,
      },
      'curse_charm',
      { forceReplace: true }
    );
    actor.items[itemId] = currentCount - 1;
    sfx = 'delay';
    impacts = [
      {
        targetId: target.id,
        targetName: target.name,
        buffName: `呪詛(${turns}T)`,
      },
    ];
    appendBattleLog(
      state,
      `🎴 ${actor.name}は『${itemDef.name}』を使用（ターン消費なし）！ ${target.name}に${turns}Tの呪詛（速度-${spdPct}%・被回復量-${healRedPct}%）を付与！（残 ${actor.items[itemId]}個）`,
      'buff'
    );
  } else if (itemId === 'substitute_doll') {
    const spawned = spawnSummonForOwner(
      state,
      actor,
      itemDef.summonKey || 'substitute_doll',
      { allowWhileOwnerInRear: isRearSupport }
    );
    if (!spawned?.unit) {
      return { ok: false, reason: '身代わり人形の召喚に失敗しました。' };
    }
    actor.items[itemId] = currentCount - 1;
    isSummonCall = true;
    sfx = 'summon';
    extraRes = { summonedId: spawned.unit.id };
    impacts = [
      {
        targetId: spawned.unit.id,
        targetName: spawned.unit.name,
        buffName: '🎯 身代わり召喚!',
      },
    ];
    appendBattleLog(
      state,
      `🧸 ${actor.name}の『${itemDef.name}』使用（ターン消費なし・残 ${actor.items[itemId]}個）！`,
      'buff'
    );
  } else if (itemId === 'garnet_pendant') {
    if (actor.jobId === 'summoner') {
      const spawned = spawnSummonForOwner(
        state,
        actor,
        itemDef.summonKey || 'pendant_carbuncle',
        { pendantResonance: true, persistAcrossFloors: true, allowWhileOwnerInRear: isRearSupport }
      );
      if (!spawned?.unit) {
        return { ok: false, reason: 'カーバンクルの召喚に失敗しました。' };
      }
      actor.items[itemId] = currentCount - 1;
      isSummonCall = true;
      sfx = 'summon';
      extraRes = {
        summonedId: spawned.unit.id,
        refreshed: Boolean(spawned.refreshed),
        immediateAction: Boolean(spawned.immediateAction),
      };
      impacts = [
        {
          targetId: spawned.unit.id,
          targetName: spawned.unit.name,
          heal: spawned.refreshed ? spawned.unit.maxHp : 0,
          haste: spawned.immediateAction ? 100 : 0,
          buffName: spawned.refreshed
            ? '📿再共鳴 全快+即行動+ATK+35%(3T)'
            : '📿精霊召喚!',
        },
      ];
      appendBattleLog(
        state,
        spawned.refreshed
          ? `📿 ${actor.name}は『${itemDef.name}』を無詠唱発動（残 ${actor.items[itemId]}個）！ ${spawned.unit.name}と再共鳴した！`
          : `📿 ${actor.name}は『${itemDef.name}』を無詠唱発動（残 ${actor.items[itemId]}個）！`,
        'buff'
      );
    } else {
      // 他ジョブは1ターン詠唱へ移行（次ターン開始時にカーバンクル(魔導)召喚／再共鳴）
      const castTurns = Math.max(1, Math.floor(Number(itemDef.castTurnsOtherJob) || 1));
      const castGaugeCost = itemDef.castGaugeCost ?? 85;
      actor.items[itemId] = currentCount - 1;
      actor.droppedItems = actor.droppedItems || {};
      const curDrop = Math.max(0, Math.floor(Number(actor.droppedItems[itemId]) || 0));
      if (curDrop > 0) actor.droppedItems[itemId] = curDrop - 1;

      actor.pendingCast = {
        kind: 'consumable',
        itemId: 'garnet_pendant',
        skillId: null,
        skillName: itemDef.name,
        icon: itemDef.icon,
        targetId: actor.id,
        remainingTurns: castTurns,
        totalTurns: castTurns,
        castGaugeCost,
      };
      actor.freeTurnActive = false;
      actor.gauge = Math.min(140, Math.max(-30, actor.gauge - castGaugeCost));

      appendBattleLog(
        state,
        `🕯 ${actor.icon} ${actor.name}は『${itemDef.name}』の召喚詠唱を開始した！（次ターン発動・残 ${actor.items[itemId]}個）`,
        'buff'
      );

      state.actionSeq += 1;
      state.lastActionEvent = {
        seq: state.actionSeq,
        actorId: actor.id,
        actorClientId: actor.clientId,
        actorName: actor.name,
        side: 'player',
        isConsumableUse: true,
        isCastStart: true,
        consumableId: itemId,
        skillName: `${itemDef.icon} ${itemDef.name}`,
        sfx: 'charge',
        impacts: [
          {
            targetId: actor.id,
            targetName: actor.name,
            buffName: `🕯詠唱: ${itemDef.name}`,
          },
        ],
        statsDelta: {
          actorClientId: actor.clientId,
          damage: 0,
          skillUsed: 0,
          partyKills: 0,
        },
      };

      checkBattleOutcomeOrAdvance(state);
      return {
        ok: true,
        itemId,
        castingStarted: true,
        remainingTurns: castTurns,
        remainingCount: Math.max(0, Math.floor(Number(actor.items[itemId]) || 0)),
        remainingPotions: actor.potions || 0,
        event: state.lastActionEvent,
      };
    }
  }

  // ドロップ入手した一時在庫を優先消費し、持ち込み分の持ち帰り権利を保護する
  actor.droppedItems = actor.droppedItems || {};
  const curDropped = Math.max(0, Math.floor(Number(actor.droppedItems[itemId]) || 0));
  if (curDropped > 0) {
    actor.droppedItems[itemId] = curDropped - 1;
  }

  const remainingCount = Math.max(0, Math.floor(Number(actor.items[itemId]) || 0));
  state.actionSeq += 1;
  state.lastActionEvent = {
    seq: state.actionSeq,
    actorId: actor.id,
    actorClientId: actor.clientId,
    actorName: actor.name,
    side: 'player',
    isConsumableUse: true,
    isPotionUse,
    isSummonCall,
    consumableId: itemId,
    skillName: `${itemDef.icon} ${itemDef.name}`,
    sfx,
    impacts,
    statsDelta: {
      actorClientId: actor.clientId,
      damage: 0,
      skillUsed: 0,
      partyKills: 0,
    },
  };

  state.timeline = predictTimeline(state);
  return {
    ok: true,
    itemId,
    remainingCount,
    remainingPotions: actor.potions || 0,
    event: state.lastActionEvent,
    ...extraRes,
  };
}

/**
 * 自分のターン中にターン・CTゲージ消費なしで回復ポーションを使用する（後方互換ラッパー）
 */
export function useBattlePotion(state, clientId, targetId) {
  return useBattleConsumable(state, clientId, 'potion', targetId);
}

/**
 * ラン終了時に拠点ストックへ持ち帰れる消費アイテム数を算出する
 * （ショップ等で持ち込んだ在庫の未使用分のみを持ち帰り可能とし、ドロップ入手分は持ち帰り不可）
 */
export function getReturnableItemCounts(player) {
  const result = {};
  if (!player) return result;
  const items = player.items || {
    potion: Math.max(0, Math.floor(Number(player.potions) || 0)),
  };
  const dropped = player.droppedItems || {};
  const brought = player.broughtItems;

  for (const id of Object.keys(CONSUMABLE_ITEMS)) {
    const totalRem =
      id === 'potion'
        ? Math.max(0, Math.floor(Number(items.potion ?? player.potions) || 0))
        : Math.max(0, Math.floor(Number(items[id]) || 0));
    const dropRem = Math.max(0, Math.floor(Number(dropped[id]) || 0));
    let returnable = Math.max(0, totalRem - dropRem);
    if (brought && typeof brought === 'object') {
      const broughtCap = Math.max(0, Math.floor(Number(brought[id]) || 0));
      returnable = Math.min(returnable, broughtCap);
    }
    if (returnable > 0) {
      result[id] = returnable;
    }
  }
  return result;
}

/**
 * プレイヤーのコマンド選択を実行する（ホスト側で検証・計算）
 */
export function executePlayerAction(state, clientId, skillId, targetId) {
  if (state.phase !== 'battle') {
    return { ok: false, reason: '現在は戦闘フェーズではありません。' };
  }

  const actor = state.players.find((p) => !p.isSummon && p.clientId === clientId);
  const isRearSupport = isUnitInRearSupport(state, actor);
  if (!actor || (!actor.alive && !isRearSupport)) {
    return { ok: false, reason: '行動可能なキャラクターがいません。' };
  }
  if (state.activeUnitId !== actor.id) {
    return { ok: false, reason: 'まだあなたの手番ではありません。' };
  }
  if (actor.pendingCast) {
    return { ok: false, reason: '現在は詠唱中です。' };
  }

  if (isRearSupport && skillId !== 'rear_pray') {
    return { ok: false, reason: '後方支援中は『祈り』のみ使用できます。' };
  }

  const skill = getEffectiveSkillForActor(actor, skillId, state);
  if (!skill || (!isRearSupport && !actor.skills.includes(skillId))) {
    return { ok: false, reason: '使用できないスキルです。' };
  }
  if ((actor.cooldowns?.[skillId] || 0) > 0 && !skill.isCopiedSkill) {
    return { ok: false, reason: 'クールダウン中です。' };
  }
  if (
    skillId === 'arcana_mimic' &&
    !skill.isCopiedSkill &&
    (actor.buffs || []).some((b) => b.type === 'mimic_wait')
  ) {
    return { ok: false, reason: 'すでにコピー待機中です。敵から攻撃を受けると技をコピーできます。' };
  }

  const targets = resolveActualTargets(state, actor, skill, targetId);
  if (targets.length === 0) {
    return { ok: false, reason: '有効な対象がいません。' };
  }

  // 詠唱スキルは詠唱開始（必要ならHPコスト先払い＋ゲージ消費）へ移行（複数ターン詠唱対応）
  if ((skill.castTurns || 0) > 0) {
    const totalCastTurns = Math.max(1, Math.floor(Number(skill.castTurns) || 1));
    const castImpacts = [];
    if (skill.selfHpCostRatio && actor.hp > 1) {
      const preEff = getEffectiveStats(actor);
      const hpCost = Math.min(
        actor.hp - 1,
        Math.max(1, Math.round(preEff.maxHp * skill.selfHpCostRatio))
      );
      actor.hp -= hpCost;
      castImpacts.push({
        targetId: actor.id,
        targetName: actor.name,
        damage: hpCost,
      });
      appendBattleLog(
        state,
        `🩸 ${actor.name}は詠唱の代償として HP ${hpCost} を捧げた！`,
        'danger'
      );
    }

    actor.pendingCast = {
      skillId: skill.id,
      skillName: skill.name,
      icon: skill.icon,
      targetId: targetId || '',
      remainingTurns: totalCastTurns,
      totalTurns: totalCastTurns,
    };
    actor.freeTurnActive = false;
    actor.gauge = Math.min(140, Math.max(-30, actor.gauge - (skill.castGaugeCost ?? 90)));
    castImpacts.push({
      targetId: actor.id,
      targetName: actor.name,
      buffName:
        totalCastTurns > 1 ? `🕯詠唱: ${skill.name}(残${totalCastTurns}T)` : `🕯詠唱: ${skill.name}`,
    });

    appendBattleLog(
      state,
      totalCastTurns > 1
        ? `🕯 ${actor.icon} ${actor.name}は『${skill.name}』の詠唱を開始した！（全${totalCastTurns}T詠唱・残り${totalCastTurns}T）`
        : `🕯 ${actor.icon} ${actor.name}は『${skill.name}』の詠唱を開始した！（次ターン発動）`,
      'buff'
    );

    state.actionSeq += 1;
    state.lastActionEvent = {
      seq: state.actionSeq,
      actorId: actor.id,
      actorClientId: actor.clientId,
      actorName: actor.name,
      side: 'player',
      isCastStart: true,
      skillId: skill.id,
      skillName: skill.name,
      sfx: 'charge',
      impacts: castImpacts,
      statsDelta: {
        actorClientId: actor.clientId,
        damage: 0,
        skillUsed: 0,
        partyKills: 0,
      },
    };

    checkBattleOutcomeOrAdvance(state);
    return { ok: true, castingStarted: true, remainingTurns: totalCastTurns };
  }

  return resolveSkillActivationEffects(state, actor, skill, targets, targetId, {
    isCastRelease: false,
  });
}

/**
 * 詠唱中のプレイヤー手番を進める（残り詠唱>1なら継続、1なら完了発動／ホスト側タイマーから呼び出し）
 */
export function executePendingCastTurn(state) {
  if (state.phase !== 'battle') return null;
  const actor = state.players.find(
    (p) =>
      !p.isSummon &&
      p.id === state.activeUnitId &&
      ((p.alive && p.hp > 0) || isUnitInRearSupport(state, p)) &&
      p.pendingCast
  );
  if (!actor) return null;

  const castInfo = actor.pendingCast;
  const remTurns = Math.max(1, Math.floor(Number(castInfo.remainingTurns ?? 1)));

  // 消費アイテム詠唱（ガーネットのペンダント等）の継続・完了処理
  if (castInfo.itemId) {
    const itemDef = CONSUMABLE_ITEMS[castInfo.itemId];
    if (!itemDef) {
      actor.pendingCast = null;
      checkBattleOutcomeOrAdvance(state);
      return null;
    }
    if (remTurns > 1) {
      castInfo.remainingTurns = remTurns - 1;
      actor.gauge = Math.min(
        140,
        Math.max(-30, actor.gauge - (castInfo.castGaugeCost ?? itemDef.castGaugeCost ?? 85))
      );
      const nextHint =
        castInfo.remainingTurns === 1 ? '次ターン発動！' : `あと${castInfo.remainingTurns}T`;
      appendBattleLog(
        state,
        `🕯 ${actor.icon} ${actor.name}は『${itemDef.name}』を詠唱集中…！（${nextHint}）`,
        'buff'
      );
      state.actionSeq += 1;
      state.lastActionEvent = {
        seq: state.actionSeq,
        actorId: actor.id,
        actorClientId: actor.clientId,
        actorName: actor.name,
        side: 'player',
        isConsumableUse: true,
        isCastStart: true,
        isCastContinue: true,
        consumableId: itemDef.id,
        skillName: `${itemDef.icon} ${itemDef.name}`,
        sfx: 'charge',
        impacts: [
          {
            targetId: actor.id,
            targetName: actor.name,
            buffName: `🕯詠唱集中(残${castInfo.remainingTurns}T)`,
          },
        ],
        statsDelta: {
          actorClientId: actor.clientId,
          damage: 0,
          skillUsed: 0,
          partyKills: 0,
        },
      };
      checkBattleOutcomeOrAdvance(state);
      return state.lastActionEvent;
    }

    actor.pendingCast = null;
    const summonKey = itemDef.summonKey || 'pendant_carbuncle';
    const spawned = spawnSummonForOwner(state, actor, summonKey, {
      pendantResonance: true,
      persistAcrossFloors: true,
      allowWhileOwnerInRear: isUnitInRearSupport(state, actor),
    });
    actor.gauge = Math.min(140, Math.max(-75, actor.gauge - 95));
    const itemImpacts = spawned?.unit
      ? [
          {
            targetId: spawned.unit.id,
            targetName: spawned.unit.name,
            heal: spawned.refreshed ? spawned.unit.maxHp : 0,
            haste: spawned.immediateAction ? 100 : 0,
            buffName: spawned.refreshed
              ? '📿再共鳴 全快+即行動+ATK+35%(3T)'
              : '📿精霊召喚!',
          },
        ]
      : [];
    state.actionSeq += 1;
    state.lastActionEvent = {
      seq: state.actionSeq,
      actorId: actor.id,
      actorClientId: actor.clientId,
      actorName: actor.name,
      side: 'player',
      isConsumableUse: true,
      isCastRelease: true,
      isSummonCall: Boolean(spawned?.unit),
      consumableId: itemDef.id,
      skillName: `${itemDef.icon} ${itemDef.name}`,
      sfx: 'summon',
      impacts: itemImpacts,
      statsDelta: {
        actorClientId: actor.clientId,
        damage: 0,
        skillUsed: 0,
        partyKills: 0,
      },
    };
    checkBattleOutcomeOrAdvance(state);
    return state.lastActionEvent;
  }

  const skill = SKILLS[castInfo.skillId];
  if (!skill) {
    actor.pendingCast = null;
    checkBattleOutcomeOrAdvance(state);
    return null;
  }

  if (remTurns > 1) {
    castInfo.remainingTurns = remTurns - 1;
    actor.gauge = Math.min(140, Math.max(-30, actor.gauge - (skill.castGaugeCost ?? 90)));
    const nextHint = castInfo.remainingTurns === 1 ? '次ターン発動！' : `あと${castInfo.remainingTurns}T`;
    appendBattleLog(
      state,
      `🕯 ${actor.icon} ${actor.name}は『${skill.name}』を詠唱集中…！（${nextHint}）`,
      'buff'
    );
    state.actionSeq += 1;
    state.lastActionEvent = {
      seq: state.actionSeq,
      actorId: actor.id,
      actorClientId: actor.clientId,
      actorName: actor.name,
      side: 'player',
      isCastStart: true,
      isCastContinue: true,
      skillId: skill.id,
      skillName: skill.name,
      sfx: 'charge',
      impacts: [
        {
          targetId: actor.id,
          targetName: actor.name,
          buffName: `🕯詠唱集中(残${castInfo.remainingTurns}T)`,
        },
      ],
      statsDelta: {
        actorClientId: actor.clientId,
        damage: 0,
        skillUsed: 0,
        partyKills: 0,
      },
    };
    checkBattleOutcomeOrAdvance(state);
    return state.lastActionEvent;
  }

  actor.pendingCast = null;
  const targets = resolveActualTargets(state, actor, skill, castInfo.targetId);
  if (targets.length === 0) {
    checkBattleOutcomeOrAdvance(state);
    return null;
  }

  const res = resolveSkillActivationEffects(state, actor, skill, targets, castInfo.targetId, {
    isCastRelease: true,
  });
  return res.event || state.lastActionEvent;
}

/** 召喚獣または味方の攻撃ヒット時に『絆の首輪』保有者をHP回復する */
function triggerBondCollarHeal(state, attackerUnit, impacts = []) {
  if (!state || !attackerUnit) return;
  for (const p of state.players || []) {
    if (!p || p.isSummon || !p.alive || p.hp <= 0 || p.unhealable) continue;
    if (p.id === attackerUnit.id) continue;
    const pEff = getEffectiveStats(p);
    if ((pEff.bondCollarRatio || 0) <= 0) continue;
    p.maxHp = pEff.maxHp;
    const healRes = applyHealToUnit(
      p,
      pEff.maxHp,
      Math.max(1, Math.round(pEff.maxHp * pEff.bondCollarRatio)),
      p
    );
    if (healRes.heal > 0) {
      impacts.push({
        targetId: p.id,
        targetName: p.name,
        heal: healRes.heal,
        overhealed: healRes.overhealed,
        overhealCap: healRes.cap,
      });
      appendBattleLog(
        state,
        `🎀 [絆の首輪] ${attackerUnit.name}の攻撃に呼応し ${p.name} のHPが ${healRes.heal} 回復した！`,
        'heal'
      );
    }
  }
}

/** 反撃態勢中の敵に直接攻撃を当てたときの反撃処理（間接ダメージ・毒では発動しない） */
function triggerEnemyCounterIfActive(state, enemy, attackerUnit, impacts = []) {
  if (
    !enemy ||
    !enemy.alive ||
    enemy.hp <= 0 ||
    !enemy.counterStance ||
    !attackerUnit ||
    !attackerUnit.alive ||
    attackerUnit.hp <= 0
  ) {
    return;
  }
  const eDef = ENEMIES[enemy.enemyKey];
  const effE = getEffectiveStats(enemy);
  const counterMul = eDef?.counterMul ?? 0.75;
  const cRes = applyDamageToPlayer(attackerUnit, effE.atk * counterMul, effE.accuracy, {
    isChargeAttack: false,
    isCounterAttack: true,
    attacker: enemy,
    state,
    impacts,
  });
  impacts.push({
    targetId: attackerUnit.id,
    targetName: attackerUnit.name,
    counterById: enemy.id,
    counterByName: enemy.name,
    damage: cRes.damage,
    guarded: cRes.guarded,
    evaded: cRes.evaded,
    invincible: Boolean(cRes.invincible),
    counterHit: true,
    survivedBy: cRes.survivedBy || null,
    defeated: !attackerUnit.alive,
  });
  if (cRes.invincible) {
    appendBattleLog(
      state,
      `🛡️ ${attackerUnit.name}は無敵で ${enemy.name}の反撃を完全に防いだ！(0ダメージ)`,
      'buff'
    );
  } else if (cRes.evaded) {
    appendBattleLog(
      state,
      `💨 ${attackerUnit.name}は ${enemy.name}の反撃を華麗に回避した！`,
      'buff'
    );
  } else {
    appendBattleLog(
      state,
      `⚔️ ${enemy.icon} ${enemy.name}の反撃！ ${attackerUnit.name}に ${cRes.damage} ダメージ！${
        cRes.guarded ? '（軽減！）' : ''
      }${cRes.survivedBy ? `（${cRes.survivedBy}で踏みとどまった！）` : ''}`,
      'danger'
    );
    if (!attackerUnit.alive) {
      appendBattleLog(state, `💫 ${attackerUnit.name} は反撃により戦闘不能になった…！`, 'danger');
    }
  }
}

/** 通常スキル発動時の誕生石の指輪シリーズ（1月ガーネット〜12月ターコイズ）効果を一括適用する */
function applyBirthstoneRingEffects(state, actor, impacts, justAppliedBuffs) {
  if (!actor || actor.isSummon || !actor.alive || actor.hp <= 0) return;
  const relics = actor.relics || {};
  actor.ringFloorBonus = actor.ringFloorBonus || {};
  const logParts = [];

  // 1月: ガーネットの指輪（味方全体の最大HP +1%）
  const garnetCnt = relics.relic_ring_garnet || 0;
  if (garnetCnt > 0) {
    let anyUp = false;
    let samplePct = 0;
    for (const p of state.players || []) {
      if (!p || !p.alive || p.hp <= 0 || p.isDoll) continue;
      p.ringFloorBonus = p.ringFloorBonus || {};
      const prev = Number(p.ringFloorBonus.hpPct) || 0;
      const next = Math.min(0.50, Number((prev + 0.01 * garnetCnt).toFixed(4)));
      if (next > prev) {
        const oldMax = getEffectiveStats(p).maxHp;
        p.ringFloorBonus.hpPct = next;
        const newMax = getEffectiveStats(p).maxHp;
        p.maxHp = newMax;
        const hpGain = Math.max(0, newMax - oldMax);
        if (hpGain > 0 && !p.unhealable) {
          p.hp = Math.min(getUnitHealCap(p, newMax, p), p.hp + hpGain);
        }
        anyUp = true;
        samplePct = Math.round(next * 100);
        impacts.push({
          targetId: p.id,
          targetName: p.name,
          buffName: `🔴最大HP+${samplePct}%`,
        });
      }
    }
    if (anyUp) logParts.push(`🔴味方最大HP+${samplePct}%`);
  }

  // 2月: アメジストの指輪（自身のデバフ抵抗確率 +3%）
  const amethystCnt = relics.relic_ring_amethyst || 0;
  if (amethystCnt > 0) {
    const prev = Number(actor.ringFloorBonus.debuffResist) || 0;
    const next = Math.min(0.75, Number((prev + 0.03 * amethystCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.debuffResist = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🟣抵抗+${pct}%` });
      logParts.push(`🟣デバフ抵抗+${pct}%`);
    }
  }

  // 3月: アクアマリンの指輪（SPD +2% 3T、最大10重複）
  const aquaCnt = relics.relic_ring_aquamarine || 0;
  if (aquaCnt > 0) {
    actor.aquamarineStacks = Math.min(10, (actor.aquamarineStacks || 0) + 1);
    const spdVal = Number((actor.aquamarineStacks * 0.02 * aquaCnt).toFixed(4));
    const pct = Math.round(spdVal * 100);
    const res = applyUnitBuff(
      actor,
      {
        type: 'spd_up',
        buffKey: 'ring_aquamarine',
        name: `アクアマリン(SPD+${pct}%)`,
        value: spdVal,
        turns: 3,
      },
      'ring_aquamarine',
      { forceReplace: true }
    );
    if (res.applied && res.buff) justAppliedBuffs.add(res.buff);
    impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🩵SPD+${pct}%` });
    logParts.push(`🩵SPD+${pct}%(3T)`);
  }

  // 4月: ダイヤモンドの指輪（次手番まで被ダメ -2% 軽減）
  const diamondCnt = relics.relic_ring_diamond || 0;
  if (diamondCnt > 0) {
    const redVal = Math.min(0.40, Number((0.02 * diamondCnt).toFixed(4)));
    const pct = Math.round(redVal * 100);
    const res = applyUnitBuff(
      actor,
      {
        type: 'diamond_guard',
        buffKey: 'ring_diamond',
        name: `ダイヤ守護(被ダメ-${pct}%)`,
        value: redVal,
        dmgReduction: redVal,
        clearOnOwnTurnStart: true,
        turns: 1,
      },
      'ring_diamond',
      { forceReplace: true }
    );
    if (res.applied && res.buff) justAppliedBuffs.add(res.buff);
    impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `💎被ダメ-${pct}%` });
    logParts.push(`💎被ダメ-${pct}%`);
  }

  // 5月: エメラルドの指輪（自身のHPを最大HPの 2% 回復）
  const emeraldCnt = relics.relic_ring_emerald || 0;
  if (emeraldCnt > 0) {
    const effNow = getEffectiveStats(actor);
    actor.maxHp = effNow.maxHp;
    const rawHeal = Math.max(1, Math.round(effNow.maxHp * 0.02 * emeraldCnt));
    const healRes = applyHealToUnit(actor, effNow.maxHp, rawHeal, actor);
    if (healRes.heal > 0) {
      impacts.push({
        targetId: actor.id,
        targetName: actor.name,
        heal: healRes.heal,
        overhealed: healRes.overhealed,
        overhealCap: healRes.cap,
      });
      logParts.push(`💚HP+${healRes.heal}`);
    }
  }

  // 6月: ムーンストーンの指輪（ランダムなCT中スキルの残りCTが10%で -1T）
  const moonstoneCnt = relics.relic_ring_moonstone || 0;
  if (moonstoneCnt > 0) {
    const chance = Math.min(0.80, 0.10 * moonstoneCnt);
    const cdKeys = Object.keys(actor.cooldowns || {}).filter((k) => (actor.cooldowns[k] || 0) > 0);
    if (cdKeys.length > 0 && Math.random() < chance) {
      const targetKey = cdKeys[Math.floor(Math.random() * cdKeys.length)];
      actor.cooldowns[targetKey] -= 1;
      if (actor.cooldowns[targetKey] <= 0) delete actor.cooldowns[targetKey];
      const skName = SKILLS[targetKey]?.name || targetKey;
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🌙${skName} CT-1T` });
      logParts.push(`🌙『${skName}』CT-1T`);
    }
  }

  // 7月: ルビーの指輪（ATK +2%）
  const rubyCnt = relics.relic_ring_ruby || 0;
  if (rubyCnt > 0) {
    const prev = Number(actor.ringFloorBonus.atkPct) || 0;
    const next = Math.min(0.60, Number((prev + 0.02 * rubyCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.atkPct = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `♦️ATK+${pct}%` });
      logParts.push(`♦️ATK+${pct}%`);
    }
  }

  // 8月: ペリドットの指輪（命中率 +2%）
  const peridotCnt = relics.relic_ring_peridot || 0;
  if (peridotCnt > 0) {
    const prev = Number(actor.ringFloorBonus.accPct) || 0;
    const next = Math.min(0.60, Number((prev + 0.02 * peridotCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.accPct = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🟢命中+${pct}%` });
      logParts.push(`🟢命中+${pct}%`);
    }
  }

  // 9月: サファイアの指輪（デバフを5%の確率で1つ解除）
  const sapphireCnt = relics.relic_ring_sapphire || 0;
  if (sapphireCnt > 0) {
    const chance = Math.min(0.80, 0.05 * sapphireCnt);
    const isRemovableDebuff = (b) =>
      b &&
      b.type !== 'late_join_debuff' &&
      (b.isDebuff ||
        b.type === 'poison' ||
        b.type === 'curse_charm' ||
        b.type === 'spd_down' ||
        b.type === 'atk_down' ||
        (Number(b.spdMulDelta) || 0) < 0 ||
        (Number(b.atkMulDelta) || 0) < 0);
    const debuffIdx = (actor.buffs || []).findIndex(isRemovableDebuff);
    if (debuffIdx >= 0 && Math.random() < chance) {
      const removed = actor.buffs.splice(debuffIdx, 1)[0];
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: '🔵デバフ解除!' });
      logParts.push(`🔵デバフ解除(${removed?.name || '弱体'})`);
    }
  }

  // 10月: オパールの指輪（会心率 +2%）
  const opalCnt = relics.relic_ring_opal || 0;
  if (opalCnt > 0) {
    const prev = Number(actor.ringFloorBonus.critPct) || 0;
    const next = Math.min(0.40, Number((prev + 0.02 * opalCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.critPct = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🤍会心+${pct}%` });
      logParts.push(`🤍会心+${pct}%`);
    }
  }

  // 11月: トパーズの指輪（次の特殊スキル[CTあり]ダメージ +2% 蓄積）
  const topazCnt = relics.relic_ring_topaz || 0;
  if (topazCnt > 0) {
    const prev = Number(actor.ringFloorBonus.nextSpecialDmgPct) || 0;
    const next = Math.min(0.60, Number((prev + 0.02 * topazCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.nextSpecialDmgPct = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `🟡次特殊+${pct}%` });
      logParts.push(`🟡次特殊+${pct}%`);
    }
  }

  // 12月: ターコイズの指輪（強撃[CHARGE]被ダメージ -3% 軽減）
  const turquoiseCnt = relics.relic_ring_turquoise || 0;
  if (turquoiseCnt > 0) {
    const prev = Number(actor.ringFloorBonus.chargeDmgRed) || 0;
    const next = Math.min(0.60, Number((prev + 0.03 * turquoiseCnt).toFixed(4)));
    if (next > prev) {
      actor.ringFloorBonus.chargeDmgRed = next;
      const pct = Math.round(next * 100);
      impacts.push({ targetId: actor.id, targetName: actor.name, buffName: `💠強撃-${pct}%` });
      logParts.push(`💠強撃軽減-${pct}%`);
    }
  }

  if (logParts.length > 0) {
    appendBattleLog(state, `💍 [指輪] ${actor.name}: ${logParts.join(' / ')}`, 'buff');
  }
}

/** スキルの実効効果（ダメージ・遅延・回復・バフ・召喚）を解決してターンを進める共通ヘルパー */
function resolveSkillActivationEffects(state, actor, skill, targets, targetId, opts = {}) {
  const isCastRelease = Boolean(opts.isCastRelease);
  const impacts = [];
  let totalDamageDealt = 0;
  let maxSingleDamageDealt = 0;
  let killsThisAction = 0;
  let anyCrit = false;

  // 0. 即時発動スキルの自傷コスト処理（詠唱スキルは詠唱開始時に支払い済み）
  if (!isCastRelease && skill.selfHpCostRatio && actor.hp > 1) {
    const preEff = getEffectiveStats(actor);
    const hpCost = Math.min(actor.hp - 1, Math.max(1, Math.round(preEff.maxHp * skill.selfHpCostRatio)));
    actor.hp -= hpCost;
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      damage: hpCost,
    });
    if (skill.summonKey) {
      appendBattleLog(
        state,
        `🩸 ${actor.name}は召喚の代償として HP ${hpCost} を捧げた！`,
        'danger'
      );
    }
  }

  // 自傷後に実効ステータスを再評価（狂戦士の背水パッシブが即座に乗る！）
  const effActor = getEffectiveStats(actor);

  // 0.5. 召喚スキルの召喚展開（同種生存時は再共鳴強化）
  if (skill.summonKey) {
    const spawned = spawnSummonForOwner(state, actor, skill.summonKey);
    if (spawned?.unit) {
      impacts.push({
        targetId: spawned.unit.id,
        targetName: spawned.unit.name,
        heal: spawned.refreshed ? spawned.unit.maxHp : 0,
        haste: spawned.refreshed ? 70 : 0,
        buffName: spawned.refreshed ? '再共鳴 ATK+35%' : '✨召喚!',
      });
    }
  }

  const justAppliedBuffs = new Set();
  let tarotBonusGauge = 0;

  // 1. 攻撃ダメージ・遅延処理
  if (skill.power > 0) {
    let effectivePower = skill.power;
    // 騎士の逆境強撃『リベンジスマッシュ』：減少HP割合に応じて威力加算
    if (skill.missingHpBonusScale && effActor.maxHp > 0) {
      const missingRatio = Math.max(0, 1 - actor.hp / effActor.maxHp);
      effectivePower += missingRatio * skill.missingHpBonusScale;
    }

    // 司祭『ホーリーレイ』：自身の超過HP（オーバーヒール分）に応じて威力アップ（最大+60%）
    let overhealBonusMul = 1.0;
    if (skill.overhealDamageScale && effActor.maxHp > 0 && actor.hp > effActor.maxHp) {
      const overRatio = (actor.hp - effActor.maxHp) / effActor.maxHp;
      const bonus = Math.min(skill.overhealDamageCap ?? 0.60, overRatio * skill.overhealDamageScale);
      overhealBonusMul = 1 + Math.max(0, bonus);
    }

    // トパーズの指輪（次のCTあり特殊スキルダメージUP）＆ 戦友の狼煙（次の攻撃ダメージUP）
    const isCooldownSpecial = (skill.cooldown || 0) > 0;
    const specialSkillMul =
      isCooldownSpecial && (effActor.nextSpecialDmgBonus || 0) > 0
        ? 1 + effActor.nextSpecialDmgBonus
        : 1.0;
    const beaconMul =
      (effActor.nextAttackDmgBonus || 0) > 0 ? 1 + effActor.nextAttackDmgBonus : 1.0;

    const maxCrit = effActor.maxCritRate ?? 0.75;
    const rawAttackCrit = (effActor.rawCritRate ?? effActor.critRate) + (skill.bonusCritRate || 0);
    const totalCritRate = Math.min(maxCrit, Math.max(0, rawAttackCrit));
    const totalOverflow = Math.max(0, rawAttackCrit - maxCrit);
    const extraOverflow = Math.max(0, totalOverflow - (effActor.critOverflow || 0));
    const resolvedCritDmg = effActor.critDmg + extraOverflow * 0.5;

    const hitMin = Math.max(1, skill.randomHits?.min || skill.hitCount || 1);
    const hitMax = Math.max(hitMin, skill.randomHits?.max || skill.hitCount || 1);
    const plannedHits =
      hitMin === hitMax
        ? hitMin
        : hitMin + Math.floor(Math.random() * (hitMax - hitMin + 1));

    const attackerAcc = (effActor.accuracy ?? 1.0) + (skill.bonusAccuracy || 0);
    const delayPierce = effActor.delayResistPierce || 0;

    for (const target of targets) {
      const effTarget = getEffectiveStats(target);
      const isSureHit = Boolean(skill.sureHit);
      const hitChance = isSureHit
        ? 1.0
        : resolveHitChance(attackerAcc, effTarget.evadeRate || 0);
      let dmg = 0;
      let isCrit = false;
      let critCount = 0;
      let landedHits = 0;
      const chargeBreakMul = target.isCharging && skill.delayAmount ? 1.3 : 1.0;
      const bossSlayerMul =
        target.isBoss && (effActor.bossDamageBonus || 0) > 0
          ? 1 + effActor.bossDamageBonus
          : 1.0;
      const debuffTypeCount = countEnemyDebuffTypes(target);
      const venomCatMul =
        debuffTypeCount > 0 && (effActor.venomCatalystBonus || 0) > 0
          ? 1 + debuffTypeCount * effActor.venomCatalystBonus
          : 1.0;

      for (let h = 0; h < plannedHits; h++) {
        if (!isSureHit && Math.random() >= hitChance) {
          continue;
        }
        landedHits += 1;
        const hitCrit = Math.random() < totalCritRate;
        if (hitCrit) {
          isCrit = true;
          anyCrit = true;
          critCount += 1;
        }
        const variance = 0.94 + Math.random() * 0.12;
        let rawDmg =
          effActor.atk *
          effectivePower *
          (effActor.damageBonusMul || 1) *
          overhealBonusMul *
          specialSkillMul *
          beaconMul *
          venomCatMul *
          chargeBreakMul *
          bossSlayerMul *
          variance;
        if (hitCrit) rawDmg *= resolvedCritDmg;
        dmg += Math.max(1, Math.round(rawDmg));
      }

      const missed = landedHits === 0;
      target.hp = Math.max(0, target.hp - dmg);
      totalDamageDealt += dmg;
      if (dmg > maxSingleDamageDealt) maxSingleDamageDealt = dmg;

      let rawDelayTotal = 0;
      if (!missed && effActor.bonusDelayOnHit > 0 && target.hp > 0) {
        rawDelayTotal += effActor.bonusDelayOnHit;
      }
      if (!missed && skill.delayAmount && target.hp > 0) {
        rawDelayTotal += skill.delayAmount + effActor.extraSkillDelay;
      }
      const delayRes =
        rawDelayTotal > 0 && target.hp > 0
          ? applyDelayWithDecay(target, rawDelayTotal, delayPierce)
          : { appliedDelay: 0, rawDelay: 0, decayPct: 100, resisted: false, pierced: false };
      const totalDelayApplied = delayRes.appliedDelay;

      let defeated = false;
      if (target.hp <= 0 && target.alive) {
        target.alive = false;
        target.gauge = 0;
        target.isCharging = false;
        target.counterStance = false;
        defeated = true;
        killsThisAction += 1;
        state.runStats.kills += 1;
      }

      let appliedPoisonInfo = null;
      if (!missed && target.alive && target.hp > 0 && skill.poisonDebuff) {
        const pCfg = skill.poisonDebuff;
        const dotDmg = Math.max(
          pCfg.minDamage || 5,
          Math.round(effActor.atk * (pCfg.atkMul || 0.9))
        );
        const pTurns = Math.max(1, Math.floor(Number(pCfg.turns) || 4));
        const pBaseLabel = `猛毒(${dotDmg}/T)`;
        applyUnitBuff(
          target,
          {
            type: 'poison',
            buffKey: `poison:${skill.id}`,
            name: `${pBaseLabel} 残${pTurns}T`,
            baseLabel: pBaseLabel,
            dotDamage: dotDmg,
            turns: pTurns,
          },
          `poison:${skill.id}`,
          { forceReplace: true }
        );
        appliedPoisonInfo = { dotDamage: dotDmg, turns: pTurns };
      }

      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg,
        missed,
        sureHit: isSureHit,
        hitChance,
        isCrit,
        hitCount: plannedHits,
        landedHits,
        critCount,
        delay: totalDelayApplied,
        delayDecayPct: delayRes.decayPct,
        delayResisted: delayRes.resisted,
        chargeBreak: !missed && chargeBreakMul > 1,
        bossSlayer: !missed && bossSlayerMul > 1,
        poisonApplied: Boolean(appliedPoisonInfo),
        poisonDamage: appliedPoisonInfo?.dotDamage || 0,
        poisonTurns: appliedPoisonInfo?.turns || 0,
        defeated,
      });

      const castTag = isCastRelease ? '[詠唱発動] ' : '';
      const sureHitText = !missed && isSureHit ? ' [必中]' : '';
      const starRingTag = skill.isBirthstoneAoE ? ' [十二の星環]' : '';
      const overhealTag =
        !missed && overhealBonusMul > 1
          ? ` (超過強化+${Math.round((overhealBonusMul - 1) * 100)}%)`
          : '';
      const bossSlayerText =
        !missed && bossSlayerMul > 1
          ? ` (👑ボス特攻+${Math.round(effActor.bossDamageBonus * 100)}%)`
          : '';
      const delayText = delayRes.resisted
        ? ' (遅延耐性により無効!)'
        : totalDelayApplied > 0
        ? delayRes.pierced
          ? ` (ゲージ-${totalDelayApplied} / 耐性貫通${delayRes.decayPct}%)`
          : delayRes.decayPct < 100
          ? ` (ゲージ-${totalDelayApplied} / 耐性${delayRes.decayPct}%)`
          : ` (ゲージ-${totalDelayApplied})`
        : '';
      const poisonText = appliedPoisonInfo
        ? ` (☠️猛毒${appliedPoisonInfo.turns}T: 毎T ${appliedPoisonInfo.dotDamage})`
        : '';
      if (missed) {
        appendBattleLog(
          state,
          `💨 ${actor.icon} ${castTag}${actor.name}の『${skill.name}』！ しかし ${target.name} にかわされた！（命中率 ${Math.round(
            hitChance * 100
          )}%）`,
          'normal'
        );
      } else if (plannedHits > 1) {
        const multiCritText = critCount > 0 ? `【CRITICAL ×${critCount}!】` : '';
        appendBattleLog(
          state,
          `${actor.icon} ${castTag}${actor.name}の『${skill.name}』${sureHitText}${starRingTag}(${landedHits}/${plannedHits}命中)！ ${target.name}に計 ${dmg} ダメージ！${multiCritText}${overhealTag}${bossSlayerText}${delayText}${poisonText}`,
          isCrit ? 'crit' : 'player'
        );
      } else {
        const critText = isCrit ? '【CRITICAL!】' : '';
        appendBattleLog(
          state,
          `${actor.icon} ${castTag}${actor.name}の『${skill.name}』${sureHitText}${starRingTag}！ ${target.name}に ${dmg} ダメージ！${critText}${overhealTag}${bossSlayerText}${delayText}${poisonText}`,
          isCrit ? 'crit' : 'player'
        );
      }
      if (defeated) {
        appendBattleLog(state, `✨ ${target.name} を撃破した！`, 'kill');
      }

      // 敵が反撃態勢中かつ生存していれば直接攻撃ヒット時に反撃を発動
      if (!missed && target.alive && target.hp > 0 && target.counterStance && actor.alive && actor.hp > 0) {
        triggerEnemyCounterIfActive(state, target, actor, impacts);
      }
    }

    // 攻撃で消費される1回限りボーナスをリセット
    if (specialSkillMul > 1 && actor.ringFloorBonus) {
      actor.ringFloorBonus.nextSpecialDmgPct = 0;
    }
    if (beaconMul > 1) {
      actor.nextAttackDmgBonus = 0;
    }
    if ((actor.mirageDodgeStacks || 0) > 0 || (actor.mirageCritDmgBonus || 0) > 0) {
      actor.mirageDodgeStacks = 0;
      actor.mirageCritDmgBonus = 0;
    }

    // 弓兵固有パッシブ『鷹の目』：攻撃ごとに照準が定まり会心率と命中率が蓄積上昇（最大3重複）
    if (actor.jobId === 'archer' && actor.alive) {
      actor.aimStacks = Math.min(3, (actor.aimStacks || 0) + 1);
      const focusRes = applyUnitBuff(
        actor,
        {
          type: 'archer_focus',
          name: `鷹の目×${actor.aimStacks}(会心+${actor.aimStacks * 12}%・命中+${actor.aimStacks * 8}%)`,
          value: actor.aimStacks * 0.12,
          critBonus: actor.aimStacks * 0.12,
          accuracyBonus: actor.aimStacks * 0.08,
          turns: 3,
        },
        'archer_focus',
        { forceReplace: true }
      );
      if (focusRes.applied && focusRes.buff) justAppliedBuffs.add(focusRes.buff);
    }

    // 奇術師『アルカナ・ルーレット』の大アルカナランダム効果
    if (skill.arcanaTarotEffect && actor.alive) {
      const tarotRoll = Math.random();
      if (tarotRoll < 1 / 3) {
        // 【愚者】回避+25%(2T) ＆ 自身ゲージ+35
        const foolRes = applyUnitBuff(
          actor,
          { type: 'evade_up', name: '愚者の舞(回避+25%)', value: 0.25, turns: 2 },
          'arcana_fool'
        );
        if (foolRes.applied && foolRes.buff) justAppliedBuffs.add(foolRes.buff);
        tarotBonusGauge += 35;
        impacts.push({
          targetId: actor.id,
          targetName: actor.name,
          haste: 35,
          buffName: '愚者(回避+25%・+35CT)',
        });
        appendBattleLog(
          state,
          `🎭 大アルカナ【愚者】発動！ ${actor.name}は回避+25%(2T)＆行動ゲージ +35 加速！`,
          'buff'
        );
      } else if (tarotRoll < 2 / 3) {
        // 【魔術師】味方全体に会心+20%(2T) ＆ 生きている敵全体へ追撃
        const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
        for (const p of alivePlayers) {
          const magRes = applyUnitBuff(
            p,
            { type: 'crit_up', name: '魔術師の導き(会心+20%)', value: 0.20, turns: 2 },
            'arcana_magician'
          );
          if (p.id === actor.id && magRes.applied && magRes.buff) justAppliedBuffs.add(magRes.buff);
          impacts.push({ targetId: p.id, targetName: p.name, buffName: '会心+20%' });
        }
        const remainEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);
        for (const re of remainEnemies) {
          const reEff = getEffectiveStats(re);
          const chaseHitChance = resolveHitChance(effActor.accuracy, reEff.evadeRate || 0);
          if (Math.random() <= chaseHitChance) {
            const variance = 0.92 + Math.random() * 0.16;
            const chaseCrit = Math.random() < effActor.critRate;
            if (chaseCrit) anyCrit = true;
            const chaseBossMul =
              re.isBoss && (effActor.bossDamageBonus || 0) > 0
                ? 1 + effActor.bossDamageBonus
                : 1.0;
            const chaseDmg = Math.max(
              1,
              Math.round(
                effActor.atk *
                  0.85 *
                  effActor.damageBonusMul *
                  chaseBossMul *
                  variance *
                  (chaseCrit ? effActor.critDmg : 1)
              )
            );
            re.hp = Math.max(0, re.hp - chaseDmg);
            let chaseDefeated = false;
            if (re.hp <= 0) {
              re.alive = false;
              re.gauge = 0;
              re.counterStance = false;
              chaseDefeated = true;
              killsThisAction += 1;
              state.runStats.kills += 1;
            }
            totalDamageDealt += chaseDmg;
            if (chaseDmg > maxSingleDamageDealt) maxSingleDamageDealt = chaseDmg;
            impacts.push({
              targetId: re.id,
              targetName: re.name,
              damage: chaseDmg,
              isCrit: chaseCrit,
              defeated: chaseDefeated,
            });
            if (re.alive && re.hp > 0 && re.counterStance && actor.alive && actor.hp > 0) {
              triggerEnemyCounterIfActive(state, re, actor, impacts);
            }
          } else {
            impacts.push({ targetId: re.id, targetName: re.name, damage: 0, missed: true });
          }
        }
        appendBattleLog(
          state,
          `🎭 大アルカナ【魔術師】発動！ 味方全体の会心率+20%(2T)＆敵全体へ魔術追撃！`,
          'buff'
        );
      } else {
        // 【運命の輪】生きている対象（または生存先頭敵）へ遅延-35 ＆ 味方全体HP12%回復
        const aliveTarget =
          targets.find((t) => t.alive && t.hp > 0) ||
          state.enemies.find((e) => e.alive && e.hp > 0);
        if (aliveTarget) {
          const dRes = computeDecayedDelay(
            35 + (effActor.extraSkillDelay || 0),
            aliveTarget.delayStacks || 0,
            effActor.delayResistPierce || 0
          );
          if (dRes.appliedDelay > 0) {
            aliveTarget.gauge = Math.max(0, aliveTarget.gauge - dRes.appliedDelay);
          }
          aliveTarget.delayStacks = (aliveTarget.delayStacks || 0) + 1;
          impacts.push({
            targetId: aliveTarget.id,
            targetName: aliveTarget.name,
            delay: dRes.appliedDelay,
            delayDecayPct: dRes.decayPct,
            delayResisted: dRes.resisted,
          });
        }
        const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
        for (const p of alivePlayers) {
          const pEff = getEffectiveStats(p);
          p.maxHp = pEff.maxHp;
          const wheelHeal = applyHealToUnit(p, p.maxHp, Math.max(1, Math.round(p.maxHp * 0.12)), actor);
          impacts.push({
            targetId: p.id,
            targetName: p.name,
            heal: wheelHeal.heal,
            overhealed: wheelHeal.overhealed,
            overhealCap: wheelHeal.cap,
          });
        }
        appendBattleLog(
          state,
          `🎭 大アルカナ【運命の輪】発動！ 敵の時間を押し戻し味方全体のHPを 12% 回復！`,
          'heal'
        );
      }
    }

    // 狂戦士『ギガクラッシュ』などの撃破時HP吸収
    if (skill.killHealRatio && killsThisAction > 0 && actor.alive && actor.hp > 0) {
      const killHealRaw = Math.max(1, Math.round(effActor.maxHp * skill.killHealRatio));
      actor.maxHp = effActor.maxHp;
      const killHealRes = applyHealToUnit(actor, actor.maxHp, killHealRaw, actor);
      if (killHealRes.heal > 0) {
        impacts.push({
          targetId: actor.id,
          targetName: actor.name,
          heal: killHealRes.heal,
          overhealed: killHealRes.overhealed,
          overhealCap: killHealRes.cap,
        });
        appendBattleLog(
          state,
          `🌋 『${skill.name}』の撃破吸収で ${actor.name} のHPが ${killHealRes.heal} 回復した！`,
          'heal'
        );
      }
    }

    // 吸血レリック回復（司祭のみオーバーヒール150%対応）
    if (effActor.lifesteal > 0 && totalDamageDealt > 0 && actor.alive) {
      const vampRaw = Math.max(1, Math.round(totalDamageDealt * effActor.lifesteal));
      actor.maxHp = effActor.maxHp;
      const vampRes = applyHealToUnit(actor, actor.maxHp, vampRaw, actor);
      if (vampRes.heal > 0) {
        impacts.push({
          targetId: actor.id,
          targetName: actor.name,
          heal: vampRes.heal,
          overhealed: vampRes.overhealed,
          overhealCap: vampRes.cap,
        });
        appendBattleLog(
          state,
          `🩸 HP吸収で ${actor.name} のHPが ${vampRes.heal} 回復！${vampRes.overhealed ? '（オーバーヒール！）' : ''}`,
          'heal'
        );
      }
    }

    // 絆の首輪（味方の攻撃に呼応して保有者をHP回復）
    if (totalDamageDealt > 0) {
      triggerBondCollarHeal(state, actor, impacts);
    }

    // スキル固有の自己回復（紅蓮の蝕光など）
    if (skill.selfHealRatioOnCast && actor.alive) {
      const castRaw = Math.max(1, Math.round(effActor.maxHp * skill.selfHealRatioOnCast));
      actor.maxHp = effActor.maxHp;
      const castHealRes = applyHealToUnit(actor, actor.maxHp, castRaw, actor);
      if (castHealRes.heal > 0) {
        impacts.push({
          targetId: actor.id,
          targetName: actor.name,
          heal: castHealRes.heal,
          overhealed: castHealRes.overhealed,
          overhealCap: castHealRes.cap,
        });
        appendBattleLog(
          state,
          `🌑 『${skill.name}』の効果で ${actor.name} のHPが ${castHealRes.heal} 回復！${
            castHealRes.overhealed ? '（オーバーヒール！）' : ''
          }`,
          'heal'
        );
      }
    }

    // 攻撃と同時に味方全体ゲージ加速を行うスキル（星屑のオーバードライブ等）
    if (skill.partyHasteAmount) {
      const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
      for (const p of alivePlayers) {
        if (p.id !== actor.id) {
          p.gauge = Math.min(145, p.gauge + skill.partyHasteAmount);
        }
        impacts.push({ targetId: p.id, targetName: p.name, haste: skill.partyHasteAmount });
      }
      appendBattleLog(
        state,
        `🌠 『${skill.name}』の余波で味方全体の行動ゲージが +${skill.partyHasteAmount} 加速！`,
        'buff'
      );
    }

    // 奇術師『デスティニードロー』のランダム味方全体支援効果
    if (skill.randomPartyBonus) {
      const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
      if (Math.random() < 0.5) {
        for (const p of alivePlayers) {
          const pEff = getEffectiveStats(p);
          p.maxHp = pEff.maxHp;
          const sunRes = applyHealToUnit(p, p.maxHp, Math.max(1, Math.round(p.maxHp * 0.20)), actor);
          impacts.push({
            targetId: p.id,
            targetName: p.name,
            heal: sunRes.heal,
            overhealed: sunRes.overhealed,
            overhealCap: sunRes.cap,
          });
        }
        appendBattleLog(state, `🎲 運命のカード【太陽】発動！ 味方全体のHPが 20% 回復した！`, 'heal');
      } else {
        for (const p of alivePlayers) {
          if (p.id !== actor.id) {
            p.gauge = Math.min(140, p.gauge + 35);
          }
          impacts.push({ targetId: p.id, targetName: p.name, haste: 35 });
        }
        appendBattleLog(state, `🎲 運命のカード【星車】発動！ 味方全体の行動ゲージが +35 加速！`, 'buff');
      }
    }

    // パーティ撃破連動のラン内累積成長（例：剣士の討伐ごとに最大HP+3%・ATK+3%）
    if (killsThisAction > 0) {
      applyPartyEnemyDefeatGrowth(state, impacts, killsThisAction);
    }
  }

  // 2. 回復・味方加速・バフ処理（攻撃スキルに付随する selfBuff も必ず術者本人へ適用する）
  if (skill.randomRearPrayBuff || skill.id === 'rear_pray') {
    const prayOptions = [
      {
        type: 'evade_up',
        buffKey: 'rear_pray_evade',
        name: '祈り(回避+10%)',
        value: 0.10,
        turns: 2,
        statLabel: '回避率+10%',
      },
      {
        type: 'crit_up',
        buffKey: 'rear_pray_crit',
        name: '祈り(会心+10%)',
        value: 0.10,
        critBonus: 0.10,
        turns: 2,
        statLabel: '会心率+10%',
      },
      {
        type: 'acc_up',
        buffKey: 'rear_pray_acc',
        name: '祈り(命中+10%)',
        value: 0.10,
        accuracyBonus: 0.10,
        turns: 2,
        statLabel: '命中率+10%',
      },
    ];
    for (const target of targets) {
      if (!target || !target.alive || target.hp <= 0) continue;
      const picked = prayOptions[Math.floor(Math.random() * prayOptions.length)] || prayOptions[0];
      const { statLabel, ...buffPayload } = picked;
      const buffRes = applyUnitBuff(target, buffPayload, buffPayload.buffKey, { forceReplace: true });
      if (target.id === actor.id && buffRes.applied && buffRes.buff) {
        justAppliedBuffs.add(buffRes.buff);
      }
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        buffName: `🙏 ${picked.name}`,
      });
      appendBattleLog(
        state,
        `🙏 ${actor.name}が後方から ${target.name} へ『祈り』を捧げた！ ${statLabel}(2T)！`,
        'buff'
      );
    }
  } else if (
    skill.healRatio ||
    skill.hasteAmount ||
    skill.selfHasteAmount ||
    skill.selfBuff ||
    skill.targetBuff ||
    skill.enemyAllDebuff
  ) {
    let anyOverhealed = false;
    const isSelfTargetSkill = skill.targetType === 'self';
    const isAssistTarget = skill.targetType === 'ally_all' || skill.targetType === 'ally_single' || isSelfTargetSkill;

    if (isAssistTarget && (skill.healRatio || skill.hasteAmount || skill.selfHasteAmount || skill.targetBuff || (isSelfTargetSkill && skill.selfBuff))) {
      for (const target of targets) {
        const effTarget = getEffectiveStats(target);
        target.maxHp = effTarget.maxHp;

        let healAmt = 0;
        let targetOverhealed = false;
        let targetOverhealCap = target.maxHp;
        if (skill.healRatio) {
          const rawHeal = Math.max(
            1,
            Math.round(target.maxHp * skill.healRatio + effActor.atk * (skill.healAtkScale || 0))
          );
          const healRes = applyHealToUnit(target, target.maxHp, rawHeal, actor);
          healAmt = healRes.heal;
          targetOverhealed = healRes.overhealed;
          targetOverhealCap = healRes.cap;
          if (targetOverhealed && healAmt > 0) anyOverhealed = true;
        }

        let hasteAmt = 0;
        if (skill.hasteAmount) {
          const totalHaste = skill.hasteAmount + effActor.extraSkillHaste;
          if (target.id !== actor.id) {
            hasteAmt = totalHaste;
            target.gauge = Math.min(145, target.gauge + hasteAmt);
          } else if (skill.targetType === 'ally_all' || skill.targetType === 'ally_single') {
            hasteAmt = totalHaste;
          }
        }
        if (skill.selfHasteAmount && target.id === actor.id) {
          hasteAmt += skill.selfHasteAmount;
        }

        const rawBuff = isSelfTargetSkill ? skill.selfBuff : skill.targetBuff;
        const buffToApply =
          rawBuff &&
          skill.id === 'fortress' &&
          target.id === actor.id &&
          actor.jobId === 'aegisknight'
            ? {
                ...rawBuff,
                name: '守護障壁(被ダメ-50% 残4T)',
                baseLabel: '守護障壁(被ダメ-50%)',
                turns: skill.selfGuardTurns || 4,
              }
            : rawBuff
            ? { ...rawBuff }
            : null;
        if (buffToApply) {
          const buffSourceKey = skill.isCopiedSkill
            ? `copied:${skill.name}:${buffToApply.type}`
            : skill.id;
          const buffRes = applyUnitBuff(target, buffToApply, buffSourceKey);
          if (target.id === actor.id && buffRes.applied && buffRes.buff) {
            justAppliedBuffs.add(buffRes.buff);
          }
        }

        impacts.push({
          targetId: target.id,
          targetName: target.name,
          heal: healAmt,
          overhealed: targetOverhealed,
          overhealCap: targetOverhealCap,
          haste: hasteAmt,
          buffName: buffToApply?.name || null,
        });
      }

      // 戦友の狼煙：味方対象のバフまたは回復スキル使用時、対象の味方と自分へ「次の攻撃ダメージ +2%/スタック」を付与
      if (
        (effActor.comradeBeaconBonus || 0) > 0 &&
        (skill.targetType === 'ally_all' || skill.targetType === 'ally_single') &&
        (skill.healRatio || skill.targetBuff || skill.hasteAmount)
      ) {
        const bBonus = effActor.comradeBeaconBonus;
        const recipients = new Map();
        for (const t of targets) {
          if (t && t.alive && t.hp > 0 && !t.isDoll) recipients.set(t.id, t);
        }
        if (actor.alive && actor.hp > 0) recipients.set(actor.id, actor);
        for (const rec of recipients.values()) {
          rec.nextAttackDmgBonus = Math.min(
            1.0,
            Number(((rec.nextAttackDmgBonus || 0) + bBonus).toFixed(4))
          );
          impacts.push({
            targetId: rec.id,
            targetName: rec.name,
            buffName: `🏮次攻撃+${Math.round(rec.nextAttackDmgBonus * 100)}%`,
          });
        }
        appendBattleLog(
          state,
          `🏮 [戦友の狼煙] ${actor.name}の支援に呼応し、対象と自身の次の攻撃ダメージ +${Math.round(
            bBonus * 100
          )}%！`,
          'buff'
        );
      }
    } else if (skill.selfBuff && actor.alive) {
      // 敵対象スキル（例：一閃・エイムショット・コピーした陽炎の斬撃など）に付随する自己バフを他の種別と重ねがけで付与
      const selfBuffKey = skill.isCopiedSkill
        ? `copied:${skill.name}:${skill.selfBuff.type}`
        : skill.id;
      const buffRes = applyUnitBuff(actor, skill.selfBuff, selfBuffKey);
      if (buffRes.applied && buffRes.buff) justAppliedBuffs.add(buffRes.buff);
      impacts.push({
        targetId: actor.id,
        targetName: actor.name,
        buffName: skill.selfBuff.name,
      });
    }

    if (skill.enemyAllDebuff) {
      const debuffKey = skill.enemyAllDebuff.buffKey || `${skill.id}_enemy_debuff`;
      const aliveEnemiesForDebuff = state.enemies.filter((e) => e.alive && e.hp > 0);
      for (const foe of aliveEnemiesForDebuff) {
        applyUnitBuff(foe, { ...skill.enemyAllDebuff }, debuffKey, { forceReplace: true });
        impacts.push({
          targetId: foe.id,
          targetName: foe.name,
          buffName: skill.enemyAllDebuff.name,
        });
      }
    }

    if (skill.id === 'double_act') {
      appendBattleLog(
        state,
        `⚡ ${actor.name}の『${skill.name}』！ SPD+35%(2T)＆行動ゲージ+${skill.selfHasteAmount || 30}加速し、即座にもう一度行動！！`,
        'buff'
      );
    } else if (skill.freeTurn) {
      appendBattleLog(
        state,
        `⚡ ${actor.name}の『${skill.name}』！ 攻撃力を高め、即座に連続行動！！`,
        'buff'
      );
    } else if (skill.id === 'arcana_mimic' && !skill.isCopiedSkill) {
      appendBattleLog(
        state,
        `🪞 ${actor.name}は『${skill.name}』を構えた！（被ダメ-40%・ヘイトUP・次に受けた敵の攻撃を威力+20%強化コピー！）`,
        'buff'
      );
    } else if (skill.id === 'mana_barrier') {
      appendBattleLog(
        state,
        `💠 ${actor.name}は『${skill.name}』を展開した！（被ダメ軽減＆次ターン早回し）`,
        'buff'
      );
    } else if (skill.id === 'fortress') {
      appendBattleLog(
        state,
        `🏰 ${actor.name}は『${skill.name}』を展開！ 味方全体に守護障壁${
          actor.jobId === 'aegisknight' ? '（自身は被ダメ軽減4T継続！）' : ''
        }を張った！`,
        'buff'
      );
    } else if (skill.id === 'smoke_guard') {
      appendBattleLog(
        state,
        `💨 ${actor.name}は『${skill.name}』を展開！（自身回避+25%→15%→5% ＆ 敵全体命中-25%→15%→5%）`,
        'buff'
      );
    } else if (skill.id === 'guard') {
      const guardSuffix =
        actor.jobId === 'aegisknight'
          ? '（被ダメ-50% 4T継続＆次ターン早回し）'
          : '（被ダメ軽減＆次ターン早回し）';
      appendBattleLog(state, `🛡️ ${actor.name}は『${skill.name}』で身構えた！${guardSuffix}`, 'buff');
    } else if (skill.id === 'aegis_taunt') {
      appendBattleLog(
        state,
        `⚜️ ${actor.name}は『${skill.name}』を発動！ 敵の攻撃を引きつけ完全無敵になった！`,
        'buff'
      );
    } else if (skill.id === 'issen') {
      appendBattleLog(
        state,
        `🗡️ ${actor.name}は『${skill.name}』の余勢で剣気を纏った！（ATK+25% 2T${
          actor.jobId === 'swordmaster' ? '／剣気集中でさらにATK+15%' : ''
        }）`,
        'buff'
      );
    } else if (!skill.isCopiedSkill) {
      appendBattleLog(
        state,
        `✨ ${actor.name}が『${skill.name}』を発動！${anyOverhealed ? '（オーバーヒール！）' : ''}`,
        'heal'
      );
    }
  }

  // 2.5. 召喚獣への加速・共鳴号令処理
  if (skill.summonHasteAmount || skill.summonBuff) {
    let mySummons = state.players.filter(
      (p) => p.isSummon && p.ownerId === actor.id && p.alive && p.hp > 0
    );
    if (mySummons.length === 0 && skill.id === 'summon_order') {
      const spawned = spawnSummonForOwner(state, actor, 'carbuncle');
      if (spawned?.unit) {
        mySummons = [spawned.unit];
        impacts.push({
          targetId: spawned.unit.id,
          targetName: spawned.unit.name,
          buffName: '✨緊急召喚!',
        });
      }
    }
    for (const su of mySummons) {
      let sHaste = 0;
      if (skill.summonHasteAmount) {
        sHaste = skill.summonHasteAmount;
        su.gauge = Math.min(150, su.gauge + sHaste);
      }
      if (skill.summonBuff) {
        applyUnitBuff(su, skill.summonBuff, skill.id);
      }
      impacts.push({
        targetId: su.id,
        targetName: su.name,
        haste: sHaste,
        buffName: skill.summonBuff?.name || null,
      });
    }
    if (skill.id === 'summon_order' && mySummons.length > 0) {
      const atkPct = Math.round((skill.summonBuff?.value || 0.45) * 100);
      appendBattleLog(
        state,
        `📣 ${actor.name}の『${skill.name}』！ 召喚獣全員のATK+${atkPct}% ＆ 行動ゲージ +${skill.summonHasteAmount} 加速！`,
        'buff'
      );
    }
  }

  // 2.6. 通常攻撃スキル発動時の誕生石の指輪シリーズ効果
  if (isBasicAttackSkill(skill.id) && actor.alive && actor.hp > 0 && !actor.isSummon) {
    applyBirthstoneRingEffects(state, actor, impacts, justAppliedBuffs);
  }

  // 2.8. 行動終了時のターンバフ経過 ＆ 奇術師のコピー技残ターン管理
  if (!skill.freeTurn) {
    actor.buffs = (actor.buffs || []).filter((b) => {
      if (
        b.persistentFloor ||
        b.type === 'guard' ||
        b.turnStartDecay ||
        b.type === 'invincible_taunt' ||
        b.type === 'invincible_shield' ||
        b.type === 'diamond_guard' ||
        b.clearOnOwnTurnStart ||
        b.type === 'mimic_copied' ||
        justAppliedBuffs.has(b)
      ) {
        return true;
      }
      if ((b.turns || 1) <= 1) {
        if (b.buffKey === 'ring_aquamarine') actor.aquamarineStacks = 0;
        return false;
      }
      b.turns -= 1;
      return true;
    });
  }

  if (actor.copiedSkill && (skill.isCopiedSkill || !skill.freeTurn)) {
    actor.copiedSkill.remainingTurns -= 1;
    if (actor.copiedSkill.remainingTurns <= 0) {
      const expiredName = actor.copiedSkill.name;
      actor.copiedSkill = null;
      actor.buffs = (actor.buffs || []).filter((b) => b.type !== 'mimic_copied');
      actor.cooldowns.arcana_mimic = SKILLS.arcana_mimic?.cooldown || 3;
      appendBattleLog(state, `🪞 ${actor.name}のコピー技『${expiredName}』の持続時間が終了した。`, 'system');
    } else {
      actor.buffs = (actor.buffs || []).filter((b) => b.type !== 'mimic_copied');
      actor.buffs.push({
        type: 'mimic_copied',
        name: `🪞 コピー:${actor.copiedSkill.name}(残${actor.copiedSkill.remainingTurns}T)`,
        turns: actor.copiedSkill.remainingTurns,
      });
    }
  }

  // 3. クールダウン設定（アルカナ・ミミックはコピー終了時にCTを付与するため待機発動時は即時設定しない）
  if (skill.cooldown > 0 && skill.id !== 'arcana_mimic') {
    actor.cooldowns[skill.id] = skill.cooldown;
  }

  // 3.5. 即興のダイス：ターン終了時、確率でいずれかのCT中スキルのCTが即座に完了する
  if (!skill.freeTurn && actor.alive && actor.hp > 0 && (effActor.improvDiceChance || 0) > 0) {
    const cdKeys = Object.keys(actor.cooldowns || {}).filter((k) => (actor.cooldowns[k] || 0) > 0);
    if (cdKeys.length > 0 && Math.random() < effActor.improvDiceChance) {
      const resetId = cdKeys[Math.floor(Math.random() * cdKeys.length)];
      delete actor.cooldowns[resetId];
      const resetName = SKILLS[resetId]?.name || resetId;
      impacts.push({
        targetId: actor.id,
        targetName: actor.name,
        buffName: `🎲CT完了:${resetName}`,
      });
      appendBattleLog(
        state,
        `🎲 [即興のダイス] ${actor.name}の『${resetName}』のクールダウンが即座に完了した！`,
        'buff'
      );
    }
  }

  // 4. 行動後ゲージ処理（残光の懐中時計 / 即時行動スキル / 双翼のフェザー / 奇術師判定 / 高コスト硬直）
  const afterglowGain =
    killsThisAction > 0 && (effActor.afterglowGauge || 0) > 0 && actor.alive && actor.hp > 0
      ? effActor.afterglowGauge * killsThisAction
      : 0;
  if (afterglowGain > 0) {
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      haste: afterglowGain,
      buffName: `⌚撃破加速+${afterglowGain}`,
    });
    appendBattleLog(
      state,
      `⌚ [残光の懐中時計] 撃破の余韻で ${actor.name} の行動ゲージが +${afterglowGain} 進んだ！`,
      'buff'
    );
  }

  let triggeredFeather = false;
  if (skill.freeTurn) {
    actor.freeTurnActive = true;
    if (skill.selfHasteAmount || afterglowGain > 0) {
      actor.gauge = Math.min(145, actor.gauge + (skill.selfHasteAmount || 0) + afterglowGain);
    }
  } else {
    let nextGauge = Math.max(-75, actor.gauge - (skill.gaugeCost ?? 100));
    if (afterglowGain > 0) {
      nextGauge += afterglowGain;
    }
    if (tarotBonusGauge > 0) {
      nextGauge += tarotBonusGauge;
    }
    if (skill.hasteAmount && (skill.targetType === 'ally_all' || targetId === actor.id)) {
      nextGauge += skill.hasteAmount + effActor.extraSkillHaste;
    }
    if (skill.randomPartyBonus && impacts.some((imp) => imp.haste === 35 && imp.targetId === actor.id)) {
      nextGauge += 35;
    }
    if (skill.partyHasteAmount) {
      nextGauge += skill.partyHasteAmount;
    }

    if (effActor.featherChance > 0 && Math.random() < effActor.featherChance) {
      nextGauge = Math.max(nextGauge, 50);
      triggeredFeather = true;
      appendBattleLog(state, `🪶 双翼のフェザー発動！ ${actor.name}の行動ゲージが50残った！`, 'buff');
    } else if (effActor.tricksterChance > 0 && Math.random() < effActor.tricksterChance) {
      nextGauge = Math.max(nextGauge, 45);
      appendBattleLog(
        state,
        `🃏 [運命のいたずら] ${actor.name}の行動ゲージが 45 残った！`,
        'buff'
      );
    }
    actor.gauge = Math.min(140, Math.max(-75, nextGauge));
  }

  const basicActionIds = new Set([
    ...BASIC_ATTACK_SKILL_IDS,
    'guard',
    'mana_barrier',
    'rear_pray',
  ]);
  const isSpecialSkill = !basicActionIds.has(skill.id);

  state.actionSeq += 1;
  state.lastActionEvent = {
    seq: state.actionSeq,
    actorId: actor.id,
    actorClientId: actor.clientId,
    actorName: actor.name,
    side: 'player',
    isSummonCall: Boolean(skill.summonKey),
    isCastRelease,
    skillId: skill.id,
    skillName: skill.name,
    sfx: anyCrit ? 'crit' : skill.sfx,
    impacts,
    triggeredFeather,
    statsDelta: {
      actorClientId: actor.clientId,
      damage: totalDamageDealt,
      maxDamage: maxSingleDamageDealt,
      skillUsed: isSpecialSkill ? 1 : 0,
      partyKills: killsThisAction,
    },
  };

  checkBattleOutcomeOrAdvance(state);
  return { ok: true, event: state.lastActionEvent };
}

function resolveActualTargets(state, actor, skill, targetId) {
  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);
  const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);

  switch (skill.targetType) {
    case 'self':
      return [actor];
    case 'enemy_all':
      return aliveEnemies;
    case 'ally_all':
      return alivePlayers;
    case 'enemy_single': {
      const found = aliveEnemies.find((e) => e.id === targetId);
      return found ? [found] : aliveEnemies.slice(0, 1);
    }
    case 'ally_single': {
      const found = alivePlayers.find((p) => p.id === targetId);
      if (found) return [found];
      return actor.alive && actor.hp > 0 ? [actor] : alivePlayers.slice(0, 1);
    }
    default:
      return [];
  }
}

/** 敵の攻撃を受けた（対象にされた）生存味方に『コピー待機』バフがあれば、その敵技を威力+20%強化して2T複製させる */
function tryCopyEnemyAttackOnTargets(state, enemyActor, targets, copyMeta, impacts = []) {
  if (!enemyActor || !copyMeta || !Array.isArray(targets)) return;
  for (const t of targets) {
    if (!t || !t.alive || t.hp <= 0 || t.isSummon) continue;
    const hasWait = (t.buffs || []).some((b) => b.type === 'mimic_wait');
    if (!hasWait) continue;

    const boostedPower = Number(((copyMeta.power ?? 1.0) * 1.2).toFixed(2));
    const copied = {
      name: copyMeta.name || '敵の攻撃',
      icon: copyMeta.icon || enemyActor.icon || '⚔️',
      targetType: copyMeta.targetType || 'enemy_single',
      power: boostedPower,
      delayAmount: copyMeta.delayAmount || 0,
      selfBuff: copyMeta.selfBuff ? { ...copyMeta.selfBuff } : null,
      gaugeCost: 95,
      sfx: copyMeta.sfx || 'attack',
      sourceEnemyName: enemyActor.name || 'エネミー',
      remainingTurns: 2,
    };
    t.copiedSkill = copied;
    t.buffs = (t.buffs || []).filter((b) => b.type !== 'mimic_wait' && b.type !== 'mimic_copied');
    t.buffs.push({
      type: 'mimic_copied',
      name: `🪞 コピー:${copied.name}(残2T)`,
      turns: 2,
    });
    impacts.push({
      targetId: t.id,
      targetName: t.name,
      buffName: `🪞 強化コピー:${copied.name}`,
    });
    appendBattleLog(
      state,
      `🪞 ${t.name}は ${enemyActor.name}の『${copied.name}』を威力+20%強化(ATK×${boostedPower.toFixed(
        2
      )})して複製した！（2ターン発動可能！）`,
      'buff'
    );
  }
}

/**
 * 現在手番の敵AI行動を1回実行する（ホスト側でタイマー経由で呼び出し）
 */
export function executeEnemyTurn(state) {
  if (state.phase !== 'battle') return null;

  const actor = state.enemies.find((e) => e.id === state.activeUnitId && e.alive);
  if (!actor) return null;

  const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
  if (alivePlayers.length === 0) return null;

  const impacts = [];
  // ターン開始時の猛毒（持続ダメージ）判定：毒ダメージを先に受け、倒れたら攻撃せず終了
  const activePoisons = (actor.buffs || []).filter(
    (b) => b.type === 'poison' && (Number(b.dotDamage) || 0) > 0
  );
  if (activePoisons.length > 0) {
    let poisonDamageTotal = 0;
    for (const pb of activePoisons) {
      poisonDamageTotal += Math.max(1, Math.round(Number(pb.dotDamage) || 0));
    }
    actor.buffs = (actor.buffs || []).flatMap((b) => {
      if (b.type !== 'poison') return [b];
      const rem = Math.floor(Number(b.turns) || 1);
      if (rem <= 1) return [];
      const nextTurns = rem - 1;
      const nextName = b.baseLabel ? `${b.baseLabel} 残${nextTurns}T` : b.name;
      return [{ ...b, turns: nextTurns, name: nextName }];
    });
    actor.hp = Math.max(0, actor.hp - poisonDamageTotal);
    const poisonDefeated = actor.hp <= 0;
    if (poisonDefeated) {
      actor.alive = false;
      actor.gauge = 0;
      actor.isCharging = false;
      actor.counterStance = false;
      state.runStats.kills += 1;
    }
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      damage: poisonDamageTotal,
      isPoisonTick: true,
      defeated: poisonDefeated,
    });
    appendBattleLog(
      state,
      `☠️ ${actor.name}は猛毒により ${poisonDamageTotal} の持続ダメージを受けた！`,
      'player'
    );
    if (poisonDefeated) {
      appendBattleLog(state, `✨ 猛毒の侵食で ${actor.name} を撃破した！`, 'kill');
      applyPartyEnemyDefeatGrowth(state, impacts, 1);
      state.actionSeq += 1;
      state.lastActionEvent = {
        seq: state.actionSeq,
        actorId: actor.id,
        actorName: actor.name,
        side: 'enemy',
        skillName: '☠️ 猛毒の侵食',
        sfx: 'attack',
        impacts,
        statsDelta: null,
      };
      checkBattleOutcomeOrAdvance(state);
      return state.lastActionEvent;
    }
  }

  actor.aiTurnCount = (actor.aiTurnCount || 0) + 1;
  actor.delayStacks = 0;
  actor.counterStance = false;
  const effEnemy = getEffectiveStats(actor);
  let actionName = '体当たり';
  let sfx = 'enemy_hit';
  const aliveEnemyCount = state.enemies.filter((e) => e.alive && e.hp > 0).length;

  const tryResistPlayerDelay = (target) => {
    const resist = getEffectiveStats(target).debuffResist || 0;
    if (resist > 0 && Math.random() < resist) {
      appendBattleLog(
        state,
        `🟣 [アメジストの指輪] ${target.name}はゲージ遅延デバフを抵抗した！`,
        'buff'
      );
      return true;
    }
    return false;
  };

  if (actor.isCharging) {
    actor.isCharging = false;
    sfx = 'heavy';
    if (actor.isBoss) {
      actionName = '時空崩壊ブレス';
      for (const target of alivePlayers) {
        const dmg = applyDamageToPlayer(target, effEnemy.atk * 1.65, effEnemy.accuracy, {
          isChargeAttack: true,
          attacker: actor,
          state,
          impacts,
        });
        let delayApplied = 0;
        if (!dmg.evaded && !dmg.invincible && target.alive && !tryResistPlayerDelay(target)) {
          delayApplied = 20;
          target.gauge = Math.max(0, target.gauge - delayApplied);
        }
        impacts.push({
          targetId: target.id,
          targetName: target.name,
          damage: dmg.damage,
          guarded: dmg.guarded,
          evaded: dmg.evaded,
          invincible: Boolean(dmg.invincible),
          survivedBy: dmg.survivedBy || null,
          delay: delayApplied,
          defeated: !target.alive,
        });
      }
      const detailText = impacts
        .filter((i) => !i.thornCounter && !i.buffName)
        .map((i) =>
          i.invincible
            ? `${i.targetName}:無敵(0)`
            : i.evaded
            ? `${i.targetName}:回避`
            : `${i.targetName}に ${i.damage}ダメージ${i.guarded ? '(軽減)' : ''}`
        )
        .join(' / ');
      appendBattleLog(
        state,
        `🐉 ${actor.name}の超必殺『${actionName}』！！ ${detailText}`,
        'danger'
      );
      tryCopyEnemyAttackOnTargets(
        state,
        actor,
        alivePlayers,
        { name: actionName, icon: '🐉', targetType: 'enemy_all', power: 1.65, delayAmount: 20, sfx: 'heavy' },
        impacts
      );
    } else {
      actionName = 'メガトン粉砕撃';
      const target = pickWeightedPlayerTarget(alivePlayers);
      const dmg = applyDamageToPlayer(target, effEnemy.atk * 1.85, effEnemy.accuracy, {
        isChargeAttack: true,
        attacker: actor,
        state,
        impacts,
      });
      if (dmg.invincible) sfx = 'guard';
      else if (dmg.evaded) sfx = 'evade';
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg.damage,
        guarded: dmg.guarded,
        evaded: dmg.evaded,
        invincible: Boolean(dmg.invincible),
        survivedBy: dmg.survivedBy || null,
        defeated: !target.alive,
      });
      if (dmg.invincible) {
        appendBattleLog(
          state,
          `🛡️ ${target.name} は無敵の聖盾で ${actor.name}の『${actionName}』を無効化した！(0ダメージ)`,
          'buff'
        );
      } else if (dmg.evaded) {
        appendBattleLog(
          state,
          `💨 ${target.name} は ${actor.name}の『${actionName}』を華麗に回避した！`,
          'buff'
        );
      } else {
        appendBattleLog(
          state,
          `🗿 ${actor.name}の『${actionName}』！ ${target.name}に ${dmg.damage} ダメージ！${dmg.guarded ? '（軽減！）' : ''}`,
          'danger'
        );
      }
      tryCopyEnemyAttackOnTargets(
        state,
        actor,
        [target],
        { name: actionName, icon: '🗿', targetType: 'enemy_single', power: 1.85, sfx: 'heavy' },
        impacts
      );
    }
  } else if (actor.isBoss && actor.aiTurnCount % 3 === 2) {
    actor.isCharging = true;
    actionName = '時空崩壊チャージ';
    sfx = 'charge';
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      buffName: '⚠次ターン超全体攻撃',
    });
    appendBattleLog(
      state,
      `⚠️ ${actor.name}が強大な魔力を溜め始めた！ 遅延スキルかガードで備えよう！`,
      'danger'
    );
  } else if (actor.enemyKey === 'golem' && actor.aiTurnCount % 2 === 1) {
    actor.isCharging = true;
    actionName = '怪力チャージ';
    sfx = 'charge';
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      buffName: '⚠強撃チャージ中',
    });
    appendBattleLog(
      state,
      `⚠️ ${actor.name}が大きく腕を振り上げた！（次の手番に強攻撃！）`,
      'danger'
    );
  } else if (
    (actor.enemyKey === 'thorn_knight' || actor.enemyKey === 'mirror_golem') &&
    actor.aiTurnCount % 2 === 1
  ) {
    actor.counterStance = true;
    actionName = actor.enemyKey === 'mirror_golem' ? '鏡面反撃の構え' : '棘の反撃態勢';
    sfx = 'guard';
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      buffName: '⚔️反撃態勢(攻撃者へ反撃)',
    });
    appendBattleLog(
      state,
      `⚠️ ${actor.icon} ${actor.name}は『${actionName}』に入った！（次の手番まで直接攻撃した相手へ反撃！）`,
      'danger'
    );
  } else if (
    actor.enemyKey === 'goblin_summoner' &&
    aliveEnemyCount < 4 &&
    actor.aiTurnCount % 2 === 1
  ) {
    const summoned = spawnReinforcementEnemy(state, 'goblin_minion');
    if (summoned) {
      actionName = '増援召喚';
      sfx = 'summon';
      impacts.push({
        targetId: summoned.id,
        targetName: summoned.name,
        buffName: '📣増援出現!',
      });
      appendBattleLog(
        state,
        `🧙 ${actor.name}は『${actionName}』を唱えた！ ${summoned.icon} ${summoned.name}（HP ${summoned.maxHp}）が戦場に現れた！`,
        'enemy'
      );
    }
  } else if (
    actor.enemyKey === 'slime_mother' &&
    aliveEnemyCount < 4 &&
    actor.hp > Math.max(12, Math.round(actor.maxHp * 0.20)) &&
    actor.aiTurnCount % 2 === 1
  ) {
    const splitCost = Math.max(1, Math.round(actor.hp * 0.12));
    actor.hp = Math.max(1, actor.hp - splitCost);
    const summoned = spawnReinforcementEnemy(state, 'mini_slime');
    if (summoned) {
      actionName = '分裂増殖';
      sfx = 'summon';
      impacts.push({
        targetId: summoned.id,
        targetName: summoned.name,
        buffName: '🫧分裂出現!',
      });
      appendBattleLog(
        state,
        `🫧 ${actor.name}は自身の体力を分け与えて『${actionName}』した！ ${summoned.icon} ${summoned.name}（HP ${summoned.maxHp}）が誕生！`,
        'enemy'
      );
    }
  } else if (
    actor.enemyKey === 'wisp' &&
    state.enemies.filter((e) => e.alive).length > 1 &&
    Math.random() < 0.55
  ) {
    const allies = state.enemies.filter((e) => e.alive && e.id !== actor.id);
    const ally = pickRandomTarget(allies);
    actionName = 'クイックヘイスト';
    sfx = 'buff';
    ally.gauge = Math.min(130, ally.gauge + 45);
    impacts.push({
      targetId: ally.id,
      targetName: ally.name,
      haste: 45,
      buffName: 'ゲージ+45',
    });
    appendBattleLog(
      state,
      `💠 ${actor.name}の『${actionName}』！ ${ally.name}の行動ゲージが +45 加速した！`,
      'enemy'
    );
  } else if (
    actor.enemyKey === 'lifesprout' &&
    state.enemies.some((e) => e.alive && e.hp > 0 && e.hp < e.maxHp * 0.92) &&
    (actor.hp < actor.maxHp * 0.65 ? Math.random() < 0.78 : Math.random() < 0.62)
  ) {
    const hurtEnemies = state.enemies
      .filter((e) => e.alive && e.hp > 0 && e.hp < e.maxHp)
      .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp);
    const ally = hurtEnemies[0] || actor;
    actionName = '癒やしの波動';
    sfx = 'heal';
    const healUses = actor.healUseCount || 0;
    // 膠着・詰み防止のため、回復率を抑えつつ4回目以降は緩やかに回復量が低下する
    const fatigueMul = Math.max(0.4, 1 - Math.max(0, healUses - 2) * 0.15);
    const effAlly = getEffectiveStats(ally);
    const healTakenMul = effAlly.healTakenMul ?? 1.0;
    const baseHeal = Math.max(5, ally.maxHp * 0.15 * fatigueMul);
    const healAmt = Math.max(1, Math.round(baseHeal * healTakenMul));
    actor.healUseCount = healUses + 1;
    ally.hp = Math.min(ally.maxHp, ally.hp + healAmt);
    impacts.push({
      targetId: ally.id,
      targetName: ally.name,
      heal: healAmt,
      buffName: `HP+${healAmt}`,
    });
    const debuffSuffix = healTakenMul < 1 ? '（呪詛により回復低下）' : '';
    appendBattleLog(
      state,
      `🌱 ${actor.name}の『${actionName}』！ ${ally.name} のHPが ${healAmt} 回復した！${
        fatigueMul < 1 ? '（疲労により回復量低下）' : ''
      }${debuffSuffix}`,
      'enemy'
    );
  } else if (actor.enemyKey === 'mirage' && Math.random() < 0.45) {
    actionName = '陽炎の斬撃';
    applyUnitBuff(
      actor,
      { type: 'evade_up', name: '陽炎(回避+15%)', value: 0.15, turns: 2 },
      'mirage_haze'
    );
    const target = pickWeightedPlayerTarget(alivePlayers);
    const dmg = applyDamageToPlayer(target, effEnemy.atk * 1.0, effEnemy.accuracy, {
      isChargeAttack: false,
      attacker: actor,
      state,
      impacts,
    });
    if (dmg.invincible) sfx = 'guard';
    else if (dmg.evaded) sfx = 'evade';
    impacts.push({
      targetId: target.id,
      targetName: target.name,
      damage: dmg.damage,
      guarded: dmg.guarded,
      evaded: dmg.evaded,
      invincible: Boolean(dmg.invincible),
      survivedBy: dmg.survivedBy || null,
      defeated: !target.alive,
    });
    if (dmg.invincible) {
      appendBattleLog(
        state,
        `🛡️ ${target.name} は無敵の聖盾で ${actor.name}の『${actionName}』を無効化した！（${actor.name}は陽炎を纏い回避+15%）`,
        'buff'
      );
    } else if (dmg.evaded) {
      appendBattleLog(
        state,
        `💨 ${target.name} は ${actor.name}の『${actionName}』を回避した！（${actor.name}は陽炎を纏い回避+15%）`,
        'buff'
      );
    } else {
      appendBattleLog(
        state,
        `🦋 ${actor.name}の『${actionName}』！ ${target.name}に ${dmg.damage} ダメージ！${
          dmg.guarded ? '（軽減！）' : ''
        }（さらに回避+15%）`,
        'enemy'
      );
    }
    tryCopyEnemyAttackOnTargets(
      state,
      actor,
      [target],
      {
        name: actionName,
        icon: '🦋',
        targetType: 'enemy_single',
        power: 1.0,
        selfBuff: { type: 'evade_up', name: '陽炎(回避+15%)', value: 0.15, turns: 2 },
        sfx: 'attack',
      },
      impacts
    );
  } else if (actor.isBoss && Math.random() < 0.4) {
    actionName = 'クロノテイル';
    sfx = 'enemy_hit';
    for (const target of alivePlayers) {
      const dmg = applyDamageToPlayer(target, effEnemy.atk * 0.9, effEnemy.accuracy, {
        isChargeAttack: false,
        attacker: actor,
        state,
        impacts,
      });
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg.damage,
        guarded: dmg.guarded,
        evaded: dmg.evaded,
        invincible: Boolean(dmg.invincible),
        survivedBy: dmg.survivedBy || null,
        defeated: !target.alive,
      });
    }
    const detailText = impacts
      .filter((i) => !i.thornCounter && !i.buffName)
      .map((i) =>
        i.invincible
          ? `${i.targetName}:無敵(0)`
          : i.evaded
          ? `${i.targetName}:回避`
          : `${i.targetName}に ${i.damage}ダメージ${i.guarded ? '(軽減)' : ''}`
      )
      .join(' / ');
    appendBattleLog(
      state,
      `🐉 ${actor.name}の『${actionName}』！ ${detailText}`,
      'enemy'
    );
    tryCopyEnemyAttackOnTargets(
      state,
      actor,
      alivePlayers,
      { name: actionName, icon: '🐉', targetType: 'enemy_all', power: 0.9, sfx: 'enemy_hit' },
      impacts
    );
  } else {
    const target = pickWeightedPlayerTarget(alivePlayers);
    const isSlimeSlow = actor.enemyKey === 'slime' && Math.random() < 0.4;
    actionName = isSlimeSlow
      ? 'ねばねば弾'
      : actor.enemyKey === 'goblin'
      ? '俊足斬り'
      : actor.enemyKey === 'lifesprout'
      ? '茨の鞭'
      : actor.enemyKey === 'mirage'
      ? '幻影斬り'
      : actor.enemyKey === 'thorn_knight'
      ? '棘の突き'
      : actor.enemyKey === 'mirror_golem'
      ? '鏡面の一撃'
      : actor.enemyKey === 'goblin_summoner'
      ? '魔導の杖撃'
      : actor.enemyKey === 'slime_mother'
      ? '大粘液プレス'
      : actor.enemyKey === 'goblin_minion'
      ? '小太刀斬り'
      : actor.enemyKey === 'mini_slime'
      ? 'ぷよぷよ体当たり'
      : 'クロノクロー';
    const dmg = applyDamageToPlayer(
      target,
      effEnemy.atk * (isSlimeSlow ? 0.85 : 1.0),
      effEnemy.accuracy,
      {
        isChargeAttack: false,
        attacker: actor,
        state,
        impacts,
      }
    );
    if (dmg.invincible) sfx = 'guard';
    else if (dmg.evaded) sfx = 'evade';
    let delayVal = 0;
    if (!dmg.evaded && !dmg.invincible && isSlimeSlow && target.alive && !tryResistPlayerDelay(target)) {
      delayVal = 20;
      target.gauge = Math.max(0, target.gauge - delayVal);
    }
    impacts.push({
      targetId: target.id,
      targetName: target.name,
      damage: dmg.damage,
      guarded: dmg.guarded,
      evaded: dmg.evaded,
      invincible: Boolean(dmg.invincible),
      survivedBy: dmg.survivedBy || null,
      delay: delayVal,
      defeated: !target.alive,
    });
    if (dmg.invincible) {
      appendBattleLog(
        state,
        `🛡️ ${target.name} は無敵の聖盾で ${actor.name}の『${actionName}』を完全に防いだ！(0ダメージ)`,
        'buff'
      );
    } else if (dmg.evaded) {
      appendBattleLog(
        state,
        `💨 ${target.name} は ${actor.name}の『${actionName}』を華麗に回避した！`,
        'buff'
      );
    } else {
      appendBattleLog(
        state,
        `${actor.icon} ${actor.name}の『${actionName}』！ ${target.name}に ${dmg.damage} ダメージ！${dmg.guarded ? '（軽減！）' : ''}${delayVal ? ' (ゲージ-20)' : ''}`,
        'enemy'
      );
    }
    tryCopyEnemyAttackOnTargets(
      state,
      actor,
      [target],
      {
        name: actionName,
        icon: actor.icon || '⚔️',
        targetType: 'enemy_single',
        power: isSlimeSlow ? 0.85 : 1.0,
        delayAmount: isSlimeSlow ? 20 : 0,
        sfx: isSlimeSlow ? 'delay' : 'attack',
      },
      impacts
    );
  }

  for (const imp of impacts) {
    if (imp.defeated && !imp.thornCounter) {
      appendBattleLog(state, `💫 ${imp.targetName} は戦闘不能になった…！`, 'danger');
    }
  }

  if (actor.alive) {
    actor.gauge = Math.max(0, actor.gauge - (actor.isCharging ? 85 : 100));
    if (actor.buffs && actor.buffs.length > 0) {
      actor.buffs = actor.buffs.flatMap((b) => {
        if (!b.turnEndDecay) return [b];
        const rem = Math.floor(Number(b.turns) || 1);
        if (rem <= 1) return [];
        const nextTurns = rem - 1;
        if (Array.isArray(b.accSteps) && b.accSteps.length > 0) {
          const totalSteps = b.accSteps.length;
          const stepIdx = Math.min(totalSteps - 1, Math.max(0, totalSteps - nextTurns));
          const nextAcc = Number(b.accSteps[stepIdx]) || 0;
          const nextPct = Math.round(nextAcc * 100);
          const prefix = b.stepLabelPrefix || '煙幕';
          return [
            {
              ...b,
              value: nextAcc,
              turns: nextTurns,
              name: `${prefix}(命中-${nextPct}% 残${nextTurns}T)`,
            },
          ];
        }
        const nextName = b.baseLabel ? `${b.baseLabel} 残${nextTurns}T` : b.name;
        return [{ ...b, turns: nextTurns, name: nextName }];
      });
    }
  }

  state.actionSeq += 1;
  state.lastActionEvent = {
    seq: state.actionSeq,
    actorId: actor.id,
    actorName: actor.name,
    side: 'enemy',
    skillName: actionName,
    sfx,
    impacts,
    statsDelta: null,
  };

  if (
    state.players.some((p) => p.alive && p.hp > 0) &&
    state.enemies.some((e) => e.alive && e.hp > 0)
  ) {
    advanceAdaptiveScalingInBattle(state);
  }

  checkBattleOutcomeOrAdvance(state);
  return state.lastActionEvent;
}

/**
 * 現在手番の召喚獣AI行動を1回実行する（ホスト側でタイマー経由で呼び出し）
 */
export function executeSummonTurn(state) {
  if (state.phase !== 'battle') return null;

  const actor = state.players.find(
    (p) => p.id === state.activeUnitId && p.isSummon && p.alive && p.hp > 0
  );
  if (!actor) return null;

  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);
  if (aliveEnemies.length === 0) return null;

  const effActor = getEffectiveStats(actor);
  const impacts = [];
  let totalDamageDealt = 0;
  let maxSingleDamageDealt = 0;
  let killsThisAction = 0;
  let anyCrit = false;

  let actionName = 'ルビーフラッシュ';
  let sfx = 'attack';
  let power = 0.95;
  let bonusCritRate = 0;
  let delayAmount = 0;
  let targets = [];
  let carbuncleHealAlly = false;

  if (actor.summonKey === 'ifrit') {
    sfx = 'heavy';
    if (Math.random() < 0.5) {
      actionName = '地獄の業火';
      power = 1.7;
      targets = aliveEnemies;
    } else {
      actionName = 'クリムゾンフレイム';
      power = 2.6;
      targets = [pickRandomTarget(aliveEnemies)];
    }
  } else if (actor.summonKey === 'fenrir') {
    actionName = '疾風連牙';
    sfx = 'delay';
    power = 1.85;
    bonusCritRate = 0.4;
    delayAmount = 45;
    // 最も行動が近い（ゲージが高い）敵を優先して遅延させる
    const fastestEnemy = aliveEnemies.slice().sort((a, b) => b.gauge - a.gauge)[0];
    targets = fastestEnemy ? [fastestEnemy] : [];
  } else {
    carbuncleHealAlly = true;
    targets = [pickRandomTarget(aliveEnemies)];
  }

  const totalCritRate = Math.min(0.95, effActor.critRate + bonusCritRate);

  for (const target of targets) {
    const effTarget = getEffectiveStats(target);
    const hitChance = resolveHitChance(effActor.accuracy ?? 1.0, effTarget.evadeRate || 0);
    if (Math.random() >= hitChance) {
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: 0,
        missed: true,
        hitChance,
      });
      appendBattleLog(
        state,
        `💨 ${actor.icon} [召喚] ${actor.name}の『${actionName}』！ しかし ${target.name} にかわされた！`,
        'normal'
      );
      continue;
    }

    const isCrit = Math.random() < totalCritRate;
    if (isCrit) anyCrit = true;

    const variance = 0.94 + Math.random() * 0.12;
    let rawDmg = effActor.atk * power * variance;
    if (isCrit) rawDmg *= effActor.critDmg;

    const dmg = Math.max(1, Math.round(rawDmg));
    target.hp = Math.max(0, target.hp - dmg);
    totalDamageDealt += dmg;
    if (dmg > maxSingleDamageDealt) maxSingleDamageDealt = dmg;

    const delayRes =
      delayAmount > 0 && target.hp > 0
        ? applyDelayWithDecay(target, delayAmount)
        : { appliedDelay: 0, rawDelay: 0, decayPct: 100, resisted: false };
    const appliedDelay = delayRes.appliedDelay;

    let defeated = false;
    if (target.hp <= 0 && target.alive) {
      target.alive = false;
      target.gauge = 0;
      target.isCharging = false;
      target.counterStance = false;
      defeated = true;
      killsThisAction += 1;
      state.runStats.kills += 1;
    }

    impacts.push({
      targetId: target.id,
      targetName: target.name,
      damage: dmg,
      isCrit,
      delay: appliedDelay,
      delayDecayPct: delayRes.decayPct,
      delayResisted: delayRes.resisted,
      defeated,
    });

    const critText = isCrit ? '【CRITICAL!】' : '';
    const delayText = delayRes.resisted
      ? ' (遅延耐性により無効!)'
      : appliedDelay > 0
      ? delayRes.decayPct < 100
        ? ` (ゲージ-${appliedDelay} / 耐性${delayRes.decayPct}%)`
        : ` (ゲージ-${appliedDelay})`
      : '';
    appendBattleLog(
      state,
      `${actor.icon} [召喚] ${actor.name}の『${actionName}』！ ${target.name}に ${dmg} ダメージ！${critText}${delayText}`,
      isCrit ? 'crit' : 'player'
    );
    if (defeated) {
      appendBattleLog(state, `✨ ${target.name} を撃破した！`, 'kill');
    }

    // 反撃態勢中の敵に召喚獣が直接攻撃を当てた場合も反撃を受ける
    if (target.alive && target.hp > 0 && target.counterStance && actor.alive && actor.hp > 0) {
      triggerEnemyCounterIfActive(state, target, actor, impacts);
    }
  }

  // 絆の首輪：召喚獣の攻撃ヒット時に保有者をHP回復
  if (totalDamageDealt > 0) {
    triggerBondCollarHeal(state, actor, impacts);
  }

  // パーティ撃破連動のラン内累積成長（召喚獣による撃破もカウント）
  if (killsThisAction > 0) {
    applyPartyEnemyDefeatGrowth(state, impacts, killsThisAction);
  }

  // カーバンクルは攻撃後に最も傷ついた味方を召喚定義の healRatio 分（召喚士16% / ペンダント12%）癒やす
  if (carbuncleHealAlly && actor.alive && actor.hp > 0) {
    const healRatio = SUMMONS[actor.summonKey]?.healRatio ?? 0.15;
    const hurtAllies = state.players.filter(
      (p) => p.alive && p.hp > 0 && !p.unhealable && p.hp < getEffectiveStats(p).maxHp
    );
    if (hurtAllies.length > 0) {
      hurtAllies.sort((a, b) => a.hp / getEffectiveStats(a).maxHp - b.hp / getEffectiveStats(b).maxHp);
      const ally = hurtAllies[0];
      const effAlly = getEffectiveStats(ally);
      ally.maxHp = effAlly.maxHp;
      const healRes = applyHealToUnit(
        ally,
        effAlly.maxHp,
        Math.max(1, Math.round(effAlly.maxHp * healRatio)),
        actor
      );
      const healAmt = healRes.heal;
      if (healAmt > 0) {
        impacts.push({
          targetId: ally.id,
          targetName: ally.name,
          heal: healAmt,
        });
        appendBattleLog(
          state,
          `🦊 ${actor.name}の癒やしの光！ ${ally.name}のHPが ${healAmt} 回復した！`,
          'heal'
        );
      }
    }
  }

  actor.buffs = (actor.buffs || []).flatMap((b) => {
    if (
      b.persistentFloor ||
      b.type === 'guard' ||
      b.type === 'invincible_taunt' ||
      b.type === 'invincible_shield' ||
      b.type === 'mimic_copied'
    ) {
      return [b];
    }
    if ((b.turns || 1) <= 1) return [];
    return [{ ...b, turns: b.turns - 1 }];
  });

  if (actor.alive) {
    actor.gauge = Math.min(140, Math.max(0, actor.gauge - 100));
  }

  state.actionSeq += 1;
  state.lastActionEvent = {
    seq: state.actionSeq,
    actorId: actor.id,
    actorClientId: actor.ownerClientId || null,
    actorName: actor.name,
    side: 'player',
    isSummonAction: true,
    skillName: actionName,
    sfx: anyCrit ? 'crit' : sfx,
    impacts,
    statsDelta: {
      actorClientId: actor.ownerClientId || null,
      damage: totalDamageDealt,
      maxDamage: maxSingleDamageDealt,
      skillUsed: 0,
      partyKills: killsThisAction,
    },
  };

  checkBattleOutcomeOrAdvance(state);
  return state.lastActionEvent;
}

function pickRandomTarget(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** 挑発バフを保持しているか判定 */
function hasTauntBuff(player) {
  return (player?.buffs || []).some((b) => b.taunt || b.type === 'invincible_taunt');
}

/** 無敵バフを保持しているか判定 */
function hasInvincibleBuff(player) {
  return (player?.buffs || []).some(
    (b) => b.invincible || b.type === 'invincible_taunt' || b.type === 'invincible_shield'
  );
}

/** 挑発バフ（確定ターゲット引きつけ）・身代わり人形・ミミック待機（ヘイトUP）・騎士の挑発特性（2倍）を考慮したターゲット選出 */
function pickWeightedPlayerTarget(alivePlayers) {
  const tauntingPlayers = alivePlayers.filter((p) => hasTauntBuff(p));
  const pool = tauntingPlayers.length > 0 ? tauntingPlayers : alivePlayers;
  let totalWeight = 0;
  const weights = pool.map((p) => {
    const baseW =
      p.tauntWeight > 0
        ? Number(p.tauntWeight)
        : p.jobId === 'aegisknight'
        ? 2.0
        : 1.0;
    const buffBonus = (p.buffs || []).reduce(
      (sum, b) => sum + (Number(b.tauntWeightBonus) || 0),
      0
    );
    const w = Math.max(0.1, baseW + buffBonus);
    totalWeight += w;
    return w;
  });
  let r = Math.random() * totalWeight;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

function applyDamageToPlayer(player, rawAtk, attackerAccuracy = 1.0, opts = {}) {
  const effP = getEffectiveStats(player);

  const triggerThornSealIfApplicable = () => {
    if ((effP.thornSealRatio || 0) <= 0) return;
    const attacker = opts.attacker;
    if (!attacker || attacker.side !== 'enemy' || !attacker.alive || attacker.hp <= 0) return;
    const thornDmg = Math.max(1, Math.round(effP.maxHp * effP.thornSealRatio));
    attacker.hp = Math.max(0, attacker.hp - thornDmg);
    let thornDefeated = false;
    if (attacker.hp <= 0 && attacker.alive) {
      attacker.alive = false;
      attacker.gauge = 0;
      attacker.isCharging = false;
      attacker.counterStance = false;
      thornDefeated = true;
      if (opts.state?.runStats) {
        opts.state.runStats.kills += 1;
      }
    }
    if (Array.isArray(opts.impacts)) {
      opts.impacts.push({
        targetId: attacker.id,
        targetName: attacker.name,
        damage: thornDmg,
        thornCounter: true,
        defeated: thornDefeated,
      });
    }
    if (opts.state) {
      appendBattleLog(
        opts.state,
        `🌹 [棘の聖印] ${player.name}の聖印が反撃！ ${attacker.name}に ${thornDmg} の固定ダメージ！`,
        'player'
      );
      if (thornDefeated) {
        appendBattleLog(opts.state, `✨ ${attacker.name} を棘の聖印の反撃で撃破した！`, 'kill');
        applyPartyEnemyDefeatGrowth(opts.state, opts.impacts, 1);
      }
    }
  };

  if (hasInvincibleBuff(player)) {
    triggerThornSealIfApplicable();
    return { damage: 0, guarded: true, evaded: false, invincible: true, survivedBy: null };
  }

  const hitChance = resolveHitChance(attackerAccuracy, effP.rawEvadeRate ?? effP.evadeRate ?? 0);
  const effectiveEvade = 1 - hitChance;
  if (Math.random() < effectiveEvade) {
    // 陽炎のマント：回避するたびゲージ+2＆次の攻撃の会心威力+3%（最大3重複・スタックごとに加算）
    if ((effP.mirageMantleCnt || 0) > 0 && !player.isSummon) {
      const cnt = effP.mirageMantleCnt;
      const gaugeGain = 2 * cnt;
      player.gauge = Math.min(150, (player.gauge || 0) + gaugeGain);
      player.mirageDodgeStacks = Math.min(3, (player.mirageDodgeStacks || 0) + 1);
      player.mirageCritDmgBonus = Number((player.mirageDodgeStacks * 0.03 * cnt).toFixed(4));
      const pct = Math.round(player.mirageCritDmgBonus * 100);
      if (Array.isArray(opts.impacts)) {
        opts.impacts.push({
          targetId: player.id,
          targetName: player.name,
          haste: gaugeGain,
          buffName: `🧥陽炎×${player.mirageDodgeStacks}(会心威力+${pct}%)`,
        });
      }
      if (opts.state) {
        appendBattleLog(
          opts.state,
          `🧥 [陽炎のマント] 回避反発！ ${player.name}のゲージ+${gaugeGain} ＆ 次の攻撃の会心威力+${pct}%（${player.mirageDodgeStacks}/3重複）！`,
          'buff'
        );
      }
    }
    return { damage: 0, guarded: false, evaded: true, survivedBy: null };
  }

  const variance = 0.92 + Math.random() * 0.16;
  const guardMul = effP.guardMul ?? 1.0;
  const hasGuard = (effP.guardDmgReduction || 0) > 0;
  const passiveMul = 1 - (effP.passiveDmgReduction || 0);
  const chargeMul =
    opts.isChargeAttack && (effP.chargeDmgReduction || 0) > 0
      ? Math.max(0.2, 1 - effP.chargeDmgReduction)
      : 1.0;
  const isReduced = hasGuard || (effP.passiveDmgReduction || 0) > 0 || chargeMul < 1;

  const damage = Math.max(1, Math.round(rawAtk * variance * guardMul * passiveMul * chargeMul));
  player.hp = Math.max(0, player.hp - damage);

  let survivedBy = null;
  if (player.hp <= 0) {
    // 3層食いしばり判定（1:狂戦士固有 -> 2:身代わりの藁人形 -> 3:背水の護符）
    if (!player.isSummon && JOBS[player.jobId]?.hasFloorGuts && !player.berserkerGutsUsed) {
      player.berserkerGutsUsed = true;
      player.hp = 1;
      survivedBy = '不屈の闘志';
      if (opts.state) {
        appendBattleLog(
          opts.state,
          `🪓 [不屈の闘志] ${player.name}は致死ダメージを HP 1 で食いしばった！！`,
          'buff'
        );
      }
    } else if (!player.isSummon && (effP.strawDollGauge || 0) > 0 && !player.strawDollGutsUsed) {
      player.strawDollGutsUsed = true;
      player.hp = 1;
      player.gauge = Math.min(150, (player.gauge || 0) + effP.strawDollGauge);
      survivedBy = `藁人形(+${effP.strawDollGauge}CT)`;
      if (opts.state) {
        appendBattleLog(
          opts.state,
          `🎎 [身代わりの藁人形] 藁人形が身代わりとなり ${player.name} は HP 1 で踏みとどまり、行動ゲージ +${effP.strawDollGauge} 加速！！`,
          'buff'
        );
      }
    } else if (!player.isSummon && effP.hasLastStandCharm && !player.lastStandUsed) {
      player.lastStandUsed = true;
      player.hp = Math.max(1, Math.round(effP.maxHp * 0.01));
      applyUnitBuff(
        player,
        {
          type: 'invincible_shield',
          buffKey: 'last_stand_invincible',
          name: '背水無敵(次行動まで無敵)',
          invincible: true,
          clearOnOwnTurnStart: true,
          turns: 1,
        },
        'last_stand_invincible',
        { forceReplace: true }
      );
      survivedBy = '背水の護符(無敵)';
      if (opts.state) {
        appendBattleLog(
          opts.state,
          `🛡️ [背水の護符] ${player.name}は HP ${player.hp} で踏みとどまり、次の行動まで無敵を得た！！`,
          'buff'
        );
      }
    } else {
      player.alive = false;
      player.gauge = 0;
      player.freeTurnActive = false;
      player.pendingCast = null;
      player.copiedSkill = null;
      if (!player.isSummon && opts.state && isUnitInRearSupport(opts.state, player)) {
        player.buffs = (player.buffs || []).filter((b) => Boolean(b.persistentFloor));
        appendBattleLog(
          opts.state,
          `🩹 ${player.name}は力尽きて後方へ下がった！（後方から『🙏 祈り』と消費アイテムで味方を支援できます）`,
          'system'
        );
      }
    }
  }

  // 被ダメ軽減状態で攻撃を受けた場合は『棘の聖印』の固定ダメージ反撃が発動
  if (isReduced) {
    triggerThornSealIfApplicable();
  }

  return {
    damage,
    guarded: isReduced,
    evaded: false,
    survivedBy,
  };
}

function checkBattleOutcomeOrAdvance(state) {
  const humanPlayers = getHumanPlayers(state);
  const humanById = new Map(humanPlayers.map((p) => [p.id, p]));
  for (const p of state.players) {
    if (p.isSummon && p.alive) {
      const owner = humanById.get(p.ownerId);
      const keepInRear = Boolean(
        p.allowWhileOwnerInRear && owner && isUnitInRearSupport(state, owner)
      );
      if ((!owner || !owner.alive || owner.hp <= 0) && !keepInRear) {
        p.alive = false;
        p.hp = 0;
        p.gauge = 0;
        p.freeTurnActive = false;
        appendBattleLog(
          state,
          `💨 ${owner?.name || '契約者'}の戦闘不能により ${p.icon} ${p.name} は消滅した…`,
          'system'
        );
      }
    }
  }

  const aliveHumans = humanPlayers.filter((p) => p.alive && p.hp > 0);
  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);

  if (aliveHumans.length === 0) {
    finalizeRun(state, 'defeat');
    return;
  }

  if (aliveEnemies.length === 0) {
    const interval = state.bossInterval || GAME_CONFIG.BOSS_INTERVAL || 10;
    const isBossFloor = state.floor % interval === 0;
    state.maxClearedFloor = Math.max(state.maxClearedFloor || 0, state.floor);

    state.phase = 'reward';
    state.activeUnitId = null;
    state.timeline = [];

    if (isBossFloor) {
      state.bossesDefeated = (state.bossesDefeated || 0) + 1;
      state.lastBossReward = true;
      generateFloorRewards(state, true);
      appendBattleLog(
        state,
        `👑 ${formatFloorLabel(state.floor)} ボス討伐！！ レアドロップ報酬を1つ選んでください！`,
        'kill'
      );
    } else {
      state.lastBossReward = false;
      generateFloorRewards(state, false);
      appendBattleLog(
        state,
        `🎉 ${formatFloorLabel(state.floor)} クリア！ 戦利品（レリック／スキル）を1つ選んでください！`,
        'kill'
      );
    }
    return;
  }

  advanceToNextTurn(state);
}

/** レアリティ別の報酬抽選重み（LEGENDARYを明確に希少枠へ抑える） */
const NORMAL_REWARD_RARITY_WEIGHTS = {
  common: 44,
  uncommon: 30,
  rare: 14,
  legendary: 2.5,
};

const BOSS_REWARD_RARITY_WEIGHTS = {
  common: 5,
  uncommon: 18,
  rare: 48,
  legendary: 11,
};

/** 候補配列から重複なしで重み付きサンプリングを行う */
function pickWeightedWithoutReplacement(items, count, weightFn) {
  const remaining = [...items];
  const picked = [];
  const targetCount = Math.min(Math.max(0, count), remaining.length);
  for (let i = 0; i < targetCount; i++) {
    let totalW = 0;
    const weights = remaining.map((it) => {
      const w = Math.max(0.01, Number(weightFn(it)) || 1);
      totalW += w;
      return w;
    });
    let r = Math.random() * totalW;
    let chosenIdx = remaining.length - 1;
    for (let j = 0; j < remaining.length; j++) {
      r -= weights[j];
      if (r <= 0) {
        chosenIdx = j;
        break;
      }
    }
    picked.push(remaining.splice(chosenIdx, 1)[0]);
  }
  return picked;
}

/** 指定レリックの単一効果が上限へ到達（またはmaxStacks制限）しており重複ドロップ無意味か判定する */
export function isRelicAtEffectCap(player, relicId) {
  if (!player || !relicId) return false;
  const relics = player.relics || {};
  const stacks = Math.max(0, Math.floor(Number(relics[relicId]) || 0));
  const def = RELICS[relicId];
  if (def?.maxStacks && stacks >= def.maxStacks) return true;

  if (relicId === 'relic_opening_dash') {
    const startGaugeBase =
      15 +
      (relics.relic_opening_dash || 0) * 35 +
      (relics.relic_skill_lens || 0) * 10 +
      (relics.relic_echo_stone || 0) * 20 +
      (relics.relic_dodge_sandal || 0) * 18;
    return startGaugeBase >= 100;
  }
  if (relicId === 'relic_iron_plate') {
    return getEffectiveStats(player).passiveDmgReduction >= 0.75;
  }
  if (relicId === 'relic_twin_feather') {
    return getEffectiveStats(player).featherChance >= 0.85;
  }
  if (relicId === 'relic_silent_rosary') {
    return stacks >= 20;
  }
  if (relicId === 'relic_improv_dice') {
    return stacks >= 5;
  }
  if (relicId === 'relic_ring_diamond') {
    return stacks >= 20;
  }
  if (relicId === 'relic_ring_moonstone') {
    return stacks >= 8;
  }
  if (relicId === 'relic_ring_sapphire') {
    return stacks >= 16;
  }
  return false;
}

/** プレイヤーの所持レリック合計数（スタック込み）を返す */
export function getPlayerTotalRelicCount(player) {
  if (!player || !player.relics || typeof player.relics !== 'object') return 0;
  return Object.values(player.relics).reduce(
    (sum, cnt) => sum + Math.max(0, Math.floor(Number(cnt) || 0)),
    0
  );
}

/**
 * プレイヤーの累計報酬受取数（レリック・追加スキル・消費アイテム含む）を返す
 * rewardsReceivedCount 未記録の旧セーブ互換時は所持レリック数＋追加スキル数でフォールバック算出する
 */
export function getPlayerRewardCount(player) {
  if (!player || typeof player !== 'object') return 0;
  if (
    typeof player.rewardsReceivedCount === 'number' &&
    Number.isFinite(player.rewardsReceivedCount)
  ) {
    return Math.max(0, Math.floor(player.rewardsReceivedCount));
  }
  const relicCnt = getPlayerTotalRelicCount(player);
  const starterCnt = JOBS[player.jobId]?.starterSkills?.length || 0;
  const extraSkillCnt = Math.max(
    0,
    (Array.isArray(player.skills) ? player.skills.length : 0) - starterCnt
  );
  return relicCnt + extraSkillCnt;
}

/** 解放済みプールからレリック・未習得スキルの候補リストを構築する（通常報酬・追いつきレリック・宝箱共用） */
function buildRewardCandidatePool(state, player, isBossDrop = false, opts = {}) {
  const unionSet = new Set(state.unionUnlockedIds || []);
  const relicOnly = Boolean(opts.relicOnly);
  const isCatchupRelic = Boolean(opts.isCatchupRelic);
  const pool = [];

  for (const relic of Object.values(RELICS)) {
    if (isRelicAtEffectCap(player, relic.id)) continue;
    if (relic.initialUnlocked || unionSet.has(relic.id)) {
      pool.push({
        kind: 'relic',
        id: relic.id,
        name: relic.name,
        icon: relic.icon,
        rarity: relic.rarity,
        description: relic.description,
        currentStacks: player.relics?.[relic.id] || 0,
        owners: state.unlockOwnersMap?.[relic.id] || [],
        isSpecialUnlock: !relic.initialUnlocked,
        isBossDrop,
        isCatchupRelic,
      });
    }
  }

  if (!relicOnly || pool.length === 0) {
    for (const skill of Object.values(SKILLS)) {
      if (!skill.rewardPool) continue;
      if ((player.skills || []).includes(skill.id)) continue;
      if (skill.initialUnlocked || unionSet.has(skill.id)) {
        pool.push({
          kind: 'skill',
          id: skill.id,
          name: `スキル習得：${skill.name}`,
          icon: skill.icon,
          rarity: skill.rarity || (skill.initialUnlocked ? 'uncommon' : 'rare'),
          description: skill.description,
          currentStacks: 0,
          owners: state.unlockOwnersMap?.[skill.id] || [],
          isSpecialUnlock: !skill.initialUnlocked,
          isBossDrop,
        });
      }
    }
  }

  return pool;
}

/** 消費アイテムを指定個数プレイヤーに付与する（探索内ドロップ／購入は上限超スタック可・持帰不可） */
function grantConsumableToPlayer(player, itemId, quantity = 1) {
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));
  player.items = player.items || { potion: Math.max(0, Math.floor(Number(player.potions) || 0)) };
  player.droppedItems = player.droppedItems || {};
  player.items[itemId] = Math.max(0, Math.floor(Number(player.items[itemId]) || 0)) + qty;
  player.droppedItems[itemId] =
    Math.max(0, Math.floor(Number(player.droppedItems[itemId]) || 0)) + qty;
  if (itemId === 'potion') {
    player.potions = player.items.potion;
  }
}

/** 選択・宝箱等から得た報酬オブジェクト（レリック/スキル/消費アイテム）をプレイヤーへ適用する */
function applyRewardObjectToPlayer(player, chosen) {
  if (!player || !chosen) return;
  if (chosen.kind === 'relic') {
    player.relics[chosen.id] = (player.relics[chosen.id] || 0) + 1;
    const eff = getEffectiveStats(player);
    const oldMax = player.maxHp;
    player.maxHp = eff.maxHp;
    if (chosen.id === 'relic_vital_heart') {
      const gain = Math.max(player.maxHp - oldMax, Math.round(player.maxHp * 0.3));
      applyHealToUnit(player, player.maxHp, gain, player);
    } else if (player.maxHp > oldMax) {
      applyHealToUnit(player, player.maxHp, player.maxHp - oldMax, player);
    } else if (player.maxHp < oldMax && player.alive && player.hp > 0) {
      const cap = getUnitHealCap(player, player.maxHp, player);
      player.hp = Math.max(1, Math.min(player.hp, cap));
    }
  } else if (chosen.kind === 'skill') {
    if (!player.skills.includes(chosen.id)) {
      player.skills.push(chosen.id);
    }
  } else if (chosen.kind === 'consumable') {
    const itemId = chosen.itemId || chosen.id;
    grantConsumableToPlayer(player, itemId, chosen.quantity || 1);
  }
}

/** 誕生石の指輪12種が揃った瞬間を検知して状態へ記録し、戦闘ログへ祝福メッセージを追加する */
function checkAndRecordBirthstoneCompletion(state, player) {
  if (!state || !player || player.isSummon || !player.clientId) return false;
  if (!hasCompletedBirthstoneRings(player)) return false;
  state.birthstoneCompletedBy = state.birthstoneCompletedBy || {};
  if (state.birthstoneCompletedBy[player.clientId]) return false;
  state.birthstoneCompletedBy[player.clientId] = true;
  appendBattleLog(
    state,
    `🌟✨ ${player.name}が誕生石の指輪12種すべてを揃えた！【十二の星環】発動 — 通常攻撃が敵全体ヒットに進化！！`,
    'kill'
  );
  return true;
}

/** 指定プレイヤー1人分の報酬3択リストを構築する（通常報酬・追いつき追加レリック・途中参加合流時共用） */
function buildRewardChoicesForPlayer(state, p, isBossDrop = false, opts = {}) {
  const relicOnly = Boolean(opts.relicOnly);
  const pool = buildRewardCandidatePool(state, p, isBossDrop, {
    relicOnly,
    isCatchupRelic: relicOnly,
  });

  // 追いつき2回目（レリック確定枠）は消費アイテム抽選を挟まずレリック3択を提示
  let consumableOption = null;
  if (!relicOnly) {
    // 全5種の消費アイテムを報酬候補へ抽選（通常約35%・ボス約50%で1枠提示／探索中のみスタック可・持ち帰り不可）
    const dropPoolOrder = isBossDrop
      ? [
          CONSUMABLE_ITEMS.substitute_doll,
          CONSUMABLE_ITEMS.garnet_pendant,
          CONSUMABLE_ITEMS.curse_charm,
          CONSUMABLE_ITEMS.hawk_feather,
          CONSUMABLE_ITEMS.potion,
        ].filter(Boolean)
      : Object.values(CONSUMABLE_ITEMS);
    const consumableDropChance = isBossDrop ? 0.50 : 0.35;
    const includeConsumableDrop = dropPoolOrder.length > 0 && Math.random() < consumableDropChance;
    let pickedConsumableDef = null;
    if (includeConsumableDrop) {
      const weights = dropPoolOrder.map((c) =>
        Math.max(1, Number(isBossDrop ? c.bossDropWeight ?? c.dropWeight : c.dropWeight) || 10)
      );
      const totalWeight = weights.reduce((s, w) => s + w, 0);
      let r = Math.random() * totalWeight;
      for (let i = 0; i < dropPoolOrder.length; i++) {
        r -= weights[i];
        if (r <= 0) {
          pickedConsumableDef = dropPoolOrder[i];
          break;
        }
      }
      if (!pickedConsumableDef) pickedConsumableDef = dropPoolOrder[0];
    }

    consumableOption = pickedConsumableDef
      ? {
          kind: 'consumable',
          id: pickedConsumableDef.id,
          itemId: pickedConsumableDef.id,
          quantity: Math.max(1, Number(pickedConsumableDef.dropQuantity) || 1),
          name: `消費アイテム：${pickedConsumableDef.name} ×${
            Math.max(1, Number(pickedConsumableDef.dropQuantity) || 1)
          }`,
          icon: pickedConsumableDef.icon,
          rarity: pickedConsumableDef.rarity || 'common',
          description: `${pickedConsumableDef.description}（※この探索中のみ制限なしでスタック可・拠点持ち帰り不可）`,
          currentStacks: Math.max(
            0,
            Math.floor(
              Number(
                p.items?.[pickedConsumableDef.id] ??
                  (pickedConsumableDef.id === 'potion' ? p.potions : 0)
              ) || 0
            )
          ),
          owners: [],
          isSpecialUnlock: false,
          isBossDrop,
        }
      : null;
  }

  const weightTable = isBossDrop ? BOSS_REWARD_RARITY_WEIGHTS : NORMAL_REWARD_RARITY_WEIGHTS;
  const needCount = consumableOption ? 2 : 3;
  const picks = pickWeightedWithoutReplacement(
    pool,
    needCount,
    (x) => weightTable[x.rarity] ?? (isBossDrop ? 18 : 30)
  );
  if (consumableOption) {
    picks.push(consumableOption);
  }
  return picks.sort(() => Math.random() - 0.5);
}

/**
 * 戦闘勝利時の報酬3択を各プレイヤーごとに生成する
 * isBossDrop === true の場合はレア度(rare / legendary)や上位アイテムを優先提示する
 * マルチプレイで累計報酬受取数（レリック・追加スキル・消費アイテム含む）がパーティ最大より少ないプレイヤーは追いつきボーナスで2回取得可能
 */
function generateFloorRewards(state, isBossDrop = false) {
  state.rewardChoices = {};
  state.rewardSelections = {};
  state.rewardPicksTotal = {};
  state.rewardPicksDone = {};
  state.rewardPickHistory = {};

  const humans = getHumanPlayers(state);
  const maxRewards = humans.reduce((mx, p) => Math.max(mx, getPlayerRewardCount(p)), 0);
  state.rewardBaselineMaxRewards = maxRewards;

  for (const p of humans) {
    const myRewards = getPlayerRewardCount(p);
    const picksTotal = humans.length >= 2 && myRewards < maxRewards ? 2 : 1;
    state.rewardPicksTotal[p.clientId] = picksTotal;
    state.rewardPicksDone[p.clientId] = 0;
    state.rewardPickHistory[p.clientId] = [];
    state.rewardChoices[p.clientId] = buildRewardChoicesForPlayer(state, p, isBossDrop);
  }
}

export function selectPlayerReward(state, clientId, optionIndex) {
  if (state.phase !== 'reward') return { ok: false };
  if (state.rewardSelections[clientId]) return { ok: false, reason: '既に選択済みです' };

  const options = state.rewardChoices[clientId] || [];
  const chosen = options[optionIndex];
  if (!chosen) return { ok: false, reason: '無効な選択肢です' };

  const humanPlayers = getHumanPlayers(state);
  const player = humanPlayers.find((p) => p.clientId === clientId);
  if (!player) return { ok: false };

  applyRewardObjectToPlayer(player, chosen);
  player.rewardsReceivedCount = getPlayerRewardCount(player) + 1;

  state.rewardPicksTotal = state.rewardPicksTotal || {};
  state.rewardPicksDone = state.rewardPicksDone || {};
  state.rewardPickHistory = state.rewardPickHistory || {};

  const totalPicks = Math.max(1, Math.floor(Number(state.rewardPicksTotal[clientId]) || 1));
  const nextDone = Math.max(0, Math.floor(Number(state.rewardPicksDone[clientId]) || 0)) + 1;
  state.rewardPicksDone[clientId] = nextDone;
  if (!Array.isArray(state.rewardPickHistory[clientId])) {
    state.rewardPickHistory[clientId] = [];
  }
  state.rewardPickHistory[clientId].push(chosen);

  const birthstoneCompleted = checkAndRecordBirthstoneCompletion(state, player);

  if (nextDone < totalPicks) {
    // 追いつきボーナス：報酬受取数が少ないメンバーは追加でもう1回レリック3択を引ける
    const bonusChoices = buildRewardChoicesForPlayer(state, player, false, { relicOnly: true });
    if (bonusChoices.length > 0) {
      state.rewardChoices[clientId] = bonusChoices;
      appendBattleLog(
        state,
        `🎁 ${player.name}は『${chosen.icon} ${chosen.name}』を獲得！（✨追いつきボーナス：もう1つレリックを選択できます ${nextDone}/${totalPicks}）`,
        'buff'
      );
      return {
        ok: true,
        allSelected: false,
        hasMorePicks: true,
        picksDone: nextDone,
        picksTotal: totalPicks,
        birthstoneCompleted,
      };
    }
  }

  state.rewardSelections[clientId] = chosen;
  appendBattleLog(
    state,
    totalPicks > 1
      ? `🎁 ${player.name}は追いつきボーナスで『${chosen.icon} ${chosen.name}』を獲得した！（計${nextDone}個取得）`
      : `🎁 ${player.name}は『${chosen.icon} ${chosen.name}』を獲得した！`,
    'buff'
  );

  const allSelected = humanPlayers.every((p) => Boolean(state.rewardSelections[p.clientId]));
  if (allSelected) {
    if (state.lastBossReward) {
      // ボスレアドロップ取得後、「クリアして帰還する」か「さらに地下深層へ潜る」かを選択するフェーズへ
      state.phase = 'continue_choice';
      state.continueVotes = {};
      appendBattleLog(
        state,
        `⛺ ${formatFloorLabel(state.floor)} ボス討伐完了！「このまま帰還クリア」するか「さらに地下深層（${formatFloorLabel(state.floor + 1)}〜）へ潜る」か選んでください！`,
        'system'
      );
    } else if (shouldTriggerPreBossEvent(state)) {
      // ボス部屋の直前（例：B9F→B10Fボス前）では商人または宝箱部屋が出現
      enterPreBossEvent(state);
    } else {
      setupFloorBattle(state, state.floor + 1);
    }
  }

  return {
    ok: true,
    allSelected,
    hasMorePicks: false,
    picksDone: nextDone,
    picksTotal: totalPicks,
    birthstoneCompleted,
  };
}

/**
 * プレイヤーの個人獲得魔石ボーナス倍率（ジョブ固有＋恒久ステータス＋所持レリック）を返す
 */
export function computeUnitGemBonusRatio(unit) {
  if (!unit) return 0;
  const eff = getEffectiveStats(unit);
  const baseGemBonus =
    unit.gemBonusRatio !== undefined
      ? Number(unit.gemBonusRatio) || 0
      : !unit.isSummon
      ? Number(JOBS[unit.jobId]?.gemBonusAdd) || 0
      : 0;
  return baseGemBonus + (eff.relicGemBonus || 0);
}

/**
 * この探索中に現在使用可能な「取得済み探索魔石」を計算する
 */
export function getAvailableRunGems(state, clientId) {
  if (!state || !clientId) return 0;
  const player = getHumanPlayers(state).find((p) => p.clientId === clientId);
  if (!player) return 0;
  const bonusMul = 1 + computeUnitGemBonusRatio(player);
  const earned = Math.round(previewCurrentBaseGems(state, 'boss_clear') * bonusMul);
  const bonus = Math.max(0, Math.floor(Number(state.playerRunGemsBonus?.[clientId]) || 0));
  const spent = Math.max(0, Math.floor(Number(state.playerRunGemsSpent?.[clientId]) || 0));
  return Math.max(0, earned + bonus - spent);
}

/**
 * 帰還・清算時にプレイヤーが実際に獲得する最終魔石数を計算する（探索中の消費額を控除）
 */
export function computePlayerFinalGems(state, unit, returnMode = null) {
  if (!state || !unit) return 0;
  const mode = returnMode || state.resultSummary?.outcome || 'boss_clear';
  const baseGems =
    state.phase === 'result' && state.resultSummary && returnMode == null
      ? Number(state.resultSummary.baseGems) || 0
      : previewCurrentBaseGems(state, mode);
  const bonusMul = 1 + computeUnitGemBonusRatio(unit);
  const rawEarned = Math.round(baseGems * bonusMul);
  const extraFound = Math.max(
    0,
    Math.floor(Number(state.playerRunGemsBonus?.[unit.clientId]) || 0)
  );
  const rate = mode === 'boss_clear' ? 1.0 : mode === 'retreat' ? 0.75 : 0.5;
  const scaledExtra = Math.round(extraFound * rate);
  const spent = Math.max(0, Math.floor(Number(state.playerRunGemsSpent?.[unit.clientId]) || 0));
  return Math.max(0, rawEarned + scaledExtra - spent);
}

/** 次の階層がボス部屋直前イベントの対象になるか判定する（次がボス部屋かつ直前が通常戦） */
export function shouldTriggerPreBossEvent(state) {
  if (!state || state.lastBossReward) return false;
  const interval = Math.max(1, Number(state.bossInterval) || GAME_CONFIG.BOSS_INTERVAL || 10);
  return (Math.max(1, Number(state.floor) || 1) + 1) % interval === 0;
}

/** 商人商品の現在価格を算出する（深層段階と購入回数に応じて段階的に上昇） */
export function getMerchantOfferCurrentPrice(offer, clientId) {
  if (!offer) return 0;
  const base = Math.max(1, Math.floor(Number(offer.basePrice ?? offer.price) || 1));
  const step = Math.max(0, Math.floor(Number(offer.priceStep) || 0));
  const bought = Math.max(0, Math.floor(Number(offer.boughtByPlayer?.[clientId]) || 0));
  return base + bought * step;
}

/** 商人オファー2種（在庫1〜3個・深層および購入数に応じて段階値上がり）を構築する */
function buildMerchantOffers(humanPlayers, nextFloor = 10, bossInterval = 10) {
  const interval = Math.max(1, Number(bossInterval) || GAME_CONFIG.BOSS_INTERVAL || 10);
  const tier = Math.max(0, Math.floor((Math.max(1, Number(nextFloor) || 10) - 1) / interval));
  const tierMul = 1 + tier * 0.5;

  const candidates = [];
  for (const [itemId, cfg] of Object.entries(MERCHANT_OFFER_CONFIG || {})) {
    const def = CONSUMABLE_ITEMS[itemId];
    if (!def) continue;
    const rawPrice = Math.max(1, Math.floor(Number(cfg.price) || 3));
    const basePrice = Math.max(1, Math.round(rawPrice * tierMul));
    const priceStep = Math.max(1, Math.round(basePrice * 0.35));
    candidates.push({
      itemId,
      name: def.name,
      icon: def.icon,
      rarity: def.rarity || 'common',
      description: def.description,
      basePrice,
      price: basePrice,
      priceStep,
      minStock: Math.max(1, Math.floor(Number(cfg.minStock) || 1)),
      maxStock: Math.min(3, Math.max(1, Math.floor(Number(cfg.maxStock) || 3))),
      weight: Math.max(1, Number(cfg.weight) || 5),
    });
  }

  const picked = pickWeightedWithoutReplacement(candidates, 2, (c) => c.weight);
  return picked.map((item) => {
    const span = Math.max(0, item.maxStock - item.minStock);
    const initialStock = item.minStock + Math.floor(Math.random() * (span + 1));
    const stockByPlayer = {};
    const boughtByPlayer = {};
    for (const p of humanPlayers) {
      stockByPlayer[p.clientId] = initialStock;
      boughtByPlayer[p.clientId] = 0;
    }
    return {
      itemId: item.itemId,
      name: item.name,
      icon: item.icon,
      rarity: item.rarity,
      description: item.description,
      basePrice: item.basePrice,
      price: item.basePrice,
      priceStep: item.priceStep,
      initialStock,
      stockByPlayer,
      boughtByPlayer,
    };
  });
}

/** 宝箱部屋のラインナップ（魔石消費レア箱／無料レアor空箱／無料完全ランダム箱＋変種）を構築する */
function buildChestRoomChests() {
  const paidTemplate =
    Math.random() < 0.25
      ? PRE_BOSS_CHEST_TEMPLATES.forbidden_rare
      : PRE_BOSS_CHEST_TEMPLATES.sealed_rare;
  const gambleTemplate = PRE_BOSS_CHEST_TEMPLATES.gamble_empty;
  const randomTemplate =
    Math.random() < 0.35
      ? PRE_BOSS_CHEST_TEMPLATES.mystery_fortune
      : PRE_BOSS_CHEST_TEMPLATES.random_chaos;

  return [paidTemplate, gambleTemplate, randomTemplate]
    .filter(Boolean)
    .map((tpl) => ({ ...tpl }))
    .sort(() => Math.random() - 0.5);
}

/** 消費アイテムをドロップ報酬形式に整形する */
function buildConsumableDropEntry(itemId, quantity = 1) {
  const def = CONSUMABLE_ITEMS[itemId] || CONSUMABLE_ITEMS.potion;
  const qty = Math.max(1, Math.floor(Number(quantity) || 1));
  return {
    kind: 'consumable',
    id: def.id,
    itemId: def.id,
    quantity: qty,
    name: `${def.name} ×${qty}`,
    icon: def.icon,
    rarity: def.rarity || 'common',
    description: `${def.description}（※探索中のみスタック可・持ち帰り不可）`,
  };
}

/** レア宝箱・ギャンブル箱成功時の RARE 以上ドロップを抽選する */
function rollRareChestDrop(state, player, legendaryBoost = false) {
  const pool = buildRewardCandidatePool(state, player, true).filter(
    (it) => it.rarity === 'rare' || it.rarity === 'legendary'
  );
  if (CONSUMABLE_ITEMS.substitute_doll) {
    pool.push({
      ...buildConsumableDropEntry('substitute_doll', legendaryBoost ? 2 : 1),
      rarity: 'rare',
    });
  }
  if (CONSUMABLE_ITEMS.garnet_pendant) {
    pool.push({
      ...buildConsumableDropEntry('garnet_pendant', legendaryBoost ? 2 : 1),
      rarity: 'rare',
    });
  }
  const source = pool.length > 0 ? pool : buildRewardCandidatePool(state, player, true);
  const picked = pickWeightedWithoutReplacement(source, 1, (it) => {
    if (it.rarity === 'legendary') return legendaryBoost ? 36 : 16;
    if (it.kind === 'consumable') return 22;
    return 50;
  });
  return picked[0] || buildConsumableDropEntry('potion', 2);
}

/** 無料・完全ランダム宝箱用の全種類ドロップ（レリック・スキル・消費アイテム・探索魔石）を抽選する */
function rollChaosRandomChestDrop(state, player) {
  const pool = buildRewardCandidatePool(state, player, false);
  const relicPool = pool.filter((x) => x.kind === 'relic');
  const skillPool = pool.filter((x) => x.kind === 'skill');
  const consumableDefs = Object.values(CONSUMABLE_ITEMS);

  const buckets = [
    { type: 'relic', weight: relicPool.length > 0 ? 42 : 0 },
    { type: 'skill', weight: skillPool.length > 0 ? 18 : 0 },
    { type: 'consumable', weight: consumableDefs.length > 0 ? 25 : 0 },
    { type: 'gems', weight: 15 },
  ].filter((b) => b.weight > 0);

  const totalW = buckets.reduce((s, b) => s + b.weight, 0);
  let r = Math.random() * totalW;
  let pickedType = buckets[buckets.length - 1]?.type || 'gems';
  for (const b of buckets) {
    r -= b.weight;
    if (r <= 0) {
      pickedType = b.type;
      break;
    }
  }

  if (pickedType === 'relic' && relicPool.length > 0) {
    const relicWeights = { common: 28, uncommon: 28, rare: 24, legendary: 12 };
    return pickWeightedWithoutReplacement(
      relicPool,
      1,
      (x) => relicWeights[x.rarity] || 20
    )[0];
  }
  if (pickedType === 'skill' && skillPool.length > 0) {
    return skillPool[Math.floor(Math.random() * skillPool.length)];
  }
  if (pickedType === 'consumable' && consumableDefs.length > 0) {
    const def = consumableDefs[Math.floor(Math.random() * consumableDefs.length)];
    const qty =
      def.id === 'substitute_doll' || def.id === 'garnet_pendant'
        ? 1
        : Math.random() < 0.45
        ? 2
        : 1;
    return buildConsumableDropEntry(def.id, qty);
  }
  const amount = 3 + Math.floor(Math.random() * 4);
  return {
    kind: 'gems',
    id: 'run_bonus_gems',
    amount,
    name: `探索魔石ボーナス +◆${amount}`,
    icon: '💎',
    rarity: amount >= 5 ? 'uncommon' : 'common',
    description: `探索内で獲得できる魔石が +◆${amount} 増える！`,
  };
}

/** 宝箱ドロップ1件をプレイヤーへ即適用する */
function applyChestDropToPlayer(state, player, drop) {
  if (!drop || !player) return;
  if (drop.kind === 'gems') {
    const amt = Math.max(1, Math.floor(Number(drop.amount) || 1));
    state.playerRunGemsBonus = state.playerRunGemsBonus || {};
    state.playerRunGemsBonus[player.clientId] =
      Math.max(0, Math.floor(Number(state.playerRunGemsBonus[player.clientId]) || 0)) + amt;
    return;
  }
  applyRewardObjectToPlayer(player, drop);
}

/**
 * ボス部屋直前から戻る先のフロア番号を算出する（8フロア前・下限 B1F）
 */
export function getPreBossBacktrackFloor(floor) {
  const safeFloor = Math.max(1, Math.floor(Number(floor) || 1));
  const step = Math.max(1, Math.floor(Number(GAME_CONFIG.PRE_BOSS_BACKTRACK_FLOORS) || 8));
  return Math.max(1, safeFloor - step);
}

/**
 * ボス部屋直前イベントフェーズ（旅の商人 または 様々な宝箱部屋）へ遷移する
 */
export function enterPreBossEvent(state, forcedKind = null) {
  if (!state) return;
  const humanPlayers = getHumanPlayers(state);
  const kind =
    forcedKind === 'merchant' || forcedKind === 'chest'
      ? forcedKind
      : Math.random() < 0.5
      ? 'merchant'
      : 'chest';
  const fromFloor = Math.max(1, Number(state.floor) || 1);
  const nextFloor = fromFloor + 1;
  const backtrackFloor = getPreBossBacktrackFloor(fromFloor);

  state.phase = 'pre_boss_event';
  state.activeUnitId = null;
  state.timeline = [];

  if (kind === 'merchant') {
    const offers = buildMerchantOffers(humanPlayers, nextFloor, state.bossInterval);
    state.preBossEvent = {
      kind: 'merchant',
      fromFloor,
      nextFloor,
      backtrackFloor,
      title: '旅の商人の露店',
      description:
        'ボス部屋を目前に、行商人が露店を開いていた！この探索で取得した魔石を使って消費アイテムを購入できます（階層や購入回数に応じて価格が上がります／購入品は持ち帰り不可）。',
      offers,
      completedPlayers: {},
      decisionsByPlayer: {},
      purchasesByPlayer: {},
    };
    appendBattleLog(
      state,
      `🛒 ${formatFloorLabel(nextFloor)} のボス部屋前で『旅の商人』に出会った！（取得した探索魔石で消費アイテムを購入可能）`,
      'system'
    );
  } else {
    const roomTitles = [
      '三つの宝箱が眠る部屋',
      '封印と運命の宝物庫',
      '古の秘宝が並ぶ小部屋',
    ];
    const roomTitle = roomTitles[Math.floor(Math.random() * roomTitles.length)];
    state.preBossEvent = {
      kind: 'chest',
      fromFloor,
      nextFloor,
      backtrackFloor,
      title: roomTitle,
      description:
        'ボス部屋の直前で複数の宝箱を見つけた！魔石を使って開けるレア宝箱や、無料で試せる運命の宝箱・完全ランダム宝箱から1つだけ開けられます。',
      chests: buildChestRoomChests(),
      openedByPlayer: {},
      resultsByPlayer: {},
      completedPlayers: {},
      decisionsByPlayer: {},
    };
    appendBattleLog(
      state,
      `🧰 ${formatFloorLabel(nextFloor)} のボス部屋前で『${roomTitle}』を発見した！`,
      'system'
    );
  }
}

/**
 * ボス部屋前「旅の商人」から探索内取得魔石で消費アイテムを購入する
 */
export function buyPreBossMerchantItem(state, clientId, offerIndex) {
  if (!state || state.phase !== 'pre_boss_event' || state.preBossEvent?.kind !== 'merchant') {
    return { ok: false, reason: '現在は商人フェーズではありません。' };
  }
  const ev = state.preBossEvent;
  if (ev.completedPlayers?.[clientId]) {
    return { ok: false, reason: 'すでに準備完了しています。' };
  }
  const offer = ev.offers?.[offerIndex];
  if (!offer) {
    return { ok: false, reason: '対象の商品が見つかりません。' };
  }
  const player = getHumanPlayers(state).find((p) => p.clientId === clientId);
  if (!player) {
    return { ok: false, reason: 'プレイヤーが見つかりません。' };
  }
  const stock = Math.max(0, Math.floor(Number(offer.stockByPlayer?.[clientId]) || 0));
  if (stock <= 0) {
    return { ok: false, reason: 'この商品は売り切れです。' };
  }
  const currentPrice = getMerchantOfferCurrentPrice(offer, clientId);
  const available = getAvailableRunGems(state, clientId);
  if (available < currentPrice) {
    return {
      ok: false,
      reason: `探索魔石が不足しています（必要 ◆${currentPrice} / 所持 ◆${available}）`,
    };
  }

  state.playerRunGemsSpent = state.playerRunGemsSpent || {};
  state.playerRunGemsSpent[clientId] =
    Math.max(0, Math.floor(Number(state.playerRunGemsSpent[clientId]) || 0)) + currentPrice;
  offer.stockByPlayer[clientId] = stock - 1;
  offer.boughtByPlayer = offer.boughtByPlayer || {};
  offer.boughtByPlayer[clientId] =
    Math.max(0, Math.floor(Number(offer.boughtByPlayer[clientId]) || 0)) + 1;
  grantConsumableToPlayer(player, offer.itemId, 1);

  ev.purchasesByPlayer = ev.purchasesByPlayer || {};
  ev.purchasesByPlayer[clientId] = ev.purchasesByPlayer[clientId] || [];
  ev.purchasesByPlayer[clientId].push({
    itemId: offer.itemId,
    name: offer.name,
    icon: offer.icon,
    price: currentPrice,
  });

  appendBattleLog(
    state,
    `🛒 ${player.name}は商人から『${offer.icon} ${offer.name}』を購入した！（探索魔石 -◆${currentPrice} / 残 ◆${getAvailableRunGems(
      state,
      clientId
    )}）`,
    'buff'
  );
  return {
    ok: true,
    offer,
    paidPrice: currentPrice,
    nextPrice: getMerchantOfferCurrentPrice(offer, clientId),
    remainingStock: offer.stockByPlayer[clientId],
  };
}

/**
 * ボス部屋前「宝箱部屋」で宝箱を1つ選んで開ける
 */
export function openPreBossChest(state, clientId, chestIndex) {
  if (!state || state.phase !== 'pre_boss_event' || state.preBossEvent?.kind !== 'chest') {
    return { ok: false, reason: '現在は宝箱部屋ではありません。' };
  }
  const ev = state.preBossEvent;
  if (ev.completedPlayers?.[clientId]) {
    return { ok: false, reason: 'すでに準備完了しています。' };
  }
  if (ev.resultsByPlayer?.[clientId]) {
    return { ok: false, reason: 'すでに宝箱を開封済みです。' };
  }
  const chest = ev.chests?.[chestIndex];
  if (!chest) {
    return { ok: false, reason: '対象の宝箱が見つかりません。' };
  }
  const player = getHumanPlayers(state).find((p) => p.clientId === clientId);
  if (!player) {
    return { ok: false, reason: 'プレイヤーが見つかりません。' };
  }

  const cost = Math.max(0, Math.floor(Number(chest.cost) || 0));
  if (cost > 0) {
    const available = getAvailableRunGems(state, clientId);
    if (available < cost) {
      return {
        ok: false,
        reason: `探索魔石が不足しています（必要 ◆${cost} / 所持 ◆${available}）`,
      };
    }
    state.playerRunGemsSpent = state.playerRunGemsSpent || {};
    state.playerRunGemsSpent[clientId] =
      Math.max(0, Math.floor(Number(state.playerRunGemsSpent[clientId]) || 0)) + cost;
  }

  let isEmpty = false;
  const drops = [];

  if (chest.category === 'paid_rare') {
    drops.push(rollRareChestDrop(state, player, Boolean(chest.legendaryBoost)));
    if (chest.legendaryBoost) {
      const bonusIds = ['potion', 'hawk_feather', 'curse_charm'];
      const bId = bonusIds[Math.floor(Math.random() * bonusIds.length)];
      drops.push(buildConsumableDropEntry(bId, 1));
    }
  } else if (chest.category === 'free_gamble') {
    if (Math.random() < (chest.emptyChance ?? 0.45)) {
      isEmpty = true;
    } else {
      drops.push(rollRareChestDrop(state, player, false));
    }
  } else {
    drops.push(rollChaosRandomChestDrop(state, player));
    if (chest.bonusConsumableChance && Math.random() < chest.bonusConsumableChance) {
      const bonusIds = ['potion', 'hawk_feather', 'curse_charm'];
      const bId = bonusIds[Math.floor(Math.random() * bonusIds.length)];
      drops.push(buildConsumableDropEntry(bId, 1));
    }
  }

  for (const drop of drops) {
    applyChestDropToPlayer(state, player, drop);
  }
  const birthstoneCompleted = checkAndRecordBirthstoneCompletion(state, player);

  const resultObj = {
    chestIndex,
    chestId: chest.id,
    chestName: chest.name,
    chestIcon: chest.icon,
    costPaid: cost,
    isEmpty,
    drops,
  };
  ev.openedByPlayer = ev.openedByPlayer || {};
  ev.resultsByPlayer = ev.resultsByPlayer || {};
  ev.openedByPlayer[clientId] = chestIndex;
  ev.resultsByPlayer[clientId] = resultObj;

  if (isEmpty) {
    appendBattleLog(
      state,
      `📦 ${player.name}は『${chest.icon} ${chest.name}』を開けた…しかし空っぽだった！`,
      'system'
    );
  } else {
    const names = drops.map((d) => `${d.icon} ${d.name}`).join(' ＆ ');
    const costTxt = cost > 0 ? `（探索魔石 -◆${cost}）` : '';
    appendBattleLog(
      state,
      `✨ ${player.name}は『${chest.icon} ${chest.name}』から『${names}』を手に入れた！${costTxt}`,
      'buff'
    );
  }

  return { ok: true, result: resultObj, birthstoneCompleted };
}

/**
 * 全員完了時のボス部屋前イベント進行先（'boss' | 'backtrack'）を多数決（同数時はホスト選択優先）で決定する
 * 代理操作の 'auto' 棄権票は投票数に含めない
 */
function resolvePreBossDecision(state, hostClientId = null) {
  const ev = state?.preBossEvent;
  const humanPlayers = getHumanPlayers(state);
  const decisions = ev?.decisionsByPlayer || {};
  let bossVotes = 0;
  let backtrackVotes = 0;

  for (const p of humanPlayers) {
    const d = decisions[p.clientId];
    if (d === 'backtrack') {
      backtrackVotes += 1;
    } else if (d === 'boss') {
      bossVotes += 1;
    }
  }

  if (backtrackVotes > bossVotes) return 'backtrack';
  if (bossVotes > backtrackVotes) return 'boss';

  const resolvedHostId = hostClientId || state.hostClientId || humanPlayers[0]?.clientId || null;
  const hostDecision = resolvedHostId ? decisions[resolvedHostId] : null;
  return hostDecision === 'backtrack' ? 'backtrack' : 'boss';
}

/**
 * 全員完了後のボス部屋前イベントから、ボス部屋または8フロア前へ遷移する
 */
function finalizePreBossTransition(state, hostClientId = null) {
  const ev = state.preBossEvent;
  const fromFloor = Math.max(1, Number(ev?.fromFloor ?? state.floor) || 1);
  const nextFloor = Math.max(1, Number(ev?.nextFloor) || fromFloor + 1);
  const backtrackFloor = Math.max(
    1,
    Number(ev?.backtrackFloor) || getPreBossBacktrackFloor(fromFloor)
  );
  const resolvedDecision = resolvePreBossDecision(state, hostClientId);
  state.preBossEvent = null;

  if (resolvedDecision === 'backtrack') {
    state.backtrackCount = Math.max(0, Math.floor(Number(state.backtrackCount) || 0)) + 1;
    appendBattleLog(
      state,
      `↩️ パーティはレリック・スキルを保持したまま ${formatFloorLabel(fromFloor)} から ${formatFloorLabel(backtrackFloor)} へ戻った！（8フロア前へ帰還）`,
      'system'
    );
    setupFloorBattle(state, backtrackFloor, { isBacktrack: true, fromFloor });
    return { resolvedDecision, targetFloor: backtrackFloor, nextFloor, backtrackFloor };
  }

  setupFloorBattle(state, nextFloor);
  return { resolvedDecision, targetFloor: nextFloor, nextFloor, backtrackFloor };
}

/**
 * ボス部屋前イベントの操作を完了し、全員完了時にボス階層または8フロア前へ遷移する
 * @param {'boss' | 'backtrack' | 'auto'} [decision='boss']
 */
export function finishPreBossEvent(state, clientId, decision = 'boss', options = {}) {
  if (!state || state.phase !== 'pre_boss_event' || !state.preBossEvent) {
    return { ok: false };
  }
  const normalizedDecision = decision == null ? 'boss' : decision;
  if (
    normalizedDecision !== 'boss' &&
    normalizedDecision !== 'backtrack' &&
    normalizedDecision !== 'auto'
  ) {
    return { ok: false, reason: '無効な進行選択です。' };
  }
  const humanPlayers = getHumanPlayers(state);
  if (!humanPlayers.some((p) => p.clientId === clientId)) {
    return { ok: false };
  }
  const ev = state.preBossEvent;
  const fromFloor = Math.max(1, Number(ev.fromFloor ?? state.floor) || 1);
  const nextFloor = Math.max(1, Number(ev.nextFloor) || fromFloor + 1);
  const backtrackFloor = Math.max(
    1,
    Number(ev.backtrackFloor) || getPreBossBacktrackFloor(fromFloor)
  );
  ev.completedPlayers = ev.completedPlayers || {};
  ev.decisionsByPlayer = ev.decisionsByPlayer || {};
  ev.completedPlayers[clientId] = true;
  ev.decisionsByPlayer[clientId] = normalizedDecision;

  const allDone = humanPlayers.every((p) => Boolean(ev.completedPlayers[p.clientId]));
  if (allDone) {
    const transition = finalizePreBossTransition(state, options?.hostClientId || null);
    return {
      ok: true,
      allDone: true,
      decision: normalizedDecision,
      resolvedDecision: transition.resolvedDecision,
      targetFloor: transition.targetFloor,
      nextFloor: transition.nextFloor,
      backtrackFloor: transition.backtrackFloor,
    };
  }
  return {
    ok: true,
    allDone: false,
    decision: normalizedDecision,
    resolvedDecision: null,
    targetFloor: null,
    nextFloor,
    backtrackFloor,
  };
}

/**
 * ボス部屋前イベントから8フロア前へ戻る選択を確定する（レリック・スキル・消費アイテム保持）
 */
export function backtrackFromPreBossEvent(state, clientId, options = {}) {
  return finishPreBossEvent(state, clientId, 'backtrack', options);
}

/**
 * ボス討伐後の「帰還クリア (clear)」または「さらに潜る (continue)」選択処理
 */
export function chooseContinueOrClear(state, clientId, decision, isHostAuthority = false) {
  if (state.phase !== 'continue_choice') return { ok: false };
  if (decision !== 'clear' && decision !== 'continue') return { ok: false };

  state.continueVotes = state.continueVotes || {};
  state.continueVotes[clientId] = decision;

  const humanPlayers = getHumanPlayers(state);
  const allSame =
    humanPlayers.length > 0 &&
    humanPlayers.every((p) => state.continueVotes[p.clientId] === decision);

  if (isHostAuthority || allSame) {
    if (decision === 'clear') {
      finalizeRun(state, 'boss_clear');
    } else {
      state.loopCount = (state.loopCount || 0) + 1;
      appendBattleLog(
        state,
        `🔥 パーティはさらなる地下深層（${formatFloorLabel(state.floor + 1)}〜）への挑戦を決意した！`,
        'system'
      );
      setupFloorBattle(state, state.floor + 1);
    }
    return { ok: true, resolved: decision };
  }

  return { ok: true, resolved: null };
}

/** 地下ダンジョン探索中の自主帰還（魔石を75%持ち帰ってリザルトへ移行） */
export function retreatRun(state) {
  if (!state || state.phase === 'result') {
    return { ok: false, reason: '現在は帰還できません。' };
  }
  finalizeRun(state, 'retreat');
  return { ok: true };
}

/** 現在の進行度に基づく 100% 基準の魔石総量を計算する */
function computeRawGemComponents(state) {
  const diff = DIFFICULTIES[state.difficultyId] || DIFFICULTIES.normal;
  const floors = Math.max(1, Number(state.floor) || 1);
  const bosses = Math.max(0, Number(state.bossesDefeated) || 0);
  const kills = Math.max(0, Number(state.runStats?.kills) || 0);
  const clearedFloors = Math.max(
    Math.max(0, Number(state.maxClearedFloor) || 0),
    Math.max(0, floors - 1)
  );

  // 1体も倒さず・1階層もクリアしていない状態での帰還は魔石獲得 0
  if (kills === 0 && clearedFloors === 0 && bosses === 0) {
    return {
      diff,
      floors,
      clearedFloors: 0,
      bosses: 0,
      floorGems: 0,
      bossGems: 0,
      killGems: 0,
      clearBonus: 0,
      rawTotal: 0,
    };
  }

  const floorGems = clearedFloors * 2;
  const bossGems = bosses * 6;
  const killGems = kills * 1;
  const clearBonus = bosses > 0 ? 6 : 0;
  const rawTotal = (floorGems + bossGems + killGems + clearBonus) * (diff.gemMul || 1.0);
  return { diff, floors, clearedFloors, bosses, floorGems, bossGems, killGems, clearBonus, rawTotal };
}

/** 帰還区分 ('boss_clear': 100%, 'retreat': 75%, 'defeat': 50%) に応じた基礎獲得魔石を計算 */
export function previewCurrentBaseGems(state, returnMode = 'boss_clear') {
  const mode =
    typeof returnMode === 'boolean'
      ? returnMode
        ? 'boss_clear'
        : 'defeat'
      : returnMode || 'boss_clear';
  const rate = mode === 'boss_clear' ? 1.0 : mode === 'retreat' ? 0.75 : 0.5;
  const { rawTotal } = computeRawGemComponents(state);
  if (rawTotal <= 0) return 0;
  return Math.max(0, Math.round(rawTotal * rate));
}

function finalizeRun(state, outcome = 'defeat') {
  const mode =
    typeof outcome === 'boolean'
      ? outcome
        ? 'boss_clear'
        : 'defeat'
      : outcome || 'defeat';
  const isVictory = mode === 'boss_clear';
  const isRetreat = mode === 'retreat';
  const returnRatePct = isVictory ? 100 : isRetreat ? 75 : 50;

  state.phase = 'result';
  state.activeUnitId = null;
  state.timeline = [];
  state.runStats.victory = isVictory;

  const { diff, bosses, floorGems, bossGems, killGems, clearBonus } =
    computeRawGemComponents(state);
  const baseTotalGems = previewCurrentBaseGems(state, mode);
  const currentFloor = Math.max(1, Number(state.floor) || 1);
  const reachedFloor = Math.max(currentFloor, Number(state.maxReachedFloor) || 1);

  state.resultSummary = {
    outcome: mode,
    victory: isVictory,
    retreated: isRetreat,
    returnRatePct,
    difficultyId: diff.id,
    difficultyLabel: diff.label,
    gemMul: diff.gemMul || 1.0,
    reachedFloor,
    currentFloor,
    backtrackCount: Math.max(0, Math.floor(Number(state.backtrackCount) || 0)),
    bossesDefeated: bosses,
    totalKills: state.runStats.kills,
    totalTurns: state.runStats.turns,
    baseGems: baseTotalGems,
    floorGems,
    bossGems,
    killGems,
    clearBonus,
    playerSpentGems: { ...(state.playerRunGemsSpent || {}) },
    playerBonusGems: { ...(state.playerRunGemsBonus || {}) },
  };

  if (isVictory) {
    appendBattleLog(
      state,
      `🏆 ${formatFloorLabel(currentFloor)} まで踏破（ボス討伐 ${bosses}体）！ 見事地下ダンジョンクリア（魔石100%持ち帰り）！！`,
      'kill'
    );
  } else if (isRetreat) {
    appendBattleLog(
      state,
      `🏕️ パーティは ${formatFloorLabel(currentFloor)} から自主帰還した！（魔石75%持ち帰り）`,
      'system'
    );
  } else {
    appendBattleLog(
      state,
      `💀 ${formatFloorLabel(currentFloor)} でパーティは力尽きた…（魔石50%持ち帰り）`,
      'danger'
    );
  }
}

/**
 * 寝落ち・離脱などによりホスト権限でプレイヤーを探索パーティから退出させる
 */
export function removePlayerFromRun(state, targetClientId) {
  if (!state || !targetClientId || state.phase === 'result') {
    return { ok: false, reason: '現在は退出処理を行えません。' };
  }
  const targetIdx = (state.players || []).findIndex(
    (p) => !p.isSummon && p.clientId === targetClientId
  );
  if (targetIdx < 0) {
    return { ok: false, reason: '対象のプレイヤーが見つかりません。' };
  }

  const targetPlayer = state.players[targetIdx];
  const targetName = targetPlayer.name || 'メンバー';
  const wasActiveUnit = state.activeUnitId === targetPlayer.id;

  // 該当プレイヤーとその召喚獣をパーティ配列から除外
  state.players = state.players.filter(
    (p) =>
      p.clientId !== targetClientId &&
      p.ownerClientId !== targetClientId &&
      p.ownerId !== targetPlayer.id
  );
  if (state.rewardChoices) delete state.rewardChoices[targetClientId];
  if (state.rewardSelections) delete state.rewardSelections[targetClientId];
  if (state.rewardPicksTotal) delete state.rewardPicksTotal[targetClientId];
  if (state.rewardPicksDone) delete state.rewardPicksDone[targetClientId];
  if (state.rewardPickHistory) delete state.rewardPickHistory[targetClientId];
  if (state.continueVotes) delete state.continueVotes[targetClientId];
  if (state.preBossEvent) {
    if (state.preBossEvent.completedPlayers) {
      delete state.preBossEvent.completedPlayers[targetClientId];
    }
    if (state.preBossEvent.decisionsByPlayer) {
      delete state.preBossEvent.decisionsByPlayer[targetClientId];
    }
    if (state.preBossEvent.openedByPlayer) {
      delete state.preBossEvent.openedByPlayer[targetClientId];
    }
    if (state.preBossEvent.resultsByPlayer) {
      delete state.preBossEvent.resultsByPlayer[targetClientId];
    }
    if (state.preBossEvent.purchasesByPlayer) {
      delete state.preBossEvent.purchasesByPlayer[targetClientId];
    }
    for (const offer of state.preBossEvent.offers || []) {
      if (offer.stockByPlayer) delete offer.stockByPlayer[targetClientId];
      if (offer.boughtByPlayer) delete offer.boughtByPlayer[targetClientId];
    }
  }

  appendBattleLog(state, `🚪 ${targetName} さんはパーティから離脱（退出）しました。`, 'system');

  const remainHumans = getHumanPlayers(state);
  if (state.hostClientId === targetClientId) {
    state.hostClientId = remainHumans[0]?.clientId || null;
  }
  if (remainHumans.length === 0) {
    finalizeRun(state, 'defeat');
    return { ok: true, targetName };
  }

  if (state.phase === 'battle') {
    const aliveHumans = remainHumans.filter((p) => p.alive && p.hp > 0);
    if (aliveHumans.length === 0) {
      finalizeRun(state, 'defeat');
      return { ok: true, targetName };
    }
    if (wasActiveUnit || !state.players.some((p) => p.id === state.activeUnitId)) {
      state.activeUnitId = null;
      checkBattleOutcomeOrAdvance(state);
    } else {
      state.timeline = predictTimeline(state, null, 9);
    }
  } else if (state.phase === 'reward') {
    const allSelected = remainHumans.every((p) => Boolean(state.rewardSelections?.[p.clientId]));
    if (allSelected) {
      if (state.lastBossReward) {
        state.phase = 'continue_choice';
        state.continueVotes = {};
        appendBattleLog(
          state,
          `⛺ ${formatFloorLabel(state.floor)} ボス討伐完了！「このまま帰還クリア」するか「さらに地下深層（${formatFloorLabel(state.floor + 1)}〜）へ潜る」か選んでください！`,
          'system'
        );
      } else if (shouldTriggerPreBossEvent(state)) {
        enterPreBossEvent(state);
      } else {
        setupFloorBattle(state, state.floor + 1);
      }
    }
  } else if (state.phase === 'pre_boss_event' && state.preBossEvent) {
    const allDone = remainHumans.every((p) =>
      Boolean(state.preBossEvent.completedPlayers?.[p.clientId])
    );
    if (allDone) {
      finalizePreBossTransition(state);
    }
  } else if (state.phase === 'continue_choice') {
    const votes = remainHumans.map((p) => state.continueVotes?.[p.clientId]).filter(Boolean);
    if (votes.length === remainHumans.length && votes.every((v) => v === votes[0])) {
      chooseContinueOrClear(state, remainHumans[0].clientId, votes[0], true);
    }
  }

  return { ok: true, targetName };
}

/**
 * 代理操作中・切断中のメンバーについて、報酬選択・ボス部屋前イベント・ボス討伐後続行選択の未完了ステップを自動代行進行する
 * @returns {{ resolvedCount: number, resolvedClientIds: string[] }}
 */
export function resolveProxyPendingPhases(state, proxyClientIds = [], hostClientId = null) {
  if (!state || !Array.isArray(proxyClientIds) || proxyClientIds.length === 0) {
    return { resolvedCount: 0, resolvedClientIds: [] };
  }
  const targetIds = Array.from(
    new Set(proxyClientIds.filter((cid) => Boolean(cid) && cid !== hostClientId))
  );
  if (targetIds.length === 0) {
    return { resolvedCount: 0, resolvedClientIds: [] };
  }

  let resolvedCount = 0;
  const resolvedSet = new Set();

  // reward -> pre_boss_event / continue_choice への連鎖遷移も含め、有界ループで安全に解決
  for (let pass = 0; pass < 4; pass++) {
    let progressedThisPass = false;

    if (state.phase === 'reward') {
      for (const cid of targetIds) {
        if (state.phase !== 'reward') break;
        const humanPlayers = getHumanPlayers(state);
        const inParty = humanPlayers.some((p) => p.clientId === cid);
        if (!inParty || state.rewardSelections?.[cid]) continue;

        let memberProgressed = false;
        let pickGuard = 0;
        while (state.phase === 'reward' && !state.rewardSelections?.[cid] && pickGuard < 4) {
          pickGuard += 1;
          const opts = state.rewardChoices?.[cid] || [];
          if (opts.length > 0) {
            const res = selectPlayerReward(state, cid, 0);
            if (res.ok) {
              memberProgressed = true;
            } else {
              break;
            }
          } else {
            // 選択肢が空になる極端なエッジケースでも進行不能にならないようスキップ確定
            state.rewardSelections = state.rewardSelections || {};
            state.rewardSelections[cid] = { id: 'skip', icon: '✓', name: 'スキップ' };
            memberProgressed = true;
            if (getHumanPlayers(state).every((p) => Boolean(state.rewardSelections?.[p.clientId]))) {
              if (state.lastBossReward) {
                state.phase = 'continue_choice';
                state.continueVotes = {};
                appendBattleLog(
                  state,
                  `⛺ ${formatFloorLabel(state.floor)} ボス討伐完了！「このまま帰還クリア」するか「さらに地下深層（${formatFloorLabel(state.floor + 1)}〜）へ潜る」か選んでください！`,
                  'system'
                );
              } else if (shouldTriggerPreBossEvent(state)) {
                enterPreBossEvent(state);
              } else {
                setupFloorBattle(state, state.floor + 1);
              }
            }
            break;
          }
        }
        if (memberProgressed) {
          resolvedCount += 1;
          resolvedSet.add(cid);
          progressedThisPass = true;
        }
      }
    } else if (state.phase === 'pre_boss_event' && state.preBossEvent) {
      for (const cid of targetIds) {
        if (state.phase !== 'pre_boss_event' || !state.preBossEvent) break;
        const inParty = getHumanPlayers(state).some((p) => p.clientId === cid);
        if (!inParty || state.preBossEvent.completedPlayers?.[cid]) continue;

        if (
          state.preBossEvent.kind === 'chest' &&
          !state.preBossEvent.resultsByPlayer?.[cid]
        ) {
          const chests = state.preBossEvent.chests || [];
          let freeIdx = chests.findIndex(
            (c) => Number(c.cost) === 0 && c.category === 'free_random'
          );
          if (freeIdx < 0) freeIdx = chests.findIndex((c) => Number(c.cost) === 0);
          if (freeIdx >= 0) {
            openPreBossChest(state, cid, freeIdx);
          }
        }
        const res = finishPreBossEvent(state, cid, 'auto', { hostClientId });
        if (res.ok) {
          resolvedCount += 1;
          resolvedSet.add(cid);
          progressedThisPass = true;
        }
      }
    } else if (state.phase === 'continue_choice') {
      const hostVote = hostClientId ? state.continueVotes?.[hostClientId] : null;
      if (hostVote) {
        for (const cid of targetIds) {
          if (state.phase !== 'continue_choice') break;
          const inParty = getHumanPlayers(state).some((p) => p.clientId === cid);
          if (!inParty || state.continueVotes?.[cid]) continue;
          const res = chooseContinueOrClear(state, cid, hostVote, false);
          if (res.ok) {
            resolvedCount += 1;
            resolvedSet.add(cid);
            progressedThisPass = true;
          }
        }
      }
    }

    if (!progressedThisPass) break;
  }

  return { resolvedCount, resolvedClientIds: [...resolvedSet] };
}

/**
 * 再接続・誤終了後の復帰時に、同一クライアントの既存参加枠（元キャラ）を特定する
 * 優先順位:
 * 1) clientId 完全一致
 * 2) 同一ルーム復帰用 resumeClientId 一致（非ホスト枠：WebRTC切断検知前の即再接続も含む）
 * 3) 永続 deviceClientId 一致（非ホスト枠：切断済みを最優先、ラン中なら非切断の残存枠も対象）
 */
export function findRejoinParticipantIndex(participants = [], incoming = {}) {
  if (!Array.isArray(participants) || participants.length === 0) return -1;
  const senderCid = typeof incoming.clientId === 'string' ? incoming.clientId.trim() : '';
  const resumeCid = typeof incoming.resumeClientId === 'string' ? incoming.resumeClientId.trim() : '';
  const deviceCid = typeof incoming.deviceClientId === 'string' ? incoming.deviceClientId.trim() : '';

  if (senderCid) {
    const exactIdx = participants.findIndex((p) => p && p.clientId === senderCid);
    if (exactIdx >= 0) return exactIdx;
  }

  if (resumeCid) {
    const resumeIdx = participants.findIndex(
      (p) => p && !p.isHost && p.clientId === resumeCid
    );
    if (resumeIdx >= 0) return resumeIdx;
  }

  if (deviceCid) {
    const discIdx = participants.findIndex(
      (p) => p && !p.isHost && p.disconnected && p.deviceClientId === deviceCid
    );
    if (discIdx >= 0) return discIdx;
    if (incoming.isInDungeon && !incoming.isGuestTestTab) {
      const activeDeviceIdx = participants.findIndex(
        (p) => p && !p.isHost && p.deviceClientId === deviceCid
      );
      if (activeDeviceIdx >= 0) return activeDeviceIdx;
    }
  }

  return -1;
}

function remapObjectKey(obj, oldKey, newKey) {
  if (!obj || typeof obj !== 'object' || oldKey === newKey) return;
  if (Object.prototype.hasOwnProperty.call(obj, oldKey)) {
    obj[newKey] = obj[oldKey];
    delete obj[oldKey];
  }
}

/**
 * ブラウザ終了後の再開時・マルチ再合流時などに clientId が新規採番された場合、
 * 進行中 gameState 内の対象 clientId / unitId 参照を一括で新しい ID へ付け替える
 */
export function remapClientIdInRunState(state, oldClientId, newClientId) {
  if (!state || typeof state !== 'object') return state;
  if (!oldClientId || !newClientId || oldClientId === newClientId) return state;

  if (state.hostClientId === oldClientId) {
    state.hostClientId = newClientId;
  }

  if (Array.isArray(state.players)) {
    for (const p of state.players) {
      if (!p) continue;
      if (!p.isSummon) {
        if (p.clientId === oldClientId) p.clientId = newClientId;
        if (p.id === oldClientId) p.id = newClientId;
      } else {
        if (p.ownerId === oldClientId) p.ownerId = newClientId;
        if (p.ownerClientId === oldClientId) p.ownerClientId = newClientId;
      }
      if (p.pendingCast && p.pendingCast.targetId === oldClientId) {
        p.pendingCast.targetId = newClientId;
      }
    }
  }

  if (state.activeUnitId === oldClientId) {
    state.activeUnitId = newClientId;
  }

  if (Array.isArray(state.proxyClientIds)) {
    state.proxyClientIds = state.proxyClientIds.map((cid) =>
      cid === oldClientId ? newClientId : cid
    );
  }

  remapObjectKey(state.rewardChoices, oldClientId, newClientId);
  remapObjectKey(state.rewardSelections, oldClientId, newClientId);
  remapObjectKey(state.rewardPicksTotal, oldClientId, newClientId);
  remapObjectKey(state.rewardPicksDone, oldClientId, newClientId);
  remapObjectKey(state.rewardPickHistory, oldClientId, newClientId);
  remapObjectKey(state.continueVotes, oldClientId, newClientId);
  remapObjectKey(state.playerRunGemsSpent, oldClientId, newClientId);
  remapObjectKey(state.playerRunGemsBonus, oldClientId, newClientId);
  remapObjectKey(state.birthstoneCompletedBy, oldClientId, newClientId);

  if (state.preBossEvent && typeof state.preBossEvent === 'object') {
    remapObjectKey(state.preBossEvent.completedPlayers, oldClientId, newClientId);
    remapObjectKey(state.preBossEvent.decisionsByPlayer, oldClientId, newClientId);
    remapObjectKey(state.preBossEvent.purchasesByPlayer, oldClientId, newClientId);
    remapObjectKey(state.preBossEvent.openedByPlayer, oldClientId, newClientId);
    remapObjectKey(state.preBossEvent.resultsByPlayer, oldClientId, newClientId);
    for (const offer of state.preBossEvent.offers || []) {
      if (!offer || typeof offer !== 'object') continue;
      remapObjectKey(offer.stockByPlayer, oldClientId, newClientId);
      remapObjectKey(offer.boughtByPlayer, oldClientId, newClientId);
    }
  }

  if (state.resultSummary && typeof state.resultSummary === 'object') {
    remapObjectKey(state.resultSummary.playerSpentGems, oldClientId, newClientId);
    remapObjectKey(state.resultSummary.playerBonusGems, oldClientId, newClientId);
  }

  if (state.lastActionEvent && typeof state.lastActionEvent === 'object') {
    if (state.lastActionEvent.actorId === oldClientId) {
      state.lastActionEvent.actorId = newClientId;
    }
    if (state.lastActionEvent.actorClientId === oldClientId) {
      state.lastActionEvent.actorClientId = newClientId;
    }
    if (state.lastActionEvent.statsDelta?.actorClientId === oldClientId) {
      state.lastActionEvent.statsDelta.actorClientId = newClientId;
    }
    for (const imp of state.lastActionEvent.impacts || []) {
      if (imp && imp.targetId === oldClientId) {
        imp.targetId = newClientId;
      }
    }
  }

  if (Array.isArray(state.floorTransitionHeals?.heals)) {
    for (const h of state.floorTransitionHeals.heals) {
      if (h && h.id === oldClientId) h.id = newClientId;
    }
  }
  if (Array.isArray(state.floorTransitionEvent?.heals)) {
    for (const h of state.floorTransitionEvent.heals) {
      if (h && h.id === oldClientId) h.id = newClientId;
    }
  }

  if (Array.isArray(state.timeline)) {
    for (const slot of state.timeline) {
      if (slot && slot.unitId === oldClientId) slot.unitId = newClientId;
    }
  }

  if (state.phase === 'battle') {
    state.timeline = predictTimeline(state);
  }

  return state;
}

/**
 * 復元直後のバトル状態で手番ユニットが欠損・行動不能になっている場合に安全に次手番へ復旧する
 */
export function ensureBattleStateResumable(state) {
  if (!state || typeof state !== 'object') return state;
  if (state.phase !== 'battle') return state;

  const activeUnit = findUnitById(state, state.activeUnitId);
  if (!canUnitTakeTurn(activeUnit)) {
    const aliveHumans = getHumanPlayers(state).filter((p) => p && p.alive && p.hp > 0);
    const aliveEnemies = (state.enemies || []).filter((e) => e && e.alive && e.hp > 0);
    if (aliveHumans.length > 0 && aliveEnemies.length > 0) {
      advanceToNextTurn(state);
    }
  }
  state.timeline = predictTimeline(state);
  return state;
}
