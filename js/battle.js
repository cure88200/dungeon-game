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
  ENEMIES,
  FLOOR_ENCOUNTERS,
  BOSS_ENCOUNTERS,
} from './data.js';
import { computePlayerBaseStats } from './storage.js';
import { extractSingleEmoji } from './emojis.js';

/** ユニットの実効ステータス（ジョブ特性・レリック・バフ込み）を計算する */
export function getEffectiveStats(unit) {
  if (unit.side === 'enemy') {
    let atkMul = 1;
    let spdMul = 1;
    for (const b of unit.buffs || []) {
      if (b.type === 'atk_up') atkMul += b.value;
      if (b.type === 'spd_up') spdMul += b.value;
    }
    return {
      maxHp: unit.maxHp,
      atk: Math.max(1, Math.round(unit.baseAtk * atkMul)),
      spd: Math.max(5, Math.round(unit.baseSpd * spdMul)),
      critRate: 0.05,
      critDmg: 1.4,
      lifesteal: 0,
      bonusDelayOnHit: 0,
      extraSkillDelay: 0,
      extraSkillHaste: 0,
      featherChance: 0,
      tricksterChance: 0,
      turnRegenRatio: 0,
      passiveDmgReduction: 0,
    };
  }

  // プレイヤーユニットの場合：レリックのスタック効果・バフ・ジョブ固有パッシブを計算
  const relics = unit.relics || {};
  const powerCnt = relics.relic_power_ring || 0;
  const swiftCnt = relics.relic_swift_boots || 0;
  const vitalCnt = relics.relic_vital_heart || 0;
  const vampCnt = relics.relic_vamp_fang || 0;
  const gearCnt = relics.relic_chrono_gear || 0;
  const featherCnt = relics.relic_twin_feather || 0;
  const critCnt = relics.relic_crit_lens || 0;
  const crownCnt = relics.relic_abyss_crown || 0;

  const hpMul = 1 + vitalCnt * 0.25 + crownCnt * 0.20;
  const resolvedMaxHp = Math.max(1, Math.round(unit.baseMaxHp * hpMul));

  let atkMul = 1 + powerCnt * 0.20 + crownCnt * 0.20;
  let spdMul = 1 + swiftCnt * 0.16 + crownCnt * 0.20;

  let hasAtkUpBuff = false;
  for (const b of unit.buffs || []) {
    if (b.type === 'atk_up') {
      atkMul += b.value;
      hasAtkUpBuff = true;
    }
    if (b.type === 'spd_up') spdMul += b.value;
  }

  // ジョブ固有パッシブ：ソードマスター『剣気集中』（攻撃バフ中さらに+15%）
  if (unit.jobId === 'swordmaster' && hasAtkUpBuff) {
    atkMul += 0.15;
  }

  // ジョブ固有パッシブ：バーサーカー『狂戦士の血』（減少HP割合に応じて最大+55%攻撃力UP）
  if (unit.jobId === 'berserker' && resolvedMaxHp > 0) {
    const curHp = Math.max(0, Math.min(resolvedMaxHp, unit.hp ?? resolvedMaxHp));
    const missingRatio = 1 - curHp / resolvedMaxHp;
    atkMul += missingRatio * 0.55;
  }

  const isChrono = unit.jobId === 'chronomancer';
  const isKnight = unit.jobId === 'aegisknight';
  const isTrickster = unit.jobId === 'trickster';

  return {
    maxHp: resolvedMaxHp,
    atk: Math.max(1, Math.round(unit.baseAtk * atkMul)),
    spd: Math.max(5, Math.round(unit.baseSpd * spdMul)),
    critRate: Math.min(0.95, (unit.baseCritRate || 0.08) + critCnt * 0.22),
    critDmg: (unit.baseCritDmg || 1.5) + critCnt * 0.40,
    lifesteal: vampCnt * 0.15,
    bonusDelayOnHit: gearCnt * 12,
    extraSkillDelay: gearCnt * 15 + (isChrono ? 15 : 0),
    extraSkillHaste: isChrono ? 15 : 0,
    featherChance: featherCnt > 0 ? Math.min(0.85, 0.30 + (featherCnt - 1) * 0.15) : 0,
    tricksterChance: isTrickster ? 0.22 : 0,
    turnRegenRatio: crownCnt * 0.10,
    passiveDmgReduction: isKnight ? 0.15 : 0,
  };
}

/** 新規ダンジョンランの初期ゲーム状態を生成する（ホスト側で実行） */
export function createRunState(
  participants,
  unionUnlockedIds,
  unlockOwnersMap = {},
  difficultyId = 'normal'
) {
  const diff = DIFFICULTIES[difficultyId] || DIFFICULTIES.normal;

  const players = participants.map((p, idx) => {
    const jobId = JOBS[p.jobId] ? p.jobId : 'swordmaster';
    const jobDef = JOBS[jobId];
    const base = computePlayerBaseStats(p.upgrades, jobId);
    const resolvedIcon = p.avatar
      ? extractSingleEmoji(p.avatar, jobDef.icon)
      : GAME_CONFIG.AVATARS[p.avatarIdx ?? idx % GAME_CONFIG.AVATARS.length];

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
      baseCritRate: base.critRate,
      baseCritDmg: base.critDmg,
      gemBonusRatio: base.gemBonusRatio || 0,
      gauge: 0,
      alive: true,
      freeTurnActive: false,
      skills: [...jobDef.starterSkills],
      cooldowns: {},
      buffs: [],
      relics: {},
    };
  });

  const state = {
    phase: 'battle', // 'battle' | 'reward' | 'result'
    difficultyId: diff.id,
    difficultyLabel: diff.label,
    floor: 1,
    maxFloors: diff.floors,
    turnCount: 0,
    activeUnitId: null,
    players,
    enemies: [],
    timeline: [],
    unionUnlockedIds: Array.from(new Set(unionUnlockedIds)),
    unlockOwnersMap,
    rewardChoices: {},
    rewardSelections: {},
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

  setupFloorBattle(state, 1);
  return state;
}

/** 指定階層のバトルをセットアップする */
export function setupFloorBattle(state, floor) {
  state.floor = floor;
  state.phase = 'battle';
  state.rewardChoices = {};
  state.rewardSelections = {};

  const diff = DIFFICULTIES[state.difficultyId] || DIFFICULTIES.normal;
  const partySize = Math.max(1, state.players.length);
  const hpScale =
    diff.enemyHpMul * (1 + (floor - 1) * 0.22) * (1 + (partySize - 1) * 0.68);
  const atkScale =
    diff.enemyAtkMul * (1 + (floor - 1) * 0.14) * (1 + (partySize - 1) * 0.12);
  const spdScale = diff.enemySpdMul;

  let chosenPattern;
  if (floor >= state.maxFloors) {
    chosenPattern = [...(BOSS_ENCOUNTERS[diff.id] || BOSS_ENCOUNTERS.normal)];
  } else {
    const clampedFloor = Math.min(6, Math.max(1, floor));
    const patterns = FLOOR_ENCOUNTERS[clampedFloor] || FLOOR_ENCOUNTERS[1];
    chosenPattern = [...patterns[Math.floor(Math.random() * patterns.length)]];
    if (partySize >= 3) {
      chosenPattern.push(floor >= 3 ? 'wisp' : 'goblin');
    }
  }

  const nameCounts = {};
  chosenPattern.forEach((eid) => {
    nameCounts[eid] = (nameCounts[eid] || 0) + 1;
  });
  const nameUsed = {};

  state.enemies = chosenPattern.map((enemyKey, idx) => {
    const def = ENEMIES[enemyKey];
    nameUsed[enemyKey] = (nameUsed[enemyKey] || 0) + 1;
    const suffix =
      nameCounts[enemyKey] > 1 ? ` ${String.fromCharCode(64 + nameUsed[enemyKey])}` : '';

    const scaledHp = Math.max(1, Math.round(def.baseHp * hpScale));
    const scaledAtk = Math.max(1, Math.round(def.baseAtk * atkScale));
    const scaledSpd = Math.max(5, Math.round(def.baseSpd * spdScale));
    return {
      id: `E-${floor}-${idx}-${enemyKey}`,
      enemyKey,
      name: `${def.name}${suffix}`,
      icon: def.icon,
      isBoss: !!def.isBoss,
      side: 'enemy',
      hp: scaledHp,
      maxHp: scaledHp,
      baseAtk: scaledAtk,
      baseSpd: scaledSpd,
      gauge: Math.floor(Math.random() * 28) + idx * 8,
      alive: true,
      isCharging: false,
      buffs: [],
      aiTurnCount: 0,
    };
  });

  state.players.forEach((p, idx) => {
    const eff = getEffectiveStats(p);
    p.maxHp = eff.maxHp;
    if (!p.alive) {
      p.alive = true;
      p.hp = Math.max(1, Math.round(p.maxHp * 0.4));
    } else if (floor > 1) {
      p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.2));
    } else {
      p.hp = p.maxHp;
    }

    const openingCnt = p.relics?.relic_opening_dash || 0;
    p.gauge = Math.min(100, 15 + idx * 6 + openingCnt * 35);
    p.freeTurnActive = false;
    p.buffs = [];
    p.cooldowns = {};
  });

  const floorTitle =
    floor === state.maxFloors
      ? `🔥 [${diff.label}] 最深部 Floor ${floor}/${state.maxFloors} — ボス出現！！`
      : `⚔️ [${diff.label}] Floor ${floor}/${state.maxFloors} — 戦闘開始！`;
  appendBattleLog(state, floorTitle, 'system');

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
  const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);

  if (alivePlayers.length === 0 || aliveEnemies.length === 0) {
    state.activeUnitId = null;
    state.timeline = [];
    return null;
  }

  // 二回行動（freeTurnActive）中のユニットがいれば即座にそのユニットの連続手番にする
  const freeActor = alivePlayers.find((p) => p.freeTurnActive);
  if (freeActor) {
    freeActor.freeTurnActive = false;
    state.activeUnitId = freeActor.id;
    state.turnCount += 1;
    state.runStats.turns += 1;
    state.timeline = predictTimeline(state);
    return freeActor;
  }

  const aliveUnits = [...alivePlayers, ...aliveEnemies];

  const readyNow = aliveUnits.filter((u) => u.gauge >= 100);
  if (readyNow.length === 0) {
    let minDt = Infinity;
    for (const u of aliveUnits) {
      const spd = getEffectiveStats(u).spd;
      const dt = (100 - u.gauge) / spd;
      if (dt < minDt) minDt = dt;
    }
    if (Number.isFinite(minDt) && minDt > 0) {
      for (const u of aliveUnits) {
        const spd = getEffectiveStats(u).spd;
        u.gauge = Math.min(160, u.gauge + spd * minDt);
      }
    }
  }

  aliveUnits.sort((a, b) => {
    if (Math.abs(b.gauge - a.gauge) > 0.001) return b.gauge - a.gauge;
    if (a.side !== b.side) return a.side === 'player' ? -1 : 1;
    return getEffectiveStats(b).spd - getEffectiveStats(a).spd;
  });

  const nextActor = aliveUnits[0];
  state.activeUnitId = nextActor.id;
  state.turnCount += 1;
  state.runStats.turns += 1;

  onUnitTurnStart(state, nextActor);

  state.timeline = predictTimeline(state);
  return nextActor;
}

/** ユニットの手番が回ってきた瞬間の処理 */
function onUnitTurnStart(state, unit) {
  if (unit.buffs && unit.buffs.length > 0) {
    unit.buffs = unit.buffs.filter((b) => b.type !== 'guard');
  }

  if (unit.cooldowns) {
    for (const skId of Object.keys(unit.cooldowns)) {
      if (unit.cooldowns[skId] > 0) {
        unit.cooldowns[skId] -= 1;
        if (unit.cooldowns[skId] <= 0) delete unit.cooldowns[skId];
      }
    }
  }

  if (unit.side === 'player') {
    const eff = getEffectiveStats(unit);
    // 星喰みの覇王冠のリジェネ
    if (eff.turnRegenRatio > 0 && unit.hp < eff.maxHp) {
      const heal = Math.max(1, Math.round(eff.maxHp * eff.turnRegenRatio));
      unit.hp = Math.min(eff.maxHp, unit.hp + heal);
      appendBattleLog(state, `👑 ${unit.name}は覇王冠の力でHPが ${heal} 回復した！`, 'heal');
    }

    // セイントプリースト固有パッシブ『聖なる祈り』：最もHP割合が低い負傷味方を8%回復
    if (unit.jobId === 'saintpriest') {
      const hurtAllies = state.players.filter((p) => p.alive && p.hp > 0 && p.hp < getEffectiveStats(p).maxHp);
      if (hurtAllies.length > 0) {
        hurtAllies.sort((a, b) => a.hp / getEffectiveStats(a).maxHp - b.hp / getEffectiveStats(b).maxHp);
        const target = hurtAllies[0];
        const tMax = getEffectiveStats(target).maxHp;
        target.maxHp = tMax;
        const prayHeal = Math.max(1, Math.round(tMax * 0.08));
        target.hp = Math.min(tMax, target.hp + prayHeal);
        appendBattleLog(
          state,
          `🌿 [聖なる祈り] ${unit.name}の祈りで ${target.name} のHPが ${prayHeal} 回復した！`,
          'heal'
        );
      }
    }
  }
}

/**
 * 行動順タイムラインを先読みシミュレーションする（向こう9手番分）
 */
export function predictTimeline(state, previewAction = null, count = 9) {
  const simUnits = getAliveUnits(state).map((u) => {
    const eff = getEffectiveStats(u);
    return {
      id: u.id,
      name: u.name,
      icon: u.icon,
      side: u.side,
      isBoss: !!u.isBoss,
      isCharging: !!u.isCharging,
      gauge: u.gauge,
      spd: eff.spd,
      bonusDelayOnHit: eff.bonusDelayOnHit || 0,
      extraSkillDelay: eff.extraSkillDelay || 0,
      extraSkillHaste: eff.extraSkillHaste || 0,
      freeTurnSim: false,
    };
  });

  if (simUnits.length === 0) return [];

  const result = [];
  const activeSim = simUnits.find((u) => u.id === state.activeUnitId) || null;

  if (!previewAction && activeSim) {
    result.push({
      unitId: activeSim.id,
      name: activeSim.name,
      icon: activeSim.icon,
      side: activeSim.side,
      isBoss: activeSim.isBoss,
      isCharging: activeSim.isCharging,
      isCurrent: true,
      gaugeNow: Math.round(activeSim.gauge),
    });
    activeSim.gauge = Math.max(0, activeSim.gauge - 100);
  } else if (previewAction && activeSim && previewAction.actorId === activeSim.id) {
    const skill = SKILLS[previewAction.skillId];
    if (skill) {
      result.push({
        unitId: activeSim.id,
        name: activeSim.name,
        icon: activeSim.icon,
        side: activeSim.side,
        isBoss: activeSim.isBoss,
        isCharging: activeSim.isCharging,
        isCurrent: true,
        gaugeNow: Math.round(activeSim.gauge),
      });

      if (skill.freeTurn) {
        activeSim.freeTurnSim = true;
      } else {
        let nextG = activeSim.gauge - (skill.gaugeCost ?? 100);
        if (skill.hasteAmount && skill.targetType === 'ally_all') {
          nextG += skill.hasteAmount + activeSim.extraSkillHaste;
        }
        activeSim.gauge = Math.max(-30, nextG);
      }

      const targets = resolveSimTargets(simUnits, activeSim, skill, previewAction.targetId);
      for (const t of targets) {
        if (skill.power > 0 && activeSim.bonusDelayOnHit > 0 && t.side === 'enemy') {
          t.gauge = Math.max(0, t.gauge - activeSim.bonusDelayOnHit);
        }
        if (skill.delayAmount && t.side === 'enemy') {
          const totalDelay = skill.delayAmount + activeSim.extraSkillDelay;
          t.gauge = Math.max(0, t.gauge - totalDelay);
        }
        if (skill.hasteAmount && t.side === 'player' && t.id !== activeSim.id) {
          const totalHaste = skill.hasteAmount + activeSim.extraSkillHaste;
          t.gauge = Math.min(150, t.gauge + totalHaste);
        }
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
        side: freeU.side,
        isBoss: freeU.isBoss,
        isCharging: freeU.isCharging,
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

    result.push({
      unitId: pick.id,
      name: pick.name,
      icon: pick.icon,
      side: pick.side,
      isBoss: pick.isBoss,
      isCharging: pick.isCharging,
      isCurrent: false,
      gaugeNow: Math.round(pick.gauge),
    });

    pick.gauge = Math.max(0, pick.gauge - 100);
  }

  return result;
}

function resolveSimTargets(simUnits, actor, skill, targetId) {
  if (skill.targetType === 'self') return [actor];
  if (skill.targetType === 'enemy_all') return simUnits.filter((u) => u.side === 'enemy');
  if (skill.targetType === 'ally_all') return simUnits.filter((u) => u.side === 'player');
  if (skill.targetType === 'enemy_single') {
    const found = simUnits.find((u) => u.id === targetId && u.side === 'enemy');
    return found ? [found] : simUnits.filter((u) => u.side === 'enemy').slice(0, 1);
  }
  if (skill.targetType === 'ally_single') {
    const found = simUnits.find((u) => u.id === targetId && u.side === 'player');
    return found ? [found] : [actor];
  }
  return [];
}

/**
 * プレイヤーのコマンド選択を実行する（ホスト側で検証・計算）
 */
export function executePlayerAction(state, clientId, skillId, targetId) {
  if (state.phase !== 'battle') {
    return { ok: false, reason: '現在は戦闘フェーズではありません。' };
  }

  const actor = state.players.find((p) => p.clientId === clientId);
  if (!actor || !actor.alive) {
    return { ok: false, reason: '行動可能なキャラクターがいません。' };
  }
  if (state.activeUnitId !== actor.id) {
    return { ok: false, reason: 'まだあなたの手番ではありません。' };
  }

  const skill = SKILLS[skillId];
  if (!skill || !actor.skills.includes(skillId)) {
    return { ok: false, reason: '使用できないスキルです。' };
  }
  if ((actor.cooldowns?.[skillId] || 0) > 0) {
    return { ok: false, reason: 'クールダウン中です。' };
  }

  const targets = resolveActualTargets(state, actor, skill, targetId);
  if (targets.length === 0) {
    return { ok: false, reason: '有効な対象がいません。' };
  }

  const impacts = [];
  let totalDamageDealt = 0;
  let killsThisAction = 0;
  let anyCrit = false;

  // 0. 自傷コスト処理（バーサーカーの『ブラッドレイジ』等）
  if (skill.selfHpCostRatio && actor.hp > 1) {
    const preEff = getEffectiveStats(actor);
    const hpCost = Math.min(actor.hp - 1, Math.max(1, Math.round(preEff.maxHp * skill.selfHpCostRatio)));
    actor.hp -= hpCost;
    impacts.push({
      targetId: actor.id,
      targetName: actor.name,
      damage: hpCost,
    });
  }

  // 自傷後に実効ステータスを再評価（バーサーカーの背水パッシブが即座に乗る！）
  const effActor = getEffectiveStats(actor);

  // 1. 攻撃ダメージ・遅延処理
  if (skill.power > 0) {
    let effectivePower = skill.power;
    // イージスナイトの逆境強撃『リベンジスマッシュ』：減少HP割合に応じて威力加算
    if (skill.missingHpBonusScale && effActor.maxHp > 0) {
      const missingRatio = Math.max(0, 1 - actor.hp / effActor.maxHp);
      effectivePower += missingRatio * skill.missingHpBonusScale;
    }

    const totalCritRate = Math.min(0.98, effActor.critRate + (skill.bonusCritRate || 0));

    for (const target of targets) {
      const isCrit = Math.random() < totalCritRate;
      if (isCrit) anyCrit = true;

      const chargeBreakMul = target.isCharging && skill.delayAmount ? 1.3 : 1.0;
      const variance = 0.94 + Math.random() * 0.12;
      let rawDmg = effActor.atk * effectivePower * chargeBreakMul * variance;
      if (isCrit) rawDmg *= effActor.critDmg;

      const dmg = Math.max(1, Math.round(rawDmg));
      target.hp = Math.max(0, target.hp - dmg);
      totalDamageDealt += dmg;

      let totalDelayApplied = 0;
      if (effActor.bonusDelayOnHit > 0 && target.hp > 0) {
        totalDelayApplied += effActor.bonusDelayOnHit;
      }
      if (skill.delayAmount && target.hp > 0) {
        totalDelayApplied += skill.delayAmount + effActor.extraSkillDelay;
      }
      if (totalDelayApplied > 0 && target.hp > 0) {
        target.gauge = Math.max(0, target.gauge - totalDelayApplied);
      }

      let defeated = false;
      if (target.hp <= 0 && target.alive) {
        target.alive = false;
        target.gauge = 0;
        target.isCharging = false;
        defeated = true;
        killsThisAction += 1;
        state.runStats.kills += 1;
      }

      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg,
        isCrit,
        delay: totalDelayApplied,
        chargeBreak: chargeBreakMul > 1,
        defeated,
      });

      const critText = isCrit ? '【CRITICAL!】' : '';
      const delayText = totalDelayApplied > 0 ? ` (ゲージ-${totalDelayApplied})` : '';
      appendBattleLog(
        state,
        `${actor.icon} ${actor.name}の『${skill.name}』！ ${target.name}に ${dmg} ダメージ！${critText}${delayText}`,
        isCrit ? 'crit' : 'player'
      );
      if (defeated) {
        appendBattleLog(state, `✨ ${target.name} を撃破した！`, 'kill');
      }
    }

    // 攻撃後に「集中(atk_up 1T)」バフを消費
    actor.buffs = (actor.buffs || []).filter((b) => !(b.type === 'atk_up' && b.turns <= 1));
    for (const b of actor.buffs) {
      if (b.turns > 1) b.turns -= 1;
    }

    // 吸血レリック回復
    if (effActor.lifesteal > 0 && totalDamageDealt > 0 && actor.alive) {
      const vampHeal = Math.max(1, Math.round(totalDamageDealt * effActor.lifesteal));
      actor.maxHp = effActor.maxHp;
      actor.hp = Math.min(actor.maxHp, actor.hp + vampHeal);
      impacts.push({
        targetId: actor.id,
        targetName: actor.name,
        heal: vampHeal,
      });
      appendBattleLog(state, `🦇 紅月の牙で ${actor.name} のHPが ${vampHeal} 吸収回復！`, 'heal');
    }

    // トリックスター『デスティニードロー』のランダム味方全体支援効果
    if (skill.randomPartyBonus) {
      const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
      if (Math.random() < 0.5) {
        for (const p of alivePlayers) {
          const pEff = getEffectiveStats(p);
          p.maxHp = pEff.maxHp;
          const h = Math.max(1, Math.round(p.maxHp * 0.20));
          p.hp = Math.min(p.maxHp, p.hp + h);
          impacts.push({ targetId: p.id, targetName: p.name, heal: h });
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
  }

  // 2. 回復・味方加速・バフ処理
  if (skill.healRatio || skill.hasteAmount || skill.selfBuff || skill.targetBuff) {
    for (const target of targets) {
      const effTarget = getEffectiveStats(target);
      target.maxHp = effTarget.maxHp;

      let healAmt = 0;
      if (skill.healRatio) {
        healAmt = Math.max(
          1,
          Math.round(target.maxHp * skill.healRatio + effActor.atk * (skill.healAtkScale || 0))
        );
        target.hp = Math.min(target.maxHp, target.hp + healAmt);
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

      const buffToApply = skill.selfBuff || skill.targetBuff;
      if (buffToApply) {
        target.buffs = (target.buffs || []).filter((b) => b.type !== buffToApply.type);
        target.buffs.push({ ...buffToApply });
      }

      impacts.push({
        targetId: target.id,
        targetName: target.name,
        heal: healAmt,
        haste: hasteAmt,
        buffName: buffToApply?.name || null,
      });
    }

    if (skill.freeTurn) {
      appendBattleLog(
        state,
        `⚡ ${actor.name}の『${skill.name}』！ 攻撃力を高め、即座に連続行動！！`,
        'buff'
      );
    } else if (skill.id === 'guard' || skill.id === 'smoke_guard') {
      appendBattleLog(
        state,
        `🛡️ ${actor.name}は『${skill.name}』で身構えた！（被ダメ軽減＆次ターン早回し）`,
        'buff'
      );
    } else {
      appendBattleLog(state, `✨ ${actor.name}が『${skill.name}』を発動！`, 'heal');
    }
  }

  // 3. クールダウン設定
  if (skill.cooldown > 0) {
    actor.cooldowns[skill.id] = skill.cooldown;
  }

  // 4. 行動後ゲージ処理（二回行動スキル / 双翼のフェザー / トリックスター判定）
  let triggeredFeather = false;
  if (skill.freeTurn) {
    actor.freeTurnActive = true;
  } else {
    let nextGauge = Math.max(-25, actor.gauge - (skill.gaugeCost ?? 100));
    if (skill.hasteAmount && (skill.targetType === 'ally_all' || targetId === actor.id)) {
      nextGauge += skill.hasteAmount + effActor.extraSkillHaste;
    }
    if (skill.randomPartyBonus && impacts.some((imp) => imp.haste === 35 && imp.targetId === actor.id)) {
      nextGauge += 35;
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
    actor.gauge = Math.min(140, Math.max(0, nextGauge));
  }

  const basicActionIds = new Set([
    'slash',
    'twin_fang',
    'shield_bash',
    'chrono_bolt',
    'holy_ray',
    'wild_swing',
    'trick_card',
    'guard',
  ]);
  const isSpecialSkill = !basicActionIds.has(skill.id);

  state.actionSeq += 1;
  state.lastActionEvent = {
    seq: state.actionSeq,
    actorId: actor.id,
    actorClientId: actor.clientId,
    actorName: actor.name,
    side: 'player',
    skillId: skill.id,
    skillName: skill.name,
    sfx: anyCrit ? 'crit' : skill.sfx,
    impacts,
    triggeredFeather,
    statsDelta: {
      actorClientId: actor.clientId,
      damage: totalDamageDealt,
      skillUsed: isSpecialSkill ? 1 : 0,
      partyKills: killsThisAction,
    },
  };

  checkBattleOutcomeOrAdvance(state);
  return { ok: true };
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
      return found ? [found] : [actor];
    }
    default:
      return [];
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

  actor.aiTurnCount = (actor.aiTurnCount || 0) + 1;
  const effEnemy = getEffectiveStats(actor);
  const impacts = [];
  let actionName = '体当たり';
  let sfx = 'enemy_hit';

  if (actor.isCharging) {
    actor.isCharging = false;
    sfx = 'heavy';
    if (actor.isBoss) {
      actionName = '時空崩壊ブレス';
      for (const target of alivePlayers) {
        const dmg = applyDamageToPlayer(target, effEnemy.atk * 1.65);
        target.gauge = Math.max(0, target.gauge - 20);
        impacts.push({
          targetId: target.id,
          targetName: target.name,
          damage: dmg.damage,
          guarded: dmg.guarded,
          delay: 20,
          defeated: !target.alive,
        });
      }
      appendBattleLog(
        state,
        `🐉 ${actor.name}の超必殺『${actionName}』！！ 味方全体に衝撃波とゲージ遅延！`,
        'danger'
      );
    } else {
      actionName = 'メガトン粉砕撃';
      const target = pickWeightedPlayerTarget(alivePlayers);
      const dmg = applyDamageToPlayer(target, effEnemy.atk * 1.85);
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg.damage,
        guarded: dmg.guarded,
        defeated: !target.alive,
      });
      appendBattleLog(
        state,
        `🗿 ${actor.name}の『${actionName}』！ ${target.name}に ${dmg.damage} ダメージ！${dmg.guarded ? '（軽減！）' : ''}`,
        'danger'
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
  } else if (actor.isBoss && Math.random() < 0.4) {
    actionName = 'クロノテイル';
    sfx = 'enemy_hit';
    for (const target of alivePlayers) {
      const dmg = applyDamageToPlayer(target, effEnemy.atk * 0.9);
      impacts.push({
        targetId: target.id,
        targetName: target.name,
        damage: dmg.damage,
        guarded: dmg.guarded,
        defeated: !target.alive,
      });
    }
    appendBattleLog(state, `🐉 ${actor.name}の『${actionName}』！ 味方全体をなぎ払った！`, 'enemy');
  } else {
    const target = pickWeightedPlayerTarget(alivePlayers);
    const isSlimeSlow = actor.enemyKey === 'slime' && Math.random() < 0.4;
    actionName = isSlimeSlow ? 'ねばねば弾' : actor.enemyKey === 'goblin' ? '俊足斬り' : 'クロノクロー';
    const dmg = applyDamageToPlayer(target, effEnemy.atk * (isSlimeSlow ? 0.85 : 1.0));
    let delayVal = 0;
    if (isSlimeSlow && target.alive) {
      delayVal = 20;
      target.gauge = Math.max(0, target.gauge - delayVal);
    }
    impacts.push({
      targetId: target.id,
      targetName: target.name,
      damage: dmg.damage,
      guarded: dmg.guarded,
      delay: delayVal,
      defeated: !target.alive,
    });
    appendBattleLog(
      state,
      `${actor.icon} ${actor.name}の『${actionName}』！ ${target.name}に ${dmg.damage} ダメージ！${dmg.guarded ? '（軽減！）' : ''}${delayVal ? ' (ゲージ-20)' : ''}`,
      'enemy'
    );
  }

  for (const imp of impacts) {
    if (imp.defeated) {
      appendBattleLog(state, `💫 ${imp.targetName} は戦闘不能になった…！`, 'danger');
    }
  }

  actor.gauge = Math.max(0, actor.gauge - (actor.isCharging ? 85 : 100));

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

  checkBattleOutcomeOrAdvance(state);
  return state.lastActionEvent;
}

function pickRandomTarget(list) {
  return list[Math.floor(Math.random() * list.length)];
}

/** イージスナイトの挑発特性（狙われ率2倍）を考慮したターゲット選出 */
function pickWeightedPlayerTarget(alivePlayers) {
  let totalWeight = 0;
  const weights = alivePlayers.map((p) => {
    const w = p.jobId === 'aegisknight' ? 2.0 : 1.0;
    totalWeight += w;
    return w;
  });
  let r = Math.random() * totalWeight;
  for (let i = 0; i < alivePlayers.length; i++) {
    r -= weights[i];
    if (r <= 0) return alivePlayers[i];
  }
  return alivePlayers[alivePlayers.length - 1];
}

function applyDamageToPlayer(player, rawAtk) {
  const variance = 0.92 + Math.random() * 0.16;
  const effP = getEffectiveStats(player);
  const hasGuard = (player.buffs || []).some((b) => b.type === 'guard');
  const guardMul = hasGuard ? 0.5 : 1.0;
  const passiveMul = 1 - (effP.passiveDmgReduction || 0);
  const damage = Math.max(1, Math.round(rawAtk * variance * guardMul * passiveMul));
  player.hp = Math.max(0, player.hp - damage);
  if (player.hp <= 0) {
    player.alive = false;
    player.gauge = 0;
    player.freeTurnActive = false;
  }
  return { damage, guarded: hasGuard || effP.passiveDmgReduction > 0 };
}

function checkBattleOutcomeOrAdvance(state) {
  const alivePlayers = state.players.filter((p) => p.alive && p.hp > 0);
  const aliveEnemies = state.enemies.filter((e) => e.alive && e.hp > 0);

  if (alivePlayers.length === 0) {
    finalizeRun(state, false);
    return;
  }

  if (aliveEnemies.length === 0) {
    if (state.floor >= state.maxFloors) {
      finalizeRun(state, true);
      return;
    }

    state.phase = 'reward';
    state.activeUnitId = null;
    state.timeline = [];
    generateFloorRewards(state);
    appendBattleLog(
      state,
      `🎉 Floor ${state.floor} クリア！ 戦利品（レリック／スキル）を1つ選んでください！`,
      'kill'
    );
    return;
  }

  advanceToNextTurn(state);
}

/**
 * 戦闘勝利時の報酬3択を各プレイヤーごとに生成する
 */
function generateFloorRewards(state) {
  const unionSet = new Set(state.unionUnlockedIds);
  state.rewardChoices = {};
  state.rewardSelections = {};

  for (const p of state.players) {
    const pool = [];

    for (const relic of Object.values(RELICS)) {
      if (relic.initialUnlocked || unionSet.has(relic.id)) {
        pool.push({
          kind: 'relic',
          id: relic.id,
          name: relic.name,
          icon: relic.icon,
          rarity: relic.rarity,
          description: relic.description,
          currentStacks: p.relics?.[relic.id] || 0,
          owners: state.unlockOwnersMap?.[relic.id] || [],
          isSpecialUnlock: !relic.initialUnlocked,
        });
      }
    }

    for (const skill of Object.values(SKILLS)) {
      if (!skill.rewardPool) continue;
      if (p.skills.includes(skill.id)) continue;
      if (skill.initialUnlocked || unionSet.has(skill.id)) {
        pool.push({
          kind: 'skill',
          id: skill.id,
          name: `スキル習得：${skill.name}`,
          icon: skill.icon,
          rarity: skill.initialUnlocked ? 'uncommon' : 'rare',
          description: skill.description,
          currentStacks: 0,
          owners: state.unlockOwnersMap?.[skill.id] || [],
          isSpecialUnlock: !skill.initialUnlocked,
        });
      }
    }

    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    state.rewardChoices[p.clientId] = shuffled.slice(0, 3);
  }
}

export function selectPlayerReward(state, clientId, optionIndex) {
  if (state.phase !== 'reward') return { ok: false };
  if (state.rewardSelections[clientId]) return { ok: false, reason: '既に選択済みです' };

  const options = state.rewardChoices[clientId] || [];
  const chosen = options[optionIndex];
  if (!chosen) return { ok: false, reason: '無効な選択肢です' };

  const player = state.players.find((p) => p.clientId === clientId);
  if (!player) return { ok: false };

  if (chosen.kind === 'relic') {
    player.relics[chosen.id] = (player.relics[chosen.id] || 0) + 1;
    const eff = getEffectiveStats(player);
    const oldMax = player.maxHp;
    player.maxHp = eff.maxHp;
    if (chosen.id === 'relic_vital_heart') {
      const gain = Math.max(player.maxHp - oldMax, Math.round(player.maxHp * 0.3));
      player.hp = Math.min(player.maxHp, player.hp + gain);
    } else if (player.maxHp > oldMax) {
      player.hp = Math.min(player.maxHp, player.hp + (player.maxHp - oldMax));
    }
  } else if (chosen.kind === 'skill') {
    if (!player.skills.includes(chosen.id)) {
      player.skills.push(chosen.id);
    }
  }

  state.rewardSelections[clientId] = chosen;
  appendBattleLog(state, `🎁 ${player.name}は『${chosen.icon} ${chosen.name}』を獲得した！`, 'buff');

  const allSelected = state.players.every((p) => Boolean(state.rewardSelections[p.clientId]));
  if (allSelected) {
    setupFloorBattle(state, state.floor + 1);
  }

  return { ok: true, allSelected };
}

function finalizeRun(state, victory) {
  state.phase = 'result';
  state.activeUnitId = null;
  state.timeline = [];
  state.runStats.victory = victory;

  const diff = DIFFICULTIES[state.difficultyId] || DIFFICULTIES.normal;
  const floorGems = victory ? state.maxFloors * 12 : Math.max(1, state.floor - 1) * 10 + 6;
  const killGems = state.runStats.kills * 3;
  const clearBonus = victory ? 35 : 0;
  const baseTotalGems = Math.max(
    1,
    Math.round((floorGems + killGems + clearBonus) * (diff.gemMul || 1.0))
  );

  state.resultSummary = {
    victory,
    difficultyId: diff.id,
    difficultyLabel: diff.label,
    gemMul: diff.gemMul || 1.0,
    reachedFloor: state.floor,
    totalKills: state.runStats.kills,
    totalTurns: state.runStats.turns,
    baseGems: baseTotalGems,
    floorGems,
    killGems,
    clearBonus,
  };

  if (victory) {
    appendBattleLog(
      state,
      `🏆 最深部ボス討伐成功！！ ダンジョン完全踏破おめでとうございます！！`,
      'kill'
    );
  } else {
    appendBattleLog(
      state,
      `💀 パーティは力尽きた… しかし持ち帰った魔石でさらに強くなれる！`,
      'danger'
    );
  }
}
