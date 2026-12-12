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
const audioMod = await import(pathToFileURL(path.join(ROOT, 'js/audio.js')).href);

const { JOBS, SUMMONS, SKILLS, ACHIEVEMENTS } = dataMod;
const {
  createRunState,
  setupFloorBattle,
  addLateJoinerToRun,
  getHumanPlayers,
  getEffectiveStats,
  executePlayerAction,
  executePendingCastTurn,
  selectPlayerReward,
} = battleMod;
const { HAPTIC_PATTERNS, sound } = audioMod;

// 1. 9ジョブ名称統一＆旧ジョブ名残存ゼロチェック
const expectedJobNames = [
  '剣士',
  '暗殺者',
  '騎士',
  '魔術師',
  '司祭',
  '召喚士',
  '弓兵',
  '狂戦士',
  '奇術師',
];
const actualJobNames = Object.values(JOBS).map((j) => j.name);
assert.deepEqual(actualJobNames, expectedJobNames, 'ジョブ名が指定の9名称に揃っていること');
assert.ok(
  ACHIEVEMENTS.find((a) => a.unlockId === 'trickster').unlockName.includes('奇術師'),
  '実績のアンロック表示名も奇術師に更新されていること'
);

const oldNamesRegex =
  /ソードマスター|シャドウランナー|イージスナイト|クロノマンサー|セイントプリースト|アルカナトリックスター|トリックスター|アサシン|ナイト|プリースト|サモナー|アーチャー|バーサーカー|アルカナ使い/;
for (const relPath of ['js/data.js', 'js/battle.js', 'js/app.js', 'index.html', 'README.md']) {
  const rawTxt = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const txt =
    relPath === 'js/data.js' ? rawTxt.split('export const RELEASE_NOTES')[0] : rawTxt;
  assert.equal(oldNamesRegex.test(txt), false, `${relPath} に旧ジョブ名が残っていないこと`);
}
console.log('✅ 全9ジョブ名称統一＆旧名称残存ゼロ検証合格');

// 2. 召喚の高コスト（HP消費＆負ゲージ硬直＆高CT）＆高火力検証
assert.ok(SKILLS.summon_ifrit.selfHpCostRatio >= 0.14);
assert.ok(SKILLS.summon_ifrit.gaugeCost >= 130);
assert.ok(SKILLS.summon_ifrit.cooldown >= 4);
assert.ok(SKILLS.summon_ifrit.power >= 1.4);
assert.ok(SUMMONS.ifrit.atkScale >= 1.5);
assert.ok(SUMMONS.fenrir.spd >= 30);

const run = createRunState(
  [
    {
      clientId: 'HOST-SUM',
      name: 'サモナー主',
      avatar: '🔮',
      jobId: 'summoner',
      unlockedIds: dataMod.getInitialUnlockedIds(),
      upgrades: { hp: 2, atk: 2, spd: 2, luck: 0 },
    },
  ],
  dataMod.getInitialUnlockedIds(),
  {},
  'normal'
);

const hostOwner = getHumanPlayers(run)[0];
run.enemies.forEach((e) => {
  e.hp = 5000;
  e.maxHp = 5000;
  e.alive = true;
});
run.activeUnitId = hostOwner.id;
hostOwner.gauge = 100;
const hpBeforeSummon = hostOwner.hp;

const summRes = executePlayerAction(run, hostOwner.clientId, 'summon_ifrit', run.enemies[0].id);
assert.equal(summRes.ok, true);
assert.equal(summRes.castingStarted, true);
assert.ok(hostOwner.hp < hpBeforeSummon, '高コスト召喚により最大HP割合コストが消費されること');
run.activeUnitId = hostOwner.id;
hostOwner.gauge = 100;
executePendingCastTurn(run);
assert.ok(hostOwner.gauge < 0, `重いゲージ消費(145)により負ゲージ硬直(${hostOwner.gauge})が発生すること`);
assert.equal(hostOwner.cooldowns.summon_ifrit, 4, 'クールダウン4が設定されること');

const summonedIfrit = run.players.find((p) => p.isSummon && p.summonKey === 'ifrit');
assert.ok(summonedIfrit, '炎霊イフリートが召喚されていること');
assert.ok(
  getEffectiveStats(summonedIfrit).atk > getEffectiveStats(hostOwner).atk * 1.4,
  '高コスト召喚イフリートが召喚主を上回る圧倒的ATKを持つこと'
);
console.log('✅ 召喚高コスト（HP消費・負ゲージ硬直・CT4）＆強力召喚獣検証合格');

// 3. ダンジョン探索中の途中参加＆階層別デバフ検証
setupFloorBattle(run, 4);
run.enemies.forEach((e) => {
  e.hp = 3000;
  e.maxHp = 3000;
  e.alive = true;
});

const lateGuestProfile = {
  clientId: 'LATE-GUEST-1',
  name: '途中参加ナイト',
  avatar: '🛡️',
  jobId: 'aegisknight',
  unlockedIds: ['berserker'],
  upgrades: { hp: 1, atk: 1, spd: 1, luck: 0 },
};

// 比較用にデバフ無しの理論基礎ステータスを計算
const baseKnightEff = getEffectiveStats({
  jobId: 'aegisknight',
  baseMaxHp: 185,
  baseAtk: 22,
  baseSpd: 19,
  baseEvadeRate: 0.03,
  buffs: [],
  relics: {},
});

const joinFloor4 = addLateJoinerToRun(run, lateGuestProfile);
assert.equal(joinFloor4.ok, true, 'Floor 4での途中参加が成功すること');
assert.equal(getHumanPlayers(run).length, 2, '途中参加後に人間プレイヤーが2人になること');

const lateUnit = joinFloor4.player;
assert.equal(lateUnit.gauge, 0, '途中参加時はゲージ0で合流すること');
assert.ok(lateUnit.hp < lateUnit.maxHp, 'Floor 4途中参加時はHPが減少して合流すること');
assert.ok(
  lateUnit.buffs.some((b) => b.type === 'late_join_debuff' && b.persistentFloor),
  '階層に応じた途中参加デバフ（深層酔い）が付与されていること'
);

const lateEff = getEffectiveStats(lateUnit);
assert.ok(lateEff.atk < lateUnit.baseAtk, '途中参加デバフによりATKが低下していること');
assert.ok(lateEff.spd < lateUnit.baseSpd, '途中参加デバフによりSPDが低下していること');
assert.ok(baseKnightEff.atk > 0);

// 途中参加者が1回攻撃しても階層中はデバフが消えないこと
run.activeUnitId = lateUnit.id;
lateUnit.gauge = 100;
executePlayerAction(run, lateUnit.clientId, 'shield_bash', run.enemies[0].id);
assert.ok(
  lateUnit.buffs.some((b) => b.type === 'late_join_debuff'),
  '同じ階層内では行動後も途中参加デバフが継続すること'
);

// 次階層（Floor 5）へ進むと途中参加デバフが解消されること
setupFloorBattle(run, 5);
assert.equal(
  lateUnit.buffs.some((b) => b.type === 'late_join_debuff'),
  false,
  '次階層に進むと途中参加デバフが解消されること'
);
assert.equal(getEffectiveStats(lateUnit).atk, lateUnit.baseAtk, '元のATKへ復帰すること');

// 報酬フェーズ（phase === 'reward'）での途中参加テスト
run.phase = 'reward';
run.lastBossReward = true;
run.rewardChoices = {
  [hostOwner.clientId]: [{ kind: 'relic', id: 'relic_power_ring', name: '剛力の指輪', icon: '💍' }],
  [lateUnit.clientId]: [{ kind: 'relic', id: 'relic_power_ring', name: '剛力の指輪', icon: '💍' }],
};
run.rewardSelections = {};

const joinInReward = addLateJoinerToRun(run, {
  clientId: 'LATE-GUEST-2',
  name: '途中サモナー',
  avatar: '🔮',
  jobId: 'summoner',
  unlockedIds: [],
  upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
});
assert.equal(joinInReward.ok, true, '報酬選択フェーズ中の途中参加も許可されること');
assert.ok(
  Array.isArray(run.rewardChoices['LATE-GUEST-2']) && run.rewardChoices['LATE-GUEST-2'].length === 3,
  '報酬選択中に途中参加した場合も即座に報酬3択が生成されること'
);
const r1 = selectPlayerReward(run, hostOwner.clientId, 0);
const r2 = selectPlayerReward(run, lateUnit.clientId, 0);
assert.equal(r1.allSelected, false);
assert.equal(r2.allSelected, false, '途中参加者も選ぶまでは完了しないこと');
const r3 = selectPlayerReward(run, 'LATE-GUEST-2', 0);
assert.equal(r3.allSelected, true, '途中参加者を含めた全員が選ぶと完了すること');
console.log('✅ ダンジョン探索中・報酬中途中参加＆階層デバフ＆次階解消検証合格');

// 4. 振動パターン差別化＆DOM IDチェック
assert.equal(HAPTIC_PATTERNS.turn.length, 3, '自ターン振動は2回（オン・オフ・オン=配列長3）');
assert.ok(HAPTIC_PATTERNS.turn[0] <= 25 && HAPTIC_PATTERNS.turn[2] <= 25, '自ターンは小さく2回振動');
assert.equal(HAPTIC_PATTERNS.attack.length, 1, '通常攻撃は1回振動');
assert.equal(HAPTIC_PATTERNS.heavy.length, 1, '強攻撃は1回振動');
assert.equal(HAPTIC_PATTERNS.crit.length, 1, '会心攻撃は1回振動');
assert.equal(HAPTIC_PATTERNS.hit.length, 5, '被弾は短い振動が3回（オン×3 + オフ×2 = 配列長5）');
assert.equal(HAPTIC_PATTERNS.hit_heavy.length, 5, '強被弾も3回振動リズム');

const uniqueSerialized = new Set(Object.values(HAPTIC_PATTERNS).map((arr) => JSON.stringify(arr)));
assert.equal(
  uniqueSerialized.size,
  Object.keys(HAPTIC_PATTERNS).length,
  'すべての振動パターンが互いに重複しない固有波形であること'
);
sound.haptic('summon');
sound.haptic('delay');

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
assert.deepEqual(
  jsIds.filter((id) => !htmlIds.has(id)),
  [],
  'HTML ID と JS 参照がすべて一致すること'
);
console.log('✅ 振動パターン差別化・HTML/JS ID整合性検証合格');
