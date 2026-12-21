import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

localStorage.clear();
sessionStorage.clear();

if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
window.addEventListener = () => {};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. HTML ID 整合性 & README内容チェック
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsReferencedIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const missingIds = jsReferencedIds.filter((id) => !htmlIds.has(id));
assert.deepEqual(missingIds, [], `index.html に存在しないIDがあります: ${missingIds.join(', ')}`);

assert.equal(/risk\s*of\s*rain|リスクオブレイン/i.test(readme), false, 'READMEに他作品名が含まれないこと');
assert.equal(/公開方法/.test(readme), false, 'READMEに公開方法セクションが含まれないこと');
console.log(`✅ DOM ID整合性＆READMEチェック合格 (HTML ID数: ${htmlIds.size})`);

// 2. ジョブごとの回避率 & 回避判定テスト
const dataMod = await import(pathToFileURL(path.join(ROOT, 'js/data.js')).href);
const storageMod = await import(pathToFileURL(path.join(ROOT, 'js/storage.js')).href);
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);
const { sound } = await import(pathToFileURL(path.join(ROOT, 'js/audio.js')).href);

const shadowStats = storageMod.computePlayerBaseStats({}, 'shadowrunner');
const knightStats = storageMod.computePlayerBaseStats({}, 'aegisknight');
assert.equal(shadowStats.evadeRate, 0.60);
assert.equal(knightStats.evadeRate, 0.03);
assert.ok(shadowStats.evadeRate > knightStats.evadeRate, 'ジョブごとに回避率が異なること');

// 回避率バフ＆レリック加算、および上限85%回避時のノーダメ判定テスト
const evadeRun = battleMod.createRunState(
  [
    {
      clientId: 'P-EVADE',
      name: 'シャドウ',
      avatar: '🥷',
      jobId: 'shadowrunner',
      unlockedIds: dataMod.getInitialUnlockedIds(),
      upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    },
  ],
  dataMod.getInitialUnlockedIds(),
  {},
  'normal'
);
const pEvade = evadeRun.players[0];
pEvade.relics.relic_phantom_cloak = 2; // +24%
pEvade.buffs.push({ type: 'guard', name: '煙幕', value: 0.5, evadeBonus: 0.30, turns: 1 });
const effEvade = battleMod.getEffectiveStats(pEvade);
// 0.60 + 0.24 + 0.30 = 1.14 -> 上限キャップ 0.90（超過0.24の50% = かすり軽減0.12）
assert.equal(effEvade.evadeRate, 0.90, '回避率がバフとレリックで上昇し上限90%にキャップされること');
assert.ok(Math.abs(effEvade.evadeOverflowDmgRed - 0.12) < 1e-6, '90%超過分0.24の50%がかすり軽減12%へ変換されること');

// 確定回避テスト (回避上限90%の下、Math.randomを確定させて敵ターン実行)
const origRandom = Math.random;
Math.random = () => 0.01;
try {
  const preHp = pEvade.hp;
  evadeRun.activeUnitId = evadeRun.enemies[0].id;
  const evLog = battleMod.executeEnemyTurn(evadeRun);
  assert.ok(evLog.impacts.some((i) => i.targetId === pEvade.id), '敵攻撃のインパクト対象に含まれること');
  assert.equal(pEvade.hp, preHp, '回避発動時はダメージを受けないこと');
  assert.equal(evLog.impacts.find((i) => i.targetId === pEvade.id).evaded, true);
} finally {
  Math.random = origRandom;
}
console.log('✅ ジョブごと回避率・回避バフ・ノーダメージ回避判定テスト合格');

// 3. 階層ごとの敵強化 & 5階層ごとボス & ボスレアドロップ & 続行/帰還選択ループテスト
const loopRun = battleMod.createRunState(
  [
    {
      clientId: 'P1',
      name: 'テスト1',
      avatar: '🗡️',
      jobId: 'swordmaster',
      unlockedIds: Object.keys(dataMod.RELICS),
      upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    },
  ],
  Object.keys(dataMod.RELICS),
  {},
  'normal'
);
const floor1EnemyHp = loopRun.enemies[0].maxHp;
loopRun.players[0].baseAtk = 9999;
loopRun.players[0].baseMaxHp = 9999;
loopRun.players[0].baseSpd = 999;
loopRun.players[0].hp = 9999;

// 1F -> 10Fボス撃破 -> 11F深層へ続行 -> 20Fボス撃破 -> クリア帰還までシミュレーション
let guardLoop = 0;
let sawFloor10Boss = false;
let sawFloor20Boss = false;
let choseContinueAt10 = false;
let preBossEventCount = 0;

while (loopRun.phase !== 'result' && guardLoop < 600) {
  guardLoop += 1;
  if (loopRun.phase === 'battle') {
    if (loopRun.floor === 5) {
      assert.equal(loopRun.enemies.some((e) => e.isBoss), false, 'Floor 5 は通常階層であること');
    }
    if (loopRun.floor === 10 && loopRun.enemies.some((e) => e.isBoss)) {
      sawFloor10Boss = true;
      // 階層スケーリングで1Fより10FボスのHPが圧倒的に高いことを確認
      assert.ok(loopRun.enemies[0].maxHp > floor1EnemyHp * 3);
    }
    if (loopRun.floor === 20 && loopRun.enemies.some((e) => e.isBoss)) {
      sawFloor20Boss = true;
      assert.ok(loopRun.enemies[0].name.includes('深度Lv.2'), '2周目ボスに深度表記が付くこと');
    }

    if (loopRun.activeUnitId?.startsWith('E-')) {
      battleMod.executeEnemyTurn(loopRun);
    } else {
      const aliveEnemy = loopRun.enemies.find((e) => e.alive);
      battleMod.executePlayerAction(loopRun, 'P1', 'slash', aliveEnemy.id);
    }
  } else if (loopRun.phase === 'reward') {
    if (loopRun.floor === 10 || loopRun.floor === 20) {
      assert.equal(loopRun.lastBossReward, true, 'ボス階撃破後はボスレアドロップ枠になること');
      assert.equal(loopRun.rewardChoices.P1[0].isBossDrop, true);
    }
    battleMod.selectPlayerReward(loopRun, 'P1', 0);
  } else if (loopRun.phase === 'pre_boss_event') {
    preBossEventCount += 1;
    assert.ok(
      loopRun.floor === 9 || loopRun.floor === 19,
      `ボス直前イベントは9F/19Fクリア時に発生すること (floor=${loopRun.floor})`
    );
    battleMod.finishPreBossEvent(loopRun, 'P1');
  } else if (loopRun.phase === 'continue_choice') {
    if (!choseContinueAt10 && loopRun.floor === 10) {
      choseContinueAt10 = true;
      battleMod.chooseContinueOrClear(loopRun, 'P1', 'continue', true);
      assert.equal(loopRun.phase, 'battle');
      assert.equal(loopRun.floor, 11, '深層続行でFloor 11へ進むこと');
    } else {
      battleMod.chooseContinueOrClear(loopRun, 'P1', 'clear', true);
    }
  }
}

assert.equal(preBossEventCount, 2, '10F直前と20F直前の2回イベント部屋を経由すること');
assert.equal(sawFloor10Boss, true, 'Floor 10でボスが出現したこと');
assert.equal(sawFloor20Boss, true, '深層続行後のFloor 20で2体目のボスが出現したこと');
assert.equal(loopRun.phase, 'result');
assert.equal(loopRun.resultSummary.victory, true);
assert.equal(loopRun.resultSummary.reachedFloor, 20);
assert.equal(loopRun.resultSummary.bossesDefeated, 2);
console.log('✅ 階層敵スケーリング・10F毎ボス・レアドロップ・深層続行/帰還選択ループ検証合格');

// 4. スマホ振動メソッド安全性テスト
sound.haptic('turn');
sound.haptic('hit');
sound.haptic('evade');
const vState = sound.toggleVibrate();
assert.equal(typeof vState, 'boolean');
console.log('✅ スマホ触覚振動モジュール検証合格');
