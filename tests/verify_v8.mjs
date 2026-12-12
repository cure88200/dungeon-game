import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

localStorage.clear();
sessionStorage.clear();
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
window.addEventListener = () => {};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataMod = await import(pathToFileURL(path.join(ROOT, 'js/data.js')).href);
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);

const { JOBS, SKILLS, RELICS, GAME_CONFIG } = dataMod;
const {
  createRunState,
  getEffectiveStats,
  executePlayerAction,
  retreatRun,
  previewCurrentBaseGems,
  chooseContinueOrClear,
} = battleMod;

// 1. アーチャー性能＆無詠唱連射＆「鷹の目」会心スタック検証
assert.ok(GAME_CONFIG.AVATARS.includes('🏹'), '弓絵文字がアバター一覧にあること');
const archer = JOBS.archer;
assert.ok(archer, 'JOBS.archer が定義されていること');
assert.equal(archer.name, '弓兵');
assert.equal(archer.initialUnlocked, true, 'アーチャーは初期解放されていること');
assert.ok(archer.statMods.hpMul < 0.85, `アーチャーは低HP倍率であること (${archer.statMods.hpMul})`);
assert.ok(archer.statMods.evadeRate >= 0.2, `アーチャーは高回避率であること (${archer.statMods.evadeRate})`);
assert.equal(archer.statMods.atkMul, 1.0, 'アーチャーの攻撃倍率は標準(1.0)であること');

for (const skId of archer.starterSkills) {
  const sk = SKILLS[skId];
  assert.ok(sk, `アーチャー初期スキル ${skId} が存在すること`);
  assert.equal(sk.castTurns || 0, 0, `アーチャースキル ${skId} は無詠唱(0ターン)であること`);
}

const archerRun = createRunState(
  [
    {
      clientId: 'ARCH-1',
      name: 'テスト弓',
      avatar: '🏹',
      jobId: 'archer',
      unlockedIds: dataMod.getInitialUnlockedIds(),
      upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    },
  ],
  dataMod.getInitialUnlockedIds(),
  {},
  'normal'
);

const archPlayer = archerRun.players[0];
archerRun.enemies.forEach((e) => {
  e.hp = 9999;
  e.maxHp = 9999;
  e.alive = true;
});

const baseCrit = getEffectiveStats(archPlayer).critRate;
for (let i = 1; i <= 3; i++) {
  archerRun.phase = 'battle';
  archerRun.activeUnitId = archPlayer.id;
  archPlayer.cooldowns = {};
  archPlayer.gauge = 100;
  const res = executePlayerAction(archerRun, archPlayer.clientId, 'quick_arrow', archerRun.enemies[0].id);
  assert.equal(res.ok, true, `${i}回目 quick_arrow 発動成功`);
  assert.equal(res.castingStarted, undefined, 'アーチャースキルは詠唱待機にならず即発すること');
}
const focusedCrit = getEffectiveStats(archPlayer).critRate;
assert.ok(
  focusedCrit > baseCrit + 0.25,
  `鷹の目3スタック後は会心率が大幅上昇すること (${baseCrit.toFixed(2)} -> ${focusedCrit.toFixed(2)})`
);
console.log(`✅ アーチャー性能・無詠唱連射・鷹の目検証合格 (crit: ${Math.round(baseCrit * 100)}% -> ${Math.round(focusedCrit * 100)}%)`);

// 2. レリック拡充（22種）＆ 4等級レアリティ分布＆全レリック効果適用検証
const relicList = Object.values(RELICS);
assert.ok(relicList.length >= 20, `レリックが20種以上に増えていること (現在: ${relicList.length}種)`);

const tiers = ['common', 'uncommon', 'rare', 'legendary'];
const allRewardItems = [
  ...relicList,
  ...Object.values(SKILLS).filter((s) => s.rewardPool),
];
for (const tier of tiers) {
  const count = allRewardItems.filter((x) => x.rarity === tier).length;
  assert.ok(count >= 3, `レア度 ${tier} に十分なアイテムがあること (${count}種)`);
}

// 新レリック満載で getEffectiveStats ＆ setupFloorBattle が安全に計算されること
for (const r of relicList) {
  archPlayer.relics[r.id] = 1;
}
const relicEff = getEffectiveStats(archPlayer);
assert.ok(relicEff.damageBonusMul > 1.0, 'レリックによる総与ダメ倍率が適用されること');
assert.ok(relicEff.passiveDmgReduction > 0, 'レリックによる被ダメ軽減が適用されること');
assert.ok(relicEff.turnRegenRatio > 0, 'レリックによる毎ターン再生が適用されること');
assert.ok(relicEff.evadeRate > archer.statMods.evadeRate, '陽炎のマント等で回避率が上乗せされること');
console.log(`✅ レリック ${relicList.length}種・4等級レアリティ検証合格`);

// 3. 帰還レート検証（ボス部屋クリア 100% / 自主帰還 75% / 全滅 50%）
archerRun.floor = 5;
archerRun.bossesDefeated = 1;
archerRun.runStats.kills = 12;

const gems100 = previewCurrentBaseGems(archerRun, 'boss_clear');
const gems75 = previewCurrentBaseGems(archerRun, 'retreat');
const gems50 = previewCurrentBaseGems(archerRun, 'defeat');
assert.ok(gems100 > gems75 && gems75 > gems50, `100% > 75% > 50% の順になっていること (${gems100} / ${gems75} / ${gems50})`);
assert.ok(Math.abs(gems75 / gems100 - 0.75) < 0.03, `自主帰還が約75%であること (${gems75}/${gems100})`);
assert.ok(Math.abs(gems50 / gems100 - 0.5) < 0.03, `全滅が約50%であること (${gems50}/${gems100})`);

const retreatCheck = retreatRun(archerRun);
assert.equal(retreatCheck.ok, true, 'retreatRun が成功すること');
assert.equal(archerRun.phase, 'result');
assert.equal(archerRun.resultSummary.retreated, true);
assert.equal(archerRun.resultSummary.victory, false);
assert.equal(archerRun.resultSummary.returnRatePct, 75);
assert.equal(archerRun.resultSummary.baseGems, gems75);

// ボス討伐後の100%クリア比較
const clearRun = createRunState(
  [
    {
      clientId: 'ARCH-2',
      name: 'ボス帰還テスト',
      avatar: '🏹',
      jobId: 'archer',
      unlockedIds: dataMod.getInitialUnlockedIds(),
      upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    },
  ],
  dataMod.getInitialUnlockedIds(),
  {},
  'normal'
);
clearRun.floor = 5;
clearRun.bossesDefeated = 1;
clearRun.phase = 'continue_choice';
chooseContinueOrClear(clearRun, 'ARCH-2', 'clear', true);
assert.equal(clearRun.phase, 'result');
assert.equal(clearRun.resultSummary.victory, true);
assert.equal(clearRun.resultSummary.returnRatePct, 100);
console.log(`✅ 魔石持ち帰りレート検証合格 (クリア100%:${gems100} / 自主帰還75%:${gems75} / 全滅50%:${gems50})`);

// 4. HTML / CSS / JS UI要望・ID整合性検証
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsReferencedIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const missingIds = jsReferencedIds.filter((id) => !htmlIds.has(id));
assert.deepEqual(missingIds, [], `index.html に存在しないID参照: ${missingIds.join(', ')}`);

const forbiddenTexts = [
  'CO-OP P2P',
  '通信なしで今すぐ行動ゲージバトル',
  '表示中: 現在の行動順',
  '共有プール:',
  'アンロック枠',
];
for (const word of forbiddenTexts) {
  assert.equal(html.includes(word) || appJs.includes(word), false, `不要表記「${word}」が削除されていること`);
}

assert.ok(html.includes('MULTI PLAY'), 'MULTI PLAY 表記があること');
assert.ok(html.includes('id="btn-battle-retreat"'), '自主帰還ボタンがあること');
assert.equal(html.includes('btn-reset-card-order'), false, 'カード配置リセットボタンが撤廃されていること');

// 独立カード化と順序（実績＆セーブはチャットより下）
const posUpgrades = html.indexOf('id="acc-upgrades"');
const posComm = html.indexOf('id="acc-comm"');
const posAch = html.indexOf('id="acc-achievements"');
const posSave = html.indexOf('id="acc-savedata"');
assert.ok(posUpgrades > 0 && posComm > posUpgrades, 'チャットがジョブ育成より後にあること');
assert.ok(posAch > posComm && posSave > posComm, '実績＆セーブがチャットより下にあること');
assert.ok(/<details[^>]*id="acc-comm"/.test(html), 'チャット枠がアコーディオン(<details>)になっていること');

// 拠点カード並び替え機能の完全撤廃確認
const cardMatches = [...html.matchAll(/class="[^"]*sortable-card[^"]*"/g)];
assert.equal(cardMatches.length, 0, 'ドラッグ並び替え用 sortable-card クラスが存在しないこと');
assert.equal(html.includes('drag-handle'), false, 'drag-handle が HTML に存在しないこと');
assert.equal(appJs.includes('initCardSorting'), false, 'カード並び替え制御が app.js から削除されていること');
assert.ok(appJs.includes('resolvePersistentAllySelection'), '支援対象保持ロジックがあること');
assert.ok(appJs.includes('支援対象'), '支援対象ラベルがあること');

// CSS 4等級レアリティ＆ゆっくりダメージポップアップ検証
for (const tier of tiers) {
  assert.ok(css.includes(`.reward-card.rarity-${tier}`), `.reward-card.rarity-${tier} CSSがあること`);
  assert.ok(css.includes(`.codex-item.rarity-${tier}`), `.codex-item.rarity-${tier} CSSがあること`);
}
assert.ok(css.includes('floatUpFade 1.85s'), 'ダメージ/CT表示のアニメーションが1.85sへ延長されていること');
console.log('✅ HTML/CSS/JS UI構成・削除文言・並び替え・レアリティ・ポップ速度検証合格');
