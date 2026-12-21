import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

localStorage.clear();
sessionStorage.clear();
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
window.addEventListener = () => {};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);

const { BATTLE_SPEED_MODES, ACTION_DISPLAY_MODES, resolveRoomBattlePreferences } = battleMod;

// 1. 速度・表示モード定数チェック（今のスピード＝倍速、より落ち着いた新テンポ＝通常）
assert.equal(BATTLE_SPEED_MODES.fast.enemyTurnMs, 700, '倍速モードの敵待機時間が従来の700msであること');
assert.equal(BATTLE_SPEED_MODES.fast.allyAutoTurnMs, 550, '倍速モードの味方自動行動待機時間が550msであること');
assert.ok(
  BATTLE_SPEED_MODES.normal.enemyTurnMs > BATTLE_SPEED_MODES.fast.enemyTurnMs,
  '通常モードの敵待機時間が倍速よりゆっくりであること'
);
assert.ok(
  BATTLE_SPEED_MODES.normal.allyAutoTurnMs > BATTLE_SPEED_MODES.fast.allyAutoTurnMs,
  '通常モードの味方自動待機時間が倍速よりゆっくりであること'
);
assert.ok(
  BATTLE_SPEED_MODES.normal.seqImpactStepMs > BATTLE_SPEED_MODES.fast.seqImpactStepMs,
  '通常モードの順番再生間隔が倍速よりゆっくりであること'
);
assert.ok(BATTLE_SPEED_MODES.turbo, '超速モード(turbo)が定義されていること');
assert.ok(
  BATTLE_SPEED_MODES.fast.enemyTurnMs > BATTLE_SPEED_MODES.turbo.enemyTurnMs,
  '超速モードの敵待機時間が倍速より速いこと'
);
assert.ok(
  BATTLE_SPEED_MODES.fast.allyAutoTurnMs > BATTLE_SPEED_MODES.turbo.allyAutoTurnMs,
  '超速モードの味方自動待機時間が倍速より速いこと'
);
assert.ok(
  BATTLE_SPEED_MODES.fast.seqActionLeadMs > BATTLE_SPEED_MODES.turbo.seqActionLeadMs &&
    BATTLE_SPEED_MODES.fast.seqImpactStepMs > BATTLE_SPEED_MODES.turbo.seqImpactStepMs &&
    BATTLE_SPEED_MODES.fast.seqTailWaitMs > BATTLE_SPEED_MODES.turbo.seqTailWaitMs,
  '超速モードの順番再生間隔がすべて倍速より速いこと'
);
assert.ok(ACTION_DISPLAY_MODES.sequential && ACTION_DISPLAY_MODES.simultaneous);
console.log('✅ ゲームスピード（通常 / 倍速 / 超速）＆表示モード定数チェック合格');

// 2. 多数決 ＆ 引き分け優先ルール検証
// 2a. ソロ（1人）
const soloNormal = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
]);
assert.equal(soloNormal.speed, 'normal');
assert.equal(soloNormal.displayMode, 'sequential');

const soloFastSim = resolveRoomBattlePreferences([
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
]);
assert.equal(soloFastSim.speed, 'fast');
assert.equal(soloFastSim.displayMode, 'simultaneous');

// 2b. 2人引き分け（通常1 vs 倍速1 → 早い方(倍速)優先 / 順番1 vs 同時1 → 同時表示優先）
const tie2 = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
]);
assert.equal(tie2.speed, 'fast', '2人引き分け時は倍速(fast)が優先されること');
assert.equal(tie2.speedVotes.isTie, true);
assert.equal(tie2.displayMode, 'simultaneous', '2人引き分け時は同時表示が優先されること');
assert.equal(tie2.displayVotes.isTie, true);

// 2c. 3人多数決（通常2 vs 倍速1 → 通常 / 順番2 vs 同時1 → 順番）
const maj3 = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
]);
assert.equal(maj3.speed, 'normal', '3人中2人が通常なら通常になること');
assert.equal(maj3.speedVotes.isTie, false);
assert.equal(maj3.displayMode, 'sequential', '3人中2人が順番なら順番になること');
assert.equal(maj3.displayVotes.isTie, false);

// 2d. 4人引き分け（切断者1名除外時も含め、2vs2 → 倍速＆同時優先、3名生存中2名が通常 → 通常）
const tie4 = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
]);
assert.equal(tie4.speed, 'fast');
assert.equal(tie4.displayMode, 'simultaneous');

const discIgnore = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'simultaneous', disconnected: true }, // 切断者は無視
]);
assert.equal(discIgnore.activeCount, 3);
assert.equal(discIgnore.speed, 'normal', '切断者を除いて2対1となり通常になること');
assert.equal(discIgnore.displayMode, 'sequential', '切断者を除いて2対1となり順番になること');

// 2e. 3段階速度（通常 / 倍速 / 超速）の多数決 ＆ 引き分けはより速い方優先
const soloTurbo = resolveRoomBattlePreferences([
  { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
]);
assert.equal(soloTurbo.speed, 'turbo');
assert.equal(soloTurbo.speedVotes.isTie, false);

const tieFastTurbo = resolveRoomBattlePreferences([
  { prefSpeed: 'fast', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
]);
assert.equal(tieFastTurbo.speed, 'turbo', '倍速 vs 超速の同数引き分けは超速優先');
assert.equal(tieFastTurbo.speedVotes.isTie, true);

const tieAll3 = resolveRoomBattlePreferences([
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
]);
assert.equal(tieAll3.speed, 'turbo', '3種同票時は最速の超速優先');
assert.equal(tieAll3.speedVotes.isTie, true);

const majTurbo = resolveRoomBattlePreferences([
  { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'normal', prefDisplayMode: 'sequential', disconnected: false },
  { prefSpeed: 'fast', prefDisplayMode: 'sequential', disconnected: false },
]);
assert.equal(majTurbo.speed, 'turbo', '超速が単独最多なら超速');
assert.equal(majTurbo.speedVotes.isTie, false);
console.log('✅ マルチプレイ多数決＆引き分け（速い方優先／同時優先）＆切断者除外ルール検証合格');

// 3. HTML / CSS / JS UI配置＆順次再生実装チェック
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

const headerBlock = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
assert.ok(headerBlock.includes('id="btn-theme-toggle"'), 'テーマ切替ボタンがヘッダーにあること');
assert.ok(headerBlock.includes('id="btn-speed-toggle"'), 'ゲームスピード切替ボタンがヘッダーにあること');
assert.ok(headerBlock.includes('id="btn-display-toggle"'), '表示順切替ボタンがヘッダーにあること');
assert.ok(html.includes('id="room-prefs-summary"'), 'ルーム設定状況表示があること');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsReferencedIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const missingIds = jsReferencedIds.filter((id) => !htmlIds.has(id));
assert.deepEqual(missingIds, [], `index.html に存在しないID参照: ${missingIds.join(', ')}`);

assert.ok(css.includes('.unit-card.acting-spotlight'), '行動スポットライトCSSがあること');
assert.ok(css.includes('.unit-card.impact-spotlight'), '影響対象スポットライトCSSがあること');
assert.ok(css.includes("[data-battle-speed='fast'] .floating-pop"), '倍速時ポップアップ調整CSSがあること');
assert.ok(css.includes("[data-battle-speed='turbo'] .floating-pop"), '超速時ポップアップ調整CSSがあること');
assert.ok(appJs.includes('startSequentialActionPlayback'), '順番表示再生ロジックがあること');
assert.ok(appJs.includes('flushPendingSequenceToLatest'), '同時切替時追いつきロジックがあること');
console.log('✅ ヘッダーUI・順次表示エンジン・DOM ID完全一致検証合格');
