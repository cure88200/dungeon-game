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
const storageMod = await import(pathToFileURL(path.join(ROOT, 'js/storage.js')).href);
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);
const netMod = await import(pathToFileURL(path.join(ROOT, 'js/network.js')).href);

const { SKILLS, PERMANENT_UPGRADES, SUMMONS } = dataMod;
const {
  createRunState,
  getHumanPlayers,
  predictTimeline,
  executePlayerAction,
  executePendingCastTurn,
} = battleMod;

// 1. 詠唱＆高威力インフレ検証（魔術系＆召喚系：メテオバーストのみ2T詠唱）
for (const skId of ['gravity_slow', 'judgment', 'summon_ifrit', 'summon_fenrir']) {
  assert.equal(SKILLS[skId].castTurns, 1, `${skId} に1ターン詠唱が設定されていること`);
}
assert.equal(SKILLS.meteor_burst.castTurns, 2, 'meteor_burst に2ターン詠唱が設定されていること');
assert.ok(SKILLS.gravity_slow.power >= 2.0);
assert.ok(SKILLS.judgment.power >= 2.5);
assert.ok(SKILLS.meteor_burst.power >= 3.0);
assert.ok(SKILLS.summon_ifrit.power >= 2.5);
assert.ok(SKILLS.summon_fenrir.power >= 3.0);
assert.ok(SUMMONS.ifrit.atkScale >= 1.9);
assert.ok(SUMMONS.fenrir.atkScale >= 1.5);

const run = createRunState(
  [
    {
      clientId: 'CAST-SUMMONER',
      name: '詠唱テスト',
      avatar: '🔮',
      jobId: 'summoner',
      unlockedIds: dataMod.getInitialUnlockedIds(),
      upgrades: { hp: 5, atk: 5, spd: 5, luck: 0 },
    },
  ],
  dataMod.getInitialUnlockedIds(),
  {},
  'normal'
);

const summoner = getHumanPlayers(run)[0];
run.enemies.forEach((e) => {
  e.hp = 10000;
  e.maxHp = 10000;
  e.alive = true;
});
run.activeUnitId = summoner.id;
summoner.gauge = 100;
const hpStart = summoner.hp;

// ホバー時のタイムラインに詠唱発動予定が入ること
const previewCastTl = predictTimeline(
  run,
  { actorId: summoner.id, skillId: 'summon_ifrit', targetId: run.enemies[0].id },
  9
);
assert.ok(
  previewCastTl.some((slot) => slot.unitId === summoner.id && slot.isCastRelease),
  '1T詠唱スキルホバー時にタイムライン上へ詠唱発動予定スロットが出現すること'
);

// 詠唱開始（まだイフリートは召喚されず、敵ダメージも発生しない）
const castStartRes = executePlayerAction(run, summoner.clientId, 'summon_ifrit', run.enemies[0].id);
assert.equal(castStartRes.ok, true);
assert.equal(castStartRes.castingStarted, true);
assert.ok(summoner.pendingCast && summoner.pendingCast.skillId === 'summon_ifrit');
assert.ok(summoner.hp < hpStart, '詠唱開始時に代償HPが消費されること');
assert.equal(run.enemies[0].hp, 10000, '詠唱開始時はまだダメージが発生しないこと');
assert.equal(
  run.players.some((p) => p.isSummon && p.summonKey === 'ifrit'),
  false,
  '詠唱開始時はまだイフリートが召喚されないこと'
);

// 次ターンが回った瞬間に自動発動
run.phase = 'battle';
run.activeUnitId = summoner.id;
summoner.gauge = 100;
const effSummonerAtk = battleMod.getEffectiveStats(summoner).atk;
const castExecEv = executePendingCastTurn(run);
assert.ok(castExecEv && castExecEv.isCastRelease, '詠唱完了ターンで自動発動イベントが返ること');
assert.equal(summoner.pendingCast, null, '発動後に pendingCast がクリアされること');
assert.ok(
  run.enemies[0].hp <= 10000 - Math.round(effSummonerAtk * 3.5),
  `詠唱完了でインフレ威力の大炎撃が敵全体に炸裂していること (残HP:${run.enemies[0].hp}, ATK:${effSummonerAtk})`
);
assert.ok(
  run.players.some((p) => p.isSummon && p.summonKey === 'ifrit' && p.alive),
  '詠唱完了で炎霊イフリートが召喚されていること'
);
assert.equal(summoner.cooldowns.summon_ifrit, 4);
assert.ok(summoner.gauge < 0, `発動後の重い硬直(${summoner.gauge})が付与されること`);
console.log('✅ 魔術・召喚1ターン詠唱＆威力インフレ＆タイムライン予測検証合格');

// 2. 育成レベル上限999検証
for (const def of PERMANENT_UPGRADES) {
  assert.equal(def.maxLevel, 999, `${def.id} の上限が 999 であること`);
}
let save = storageMod.loadSaveData();
save.gems = 99999999;
save.jobUpgrades.chronomancer = { hp: 998, atk: 0, spd: 0, luck: 0 };
storageMod.saveDataToStorage(save);
const buy999 = storageMod.purchaseUpgrade('chronomancer', 'hp');
assert.equal(buy999.ok, true);
assert.equal(buy999.newLevel, 999, 'Lv.999まで購入できること');
const buy1000 = storageMod.purchaseUpgrade('chronomancer', 'hp');
assert.equal(buy1000.ok, false, 'Lv.999を超えないこと');
console.log('✅ 恒久育成レベル上限 999 検証合格');

// 3. セーブI/O: 通常時は圧縮コードのみ・管理者JSONオプション時のみJSON受理
const compressed = storageMod.exportSaveString('code');
const rawJson = storageMod.exportSaveString('json');
assert.ok(compressed.startsWith('YR1:'));
assert.ok(rawJson.startsWith('{'));

assert.throws(
  () => storageMod.importSaveString(rawJson),
  /圧縮引き継ぎコード/,
  '通常モードでは生JSONの読み込みを拒否すること'
);
const restoredCode = storageMod.importSaveString(compressed);
assert.equal(restoredCode.jobUpgrades.chronomancer.hp, 999);
const restoredAdminJson = storageMod.importSaveString(rawJson, { allowJson: true });
assert.equal(restoredAdminJson.jobUpgrades.chronomancer.hp, 999);
console.log('✅ 圧縮コード専用I/O＆管理者JSON I/Oモード検証合格');

// 4. UI整理・文言変更・アコーディオン分割・DOM ID整合性チェック
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const netJs = fs.readFileSync(path.join(ROOT, 'js/network.js'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
assert.deepEqual(
  jsIds.filter((id) => !htmlIds.has(id)),
  [],
  'HTML ID と JS 参照が100%一致していること'
);

for (const deprecated of [
  'ロビー待機中',
  '別タブで2窓テスト',
  '上のジョブ選択を変えるとリアルタイムにパーティ編成へ反映されます',
  'live-pill',
  'btn-leave-room',
  'btn-open-test-tab',
  'display-transport-mode',
  'btn-export-json',
  'Dark HC',
  'Light HC',
]) {
  assert.equal(html.includes(deprecated), false, `index.html から '${deprecated}' が削除されていること`);
}
assert.equal(html.includes('(WebRTC P2P)'), false);
assert.equal(netJs.includes('(WebRTC P2P)'), false);
assert.ok(html.includes('ソロプレイ中'));
assert.ok(html.includes('>Dark<') || html.includes('Dark'));
assert.ok(html.includes('id="acc-profile"'));
assert.ok(html.includes('id="acc-job"'));
assert.ok(html.includes('id="lobby-room-panel"'));
assert.ok(html.includes('id="acc-difficulty"'));
assert.ok(html.includes('id="acc-upgrades"'));
assert.ok(html.includes('id="acc-achievements"'));
assert.ok(html.includes('id="acc-savedata"'));
assert.ok(html.includes('id="btn-room-exit"'));
assert.ok(html.includes('id="btn-battle-room-exit"'));
assert.ok(html.includes('id="save-secret-trigger"'));
assert.ok(html.includes('id="admin-json-panel"'));

// difficulty-selector-section が 出発ボタンより前に現れること
assert.ok(
  html.indexOf('id="acc-difficulty"') < html.indexOf('id="btn-start-solo"'),
  '難易度選択が出発ボタンより上にあること'
);
assert.ok(
  html.indexOf('id="acc-difficulty"') < html.indexOf('id="btn-launch-coop"'),
  '難易度選択がマルチ出撃ボタンより上にあること'
);
console.log('✅ ロビー枠分割・アコーディオン・文言削除/変更・DOM整合性検証合格');

// 5. network.js ステータス文言チェック
const hostStatus = [];
const guestStatus = [];
const nHost = new netMod.NetworkManager({
  onStatusChange: (s) => hostStatus.push(s),
  onMessageFromGuest: (_cid, msg) => {
    if (msg?.type === 'JOIN_REQUEST') {
      nHost.broadcastToGuests({ type: 'ROOM_STATE', payload: { roomCode: nHost.roomCode } });
    }
  },
});
const nGuest = new netMod.NetworkManager({
  onStatusChange: (s) => guestStatus.push(s),
});
nHost.startSolo('SOLO-1');
assert.equal(hostStatus.at(-1), 'ソロプレイ中');

await nHost.createRoom('HOST-7', 'TEST77');
assert.equal(hostStatus.at(-1), 'ルーム [TEST77] で待機中');

await nGuest.joinRoom('GUEST-7', 'TEST77', { clientId: 'GUEST-7', name: 'A' });
assert.equal(guestStatus.at(-1), 'ルーム [TEST77] に参加中');

nHost.cleanup();
nGuest.cleanup();
console.log('✅ network.js ステータス表示検証合格');
