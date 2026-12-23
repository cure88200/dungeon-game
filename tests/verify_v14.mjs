import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

localStorage.clear();
sessionStorage.clear();
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
window.addEventListener = () => {};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

const dataMod = await import(pathToFileURL(path.join(ROOT, 'js/data.js')).href);
const storageMod = await import(pathToFileURL(path.join(ROOT, 'js/storage.js')).href);
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);
const { sound, HAPTIC_PATTERNS } = await import(pathToFileURL(path.join(ROOT, 'js/audio.js')).href);

// 0. バージョン & HTML/JS ID 完全整合性
assert.equal(dataMod.GAME_CONFIG.APP_VERSION, '1.1.7', 'APP_VERSION が 1.1.7 であること');
assert.ok(html.includes('v1.1.7'), 'index.html に v1.1.7 が含まれること');
assert.ok(html.includes('./css/style.css?v=1.1.7'), 'CSSキャッシュバスターが v1.1.7 であること');
assert.ok(html.includes('./js/app.js?v=1.1.7'), 'JSキャッシュバスターが v1.1.7 であること');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsReferencedIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const missingIds = jsReferencedIds.filter((id) => !htmlIds.has(id));
assert.deepEqual(missingIds, [], `index.html に存在しないIDがあります: ${missingIds.join(', ')}`);

// 1. 戦闘中の自主帰還カスタムモーダル（window.confirm不使用）
const retreatFnMatch = appJs.match(/function triggerRetreatFromBattle[\s\S]*?\n\}/);
assert.ok(retreatFnMatch, 'triggerRetreatFromBattle 関数が見つかること');
assert.equal(retreatFnMatch[0].includes('window.confirm'), false, '自主帰還処理で window.confirm が使用されていないこと');
const confirmRetreatFnMatch = appJs.match(/function executeConfirmedRetreat[\s\S]*?\n\}/);
assert.ok(confirmRetreatFnMatch && !confirmRetreatFnMatch[0].includes('window.confirm'));
for (const id of ['modal-retreat-confirm', 'btn-confirm-retreat', 'btn-cancel-retreat']) {
  assert.ok(htmlIds.has(id), `自主帰還モーダル用ID ${id} が存在すること`);
}
assert.ok(appJs.includes('openRetreatConfirmModal') && appJs.includes('executeConfirmedRetreat'));

// 2. 撃破時のターゲット自動遷移 & 敗北時HP/バー0同期
assert.ok(appJs.includes('ensureValidEnemyTarget(simState)'), '順番再生中も撃破ターゲットが自動遷移すること');
assert.ok(css.includes('.unit-card.dead .hp-fill'), '死亡カードのHPバーを強制0%・トランジションなしにするCSSがあること');
assert.ok(appJs.includes('const isDead = !p.alive || rawHp <= 0'), 'プレイヤーカードの0HP厳密判定があること');

// 3. ボス超必殺技ダメージログ数値表記
{
  const hostProf = {
    clientId: 'P1',
    name: 'テスト勇者',
    avatar: '🗡️',
    jobId: 'aegisknight',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 20, atk: 5, spd: 5, luck: 0 },
  };
  const run = battleMod.createRunState([hostProf], hostProf.unlockedIds, {}, 'normal');
  run.floor = 5;
  run.players[0].baseEvadeRate = 0;
  run.enemies = [
    {
      id: 'E-BOSS',
      enemyKey: 'boss_chronos',
      side: 'enemy',
      name: '時空竜クロノス',
      icon: '🐉',
      isBoss: true,
      maxHp: 5000,
      hp: 5000,
      baseAtk: 100,
      baseSpd: 120,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      gauge: 100,
      alive: true,
      isCharging: true,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  run.activeUnitId = 'E-BOSS';
  run.turnOwnerSide = 'enemy';
  const beforeLen = run.logs.length;
  const origRandom = Math.random;
  // 1回目: isCharging=true -> boss_breath (時空崩壊ブレス)
  Math.random = () => 0.1;
  try {
    battleMod.executeEnemyTurn(run);
  } finally {
    Math.random = origRandom;
  }
  const breathLogs = run.logs.slice(beforeLen).map((l) => l.text).join('\n');
  assert.ok(breathLogs.includes('時空崩壊ブレス'), `時空崩壊ブレスのログが出ること: ${breathLogs}`);
  assert.ok(/\d+\s*(ダメージ|軽減)/.test(breathLogs), `時空崩壊ブレスログに具体的な与ダメージ数値が明記されること: ${breathLogs}`);

  // 2回目: 非チャージ & aiTurnCount=2 (+1されて3 % 3 !== 2) & random=0.1 -> クロノテイル
  const beforeLen2 = run.logs.length;
  run.enemies[0].isCharging = false;
  run.enemies[0].aiTurnCount = 2;
  run.enemies[0].gauge = 100;
  run.activeUnitId = 'E-BOSS';
  run.turnOwnerSide = 'enemy';
  Math.random = () => 0.1;
  try {
    battleMod.executeEnemyTurn(run);
  } finally {
    Math.random = origRandom;
  }
  const tailLogs = run.logs.slice(beforeLen2).map((l) => l.text).join('\n');
  assert.ok(tailLogs.includes('クロノテイル'), `クロノテイルのログが出ること: ${tailLogs}`);
  assert.ok(/\d+\s*(ダメージ|軽減)/.test(tailLogs), `クロノテイルログに具体的な与ダメージ数値が明記されること: ${tailLogs}`);
}

// 4 & 5. 浮動文字位置調整 & 狭幅847pxレイアウト緩和
assert.ok(/\.floating-pop\s*\{[\s\S]*top:\s*-12px/.test(css), 'ポップアップ位置が上部にオフセットされていること');
assert.ok(css.includes('@media (max-width: 960px)'), '847px帯を含む960px以下メディアクエリがあること');
assert.ok(css.includes('word-break: keep-all'), 'スキル名等の不自然改行防止があること');

// 6. 探索ごとの戦闘ログ区切り
assert.ok(appJs.includes('insertNewRunLogSeparator') && css.includes('.feed-run-divider'));

// 7 & 8. スキルCT/ゲージ表記 & ポーション発光演出
assert.ok(appJs.includes('skill-meta-pill') && appJs.includes('残りCT') && appJs.includes('ゲージ消費'));
assert.ok(css.includes('@keyframes potionGlowPulse') && appJs.includes('potionGlowAlert'));

// 9 & 10. ボス戦カットイン & 階クリア回復ログ・視覚演出
assert.ok(htmlIds.has('boss-cutin-banner') && css.includes('.boss-cutin-banner'));
assert.ok(appJs.includes('triggerFloorHealPopups'));
{
  const p = {
    clientId: 'P1',
    name: 'テスト剣士',
    avatar: '🗡️',
    jobId: 'swordmaster',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  };
  const run = battleMod.createRunState([p], p.unlockedIds, {}, 'normal');
  run.players[0].hp = Math.floor(run.players[0].maxHp * 0.5);
  battleMod.setupFloorBattle(run, 2);
  assert.ok(run.floorTransitionEvent && run.floorTransitionEvent.floor === 2, '2F遷移イベントが記録されること');
  assert.ok(run.floorTransitionEvent.heals.length >= 1 && run.floorTransitionEvent.heals[0].heal > 0, '階クリア回復量が記録されること');
  const healLogs = run.logs.filter((l) => l.text.includes('階層踏破回復') && l.text.includes('HP'));
  assert.ok(healLogs.length >= 1, '階クリア回復量がログに出力されること');
}

// 11 & 12. 報酬選択中チャット開放 & 初回起動時プレイヤー名展開
assert.ok(css.includes('.battle-overlay.battle-overlay-reward') && appJs.includes('reward-chat-open'));
const freshSave = storageMod.createDefaultSave();
assert.equal(freshSave.playerNameCustomized, false, '初回セーブでは playerNameCustomized が false であること');
const migratedCustom = storageMod.normalizeSaveData({ playerName: '勇者テスト' });
assert.equal(migratedCustom.playerNameCustomized, true, '既存カスタム名ありセーブは true とみなすこと');
assert.ok(appJs.includes('!saveData.playerNameCustomized') && appJs.includes('profileAcc.open = true'));

// 13 & 14. マルチルームReady制削除確認 & 手番通知（音/画面点滅/固有バイブ）
for (const id of ['btn-guest-ready', 'btn-remind-ready', 'lobby-ready-summary', 'launch-ready-status']) {
  assert.ok(!htmlIds.has(id), `Ready機能ID ${id} が削除されていること`);
}
assert.ok(!appJs.includes('GUEST_READY_UPDATE') && !appJs.includes('HOST_REMIND_READY'), 'Ready用P2Pメッセージが削除されていること');
assert.ok(
  !dataMod.RELEASE_NOTES.some((r) => r.items.some((s) => s.includes('Ready') || s.includes('Ready催促'))),
  '更新履歴からReady関連記述が削除されていること'
);
assert.ok(appJs.includes("sound.play('turn')") && appJs.includes('turn-arrival-flash'));
const patSet = new Set(Object.values(HAPTIC_PATTERNS).map((arr) => JSON.stringify(arr)));
assert.equal(patSet.size, Object.keys(HAPTIC_PATTERNS).length, '全振動パターンが一意であること');

// 15. 敵の耐性・補正バッジ表示
assert.ok(appJs.includes('enemy-badge-btn') && appJs.includes('data-badge-title'));

// 16. 序盤（1〜3階）緩和（敵構成＆序盤の加護バフ、4階解除）
{
  const p = {
    clientId: 'P1',
    name: 'テスト',
    avatar: '🗡️',
    jobId: 'swordmaster',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  };
  const run1 = battleMod.createRunState([p], p.unlockedIds, {}, 'normal');
  assert.ok(
    run1.players[0].buffs.some((b) => b.type === 'early_blessing'),
    '1Fで序盤の加護が付与されること'
  );
  const f1Pool = new Set((dataMod.FLOOR_ENCOUNTERS[1] || []).flat());
  assert.ok(
    run1.enemies.every((e) => f1Pool.has(e.enemyKey)),
    '1Fは序盤向け雑魚のみ出現すること'
  );
  battleMod.setupFloorBattle(run1, 3);
  assert.ok(
    run1.players[0].buffs.some((b) => b.type === 'early_blessing'),
    '3Fでも序盤の加護が維持されること'
  );
  battleMod.setupFloorBattle(run1, 4);
  assert.equal(
    run1.players[0].buffs.some((b) => b.type === 'early_blessing'),
    false,
    '4F到達で序盤の加護は解除されること'
  );
}

// 17. 命中率システム & アーチャー/アサシン調整
assert.equal(battleMod.resolveHitChance(1.0, 0.0), 1.0);
assert.equal(battleMod.resolveHitChance(0.7, 0.9), 0.10, '回避が上回っても最低10%の命中下限があること');
assert.equal(battleMod.resolveHitChance(1.25, 0.55), 0.70, 'アーチャーの高命中(125%) vs 高回避(55%) = 70%');
assert.equal(battleMod.resolveHitChance(1.55, 0.55), 1.0, 'スキル命中補正込みで100%へ到達すること');

const archerStats = storageMod.computePlayerBaseStats({}, 'archer');
const assassinStats = storageMod.computePlayerBaseStats({}, 'shadowrunner');
assert.equal(archerStats.evadeRate, 0.75, 'アーチャー回避率75%');
assert.equal(archerStats.accuracy, 1.25, 'アーチャー基礎命中率125%');
assert.equal(assassinStats.evadeRate, 0.60, 'アサシン回避率60%');
assert.equal(assassinStats.accuracy, 0.90, 'アサシン基礎命中率90%');
assert.ok(Math.abs(assassinStats.critDmg - 2.15) < 1e-6, 'アサシン基礎会心威力215%');

// 18. 新敵追加（回復する敵・高回避敵） & 実行動動作テスト
assert.ok(dataMod.ENEMIES.lifesprout, '回復敵 lifesprout が定義されていること');
assert.ok(dataMod.ENEMIES.mirage, '高回避敵 mirage が定義されていること');
assert.ok(dataMod.ENEMIES.mirage.evadeRate >= 0.50, '蜃気楼の幻影は高回避を持つこと');

{
  const p = {
    clientId: 'P1',
    name: '検証者',
    avatar: '🏹',
    jobId: 'archer',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 5, atk: 5, spd: 5, luck: 0 },
  };
  const run = battleMod.createRunState([p], p.unlockedIds, {}, 'normal');
  run.floor = 4;
  run.enemies = [
    {
      id: 'E-HEAL',
      enemyKey: 'lifesprout',
      side: 'enemy',
      name: dataMod.ENEMIES.lifesprout.name,
      icon: dataMod.ENEMIES.lifesprout.icon,
      isBoss: false,
      maxHp: 200,
      hp: 200,
      baseAtk: 18,
      baseSpd: 100,
      baseEvadeRate: 0.05,
      baseAccuracy: 1.0,
      gauge: 100,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
    {
      id: 'E-MIRAGE',
      enemyKey: 'mirage',
      side: 'enemy',
      name: dataMod.ENEMIES.mirage.name,
      icon: dataMod.ENEMIES.mirage.icon,
      isBoss: false,
      maxHp: 200,
      hp: 80, // 負傷済み
      baseAtk: 24,
      baseSpd: 130,
      baseEvadeRate: 0.55,
      baseAccuracy: 1.05,
      gauge: 40,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  run.activeUnitId = 'E-HEAL';
  run.turnOwnerSide = 'enemy';

  const origRandom = Math.random;
  Math.random = () => 0.1; // enemy_heal を確実にトリガー
  try {
    battleMod.executeEnemyTurn(run);
  } finally {
    Math.random = origRandom;
  }
  assert.ok(run.enemies[1].hp > 80, `癒やしの木霊が負傷した味方敵を回復すること (HP 80 -> ${run.enemies[1].hp})`);

  // 次は蜃気楼の幻影の行動（陽炎の斬撃で自身に回避バフを付与するか検証）
  run.activeUnitId = 'E-MIRAGE';
  run.turnOwnerSide = 'enemy';
  run.enemies[1].gauge = 100;
  Math.random = () => 0.1;
  try {
    battleMod.executeEnemyTurn(run);
  } finally {
    Math.random = origRandom;
  }
  const mirageEff = battleMod.getEffectiveStats(run.enemies[1]);
  assert.ok(mirageEff.evadeRate > 0.55, `蜃気楼の幻影の回避バフが反映されること (${mirageEff.evadeRate})`);

  // アーチャーのエイムショットで高回避の蜃気楼を狙撃＆retreatRunで75%帰還テスト
  run.phase = 'battle';
  run.activeUnitId = run.players[0].id;
  run.turnOwnerSide = 'player';
  run.players[0].cooldowns = {};
  const mHpBefore = run.enemies[1].hp;
  const origRandom2 = Math.random;
  Math.random = () => 0.1; // 命中かつ高威力側
  try {
    const res = battleMod.executePlayerAction(run, run.players[0].clientId, 'aimed_shot', run.enemies[1].id);
    assert.equal(res.ok, true, 'アーチャーのエイムショットが実行できること');
  } finally {
    Math.random = origRandom2;
  }
  assert.ok(run.enemies[1].hp < mHpBefore, 'エイムショットが高回避敵に命中してHPを減らすこと');

  const retreatRes = battleMod.retreatRun(run);
  assert.equal(retreatRes.ok, true, 'retreatRun が正常に完了すること');
  assert.equal(run.phase, 'result');
  assert.equal(run.resultSummary.retreated, true);
  assert.equal(run.resultSummary.returnRatePct, 75);
}

// 19. 全JSファイルのバージョンキャッシュ統一検証 (?v=1.1.7)
for (const file of ['js/app.js', 'js/battle.js', 'js/storage.js']) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const modRefs = [...src.matchAll(/from\s+['"]\.\/[^'"]+\.js(?:\?v=([^'"]+))?['"]/g)];
  for (const m of modRefs) {
    assert.equal(m[1], '1.1.7', `${file} のモジュールインポートバージョンが 1.1.7 であること (${m[0]})`);
  }
}

// 20. バージョンタップによる更新履歴モーダル検証 (最新履歴は 1.1.7)
assert.ok(Array.isArray(dataMod.RELEASE_NOTES) && dataMod.RELEASE_NOTES.length >= 20, 'RELEASE_NOTES が定義されていること');
assert.equal(dataMod.RELEASE_NOTES[0].version, '1.1.7', '最新リリースノートが 1.1.7 であること');
assert.equal(dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.33'), false, 'v1.0.33 では更新履歴を追加していないこと');
assert.ok(dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.26'), '折りたたみ集約の 1.0.26 履歴が存在すること');
assert.equal(dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.27'), false, '1.0.27 の個別折りたたみ履歴が残っていないこと');
assert.ok(dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.5' && r.items.some((s) => s.includes('魔石'))), '1.0.5 の更新内容に魔石調整が記載されていること');
assert.ok(dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.2' && r.items.length >= 10), '1.0.2 の更新内容が掲載されていること');
assert.ok(htmlIds.has('btn-open-changelog') && htmlIds.has('app-version-label'), 'フッターのバージョンボタンとラベルが存在すること');
assert.ok(htmlIds.has('modal-changelog') && htmlIds.has('btn-close-changelog') && htmlIds.has('changelog-list-body'));
assert.ok(appJs.includes('openChangelogModal') && appJs.includes('renderChangelogModal'));
assert.ok(css.includes('.app-version-btn') && css.includes('.changelog-version-card'));

// 21. UIコントラスト・重なり解消・コマンド枠撤退ボタン・スキル説明整理・見出し簡潔化検証
const cssDefs = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
const cssUses = new Set([...css.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)].map((m) => m[1]));
const undefinedCssVars = [...cssUses].filter((u) => !cssDefs.has(u));
assert.deepEqual(undefinedCssVars, [], `未定義のCSS変数が存在しないこと: ${undefinedCssVars.join(', ')}`);

assert.ok(/\.floating-pop\.pop-delay\s*\{[\s\S]*bottom:\s*-10px/.test(css), '遅延ポップが下辺に分離されダメージと重ならないこと');
for (const sk of Object.values(dataMod.SKILLS)) {
  assert.equal(/ゲージ消費|CT:|硬直\d+/.test(sk.description), false, `スキル ${sk.id} の説明文に冗長なCT/ゲージ消費表記がないこと: ${sk.description}`);
}
assert.ok(appJs.includes('🔄 CT ') && appJs.includes('🔄 CTなし'), 'スキルボタンのラベルでCTが表示されること');

const commandCardMatch = html.match(/<div class="card command-card">[\s\S]*?<\/div>\s*\n\s*<!-- 報酬選択パネル/);
assert.ok(commandCardMatch && commandCardMatch[0].includes('id="btn-battle-retreat"'), '撤退ボタンがスキルと同じコマンド枠(.command-card)内にあること');

assert.ok(html.includes('ENEMIES（クリックで攻撃対象を選択）'), 'ENEMIES見出しが簡潔であること');
assert.ok(html.includes('PARTY（クリックで支援対象を選択）'), 'PARTY見出しが簡潔であること');

// 22. v1.0.5 魔石大幅減額・0成果自主帰還0個・ノーマル1倍正規化・旧難易度文言削除検証
assert.equal(dataMod.DIFFICULTIES.normal.enemyHpMul, 1.0, 'NORMALの敵HP倍率が1.0であること');
assert.equal(dataMod.DIFFICULTIES.normal.enemyAtkMul, 1.0, 'NORMALの敵ATK倍率が1.0であること');
assert.equal(dataMod.DIFFICULTIES.normal.enemySpdMul, 1.0, 'NORMALの敵SPD倍率が1.0であること');
assert.equal(dataMod.DIFFICULTIES.normal.gemMul, 1.0, 'NORMALの獲得魔石倍率が1.0であること');
assert.ok(
  dataMod.DIFFICULTIES.casual.gemMul < dataMod.DIFFICULTIES.normal.gemMul &&
    dataMod.DIFFICULTIES.normal.gemMul < dataMod.DIFFICULTIES.hard.gemMul &&
    dataMod.DIFFICULTIES.hard.gemMul < dataMod.DIFFICULTIES.inferno.gemMul,
  '獲得魔石倍率が難易度順に上昇すること'
);

const dataRaw = fs.readFileSync(path.join(ROOT, 'js/data.js'), 'utf8');
for (const txt of [dataRaw, html, readme]) {
  assert.equal(/旧インフェルノ|旧INFERNO|従来のINFERNO|従来の高難度/.test(txt), false, '旧難易度相当の記載が残っていないこと');
}

{
  // 何もせず（1F・0キル・0クリア・0ボス）で自主帰還／全滅した場合は 0 個
  const idleRun = battleMod.createRunState(
    [
      {
        clientId: 'IDLE-1',
        name: '即帰還',
        avatar: '🗡️',
        jobId: 'swordmaster',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  assert.equal(battleMod.previewCurrentBaseGems(idleRun, 'retreat'), 0, '何もせず自主帰還の見込み魔石は0であること');
  assert.equal(battleMod.previewCurrentBaseGems(idleRun, 'defeat'), 0, '何もせず全滅の魔石は0であること');
  const idleRet = battleMod.retreatRun(idleRun);
  assert.equal(idleRet.ok, true);
  assert.equal(idleRun.resultSummary.baseGems, 0, '何もせず自主帰還後の獲得魔石が0であること');

  // 5Fクリア想定（5F踏破・ボス1・撃破12）で従来の約1/10（34個前後）へ絞られていること
  const clearRun = battleMod.createRunState(
    [
      {
        clientId: 'CLR-1',
        name: '攻略者',
        avatar: '🗡️',
        jobId: 'swordmaster',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  clearRun.floor = 5;
  clearRun.maxClearedFloor = 5;
  clearRun.bossesDefeated = 1;
  clearRun.runStats.kills = 12;
  const gems5f = battleMod.previewCurrentBaseGems(clearRun, 'boss_clear');
  assert.equal(gems5f, 34, `5Fクリア時(NORMAL 1.0x)の獲得基礎魔石が34個へ絞られていること (got: ${gems5f})`);
}

// 23. 招待URLのルームID入力欄自動セット統一 & ホスト側同一clientId再接続差し替えテスト
{
  const applyInviteFnMatch = appJs.match(/function applyInviteRoomCode[\s\S]*?\n\}/);
  assert.ok(applyInviteFnMatch, 'applyInviteRoomCode が存在すること');
  assert.equal(applyInviteFnMatch[0].includes('joinRoomFlow('), false, '招待URL検知時は自動接続せず入力欄セットのみ行うこと');
  assert.ok(applyInviteFnMatch[0].includes('stripRoomParamFromCurrentUrl()'), '招待URL検知時に ?room= パラメーターをURLから削除すること');
  assert.ok(appJs.includes('isJoiningRoom'), '二重接続防止ロック isJoiningRoom があること');

  const { NetworkManager } = await import(pathToFileURL(path.join(ROOT, 'js/network.js')).href);
  let disconnectedCount = 0;
  const receivedMsgs = [];
  const host = new NetworkManager({
    onMessageFromGuest: (cid, msg) => receivedMsgs.push({ cid, msg }),
    onGuestDisconnected: () => {
      disconnectedCount += 1;
    },
  });
  host.role = 'host';
  host.localClientId = 'HOST-01';

  const makeMockConn = (peerId) => {
    const handlers = {};
    return {
      peer: peerId,
      open: true,
      closed: false,
      sent: [],
      on(ev, fn) {
        handlers[ev] = fn;
      },
      send(data) {
        this.sent.push(data);
      },
      close() {
        this.closed = true;
        this.open = false;
      },
      emit(ev, arg) {
        handlers[ev]?.(arg);
      },
    };
  };

  const oldConn = makeMockConn('peer-old');
  host._handleIncomingPeerConnection(oldConn);
  oldConn.emit('data', { type: 'JOIN_REQUEST', payload: { clientId: 'GUEST-RECONNECT', name: 'P1' } });
  assert.equal(host.guestConns.size, 1);

  // 古いコネクションが閉じる前に同一 clientId で新しいコネクションが着信（リロード・再合流ケース）
  const newConn = makeMockConn('peer-new');
  host._handleIncomingPeerConnection(newConn);
  newConn.emit('data', { type: 'JOIN_REQUEST', payload: { clientId: 'GUEST-RECONNECT', name: 'P1' } });

  assert.equal(oldConn.closed, true, '古いコネクションが安全にクローズされること');
  assert.equal(host.guestConns.size, 1, '新コネクション1件のみ保持されること');
  assert.equal(host.guestConns.get('GUEST-RECONNECT')?.rawConn, newConn, '新しいコネクションに差し替わること');

  // 後から古いコネクションの close イベントが遅れて発火しても、新コネクションや切断通知を巻き添えにしないこと
  oldConn.emit('close');
  assert.equal(disconnectedCount, 0, '差し替え済み旧コネクションの遅延closeで誤切断通知されないこと');
  assert.equal(host.guestConns.get('GUEST-RECONNECT')?.rawConn, newConn, '新コネクションが引き続き生存していること');

  host.broadcastToGuests({ type: 'PING' });
  assert.equal(newConn.sent.length, 1, '新コネクションへメッセージ送信できること');
  assert.equal(oldConn.sent.length, 0, '旧コネクションへは送信されないこと');
}

// 24. v1.0.7 ホストによる寝落ちメンバー退出＆代理操作移行・復帰検証
{
  for (const id of [
    'modal-kick-confirm',
    'btn-close-kick-modal',
    'kick-confirm-main',
    'kick-confirm-desc',
    'btn-confirm-kick',
    'btn-switch-to-proxy',
    'btn-cancel-kick',
  ]) {
    assert.ok(htmlIds.has(id), `退出/代理確認モーダルID ${id} が存在すること`);
  }

  for (const sym of [
    'toggleMemberProxyControl',
    'setMemberProxyControl',
    'kickMemberFromRoom',
    'resumeMyGuestControl',
    'GUEST_RESUME_CONTROL',
    'KICKED_FROM_ROOM',
    'btn-resume-control-inline',
  ]) {
    assert.ok(appJs.includes(sym), `app.js に ${sym} が実装されていること`);
  }

  for (const cls of [
    '.member-host-actions',
    '.ally-host-actions',
    '.btn-host-mini',
    '.proxy-tag',
    '.btn-resume-control',
  ]) {
    assert.ok(css.includes(cls), `style.css に ${cls} が定義されていること`);
  }

  const hostP = {
    clientId: 'H1',
    name: 'ホスト',
    avatar: '🛡️',
    jobId: 'swordmaster',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  };
  const guestP = {
    clientId: 'G1',
    name: '寝落ちゲスト',
    avatar: '🔮',
    jobId: 'mage',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  };

  // (a) 戦闘中に手番主（＆その召喚獣）を退出させても手番詰まりしないこと
  const runCombat = battleMod.createRunState([hostP, guestP], hostP.unlockedIds, {}, 'normal');
  const guestUnit = runCombat.players.find((p) => p.clientId === 'G1');
  runCombat.players.push({
    id: 'SUM-G1',
    isSummon: true,
    ownerId: guestUnit.id,
    ownerClientId: 'G1',
    side: 'player',
    name: 'ゲストの召喚獣',
    icon: '🐺',
    maxHp: 60,
    hp: 60,
    baseAtk: 15,
    baseSpd: 100,
    gauge: 30,
    alive: true,
    buffs: [],
  });
  runCombat.phase = 'battle';
  runCombat.activeUnitId = guestUnit.id;
  runCombat.turnOwnerSide = 'player';
  const r1 = battleMod.removePlayerFromRun(runCombat, 'G1');
  assert.equal(r1.ok, true, '戦闘中のプレイヤー退出が成功すること');
  assert.equal(
    runCombat.players.some((p) => p.clientId === 'G1' || p.ownerClientId === 'G1'),
    false,
    '退出プレイヤーとその召喚獣がパーティから除外されること'
  );
  assert.equal(runCombat.phase, 'battle', '残存メンバーがいるため戦闘が継続すること');
  assert.ok(
    runCombat.activeUnitId && runCombat.activeUnitId !== guestUnit.id,
    `手番が次の生存ユニットへ自動進行すること (activeUnitId=${runCombat.activeUnitId})`
  );

  // (b) 報酬選択中に未選択ゲストを退出させると次階へ自動進行すること
  const runReward = battleMod.createRunState([hostP, guestP], hostP.unlockedIds, {}, 'normal');
  runReward.phase = 'reward';
  runReward.floor = 1;
  runReward.lastBossReward = false;
  runReward.rewardChoices = { H1: [], G1: [] };
  runReward.rewardSelections = { H1: { type: 'heal' } };
  const r2 = battleMod.removePlayerFromRun(runReward, 'G1');
  assert.equal(r2.ok, true);
  assert.equal(runReward.floor, 2, '残存ホストが選択済みなら即座に次階層へ進むこと');
  assert.equal(runReward.phase, 'battle', '次階層で戦闘フェーズへ遷移すること');

  // (c) ボス後続行選択中に未投票ゲストを退出させると続行判定が進むこと
  const runContinue = battleMod.createRunState([hostP, guestP], hostP.unlockedIds, {}, 'normal');
  runContinue.phase = 'continue_choice';
  runContinue.floor = 5;
  runContinue.continueVotes = { H1: 'continue' };
  const r3 = battleMod.removePlayerFromRun(runContinue, 'G1');
  assert.equal(r3.ok, true);
  assert.equal(runContinue.floor, 6, '残存ホストのcontinue投票で6Fへ進行すること');
  assert.equal(runContinue.phase, 'battle', '6Fで戦闘フェーズへ遷移すること');

  // (d) NetworkManager.disconnectGuest の即時マップ削除＆遅延クローズ（重複切断通知なし）テスト
  const { NetworkManager } = await import(pathToFileURL(path.join(ROOT, 'js/network.js')).href);
  let kickedDiscCount = 0;
  const hostNet = new NetworkManager({
    onGuestDisconnected: () => {
      kickedDiscCount += 1;
    },
  });
  hostNet.role = 'host';
  hostNet.localClientId = 'HOST-01';

  const kickHandlers = {};
  const kickConn = {
    peer: 'peer-kick',
    open: true,
    closed: false,
    sent: [],
    on(ev, fn) {
      kickHandlers[ev] = fn;
    },
    send(data) {
      this.sent.push(data);
    },
    close() {
      this.closed = true;
      this.open = false;
      kickHandlers.close?.();
    },
    emit(ev, arg) {
      kickHandlers[ev]?.(arg);
    },
  };
  hostNet._handleIncomingPeerConnection(kickConn);
  kickConn.emit('data', { type: 'JOIN_REQUEST', payload: { clientId: 'GUEST-KICK', name: '寝落ち' } });
  assert.equal(hostNet.guestConns.size, 1);

  hostNet.disconnectGuest('GUEST-KICK');
  assert.equal(hostNet.guestConns.size, 0, 'disconnectGuest 呼び出し直後に guestConns から削除されること');
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(kickConn.closed, true, '通知送信猶予後にコネクションがクローズされること');
  assert.equal(kickedDiscCount, 0, 'ホスト強制切断で onGuestDisconnected が重複発火しないこと');
}

// 25. v1.0.8 ナイトのクロノブレイク廃止＆長CTヘイト＋無敵スキル（聖盾・絶対挑発）検証
{
  const knightJob = dataMod.JOBS.aegisknight;
  assert.equal(
    knightJob.starterSkills.includes('delay_strike'),
    false,
    'ナイトの初期スキルからクロノブレイク(delay_strike)が廃止されていること'
  );
  assert.ok(
    knightJob.starterSkills.includes('aegis_taunt'),
    'ナイトの初期スキルに聖盾・絶対挑発(aegis_taunt)が設定されていること'
  );
  assert.ok(
    dataMod.JOBS.swordmaster.starterSkills.includes('delay_strike'),
    '剣士など他ジョブのクロノブレイクは維持されていること'
  );
  assert.ok(
    dataMod.JOBS.chronomancer.starterSkills.includes('chrono_wave'),
    '魔術師は全体攻撃版のクロノウェーブ(chrono_wave)へ移行していること'
  );

  const tauntSkill = dataMod.SKILLS.aegis_taunt;
  assert.ok(tauntSkill, 'SKILLS.aegis_taunt が定義されていること');
  assert.ok(tauntSkill.cooldown >= 5, `CT長めであること (CT=${tauntSkill.cooldown})`);
  assert.equal(tauntSkill.targetType, 'self');
  assert.equal(tauntSkill.selfBuff?.taunt, true);
  assert.equal(tauntSkill.selfBuff?.invincible, true);

  assert.ok(css.includes('.unit-card.invincible-unit'), '無敵カード枠CSSが定義されていること');
  assert.ok(css.includes('.floating-pop.pop-invincible'), '無敵ポップCSSが定義されていること');
  assert.ok(appJs.includes('pop-invincible') && appJs.includes('invincible-unit'), 'app.js に無敵演出があること');

  const mkProf = (cid, jobId, name) => ({
    clientId: cid,
    name,
    avatar: '🛡️',
    jobId,
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  });
  const run = battleMod.createRunState(
    [mkProf('K1', 'aegisknight', 'ナイト'), mkProf('S1', 'swordmaster', '剣士'), mkProf('M1', 'chronomancer', '魔術師')],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  const knight = run.players.find((p) => p.clientId === 'K1');
  const sword = run.players.find((p) => p.clientId === 'S1');
  const mage = run.players.find((p) => p.clientId === 'M1');

  // ナイトが聖盾・絶対挑発を発動
  run.phase = 'battle';
  run.activeUnitId = knight.id;
  knight.gauge = 100;
  sword.gauge = 0;
  mage.gauge = 0;
  const actRes = battleMod.executePlayerAction(run, 'K1', 'aegis_taunt', knight.id);
  assert.equal(actRes.ok, true, '聖盾・絶対挑発が発動できること');
  assert.equal(knight.cooldowns.aegis_taunt, 5, '発動後に長いクールダウン(CT 5)が設定されること');
  assert.ok(
    knight.buffs.some((b) => b.type === 'invincible_taunt' && b.taunt && b.invincible),
    '挑発＆無敵バフが付与されていること'
  );

  // 敵を単体攻撃確定のゴーレム（HP十分）に置き換え、各種乱数で20回攻撃しても100%ナイトへ集中＆無敵で0ダメになるか検証
  run.enemies = [
    {
      id: 'E-TEST-SLIME',
      enemyKey: 'slime',
      side: 'enemy',
      name: 'テストスライム',
      icon: '🟢',
      isBoss: false,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 40,
      baseSpd: 100,
      baseEvadeRate: 0,
      baseAccuracy: 2.0,
      gauge: 100,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  const initKnightHp = knight.hp;
  const initSwordHp = sword.hp;
  const initMageHp = mage.hp;
  const origRandom = Math.random;
  try {
    for (let i = 0; i < 20; i++) {
      Math.random = () => (i + 0.05) / 21; // 0.002..0.95 まで広範囲を網羅し、ねばねば弾遅延も含めて検証
      run.activeUnitId = 'E-TEST-SLIME';
      run.enemies[0].gauge = 100;
      knight.gauge = 50; // 途中でナイトの番に飛ばないよう少し低くしておく（最後の回を除く）
      sword.gauge = 0;
      mage.gauge = 0;
      const ev = battleMod.executeEnemyTurn(run);
      assert.ok(ev && ev.impacts.length === 1, '単体攻撃イベントが返ること');
      assert.equal(ev.impacts[0].targetId, knight.id, `乱数パターン#${i}でも挑発により100%ナイトが狙われること`);
      assert.equal(ev.impacts[0].damage, 0, '無敵によりダメージが0であること');
      assert.equal(ev.impacts[0].invincible, true, 'invincibleフラグがtrueになること');
      assert.equal(ev.impacts[0].delay, 0, 'ねばねば弾のゲージ遅延も無敵により無効化されること');
    }
  } finally {
    Math.random = origRandom;
  }
  assert.equal(knight.hp, initKnightHp, '20回攻撃されてもナイトのHPが1も減らないこと');
  assert.ok(knight.gauge >= 50, `ナイトの行動ゲージが遅延されずに増加していること (gauge=${knight.gauge})`);
  assert.equal(sword.hp, initSwordHp, '剣士に一切被弾していないこと');
  assert.equal(mage.hp, initMageHp, '魔術師に一切被弾していないこと');

  // ボスの超全体攻撃（時空崩壊ブレス）でも無敵中のナイトは0ダメージ＆遅延無効
  run.enemies = [
    {
      id: 'E-TEST-BOSS',
      enemyKey: 'chrono_dragon',
      side: 'enemy',
      name: 'テストドラゴン',
      icon: '🐉',
      isBoss: true,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 60,
      baseSpd: 100,
      baseEvadeRate: 0,
      baseAccuracy: 2.0,
      gauge: 100,
      alive: true,
      isCharging: true,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 3,
    },
  ];
  run.activeUnitId = 'E-TEST-BOSS';
  knight.gauge = 96; // ブレス直後にナイトへ手番が回るよう設定
  sword.gauge = 90;
  mage.gauge = 0;
  const breathEv = battleMod.executeEnemyTurn(run);
  const knightBreathImp = breathEv.impacts.find((imp) => imp.targetId === knight.id);
  const swordBreathImp = breathEv.impacts.find((imp) => imp.targetId === sword.id);
  assert.equal(knightBreathImp.damage, 0, '時空崩壊ブレスでも無敵ナイトは0ダメージであること');
  assert.equal(knightBreathImp.invincible, true);
  assert.equal(knightBreathImp.delay, 0, '時空崩壊ブレスのゲージ遅延も無敵ナイトには無効であること');
  assert.ok(swordBreathImp.damage > 0, '非無敵の味方には通常通り全体ダメージが入ること');

  // ボス行動後、ナイトの手番へ進んだ時点で挑発＆無敵が自動解除され、CTが 5 -> 4 へ進むこと
  assert.equal(run.activeUnitId, knight.id, 'タイムライン進行でナイトの次の手番が来ること');
  assert.equal(
    knight.buffs.some((b) => b.type === 'invincible_taunt'),
    false,
    '次の自分の手番到来時に挑発＆無敵バフが自動解除されること'
  );
  assert.equal(knight.cooldowns.aegis_taunt, 4, '自分の手番到来でCTが 5 -> 4 へ減ること');
  // 同じ手番中はCTが残っているため再使用不可であること
  const ctBlocked = battleMod.executePlayerAction(run, 'K1', 'aegis_taunt', knight.id);
  assert.equal(ctBlocked.ok, false, 'クールダウン中は再発動できないこと');
}

// 26. v1.0.8統合: ナイト初期体力（剣士の2倍以上）＆ プリースト固有オーバーヒール（150%）検証
{
  const swordLv0 = storageMod.computePlayerBaseStats({}, 'swordmaster');
  const knightLv0 = storageMod.computePlayerBaseStats({}, 'aegisknight');
  assert.ok(
    knightLv0.maxHp >= swordLv0.maxHp * 2,
    `ナイト初期体力(${knightLv0.maxHp})が剣士(${swordLv0.maxHp})の2倍以上であること`
  );
  const swordLv10 = storageMod.computePlayerBaseStats({ hp: 10 }, 'swordmaster');
  const knightLv10 = storageMod.computePlayerBaseStats({ hp: 10 }, 'aegisknight');
  assert.ok(
    knightLv10.maxHp >= swordLv10.maxHp * 2,
    `HP強化Lv10でもナイト(${knightLv10.maxHp})が剣士(${swordLv10.maxHp})の2倍以上であること`
  );

  // 更新履歴1.0.8に統合されていること
  const note108 = dataMod.RELEASE_NOTES.find((n) => n.version === '1.0.8');
  assert.ok(note108, '1.0.8の更新履歴が存在すること');
  const noteText = note108.items.join('\n');
  assert.ok(noteText.includes('オーバーヒール') && noteText.includes('聖盾・絶対挑発') && noteText.includes('初期体力'));

  // CSS / app.js オーバーヒール演出定義確認
  assert.ok(css.includes('.hp-overheal-fill') && css.includes('.buff-chip.overheal-chip'));
  assert.ok(appJs.includes('hp-overheal-fill') && appJs.includes('overheal-chip') && appJs.includes('overhealed-unit'));

  const runOh = battleMod.createRunState(
    [
      {
        clientId: 'P-PRIEST',
        name: 'プリ子',
        avatar: '🌿',
        jobId: 'saintpriest',
        potions: 3,
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
      {
        clientId: 'P-SWORD',
        name: '剣士太郎',
        avatar: '🗡️',
        jobId: 'swordmaster',
        potions: 3,
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  const priest = runOh.players.find((p) => p.clientId === 'P-PRIEST');
  const sword = runOh.players.find((p) => p.clientId === 'P-SWORD');
  sword.skills.push('heal_pulse');

  // (a) 剣士（非プリースト）が満タン時に heal_pulse を使ってもオーバーヒールしないこと
  runOh.phase = 'battle';
  runOh.activeUnitId = sword.id;
  sword.gauge = 100;
  priest.gauge = 0;
  runOh.enemies[0].gauge = 95;
  const swHeal = battleMod.executePlayerAction(runOh, 'P-SWORD', 'heal_pulse', sword.id);
  assert.equal(swHeal.ok, true);
  assert.equal(sword.hp, sword.maxHp, '非プリーストの回復では最大HPを超えないこと');
  assert.equal(priest.hp, priest.maxHp, '非プリーストの回復で味方も最大HPを超えないこと');

  // (b) 剣士（非プリースト）は満タン時にポーション不可
  runOh.activeUnitId = sword.id;
  const swPotionBlocked = battleMod.useBattlePotion(runOh, 'P-SWORD', sword.id);
  assert.equal(swPotionBlocked.ok, false, '非プリーストは満タン時にポーションでオーバーヒールできないこと');

  // (c) プリーストが heal_pulse を使うと最大HPの150%までオーバーヒールできること
  runOh.activeUnitId = priest.id;
  priest.cooldowns = {};
  priest.gauge = 100;
  sword.gauge = 0;
  const prHeal = battleMod.executePlayerAction(runOh, 'P-PRIEST', 'heal_pulse', priest.id);
  assert.equal(prHeal.ok, true);
  assert.ok(priest.hp > priest.maxHp, `プリースト自身もオーバーヒールすること (${priest.hp}/${priest.maxHp})`);
  assert.ok(sword.hp > sword.maxHp, `プリーストの回復で味方もオーバーヒールすること (${sword.hp}/${sword.maxHp})`);
  assert.ok(sword.hp <= Math.round(sword.maxHp * 1.5), 'オーバーヒール上限(150%)以内であること');
  assert.ok(prHeal.event.impacts.some((imp) => imp.overhealed === true), 'impactsにoverhealedフラグが立つこと');

  // (d) すでにオーバーヒール中の剣士に対し、非プリーストが回復スキルを使っても超過HPが削られないこと
  const overhealedSwordHpBefore = sword.hp;
  runOh.activeUnitId = sword.id;
  sword.cooldowns = {};
  sword.gauge = 100;
  battleMod.executePlayerAction(runOh, 'P-SWORD', 'heal_pulse', sword.id);
  assert.equal(sword.hp, overhealedSwordHpBefore, '非プリーストの回復処理で既存のオーバーヒールHPが削られないこと');

  // (e) プリーストは満タン超過中でもポーションで150%上限までオーバーヒールでき、上限到達後は拒否されること
  runOh.activeUnitId = priest.id;
  const prPot1 = battleMod.useBattlePotion(runOh, 'P-PRIEST', sword.id);
  assert.equal(prPot1.ok, true, 'プリーストはHP100%以上でも150%未満ならポーションでオーバーヒールできること');
  assert.ok(sword.hp > overhealedSwordHpBefore);
  sword.hp = Math.round(sword.maxHp * 1.5);
  const prPotMax = battleMod.useBattlePotion(runOh, 'P-PRIEST', sword.id);
  assert.equal(prPotMax.ok, false, '150%上限到達後はプリーストでもポーション不可であること');

  // (f) 聖なる祈りパッシブによるオーバーヒール発動確認（プリースト手番到来時）
  sword.hp = sword.maxHp;
  priest.hp = Math.round(priest.maxHp * 1.5); // プリーストは上限済みなので剣士が対象になる
  runOh.enemies = [
    {
      id: 'E-OH-DUMMY',
      enemyKey: 'slime',
      side: 'enemy',
      name: 'スライム',
      icon: '🟢',
      isBoss: false,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 1,
      baseSpd: 100,
      baseEvadeRate: 0,
      baseAccuracy: 0.5,
      gauge: 100,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  runOh.activeUnitId = 'E-OH-DUMMY';
  priest.gauge = 99;
  sword.gauge = 0;
  // 敵攻撃が外れる乱数にして、次手番のプリーストで聖なる祈りが剣士をオーバーヒールすることを検証
  const origRandOh = Math.random;
  Math.random = () => 0.99;
  try {
    battleMod.executeEnemyTurn(runOh);
  } finally {
    Math.random = origRandOh;
  }
  assert.equal(runOh.activeUnitId, priest.id, 'プリーストに手番が回ること');
  assert.ok(
    sword.hp > sword.maxHp,
    `全員HP100%以上でも聖なる祈りでプリーストが味方をオーバーヒールすること (${sword.hp}/${sword.maxHp})`
  );
}

// 27. v1.0.9 魔法職（魔術師・プリースト・サモナー・アルカナ）のタクティカルガードを「マナバリア」へ置換・同性能検証
{
  const magicJobs = ['chronomancer', 'saintpriest', 'summoner', 'trickster'];
  const meleeGuardJobs = ['swordmaster', 'aegisknight', 'berserker'];

  for (const jId of magicJobs) {
    const sk = dataMod.JOBS[jId].starterSkills;
    assert.equal(sk.includes('guard'), false, `魔法職 ${jId} がタクティカルガードを持たないこと`);
    assert.ok(sk.includes('mana_barrier'), `魔法職 ${jId} がマナバリアを持つこと`);
  }
  for (const jId of meleeGuardJobs) {
    const sk = dataMod.JOBS[jId].starterSkills;
    assert.ok(sk.includes('guard'), `前衛職 ${jId} はタクティカルガードを維持していること`);
    assert.equal(sk.includes('mana_barrier'), false, `前衛職 ${jId} はマナバリアを持たないこと`);
  }

  const g = dataMod.SKILLS.guard;
  const mb = dataMod.SKILLS.mana_barrier;
  assert.ok(mb && mb.name === 'マナバリア', 'SKILLS.mana_barrier がマナバリアであること');
  assert.notEqual(mb.name, g.name);
  assert.equal(mb.targetType, g.targetType);
  assert.equal(mb.power, g.power);
  assert.equal(mb.cooldown, g.cooldown);
  assert.equal(mb.gaugeCost, g.gaugeCost);
  assert.equal(mb.sfx, g.sfx);
  assert.equal(mb.selfBuff.type, g.selfBuff.type);
  assert.equal(mb.selfBuff.value, g.selfBuff.value);
  assert.equal(mb.selfBuff.turns, g.selfBuff.turns);

  // 実戦動作：マナバリアで同じゲージ早回し(35残し)・被ダメ50%軽減バフ・基本行動(skillUsed=0)扱いになること
  const runMb = battleMod.createRunState(
    [
      {
        clientId: 'M-CHRONO',
        name: '時魔',
        avatar: '⏳',
        jobId: 'chronomancer',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  const mageUnit = runMb.players[0];
  runMb.phase = 'battle';
  runMb.activeUnitId = mageUnit.id;
  mageUnit.gauge = 100;
  runMb.enemies.forEach((e, idx) => {
    e.gauge = idx === 0 ? 95 : 0; // マナバリア後に敵が行動するようにしてガード効果残存を確認
  });

  const mbAct = battleMod.executePlayerAction(runMb, 'M-CHRONO', 'mana_barrier', mageUnit.id);
  assert.equal(mbAct.ok, true, 'マナバリアが発動できること');
  assert.equal(mbAct.event.skillName, 'マナバリア');
  assert.equal(mbAct.event.statsDelta.skillUsed, 0, '基本防御アクションとして特殊スキル数に計上されないこと');
  assert.ok(
    mageUnit.buffs.some((b) => b.type === 'guard' && b.value === 0.5),
    '魔法障壁(被ダメ-50%)効果が付与されること'
  );
  // さらに敵ターン実行で被ダメ軽減が実際に機能すること（回避されない乱数で確定検証）
  const origRandMb = Math.random;
  Math.random = () => 0.5;
  let enemyHitEv;
  try {
    enemyHitEv = battleMod.executeEnemyTurn(runMb);
  } finally {
    Math.random = origRandMb;
  }
  assert.ok(enemyHitEv && enemyHitEv.impacts[0].guarded, 'マナバリアの被ダメ軽減が実際に機能すること');
}

// 28. v1.0.10 ステータス省略撤廃・タップ詳細ポップアップ＆ログ・遅延100%非表示・ボスカットイン固定配置検証
{
  // (a) 遅延100%時はバッジを出さず、100%未満時のみ耐性表示すること
  assert.equal(appJs.includes('遅延有効100%'), false, '遅延有効100%バッジ文言が存在しないこと');
  assert.equal(appJs.includes('ボス遅延100%'), false, 'ボス遅延100%バッジ文言が存在しないこと');
  assert.ok(
    appJs.includes('stacks > 0 && nextRes.decayPct < 100') && appJs.includes('遅延耐性 ${nextRes.decayPct}%'),
    '遅延有効度100%未満のときのみ耐性バッジが出ること'
  );

  // (b) ステータス・ヒント等の不要な ellipsis 省略が撤廃されていること
  const mobileBlock = css.slice(css.indexOf('@media (max-width: 720px)'));
  assert.ok(
    /\.unit-spd-meta\s*\{[^}]*white-space:\s*normal[^}]*text-overflow:\s*clip/s.test(mobileBlock),
    'スマホ用 .unit-spd-meta で省略(ellipsis)が撤廃されていること'
  );
  assert.ok(
    /\.arena-side-tag\s*\{[^}]*white-space:\s*normal[^}]*text-overflow:\s*clip/s.test(mobileBlock),
    'スマホ用 .arena-side-tag で省略(ellipsis)が撤廃されていること'
  );
  assert.ok(
    /\.potion-hint\s*\{[^}]*white-space:\s*normal[^}]*text-overflow:\s*clip/s.test(mobileBlock),
    'スマホ用 .potion-hint で省略(ellipsis)が撤廃されていること'
  );
  assert.ok(
    /\.preview-indicator\s*\{[^}]*white-space:\s*normal[^}]*text-overflow:\s*clip/s.test(css),
    '.preview-indicator で省略(ellipsis)が撤廃されていること'
  );

  // (c) 詳細タップ時にポップアップ(showToast)＋ログ(appendFeedItem)へ出力されること
  assert.ok(appJs.includes('function inspectUnitDetails('), 'inspectUnitDetails が定義されていること');
  assert.ok(appJs.includes('unit-detail-btn') && css.includes('.unit-detail-btn'), 'ユニット詳細ボタンがあること');
  assert.ok(appJs.includes('openTimelineUnitDetail'), 'タイムラインノードタップ詳細表示があること');
  const badgeClickMatch = appJs.match(/badgesRow\.querySelectorAll\('button\[data-badge-title\]'\)[\s\S]*?\}\);/);
  assert.ok(
    badgeClickMatch && badgeClickMatch[0].includes('showToast(') && badgeClickMatch[0].includes('appendFeedItem('),
    '敵特性バッジタップ時にポップアップ＋ログ両方に詳細が出ること'
  );

  // (d) ボス戦カットイン演出がレイアウト非占有（position: fixed）で画面ズレしないこと
  const cutinRule = css.match(/\.boss-cutin-banner\s*\{[\s\S]*?\}/);
  assert.ok(
    cutinRule &&
      /position:\s*fixed/.test(cutinRule[0]) &&
      /pointer-events:\s*none/.test(cutinRule[0]),
    '.boss-cutin-banner が position: fixed かつ pointer-events: none でレイアウトをずらさないこと'
  );
}

// 29. v1.0.11 ファストステップ刷新(速度バフ+即時行動+ゲージ加速) ＆ アルカナ新スキル(ミミック2T複製・ルーレット)検証
{
  // (a) ファストステップのスキル仕様と実挙動
  const fsSk = dataMod.SKILLS.double_act;
  assert.equal(fsSk.freeTurn, true, 'ファストステップが即時行動(freeTurn)であること');
  assert.equal(fsSk.selfBuff?.type, 'spd_up', 'ファストステップが速度バフ(spd_up)になったこと');
  assert.ok(fsSk.selfHasteAmount >= 20, `ファストステップにゲージ加速があること (${fsSk.selfHasteAmount})`);

  const runFs = battleMod.createRunState(
    [
      {
        clientId: 'SW-FS',
        name: '疾風剣士',
        avatar: '⚔️',
        jobId: 'swordmaster',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  const swUnit = runFs.players[0];
  runFs.phase = 'battle';
  runFs.activeUnitId = swUnit.id;
  swUnit.gauge = 100;
  runFs.enemies.forEach((e) => {
    e.hp = 9999;
    e.maxHp = 9999;
    e.gauge = 0;
  });

  const beforeSpd = battleMod.getEffectiveStats(swUnit).spd;
  const beforeAtk = battleMod.getEffectiveStats(swUnit).atk;
  const fsRes = battleMod.executePlayerAction(runFs, 'SW-FS', 'double_act', swUnit.id);
  assert.equal(fsRes.ok, true);
  assert.equal(runFs.activeUnitId, swUnit.id, 'ファストステップ発動後に即時行動すること');
  assert.equal(swUnit.gauge, 130, '行動ゲージが+30加速されていること (100 -> 130)');
  const afterSpd = battleMod.getEffectiveStats(swUnit).spd;
  const afterAtk = battleMod.getEffectiveStats(swUnit).atk;
  assert.ok(afterSpd > beforeSpd, `SPDが上昇していること (${beforeSpd} -> ${afterSpd})`);
  assert.equal(afterAtk, beforeAtk, 'ATKバフではないこと');

  // 即時行動でスラッシュを発動しても速度バフが2T分(残1T)で次ターン待ちまで継続し、ゲージも+30リードが残ること
  const slashAfter = battleMod.executePlayerAction(runFs, 'SW-FS', 'slash', runFs.enemies[0].id);
  assert.equal(slashAfter.ok, true);
  assert.ok(swUnit.gauge >= 30, `連続攻撃後も+30加速分のリードが残ること (gauge=${swUnit.gauge})`);
  assert.ok(
    swUnit.buffs.some((b) => b.type === 'spd_up' && b.turns === 1),
    '連続行動後も次の手番までSPDバフ(残1T)が生きていること'
  );

  // (b) アルカナからファストステップ・クロノブレイク廃止＆新スキル2種設定確認
  const arcanaSkills = dataMod.JOBS.trickster.starterSkills;
  assert.equal(arcanaSkills.includes('double_act'), false, 'アルカナがファストステップを持たないこと');
  assert.equal(arcanaSkills.includes('delay_strike'), false, 'アルカナがクロノブレイクを持たないこと');
  assert.ok(arcanaSkills.includes('arcana_mimic'), 'アルカナがアルカナ・ミミックを持つこと');
  assert.ok(arcanaSkills.includes('arcana_roulette'), 'アルカナがアルカナ・ルーレットを持つこと');
  assert.ok(dataMod.JOBS.swordmaster.starterSkills.includes('double_act'), '剣士のファストステップは維持されていること');

  // (c) アルカナ・ミミックの「次に受けた攻撃を2Tコピー」検証
  const runAr = battleMod.createRunState(
    [
      {
        clientId: 'ARC-1',
        name: '幻影アルカナ',
        avatar: '🃏',
        jobId: 'trickster',
        unlockedIds: ['trickster'],
        upgrades: { hp: 10, atk: 0, spd: 0, luck: 0 },
      },
    ],
    ['trickster'],
    {},
    'normal'
  );
  const arcana = runAr.players[0];
  runAr.phase = 'battle';
  runAr.activeUnitId = arcana.id;
  arcana.gauge = 100;
  runAr.enemies = [
    {
      id: 'E-BOSS-M',
      enemyKey: 'chrono_dragon',
      side: 'enemy',
      name: 'テスト古竜',
      icon: '🐉',
      isBoss: true,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 15,
      baseSpd: 100,
      baseEvadeRate: 0,
      baseAccuracy: 2.0,
      gauge: 100,
      alive: true,
      isCharging: true,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 3,
    },
    {
      id: 'E-SUB-M',
      enemyKey: 'slime',
      side: 'enemy',
      name: 'お供スライム',
      icon: '🟢',
      isBoss: false,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 10,
      baseSpd: 50,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      gauge: 0,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];

  // コピー構え
  const waitRes = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_mimic', arcana.id);
  assert.equal(waitRes.ok, true, 'アルカナ・ミミック待機構えが発動できること');
  assert.ok(arcana.buffs.some((b) => b.type === 'mimic_wait'), 'mimic_waitバフが付与されること');
  const dupWaitBlocked = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_mimic', arcana.id);
  assert.equal(dupWaitBlocked.ok, false, 'コピー待機中に二重発動はできないこと');

  // ボスの時空崩壊ブレスを受けるとコピー成立（2T複製）
  runAr.activeUnitId = 'E-BOSS-M';
  arcana.gauge = 99;
  const breathHit = battleMod.executeEnemyTurn(runAr);
  assert.ok(breathHit);
  assert.ok(arcana.copiedSkill && arcana.copiedSkill.name === '時空崩壊ブレス', '受けた時空崩壊ブレスがコピーされること');
  assert.equal(arcana.copiedSkill.remainingTurns, 2, 'コピー残ターンが2Tであること');
  assert.equal(arcana.buffs.some((b) => b.type === 'mimic_wait'), false, 'コピー完了後に待機バフが消えること');
  assert.ok(arcana.buffs.some((b) => b.type === 'mimic_copied'), 'コピー状態バフが表示用に付与されること');

  const dynSkill = battleMod.getEffectiveSkillForActor(arcana, 'arcana_mimic');
  assert.equal(dynSkill.isCopiedSkill, true);
  assert.equal(dynSkill.targetType, 'enemy_all', '全体攻撃技をコピー時は対象がenemy_allになること');

  // 1ターン目コピー発動：敵2体全体へダメージ＆遅延が入り、残1Tになる
  runAr.activeUnitId = arcana.id;
  arcana.gauge = 100;
  runAr.enemies[0].gauge = 50;
  runAr.enemies[1].gauge = 50;
  const copyCast1 = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_mimic', arcana.id);
  assert.equal(copyCast1.ok, true, 'コピー技1ターン目が発動できること');
  assert.ok(runAr.enemies[0].hp < 9999 && runAr.enemies[1].hp < 9999, 'コピーした全体攻撃が敵全員に当たること');
  assert.equal(arcana.copiedSkill?.remainingTurns, 1, '1回目使用後に残り1Tへ減ること');

  // 2ターン目コピー発動：使い切った後にcopiedSkill解除＆CT3付与
  runAr.activeUnitId = arcana.id;
  arcana.gauge = 100;
  runAr.enemies.forEach((e) => {
    e.gauge = 0;
  });
  const copyCast2 = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_mimic', arcana.id);
  assert.equal(copyCast2.ok, true, 'コピー技2ターン目が発動できること');
  assert.equal(arcana.copiedSkill, null, '2T使い切った後はcopiedSkillが解除されること');
  assert.equal(arcana.cooldowns.arcana_mimic, 3, 'コピー終了後にCT 3が設定されること');

  // (d) アルカナ・ルーレットの3系統大アルカナ動作確認
  const origRandAr = Math.random;
  try {
    // 0.1 -> 【愚者】回避+25%＆+35CT
    Math.random = () => 0.1;
    runAr.activeUnitId = arcana.id;
    arcana.cooldowns = {};
    arcana.gauge = 100;
    const foolRes = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_roulette', 'E-BOSS-M');
    assert.equal(foolRes.ok, true);
    assert.ok(arcana.buffs.some((b) => b.type === 'evade_up' && b.value === 0.25), '愚者効果で回避+25%が付くこと');

    // 0.5 -> 【魔術師】全体会心+20%＆追撃
    Math.random = () => 0.5;
    runAr.activeUnitId = arcana.id;
    arcana.cooldowns = {};
    arcana.gauge = 100;
    const subHpBefore = runAr.enemies[1].hp;
    const magRes = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_roulette', 'E-BOSS-M');
    assert.equal(magRes.ok, true);
    assert.ok(arcana.buffs.some((b) => b.type === 'crit_up' && b.value === 0.20), '魔術師効果で会心+20%が付くこと');
    assert.ok(runAr.enemies[1].hp < subHpBefore, '魔術師効果で別敵にも全体追撃が入ること');

    // 0.9 -> 【運命の輪】敵遅延＆味方回復12%
    Math.random = () => 0.9;
    runAr.activeUnitId = arcana.id;
    arcana.cooldowns = {};
    arcana.gauge = 100;
    arcana.hp = Math.floor(arcana.maxHp * 0.5);
    const arcHpBefore = arcana.hp;
    runAr.enemies[0].gauge = 80;
    runAr.enemies[0].delayStacks = 0;
    runAr.enemies[1].gauge = 98; // 先にお供へ手番が移り、BOSSのゲージが進み切る前に遅延結果を確認する
    const wheelRes = battleMod.executePlayerAction(runAr, 'ARC-1', 'arcana_roulette', 'E-BOSS-M');
    assert.equal(wheelRes.ok, true);
    assert.ok(arcana.hp > arcHpBefore, '運命の輪効果でHPが回復すること');
    assert.ok(
      wheelRes.event.impacts.some((imp) => imp.targetId === 'E-BOSS-M' && imp.delay === 35),
      '運命の輪のimpactに-35遅延が記録されること'
    );
    assert.ok(runAr.enemies[0].gauge < 80, `運命の輪効果で敵ゲージが減少すること (gauge=${runAr.enemies[0].gauge})`);
  } finally {
    Math.random = origRandAr;
  }
}

// 30. v1.0.12 恒久強化 +10 / +100 まとめ購入 ＆ 各カード右上の赤ゴミ箱リセット(半額返還・確認ダイアログ)検証
{
  for (const id of [
    'modal-upgrade-reset-confirm',
    'btn-close-upgrade-reset',
    'upgrade-reset-main',
    'upgrade-reset-desc',
    'btn-confirm-upgrade-reset',
    'btn-cancel-upgrade-reset',
  ]) {
    assert.ok(htmlIds.has(id), `強化リセット確認モーダルID ${id} が存在すること`);
  }

  const resetModalMatch = html.match(/id="modal-upgrade-reset-confirm"[\s\S]*?<\/div>\s*\n\s*<!-- アップデート更新履歴モーダル/);
  assert.ok(resetModalMatch, '強化リセットモーダルHTMLが存在すること');
  assert.ok(resetModalMatch[0].includes('はい') && resetModalMatch[0].includes('いいえ'), 'はい・いいえボタンがあること');

  assert.ok(css.includes('.upgrade-reset-btn') && css.includes('#dc2626'), '赤いリセットボタンCSSが定義されていること');
  assert.ok(css.includes('.upgrade-actions') && css.includes('.upgrade-bulk-btn'), 'まとめ強化ボタンCSSが定義されていること');
  assert.ok(
    /\.upgrade-actions\s*\{[^}]*flex-direction:\s*column/s.test(css),
    '通常強化・+10・+100ボタンが縦積み(flex-direction: column)であること'
  );
  assert.ok(
    appJs.includes('+10') &&
      appJs.includes('+100') &&
      appJs.includes('openUpgradeResetConfirmModal') &&
      appJs.includes('executeConfirmedUpgradeReset'),
    'app.js にまとめ強化UIとリセット確認処理が実装されていること'
  );

  // ストレージ操作の単体検証
  localStorage.clear();
  const initGems = storageMod.loadSaveData().gems;
  storageMod.recordStatsAndCheckUnlocks({ gems: 200000 - initGems });
  let sv = storageMod.loadSaveData();
  assert.equal(sv.gems, 200000);

  const hpDef = dataMod.PERMANENT_UPGRADES.find((u) => u.id === 'hp');
  const atkDef = dataMod.PERMANENT_UPGRADES.find((u) => u.id === 'atk');
  const cost10 = storageMod.getUpgradeBulkCost(hpDef, 0, 10);
  // 15*10 + 10*(0..9合計=45) = 150 + 450 = 600
  assert.equal(cost10, 600, `HP Lv0->10 の合計コストが600であること (got ${cost10})`);

  const buy10Res = storageMod.purchaseUpgrade('aegisknight', 'hp', 10);
  assert.equal(buy10Res.ok, true);
  assert.equal(buy10Res.newLevel, 10);
  assert.equal(buy10Res.save.gems, 200000 - 600);

  const cost100 = storageMod.getUpgradeBulkCost(hpDef, 10, 100);
  const buy100Res = storageMod.purchaseUpgrade('aegisknight', 'hp', 100);
  assert.equal(buy100Res.ok, true);
  assert.equal(buy100Res.newLevel, 110);
  assert.equal(buy100Res.cost, cost100);
  assert.equal(buy100Res.save.gems, 200000 - 600 - cost100);

  // 別項目(atk Lv.5)は個別リセットに巻き込まれないこと
  const buyAtk5 = storageMod.purchaseUpgrade('aegisknight', 'atk', 5);
  assert.equal(buyAtk5.ok, true);

  const expectedTotalSpentHp = storageMod.getUpgradeTotalSpentGems(hpDef, 110);
  assert.equal(expectedTotalSpentHp, 600 + cost100, '累計投資額が +10 と +100 の合算と一致すること');
  const expectedRefund = Math.floor(expectedTotalSpentHp * 0.5);
  assert.equal(storageMod.getUpgradeRefundGems(hpDef, 110), expectedRefund);

  const gemsBeforeReset = storageMod.loadSaveData().gems;
  const resetRes = storageMod.resetJobUpgrade('aegisknight', 'hp');
  assert.equal(resetRes.ok, true, '個別リセットが成功すること');
  assert.equal(resetRes.prevLevel, 110);
  assert.equal(resetRes.refundGems, expectedRefund);
  assert.equal(resetRes.save.jobUpgrades.aegisknight.hp, 0, 'HPがLv.0へ戻ること');
  assert.equal(resetRes.save.jobUpgrades.aegisknight.atk, 5, '他の項目(ATK Lv.5)はそのまま維持されること');
  assert.equal(resetRes.save.gems, gemsBeforeReset + expectedRefund, '使用した魔石の半分が返還されること');

  // Lv.0状態での二重リセット拒否 & maxLevel超過まとめ買い拒否
  const dupReset = storageMod.resetJobUpgrade('aegisknight', 'hp');
  assert.equal(dupReset.ok, false, 'Lv.0のリセットは拒否されること');
  assert.equal(storageMod.getUpgradeBulkCost(atkDef, 995, 10), Infinity, '上限999超過のまとめコストはInfinityになること');
  storageMod.recordStatsAndCheckUnlocks({ gems: 10000000 });
  const up990 = storageMod.purchaseUpgrade('aegisknight', 'atk', 990); // atk: 5 -> 995
  assert.equal(up990.ok, true, '十分な魔石があれば+990強化してLv995にできること');
  const overMaxBuy = storageMod.purchaseUpgrade('aegisknight', 'atk', 10);
  assert.equal(overMaxBuy.ok, false, '上限999を超えるまとめ購入は拒否されること');
}

// 31. v1.0.14 ナイトのタクティカルガード／イージスフォートレス 自身ダメージ軽減4T継続検証
{
  const mkUnitP = (cid, jobId, name) => ({
    clientId: cid,
    name,
    avatar: '🛡️',
    jobId,
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
  });
  const runK = battleMod.createRunState(
    [mkUnitP('K-TANK', 'aegisknight', '鉄壁ナイト'), mkUnitP('S-ALLY', 'swordmaster', '相棒剣士')],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  const knight = runK.players.find((p) => p.clientId === 'K-TANK');
  const sword = runK.players.find((p) => p.clientId === 'S-ALLY');

  // getEffectiveSkillForActor のジョブ別変化検証
  assert.equal(battleMod.getEffectiveSkillForActor(knight, 'guard').selfBuff.turns, 4, 'ナイトのguardは4T');
  assert.equal(battleMod.getEffectiveSkillForActor(sword, 'guard').selfBuff.turns, 1, '剣士のguardは1T');

  runK.phase = 'battle';
  runK.enemies = [
    {
      id: 'E-K-SLIME',
      enemyKey: 'slime',
      side: 'enemy',
      name: 'テストスライム',
      icon: '🟢',
      isBoss: false,
      maxHp: 9999,
      hp: 9999,
      baseAtk: 20,
      baseSpd: 100,
      baseEvadeRate: 0,
      baseAccuracy: 2.0,
      gauge: 0,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];

  // (a) ナイトのタクティカルガードで自身に4T軽減が付与され、4手番目開始で消えること
  runK.activeUnitId = knight.id;
  knight.gauge = 100;
  sword.gauge = 0;
  const kgRes = battleMod.executePlayerAction(runK, 'K-TANK', 'guard', knight.id);
  assert.equal(kgRes.ok, true);
  assert.equal(
    knight.buffs.find((b) => b.type === 'guard')?.turns,
    4,
    'ナイトがタクティカルガード発動で4T軽減が付くこと'
  );

  // 1巡目・2巡目・3巡目・4巡目を回して残ターン推移(4 -> 3 -> 2 -> 1 -> 消滅)と被ダメ軽減を確認
  const origRandK = Math.random;
  Math.random = () => 0.5;
  try {
    for (const expectedAfterTurn of [3, 2, 1]) {
      runK.activeUnitId = 'E-K-SLIME';
      runK.enemies[0].gauge = 100;
      knight.gauge = 99;
      sword.gauge = 0;
      const eHit = battleMod.executeEnemyTurn(runK);
      assert.ok(eHit.impacts[0].guarded, `残ターン遷移(${expectedAfterTurn + 1}T目)の敵攻撃で軽減が効いていること`);
      assert.equal(runK.activeUnitId, knight.id, '敵攻撃後にナイトの手番へ進んでいること');
      const gBuff = knight.buffs.find((b) => b.type === 'guard');
      assert.equal(gBuff?.turns, expectedAfterTurn, `手番開始時にガード残ターンが ${expectedAfterTurn}T になること`);
      assert.ok(gBuff?.name.includes(`残${expectedAfterTurn}T`), `バフ名に残${expectedAfterTurn}Tが含まれること`);
    }
    // 4巡目の敵攻撃（残1T中に受ける）はまだ軽減され、直後のナイト手番(4回目)開始で消滅する
    runK.activeUnitId = 'E-K-SLIME';
    runK.enemies[0].gauge = 100;
    knight.gauge = 99;
    sword.gauge = 0;
    const fourthHit = battleMod.executeEnemyTurn(runK);
    assert.ok(fourthHit.impacts[0].guarded, '4巡目の敵攻撃もまだ軽減されること');
    assert.equal(runK.activeUnitId, knight.id);
    assert.equal(
      knight.buffs.some((b) => b.type === 'guard'),
      false,
      '4ターン経過後（次の手番開始）でガードが解除されること'
    );
  } finally {
    Math.random = origRandK;
  }

  // (b) ナイトのイージスフォートレス：自身4T継続・味方は従来通り1T（次手番開始で即解除）
  runK.activeUnitId = knight.id;
  knight.cooldowns = {};
  knight.gauge = 100;
  sword.gauge = 0;
  runK.enemies[0].gauge = 0;
  const ftRes = battleMod.executePlayerAction(runK, 'K-TANK', 'fortress', knight.id);
  assert.equal(ftRes.ok, true);
  assert.equal(
    knight.buffs.find((b) => b.type === 'guard')?.turns,
    4,
    'イージスフォートレスでナイト自身に4T軽減が付与されること'
  );
  assert.equal(
    sword.buffs.find((b) => b.type === 'guard')?.turns,
    1,
    'イージスフォートレスで味方剣士は従来通り1T軽減であること'
  );

  // 剣士の手番が回ると剣士のguardは即消え、ナイトの手番が回るとナイトは3Tで残る（ねばねば弾遅延を避ける乱数固定）
  Math.random = () => 0.5;
  try {
    runK.activeUnitId = 'E-K-SLIME';
    runK.enemies[0].gauge = 100;
    sword.gauge = 99;
    knight.gauge = 0;
    battleMod.executeEnemyTurn(runK);
    assert.equal(runK.activeUnitId, sword.id);
    assert.equal(sword.buffs.some((b) => b.type === 'guard'), false, '剣士の1T軽減は自分の手番開始で終了すること');

    runK.activeUnitId = 'E-K-SLIME';
    runK.enemies[0].gauge = 100;
    knight.gauge = 99;
    sword.gauge = 0;
    battleMod.executeEnemyTurn(runK);
    assert.equal(runK.activeUnitId, knight.id);
    assert.equal(
      knight.buffs.find((b) => b.type === 'guard')?.turns,
      3,
      'ナイト自身の守護障壁は残3Tで継続すること'
    );
  } finally {
    Math.random = origRandK;
  }

  // (c) 他者の1Tガードバフを受けてもナイトの長い残3Tは短縮上書きされないこと
  knight.buffs = [{ type: 'guard', name: '守護障壁(被ダメ-50%) 残3T', baseLabel: '守護障壁(被ダメ-50%)', value: 0.5, turns: 3 }];
  const sFortMaker = mkUnitP('K2-HELPER', 'aegisknight', '相方ナイト');
  runK.players.push({
    ...runK.players[0],
    id: 'P-HELPER',
    clientId: sFortMaker.clientId,
    name: '相方ナイト',
    alive: true,
    hp: 300,
    maxHp: 300,
    gauge: 100,
    cooldowns: {},
    buffs: [],
  });
  runK.activeUnitId = 'P-HELPER';
  knight.gauge = 0;
  sword.gauge = 0;
  runK.enemies[0].gauge = 99;
  battleMod.executePlayerAction(runK, 'K2-HELPER', 'fortress', 'P-HELPER');
  assert.equal(
    knight.buffs.find((b) => b.type === 'guard')?.turns,
    3,
    '他者の1T軽減バフを受けても既存の残3Tが短縮されないこと'
  );
}

// 32. v1.0.15 初回描画時のテーマちらつき(FOUC)防止対策検証
{
  const cssLinkIdx = html.indexOf('<link rel="stylesheet"');
  const preThemeIdx = html.indexOf("localStorage.getItem('yuru_rogue_hc_theme_v1')");
  assert.ok(cssLinkIdx > 0 && preThemeIdx > 0, '先行テーマ読込インラインスクリプトが存在すること');
  assert.ok(
    preThemeIdx < cssLinkIdx,
    'CSS読み込み(<link rel="stylesheet">)より前に同期テーマ適用スクリプトが実行されること'
  );
  assert.ok(
    html.includes('root.style.backgroundColor') && html.includes('root.style.colorScheme'),
    '初期背景色とcolor-schemeが描画前に同期適用されること'
  );
  assert.ok(
    html.includes("btnTheme.textContent = 'Light'"),
    'テーマ切替ボタンの初期ラベルも同期適用されること'
  );
  assert.ok(
    appJs.includes("document.documentElement.style.backgroundColor = ''"),
    'applyTheme で先行インライン背景色を解除してCSS切替と整合させること'
  );
}

// 33. v1.0.16 バフ重ねがけ（ナイトガード2種共存＆乗算軽減、攻撃・会心・回避バフ重複、同一バフ更新・個別減衰）検証
{
  const mkProf = (clientId, jobId, name, extraSkills = []) => ({
    clientId,
    name,
    avatar: '🛡️',
    jobId,
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    extraSkills,
  });

  const pKnight = mkProf('STK-KNIGHT', 'aegisknight', '重ね騎士');
  const pPriest = mkProf('STK-PRIEST', 'saintpriest', '重ね僧侶');
  const pMage = mkProf('STK-MAGE', 'chronomancer', '重ね魔術');
  const pArcher = mkProf('STK-ARCHER', 'archer', '重ね弓手');
  const pArcana = mkProf('STK-ARCANA', 'trickster', '重ねアルカナ');

  const runS = battleMod.createRunState([pKnight, pPriest, pMage, pArcher, pArcana], pKnight.unlockedIds, {}, 'normal');
  runS.floor = 4; // 序盤の加護なしの状態で純粋なガード・バフ効果を測る
  battleMod.setupFloorBattle(runS, 4);
  const knight = runS.players.find((p) => p.clientId === 'STK-KNIGHT');
  const priest = runS.players.find((p) => p.clientId === 'STK-PRIEST');
  const mage = runS.players.find((p) => p.clientId === 'STK-MAGE');
  const archer = runS.players.find((p) => p.clientId === 'STK-ARCHER');
  const arcana = runS.players.find((p) => p.clientId === 'STK-ARCANA');
  knight.baseEvadeRate = 0;
  knight.relics = {};
  knight.hp = knight.maxHp = 2000;
  mage.skills.push('battle_cry');
  priest.skills.push('ally_haste');
  runS.enemies = [
    {
      id: 'E-STK-1',
      enemyKey: 'slime',
      name: 'テスト巨兵',
      icon: '👾',
      side: 'enemy',
      isBoss: false,
      alive: true,
      hp: 50000,
      maxHp: 50000,
      baseAtk: 200,
      baseSpd: 10,
      gauge: 0,
      delayStacks: 0,
      buffs: [],
    },
  ];
  const zeroOthers = () => {
    for (const u of [...runS.players, ...runS.enemies]) u.gauge = 0;
  };

  // (a) ガード0枚 -> ガード1枚(guard) -> ガード2枚(guard + fortress) の重ねがけ＆乗算軽減確認
  const origRandomS = Math.random;
  Math.random = () => 0.5;
  try {
    // 基準ダメージ（ガード0枚、ナイト常時15%軽減のみ：他味方は一時非生存化してナイト確定ターゲット）
    for (const p of runS.players) {
      if (p.id !== knight.id) {
        p.alive = false;
        p.hp = 0;
      }
    }
    knight.hp = knight.maxHp;
    zeroOthers();
    runS.activeUnitId = 'E-STK-1';
    runS.enemies[0].gauge = 100;
    const baseHit = battleMod.executeEnemyTurn(runS);
    const baseDmg = baseHit.impacts[0].damage;

    // ガード1枚 (タクティカルガード 4T) -> すぐ敵の攻撃を受け、続くナイトの手番開始で残3Tになる
    zeroOthers();
    runS.activeUnitId = knight.id;
    knight.gauge = 100;
    knight.cooldowns = {};
    runS.enemies[0].gauge = 99;
    const g1 = battleMod.executePlayerAction(runS, 'STK-KNIGHT', 'guard', knight.id);
    assert.equal(g1.ok, true);
    assert.equal(runS.activeUnitId, 'E-STK-1', 'ガード直後に敵へ手番が回ること');
    assert.equal(knight.buffs.filter((b) => b.type === 'guard').length, 1);
    const eff1 = battleMod.getEffectiveStats(knight);
    assert.ok(Math.abs(eff1.guardMul - 0.5) < 1e-6, 'ガード1枚でguardMul=0.5');

    knight.gauge = 99; // 敵攻撃後にすぐナイトの手番が回るようにセット
    const hit1 = battleMod.executeEnemyTurn(runS);
    const dmg1 = hit1.impacts[0].damage;
    assert.ok(dmg1 < baseDmg * 0.6, `ガード1枚被ダメ(${dmg1})が基準(${baseDmg})の約半減以下であること`);
    assert.equal(runS.activeUnitId, knight.id, '敵攻撃後にナイトの手番へ進んでいること');
    assert.equal(knight.buffs.find((b) => b.buffKey === 'guard')?.turns, 3, '1巡後の手番開始でguardが残3Tになること');

    // そのナイトの手番でイージスフォートレス発動 -> guard(残3T)＋fortress(4T)のガード2種重ねがけ！
    knight.hp = knight.maxHp;
    knight.cooldowns = {};
    runS.enemies[0].gauge = 99; // イージス発動直後にすぐ敵ターンが回るようセット
    const g2 = battleMod.executePlayerAction(runS, 'STK-KNIGHT', 'fortress', knight.id);
    assert.equal(g2.ok, true);
    assert.equal(runS.activeUnitId, 'E-STK-1');
    const guardBuffs2 = knight.buffs.filter((b) => b.type === 'guard');
    assert.equal(guardBuffs2.length, 2, 'タクティカルガードとイージスフォートレスが上書きされず2種とも共存すること');
    assert.ok(guardBuffs2.some((b) => b.buffKey === 'guard' && b.turns === 3), '既存guard(残3T)が保持されること');
    assert.ok(guardBuffs2.some((b) => b.buffKey === 'fortress' && b.turns === 4), '新規fortress(4T)が重ねられること');

    const eff2 = battleMod.getEffectiveStats(knight);
    assert.ok(Math.abs(eff2.guardMul - 0.25) < 1e-6, 'ガード2種重複でguardMul=0.25(75%軽減)になること');
    assert.ok(Math.abs(eff2.guardDmgReduction - 0.75) < 1e-6, 'guardDmgReduction=0.75');

    const hit2 = battleMod.executeEnemyTurn(runS);
    const dmg2 = hit2.impacts[0].damage;
    assert.ok(dmg2 < dmg1 * 0.65, `ガード2種重ね被ダメ(${dmg2})がガード1枚(${dmg1})からさらに半減すること`);

    // 同一スキル guard 再発動しても無限増殖せず2枚のままで guard の残ターンがリフレッシュされること
    zeroOthers();
    runS.activeUnitId = knight.id;
    knight.gauge = 100;
    knight.cooldowns = {};
    runS.enemies[0].gauge = 99; // 発動後すぐ自分の手番が再到来して即減衰しないよう敵へ手番を回す
    battleMod.executePlayerAction(runS, 'STK-KNIGHT', 'guard', knight.id);
    assert.equal(knight.buffs.filter((b) => b.type === 'guard').length, 2, '同一スキル再発動時は2枚のままリフレッシュされること');
    assert.equal(knight.buffs.find((b) => b.buffKey === 'guard')?.turns, 4);

    // 3枚目の別ガードバフを重ねた時は最大85%軽減(guardMul=0.15)キャップが効くこと
    knight.buffs.push({ type: 'guard', buffKey: 'smoke_guard', name: '煙幕(回避+30%・軽減)', value: 0.5, turns: 1 });
    const eff3 = battleMod.getEffectiveStats(knight);
    assert.ok(Math.abs(eff3.guardMul - 0.15) < 1e-6, 'ガード3枚以上でも無敵化せず最大85%軽減(guardMul=0.15)キャップが効くこと');
    assert.ok(eff3.totalDmgReduction > 0.85, 'ナイト常時15%軽減と合わせて高い合計軽減率になること');
    assert.ok(
      appJs.includes('被ダメ軽減 合計') && appJs.includes('guardDmgReduction'),
      'UI詳細ステータスに合計・ガード軽減率が表示されること'
    );

    // (b) 複数種類の攻撃バフ(bless_order + battle_cry + quick_shift)重ねがけ ＆ 個別ターン減衰検証
    for (const p of runS.players) {
      p.alive = true;
      p.hp = p.maxHp = 1000;
      p.buffs = [];
      p.cooldowns = {};
    }
    const baseMageAtk = battleMod.getEffectiveStats(mage).atk;
    // プリーストが魔術師へ「祝福(+30%, 2T)」
    zeroOthers();
    runS.activeUnitId = priest.id;
    priest.gauge = 100;
    assert.equal(battleMod.executePlayerAction(runS, 'STK-PRIEST', 'bless_order', mage.id).ok, true);
    // 魔術師のターン：報酬スキル「戦乙女の号令(+35%, 2T)」を使用 -> 祝福は1T減り、号令は残2T！
    zeroOthers();
    runS.activeUnitId = mage.id;
    mage.gauge = 100;
    assert.equal(battleMod.executePlayerAction(runS, 'STK-MAGE', 'battle_cry', mage.id).ok, true);
    const atkBuffsMid = mage.buffs.filter((b) => b.type === 'atk_up');
    assert.equal(atkBuffsMid.length, 2, '異なる攻撃バフ(祝福+戦意高揚)が上書きされず2つ共存すること');
    assert.equal(atkBuffsMid.find((b) => b.buffKey === 'bless_order')?.turns, 1, '既存の祝福バフのみ1T減衰すること');
    assert.equal(atkBuffsMid.find((b) => b.buffKey === 'battle_cry')?.turns, 2, '今ターン使った戦意高揚は残2Tで維持されること');

    // さらにプリーストが魔術師へ「アクセルオーダー(+30%, 2T)」を付与 -> 3種類同時共存（+30% +35% +30% = +95%）！
    zeroOthers();
    runS.activeUnitId = priest.id;
    priest.gauge = 100;
    priest.cooldowns = {};
    assert.equal(battleMod.executePlayerAction(runS, 'STK-PRIEST', 'ally_haste', mage.id).ok, true);
    assert.equal(mage.buffs.filter((b) => b.type === 'atk_up').length, 3, '攻撃バフ3種が同時に重複共存すること');
    assert.equal(battleMod.getEffectiveStats(mage).atk, Math.round(mage.baseAtk * 1.95), '攻撃バフ3種合計(+95%)が反映されること');

    // 続いて魔術師が自身へ「時空加速(+30%, 2T)」を使用 -> 残1Tだった祝福は満了し、戦意高揚(残1T)・加速支援(残1T)・時空加速(残2T)の3つになる
    zeroOthers();
    runS.activeUnitId = mage.id;
    mage.gauge = 100;
    mage.cooldowns = {};
    assert.equal(battleMod.executePlayerAction(runS, 'STK-MAGE', 'quick_shift', mage.id).ok, true);
    const atkBuffs3 = mage.buffs.filter((b) => b.type === 'atk_up');
    assert.equal(atkBuffs3.length, 3, '残1Tだった祝福のみ期限切れになり、戦意高揚・加速支援・時空加速の3つが残ること');
    assert.equal(battleMod.getEffectiveStats(mage).atk, Math.round(mage.baseAtk * 1.95), '複数ATKバフの倍率(+35%+30%+30%)が正しく合算されること');

    // (c) 会心バフ(aimed_shot + 魔術師タロット + 鷹の目) ＆ 回避バフ(愚者 + コピー陽炎) の重ねがけ検証
    zeroOthers();
    runS.activeUnitId = archer.id;
    archer.gauge = 100;
    assert.equal(battleMod.executePlayerAction(runS, 'STK-ARCHER', 'aimed_shot', 'E-STK-1').ok, true);
    // アルカナがルーレットで【魔術師】を発動（Math.random = 0.5 < 2/3）
    zeroOthers();
    runS.activeUnitId = arcana.id;
    arcana.gauge = 100;
    assert.equal(battleMod.executePlayerAction(runS, 'STK-ARCANA', 'arcana_roulette', 'E-STK-1').ok, true);
    const archerCritBuffs = archer.buffs.filter((b) => b.type === 'crit_up');
    assert.equal(archerCritBuffs.length, 2, 'アーチャーの精密照準(crit_up)と魔術師の導き(crit_up)が上書きされず共存すること');
    assert.ok(archer.buffs.some((b) => b.type === 'archer_focus'), '鷹の目パッシブも同時に共存すること');

    // アルカナの回避バフ重ねがけ：【愚者】(+25%) と コピー『陽炎の斬撃』(+15%)
    Math.random = () => 0.1; // 愚者を確定抽選
    zeroOthers();
    runS.activeUnitId = arcana.id;
    arcana.gauge = 100;
    arcana.cooldowns = {};
    assert.equal(battleMod.executePlayerAction(runS, 'STK-ARCANA', 'arcana_roulette', 'E-STK-1').ok, true);
    // コピー技セット
    arcana.copiedSkill = {
      name: '陽炎の斬撃',
      icon: '🦋',
      targetType: 'enemy_single',
      power: 1.0,
      selfBuff: { type: 'evade_up', name: '陽炎(回避+15%)', value: 0.15, turns: 2 },
      gaugeCost: 95,
      sfx: 'attack',
      sourceEnemyName: '蜃気楼の幻影',
      remainingTurns: 2,
    };
    zeroOthers();
    runS.activeUnitId = arcana.id;
    arcana.gauge = 100;
    Math.random = () => 0.5;
    assert.equal(battleMod.executePlayerAction(runS, 'STK-ARCANA', 'arcana_mimic', 'E-STK-1').ok, true);
    const arcanaEvadeBuffs = arcana.buffs.filter((b) => b.type === 'evade_up');
    assert.equal(arcanaEvadeBuffs.length, 2, '愚者の舞(回避+25%)とコピー陽炎(回避+15%)が上書きされず重ねがけ共存すること');
    const arcEff = battleMod.getEffectiveStats(arcana);
    const expectedArcEva = Math.min(0.90, arcana.baseEvadeRate + 0.25 + 0.15);
    assert.ok(Math.abs(arcEff.evadeRate - expectedArcEva) < 1e-6, '両方の回避UPが合算されていること');
  } finally {
    Math.random = origRandomS;
  }
}

// 34. v1.0.17 アサシン(60%)・アーチャー(75%)回避引き上げ ＆ 上限90%・最低命中10%整合検証（v1.1.3更新）
{
  const assassinBase = storageMod.computePlayerBaseStats({}, 'shadowrunner');
  const archerBase = storageMod.computePlayerBaseStats({}, 'archer');
  assert.equal(assassinBase.evadeRate, 0.60, 'アサシン基礎回避率が60%へ引き上げられていること');
  assert.equal(archerBase.evadeRate, 0.75, 'アーチャー基礎回避率が75%へ引き上げられていること');
  assert.ok(dataMod.JOBS.shadowrunner.passiveDesc.includes('60%') && dataMod.JOBS.shadowrunner.description.includes('60%'));
  assert.ok(dataMod.JOBS.archer.passiveDesc.includes('75%') && dataMod.JOBS.archer.description.includes('75%'));

  const runE = battleMod.createRunState(
    [
      {
        clientId: 'EV-AR',
        name: '検証弓',
        avatar: '🏹',
        jobId: 'archer',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
      {
        clientId: 'EV-AS',
        name: '検証忍',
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
  const evArcher = runE.players.find((p) => p.clientId === 'EV-AR');
  const evAssassin = runE.players.find((p) => p.clientId === 'EV-AS');
  evArcher.relics.relic_phantom_cloak = 1; // +12% -> 0.87
  assert.ok(
    Math.abs(battleMod.getEffectiveStats(evArcher).evadeRate - 0.87) < 1e-6,
    'アーチャーが陽炎のマント1個を装備すると87%まで有効に伸びること'
  );
  evArcher.relics.relic_phantom_cloak = 2; // +24% -> 0.99 -> cap 0.90 + overflow 0.09 -> graze 0.045
  const evArcher2 = battleMod.getEffectiveStats(evArcher);
  assert.ok(
    Math.abs(evArcher2.evadeRate - 0.90) < 1e-6 && Math.abs(evArcher2.evadeOverflowDmgRed - 0.045) < 1e-6,
    'アーチャーが陽炎のマント2個を装備すると上限90%＋超過分のかすり軽減4.5%に変換されること'
  );
  evAssassin.buffs.push({ type: 'guard', buffKey: 'smoke_guard', name: '煙幕', value: 0.5, evadeBonus: 0.30, turns: 1 });
  assert.ok(
    Math.abs(battleMod.getEffectiveStats(evAssassin).evadeRate - 0.90) < 1e-6,
    'アサシンに回避+30%バフを付けると上限90%に到達すること'
  );
  assert.ok(
    Math.abs(battleMod.resolveHitChance(1.0, 0.90) - 0.10) < 1e-6,
    '上限90%回避時でも最低命中率10%が保証されること'
  );
  assert.equal(
    dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.17'),
    false,
    '要望通り 1.0.17 は更新履歴へ残されていないこと'
  );
}

// 35. v1.0.18 回復する敵(癒やしの木霊)の回復量引き下げ＆連続回復疲労減衰検証
{
  const runH = battleMod.createRunState(
    [
      {
        clientId: 'H-TEST',
        name: '検証役',
        avatar: '⚔️',
        jobId: 'swordmaster',
        unlockedIds: dataMod.getInitialUnlockedIds(),
        upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
      },
    ],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  runH.floor = 4;
  runH.enemies = [
    {
      id: 'E-SPR-1',
      enemyKey: 'lifesprout',
      side: 'enemy',
      name: dataMod.ENEMIES.lifesprout.name,
      icon: dataMod.ENEMIES.lifesprout.icon,
      isBoss: false,
      maxHp: 200,
      hp: 100, // 自己低HP状態 (<65%)
      baseAtk: 18,
      baseSpd: 30,
      baseEvadeRate: 0.05,
      baseAccuracy: 1.0,
      gauge: 100,
      alive: true,
      isCharging: false,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  const sprout = runH.enemies[0];
  const healsObserved = [];
  const origRandomH = Math.random;
  Math.random = () => 0.1; // 癒やしの波動トリガー確定
  try {
    for (let i = 0; i < 6; i++) {
      sprout.hp = 100; // 毎回減った状態で回復発動させ回復量の推移を確認
      sprout.gauge = 100;
      runH.activeUnitId = sprout.id;
      const ev = battleMod.executeEnemyTurn(runH);
      healsObserved.push(ev.impacts[0].heal);
    }
  } finally {
    Math.random = origRandomH;
  }

  // 1〜3回目: maxHp(200) * 15% = 30（従来24%=48より明確に低下）
  assert.equal(healsObserved[0], 30, '1回目の回復量が最大HPの15% (30) に引き下げられていること');
  assert.equal(healsObserved[1], 30, '2回目の回復量も15% (30)');
  assert.equal(healsObserved[2], 30, '3回目の回復量も15% (30)');
  // 4回目以降: 詰み防止の疲労減衰により徐々に減少 (26, 21, 17...)
  assert.ok(
    healsObserved[3] < healsObserved[2] && healsObserved[5] < healsObserved[3],
    `長期戦詰み防止で4回目以降の回復量が減衰すること (${healsObserved.join(' -> ')})`
  );
  assert.equal(
    dataMod.RELEASE_NOTES.some((r) => r.version === '1.0.18'),
    false,
    '要望通り 1.0.18 は更新履歴へ残されていないこと'
  );
}

// 36. v1.0.19 スキル欄アイテム統合・残り回数表示・鷹の羽・呪いの札・身代わり人形(レアドロップ/複数召喚/部屋跨ぎ維持/回復不可) 総合検証
{
  // (a) マスターデータ・UI統合検証
  const { CONSUMABLE_ITEMS, SHOP_ITEMS, SUMMONS } = dataMod;
  assert.ok(CONSUMABLE_ITEMS.potion && CONSUMABLE_ITEMS.hawk_feather && CONSUMABLE_ITEMS.curse_charm && CONSUMABLE_ITEMS.substitute_doll);
  assert.ok(SHOP_ITEMS.potion_pack && SHOP_ITEMS.hawk_feather_pack && SHOP_ITEMS.curse_charm_pack);
  assert.equal(
    Object.values(SHOP_ITEMS).some((s) => s.itemId === 'substitute_doll'),
    false,
    '身代わり人形はショップに追加されないこと（レアドロップ限定）'
  );
  assert.equal(SUMMONS.substitute_doll.noAction, true);
  assert.equal(SUMMONS.substitute_doll.unhealable, true);
  assert.equal(SUMMONS.substitute_doll.persistAcrossFloors, true);

  assert.equal(htmlIds.has('battle-item-bar'), false, '独立した battle-item-bar は撤廃されていること');
  assert.equal(htmlIds.has('btn-use-potion'), false, '独立した btn-use-potion は撤廃されていること');
  assert.ok(
    appJs.includes('is-consumable-item') &&
      appJs.includes('残り ${remCount}回') &&
      appJs.includes('USE_CONSUMABLE'),
    '消費アイテムがスキル欄内に残り回数表示付きで統合描画されること'
  );
  assert.ok(
    appJs.includes('debuff-chip') && appJs.includes('doll-trait-chip'),
    '敵デバフバッジおよび身代わり人形特性バッジが描画されること'
  );
  assert.equal(appJs.includes('is-drop-info'), false, 'ショップに身代わり人形カードを描画しないこと');
  const noteV20 = dataMod.RELEASE_NOTES.find((r) => r.version === '1.0.20');
  assert.equal(
    Boolean(noteV20 && noteV20.items.length <= 2 && noteV20.title.includes('消費アイテム')),
    true,
    '更新履歴が消費アイテム追加の簡潔な記載になっていること'
  );

  // (b) ショップ購入・各アイテム最大3つ持ち込み・未使用ストック返還検証
  localStorage.clear();
  const sv0 = storageMod.loadSaveData();
  assert.equal(sv0.itemStocks.potion, 3);
  assert.equal(sv0.itemStocks.hawk_feather, 0);
  assert.equal(sv0.itemStocks.curse_charm, 0);
  assert.equal(sv0.itemStocks.substitute_doll, 0);

  const buyFeather1 = storageMod.purchaseShopItem('hawk_feather_pack');
  const buyFeather2 = storageMod.purchaseShopItem('hawk_feather_pack');
  const buyCurse1 = storageMod.purchaseShopItem('curse_charm_pack');
  assert.equal(buyFeather1.ok && buyFeather2.ok && buyCurse1.ok, true);
  assert.equal(buyCurse1.save.itemStocks.hawk_feather, 6, '鷹の羽を2回購入し6個ストック');
  assert.equal(buyCurse1.save.itemStocks.curse_charm, 3, '呪いの札を3個ストック');

  // 人形を直接4個ストック状態にして、各アイテム上限3個ずつだけ出撃時に引き落とされるか検証
  const withDollStock = { ...buyCurse1.save, itemStocks: { ...buyCurse1.save.itemStocks, substitute_doll: 4 } };
  storageMod.saveDataToStorage(withDollStock);
  const entryRes = storageMod.consumeRunEntryItems();
  assert.equal(entryRes.brought.potion, 3);
  assert.equal(entryRes.brought.hawk_feather, 3, '鷹の羽は最大3つまで持ち込み');
  assert.equal(entryRes.brought.curse_charm, 3, '呪いの札も最大3つまで持ち込み');
  assert.equal(entryRes.brought.substitute_doll, 3, '身代わり人形も持ち込み上限3つ');
  assert.equal(entryRes.save.itemStocks.hawk_feather, 3, '残り3つは拠点ストックに残ること');
  assert.equal(entryRes.save.itemStocks.substitute_doll, 1, '残り1つは拠点ストックに残ること');

  // 未使用分を帰還返却（ストック可能上限なし）
  const afterReturnSave = storageMod.returnUnusedItemsToStock({
    potion: 2,
    hawk_feather: 1,
    substitute_doll: 3,
  });
  assert.equal(afterReturnSave.itemStocks.potion, 2);
  assert.equal(afterReturnSave.itemStocks.hawk_feather, 4);
  assert.equal(afterReturnSave.itemStocks.substitute_doll, 4, '未使用人形が拠点ストックにそのまま加算保持されること');

  // (c) 鷹の羽(1T会心+40%)・呪いの札(5T敵SPD-25%/被回復-60%)・身代わり人形(複数召喚/高ヘイト/行動なし/回復不可/階層維持)
  const summProf = {
    clientId: 'IT-SUM',
    name: '召喚テスト',
    avatar: '🔮',
    jobId: 'summoner',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    plannedItems: {
      potion: 2,
      hawk_feather: 2,
      curse_charm: 2,
      substitute_doll: 3,
    },
  };
  const priestProf = {
    clientId: 'IT-PRI',
    name: '僧侶テスト',
    avatar: '🌿',
    jobId: 'saintpriest',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 },
    plannedItems: {
      potion: 2,
      hawk_feather: 1,
      curse_charm: 1,
      substitute_doll: 0,
    },
  };
  const runI = battleMod.createRunState([summProf, priestProf], summProf.unlockedIds, {}, 'normal');
  runI.floor = 4;
  battleMod.setupFloorBattle(runI, 4);
  const sActor = runI.players.find((p) => p.clientId === 'IT-SUM');
  const pActor = runI.players.find((p) => p.clientId === 'IT-PRI');
  runI.enemies = [
    {
      id: 'E-IT-SPROUT',
      enemyKey: 'lifesprout',
      name: '癒やしの木霊',
      icon: '🌱',
      side: 'enemy',
      isBoss: false,
      alive: true,
      hp: 100,
      maxHp: 200,
      baseAtk: 18,
      baseSpd: 40,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      gauge: 0,
      delayStacks: 0,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  const sproutE = runI.enemies[0];

  // (c-1) 鷹の羽：ターン・ゲージ非消費で1T会心+40%＆命中+40%、重複不可、攻撃後Step2.8で1T消滅
  runI.activeUnitId = sActor.id;
  sActor.gauge = 100;
  pActor.gauge = 0;
  sproutE.gauge = 0;
  const critBefore = battleMod.getEffectiveStats(sActor).rawCritRate;
  const accBefore = battleMod.getEffectiveStats(sActor).accuracy;
  const hfRes = battleMod.useBattleConsumable(runI, 'IT-SUM', 'hawk_feather', sActor.id);
  assert.equal(hfRes.ok, true);
  assert.equal(hfRes.remainingCount, 1);
  assert.equal(runI.activeUnitId, sActor.id, '鷹の羽使用後も同じプレイヤーの手番（ターン非消費）');
  assert.equal(sActor.gauge, 100, 'ゲージも消費されないこと');
  const effAfterFeather = battleMod.getEffectiveStats(sActor);
  assert.ok(Math.abs(effAfterFeather.rawCritRate - (critBefore + 0.40)) < 1e-6, '会心率が+40%アップしていること');
  assert.ok(Math.abs(effAfterFeather.accuracy - (accBefore + 0.40)) < 1e-6, '命中率が+40%アップしていること');
  assert.ok(
    battleMod.resolveHitChance(effAfterFeather.accuracy, 0.55) >
      battleMod.resolveHitChance(accBefore, 0.55),
    '高回避敵に対する最終命中率も上昇すること'
  );

  const hfDup = battleMod.useBattleConsumable(runI, 'IT-SUM', 'hawk_feather', sActor.id);
  assert.equal(hfDup.ok, false, '同ターン中に重複使用して無駄消費しないこと');

  // 通常攻撃後に鷹の羽(1T)が満了して元の会心率・命中率へ戻る
  sproutE.gauge = 99;
  const origRandI = Math.random;
  Math.random = () => 0.1;
  try {
    battleMod.executePlayerAction(runI, 'IT-SUM', 'spirit_shot', sproutE.id);
  } finally {
    Math.random = origRandI;
  }
  assert.equal(
    sActor.buffs.some((b) => b.buffKey === 'item_hawk_feather'),
    false,
    '鷹の羽の1T効果は行動終了後に満了すること'
  );
  const effAfterExpire = battleMod.getEffectiveStats(sActor);
  assert.ok(Math.abs(effAfterExpire.accuracy - accBefore) < 1e-6, '満了後は命中率も元に戻ること');

  // (c-2) 呪いの札：敵SPD -25% & 被回復量 -60% & 5T持続（敵ターン毎にカウントダウン）+ タイムラインプレビュー
  runI.activeUnitId = sActor.id;
  sActor.gauge = 100;
  sproutE.gauge = 0;
  const spdBeforeCurse = battleMod.getEffectiveStats(sproutE).spd;
  const ccRes = battleMod.useBattleConsumable(runI, 'IT-SUM', 'curse_charm', sproutE.id);
  assert.equal(ccRes.ok, true);
  assert.equal(ccRes.remainingCount, 1);
  assert.equal(runI.activeUnitId, sActor.id, '呪いの札もターン消費なし');
  const spdAfterCurse = battleMod.getEffectiveStats(sproutE).spd;
  assert.equal(spdAfterCurse, Math.max(5, Math.round(sproutE.baseSpd * 0.75)), '敵速度が-25%低下すること');
  assert.ok(spdAfterCurse < spdBeforeCurse);

  // 呪い付きの木霊の癒やしの波動は回復量-60%(30 * 0.4 = 12)に激減する
  const tlWithCursePreview = battleMod.predictTimeline(
    runI,
    { actorId: sActor.id, itemId: 'curse_charm', targetId: sproutE.id },
    9
  );
  assert.ok(tlWithCursePreview.length > 0 && tlWithCursePreview[0].unitId === sActor.id);

  Math.random = () => 0.1; // 癒やしの波動を確定発動
  try {
    sproutE.hp = 100;
    runI.activeUnitId = sproutE.id;
    sproutE.gauge = 100;
    const cursedHealEv = battleMod.executeEnemyTurn(runI);
    assert.equal(cursedHealEv.impacts[0].heal, 12, '呪いの札適用時は敵回復量が-60%(30->12)へ低下すること');
  } finally {
    Math.random = origRandI;
  }
  // 敵ターンが回って 残5T -> 残4T に更新されているか確認
  for (const u of [...runI.players, ...runI.enemies]) u.gauge = 0;
  sproutE.gauge = 100;
  sproutE.hp = 100;
  battleMod.advanceToNextTurn(runI);
  // advanceToNextTurnはgauge>=100ならそのまま手番開始するので onUnitTurnStart が発火
  const curseBuffNow = sproutE.buffs.find((b) => b.buffKey === 'curse_charm');
  assert.equal(curseBuffNow?.turns, 4, '敵手番ごとに呪いの札の残ターンが減少し残4Tになること');
  assert.ok(curseBuffNow?.name.includes('残4T'), 'デバフ名に残4Tが反映されること');

  // (c-3) 身代わり人形：複数召喚可能・サモナー上限2体と干渉せず共存・行動しない・高ヘイト・回復不可・階層維持
  runI.activeUnitId = sActor.id;
  sActor.gauge = 100;
  // カーバンクルが自動召喚されている状態でさらに人形を2体連続召喚
  const dollRes1 = battleMod.useBattleConsumable(runI, 'IT-SUM', 'substitute_doll', sActor.id);
  const dollRes2 = battleMod.useBattleConsumable(runI, 'IT-SUM', 'substitute_doll', sActor.id);
  assert.equal(dollRes1.ok && dollRes2.ok, true);
  assert.equal(sActor.items.substitute_doll, 1, '人形残数が3->1へ減ること');

  const aliveDolls = runI.players.filter((p) => p.isSummon && p.isDoll && p.alive);
  assert.equal(aliveDolls.length, 2, '身代わり人形を複数体同時に召喚できること');
  assert.ok(
    runI.players.some((p) => p.isSummon && p.summonKey === 'carbuncle' && p.alive),
    '通常召喚枠のカーバンクルを押し出さず共存すること'
  );
  assert.equal(aliveDolls[0].noAction, true);
  assert.equal(aliveDolls[0].unhealable, true);
  assert.equal(aliveDolls[0].tauntWeight, 6.0);

  // タイムラインに身代わり人形が入らない（攻撃・行動しない）ことを確認
  const tlNoDoll = battleMod.predictTimeline(runI, null, 9);
  assert.equal(
    tlNoDoll.some((slot) => aliveDolls.some((d) => d.id === slot.unitId)),
    false,
    '行動しない身代わり人形はタイムラインに並ばないこと'
  );

  // 回復不可テスト：ポーション・ヒールパルス・カーバンクル癒やしの光・プリースト聖なる祈りの全てで回復しないこと
  const targetDoll = aliveDolls[0];
  targetDoll.hp = 50; // 負傷させる
  const potBlocked = battleMod.useBattleConsumable(runI, 'IT-SUM', 'potion', targetDoll.id);
  assert.equal(potBlocked.ok, false, '身代わり人形に対してポーション回復が使用不可であること');

  runI.activeUnitId = pActor.id;
  pActor.gauge = 100;
  pActor.skills.push('heal_pulse');
  battleMod.executePlayerAction(runI, 'IT-PRI', 'heal_pulse', pActor.id);
  assert.equal(targetDoll.hp, 50, '全体回復(ヒールパルス)でも身代わり人形のHPは回復しないこと');

  const carbuncle = runI.players.find((p) => p.isSummon && p.summonKey === 'carbuncle');
  runI.activeUnitId = carbuncle.id;
  carbuncle.gauge = 100;
  pActor.hp = pActor.maxHp;
  sActor.hp = sActor.maxHp;
  carbuncle.hp = carbuncle.maxHp;
  battleMod.executeSummonTurn(runI);
  assert.equal(targetDoll.hp, 50, 'カーバンクルの癒やしの光でも身代わり人形は回復しないこと');

  // 聖なる祈り(onUnitTurnStart)でも回復しないこと
  for (const u of [...runI.players, ...runI.enemies]) u.gauge = 0;
  pActor.gauge = 100;
  battleMod.advanceToNextTurn(runI);
  assert.equal(targetDoll.hp, 50, 'プリースト聖なる祈りでも身代わり人形は回復しないこと');

  // 部屋（階層）を跨いで召喚が維持され、かつ移動時の自動回復も受けないこと！
  targetDoll.hp = 47;
  aliveDolls[1].hp = 60;
  battleMod.setupFloorBattle(runI, 5);
  const dollsAfterFloorMove = runI.players.filter((p) => p.isSummon && p.isDoll && p.alive);
  assert.equal(dollsAfterFloorMove.length, 2, '部屋（Floor4 -> Floor5）を跨いでも身代わり人形2体が維持されること');
  assert.equal(dollsAfterFloorMove[0].hp, 47, '階層移動時の自動回復も受けずHPそのまま維持されること');
  assert.equal(dollsAfterFloorMove[1].hp, 60);

  // (d) 全消費アイテムのドロップ出現・探索中3個超過スタック可・ドロップ入手分は持ち帰り不可検証
  try {
    // 1. 全4種が通常戦闘ドロップから抽選され得ること（決定的PRNGで複数回報酬抽選を回して確認）
    const seenDropIds = new Set();
    let prngSeed = 42;
    Math.random = () => {
      prngSeed = (prngSeed * 9301 + 49297) % 233280;
      return prngSeed / 233280;
    };
    for (let trial = 0; trial < 80 && seenDropIds.size < 5; trial++) {
      runI.phase = 'battle';
      runI.enemies = [
        { ...sproutE, id: `E-DROP-T-${trial}`, alive: true, hp: 1, maxHp: 100, baseSpd: 1, gauge: 0 },
      ];
      runI.floor = 4; // 通常戦闘報酬
      runI.activeUnitId = sActor.id;
      sActor.gauge = 100;
      pActor.gauge = 0;
      battleMod.executePlayerAction(runI, 'IT-SUM', 'spirit_shot', `E-DROP-T-${trial}`);
      assert.equal(runI.phase, 'reward');
      for (const ch of Object.values(runI.rewardChoices || {}).flat()) {
        if (ch.kind === 'consumable') seenDropIds.add(ch.itemId);
      }
    }
    assert.equal(seenDropIds.size, 5, `全5種の消費アイテムが戦闘報酬でドロップすること (${[...seenDropIds].join(', ')})`);

    // 2. ボス報酬でも身代わり人形が獲得でき、探索中は持ち込み上限3を超えてスタックでき、ドロップ分は持ち帰り不可
    Math.random = () => 0.1;
    runI.phase = 'battle';
    runI.enemies = [
      { ...sproutE, id: 'E-LAST', alive: true, hp: 1, maxHp: 100, baseSpd: 1, gauge: 0 },
    ];
    runI.floor = 10; // ボス階層報酬
    runI.activeUnitId = sActor.id;
    sActor.gauge = 100;
    pActor.gauge = 0;
    battleMod.executePlayerAction(runI, 'IT-SUM', 'spirit_shot', 'E-LAST');
    assert.equal(runI.phase, 'reward');
    const sChoices = runI.rewardChoices[sActor.clientId] || [];
    const dollIdx = sChoices.findIndex((c) => c.kind === 'consumable' && c.itemId === 'substitute_doll');
    assert.ok(dollIdx >= 0, 'ボス戦闘報酬にレアドロップの身代わり人形が出現すること');

    // 人形持込0の状態から報酬獲得しても持ち帰り対象にはならないことを検証するため pActor（doll持込0）側で別テスト作成
    pActor.items = { potion: 3, hawk_feather: 1, curse_charm: 1 };
    pActor.potions = 3;
    pActor.broughtItems = { potion: 3, hawk_feather: 1, curse_charm: 1 };
    pActor.droppedItems = {};

    // pActor にポーション(×2)と人形(×1)を報酬獲得させる
    const pRewardList = [
      { kind: 'consumable', id: 'potion', itemId: 'potion', quantity: 2, name: '回復ポーション ×2', icon: '🧪', rarity: 'common', description: '' },
      { kind: 'consumable', id: 'substitute_doll', itemId: 'substitute_doll', quantity: 1, name: '身代わり人形 ×1', icon: '🧸', rarity: 'rare', description: '' },
    ];
    runI.rewardChoices[pActor.clientId] = pRewardList;
    delete runI.rewardSelections[pActor.clientId];
    battleMod.selectPlayerReward(runI, 'IT-PRI', 0); // ポーション+2 -> 計5個（持込3超えてスタック可能！）
    assert.equal(pActor.items.potion, 5, '持ち込み3個にドロップ2個がスタックされて合計5個になること');
    assert.equal(pActor.potions, 5);
    assert.equal(pActor.droppedItems.potion, 2);

    // そのまま帰還した場合、持ち帰れるのは持ち込み分の 3個 のみ（ドロップの2個は持ち帰れない）
    assert.equal(
      battleMod.getReturnableItemCounts(pActor).potion,
      3,
      'ドロップ追加された2個は持ち帰れず持ち込み分の3個だけ返却対象になること'
    );

    // 2つ目として人形ドロップも獲得させ、持込0の人形が持ち帰り対象外(0個)になること
    delete runI.rewardSelections[pActor.clientId];
    battleMod.selectPlayerReward(runI, 'IT-PRI', 1);
    assert.equal(pActor.items.substitute_doll, 1);
    assert.equal(
      battleMod.getReturnableItemCounts(pActor).substitute_doll || 0,
      0,
      '持ち込み0・ドロップ入手の身代わり人形は帰還時に持ち帰れないこと'
    );

    // 探索中にポーションを1回使う（まずドロップ分から優先消費: 5->4, dropped 2->1 -> 持込3はそのまま保全）
    runI.phase = 'battle';
    runI.activeUnitId = pActor.id;
    pActor.gauge = 100;
    pActor.hp = 10;
    battleMod.useBattleConsumable(runI, 'IT-PRI', 'potion', pActor.id);
    assert.equal(pActor.items.potion, 4);
    assert.equal(pActor.droppedItems.potion, 1);
    assert.equal(battleMod.getReturnableItemCounts(pActor).potion, 3);

    // さらに2回使う（4->3->2, dropped 1->0 -> 持込残は2個になり持ち帰り対象は2個になる）
    pActor.hp = 10;
    battleMod.useBattleConsumable(runI, 'IT-PRI', 'potion', pActor.id);
    pActor.hp = 10;
    battleMod.useBattleConsumable(runI, 'IT-PRI', 'potion', pActor.id);
    assert.equal(pActor.items.potion, 2);
    assert.equal(pActor.droppedItems.potion, 0);
    assert.equal(battleMod.getReturnableItemCounts(pActor).potion, 2);
  } finally {
    Math.random = origRandI;
  }
}

// 37. v1.0.21 メテオバースト詠唱2T化 ＆ LEGENDARYドロップ率引き下げ検証
{
  // (a) メテオバースト 2T詠唱 & タイムライン先読み・2段階実行
  assert.equal(dataMod.SKILLS.meteor_burst.castTurns, 2, 'メテオバーストが2T詠唱であること');
  assert.ok(dataMod.SKILLS.meteor_burst.category.includes('2T詠唱') && dataMod.SKILLS.meteor_burst.description.includes('2ターン詠唱'));

  const mageProf = {
    clientId: 'M-CAST2',
    name: '隕石魔術',
    avatar: '☄️',
    jobId: 'chronomancer',
    unlockedIds: [...dataMod.getInitialUnlockedIds(), 'meteor_burst'],
    upgrades: { hp: 0, atk: 5, spd: 5, luck: 0 },
  };
  const runM = battleMod.createRunState([mageProf], mageProf.unlockedIds, {}, 'normal');
  runM.floor = 4;
  battleMod.setupFloorBattle(runM, 4);
  const caster = runM.players[0];
  caster.skills.push('meteor_burst');
  runM.enemies = [
    {
      id: 'E-METEO-1',
      enemyKey: 'golem',
      name: 'テストゴーレム',
      icon: '🗿',
      side: 'enemy',
      isBoss: false,
      alive: true,
      hp: 50000,
      maxHp: 50000,
      baseAtk: 10,
      baseSpd: 10,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      gauge: 0,
      delayStacks: 0,
      buffs: [],
    },
  ];
  runM.activeUnitId = caster.id;
  caster.gauge = 100;

  // ホバープレビューで「詠唱継続(isCastContinue)」と「詠唱完了(isCastRelease)」の両方が先読みタイムラインに出ること
  const previewTl = battleMod.predictTimeline(
    runM,
    { actorId: caster.id, skillId: 'meteor_burst', targetId: 'E-METEO-1' },
    9
  );
  assert.ok(
    previewTl.some((s) => s.unitId === caster.id && s.isCastContinue),
    '2T詠唱ホバー時にタイムライン上へ詠唱継続ターンが表示されること'
  );
  assert.ok(
    previewTl.some((s) => s.unitId === caster.id && s.isCastRelease),
    '2T詠唱ホバー時にタイムライン上へ最終発動ターンが表示されること'
  );

  // 1回目アクション：詠唱開始 (remainingTurns = 2)
  const startRes = battleMod.executePlayerAction(runM, 'M-CAST2', 'meteor_burst', 'E-METEO-1');
  assert.equal(startRes.ok, true);
  assert.equal(startRes.castingStarted, true);
  assert.equal(caster.pendingCast?.remainingTurns, 2, '詠唱開始直後は残2Tであること');
  assert.equal(runM.enemies[0].hp, 50000, '詠唱開始時点ではまだダメージが発生しないこと');

  // 2回目ターン（1T目の詠唱継続）：まだ発動せず remainingTurns が 2 -> 1 になる
  runM.enemies[0].gauge = 0;
  caster.gauge = 100;
  runM.activeUnitId = caster.id;
  const contEv = battleMod.executePendingCastTurn(runM);
  assert.equal(contEv?.isCastContinue, true, '1回目の詠唱ターンは継続処理になること');
  assert.equal(caster.pendingCast?.remainingTurns, 1, '詠唱継続後に残1Tへカウントダウンすること');
  assert.equal(runM.enemies[0].hp, 50000, '詠唱1T経過時点でもまだメテオは落ちないこと');

  // 3回目ターン（2T目の詠唱完了）：ついにメテオバースト発動！
  runM.enemies[0].gauge = 99;
  runM.enemies[0].delayStacks = 4; // 遅延による敵ターン先送りで自CT即減衰するのを防ぐ
  caster.gauge = 100;
  runM.activeUnitId = caster.id;
  const origRandM = Math.random;
  Math.random = () => 0.1; // 確実命中
  try {
    battleMod.executePendingCastTurn(runM);
  } finally {
    Math.random = origRandM;
  }
  assert.equal(caster.pendingCast, null, '2T目完了で pendingCast が解除されメテオバーストが発動すること');
  assert.ok(runM.enemies[0].hp < 50000, '2ターン詠唱完了後に敵へ大ダメージが通っていること');
  assert.equal(caster.cooldowns.meteor_burst, 4);

  // (b) LEGENDARY ドロップ率引き下げの統計検証（全アンロック状態でも通常戦・ボス戦ともに希少性を維持）
  const allUnlocks = Array.from(
    new Set([
      ...dataMod.getInitialUnlockedIds(),
      ...Object.keys(dataMod.RELICS),
      ...Object.keys(dataMod.SKILLS),
    ])
  );
  const runL = battleMod.createRunState(
    [{ ...mageProf, unlockedIds: allUnlocks }],
    allUnlocks,
    {},
    'normal'
  );
  const lPlayer = runL.players[0];

  const origRandL = Math.random;
  let lSeed = 12345;
  Math.random = () => {
    lSeed = (lSeed * 1664525 + 1013904223) % 4294967296;
    return lSeed / 4294967296;
  };
  let normalLegendOffers = 0;
  let bossLegendOffers = 0;
  const trials = 400;
  try {
    for (let i = 0; i < trials; i++) {
      runL.phase = 'battle';
      runL.floor = 4;
      runL.enemies = [{ ...runM.enemies[0], id: `EL-N-${i}`, hp: 1, alive: true, gauge: 0 }];
      runL.activeUnitId = lPlayer.id;
      lPlayer.gauge = 100;
      lPlayer.cooldowns = {};
      lPlayer.pendingCast = null;
      battleMod.executePlayerAction(runL, 'M-CAST2', 'chrono_bolt', `EL-N-${i}`);
      if ((runL.rewardChoices[lPlayer.clientId] || []).some((c) => c.rarity === 'legendary')) {
        normalLegendOffers += 1;
      }

      runL.phase = 'battle';
      runL.floor = 5; // ボス階層扱い
      runL.enemies = [{ ...runM.enemies[0], id: `EL-B-${i}`, hp: 1, alive: true, gauge: 0 }];
      runL.activeUnitId = lPlayer.id;
      lPlayer.gauge = 100;
      lPlayer.cooldowns = {};
      lPlayer.pendingCast = null;
      battleMod.executePlayerAction(runL, 'M-CAST2', 'chrono_bolt', `EL-B-${i}`);
      if ((runL.rewardChoices[lPlayer.clientId] || []).some((c) => c.rarity === 'legendary')) {
        bossLegendOffers += 1;
      }
    }
  } finally {
    Math.random = origRandL;
  }
  const normalLegendRate = normalLegendOffers / trials;
  const bossLegendRate = bossLegendOffers / trials;
  assert.ok(
    normalLegendRate > 0.01 && normalLegendRate < 0.16,
    `通常戦闘のLEGENDARY出現率が低く希少に抑えられていること (${(normalLegendRate * 100).toFixed(1)}%)`
  );
  assert.ok(
    bossLegendRate > normalLegendRate && bossLegendRate < 0.36,
    `ボス戦闘のLEGENDARY出現率も抑えられつつ通常より高いこと (boss=${(bossLegendRate * 100).toFixed(1)}%, normal=${(normalLegendRate * 100).toFixed(1)}%)`
  );
}

assert.equal(/risk\s*of\s*rain|リスクオブレイン/i.test(readme), false);
// 38. v1.0.22 ボス部屋前イベント（旅の商人 ＆ 様々な宝箱部屋）検証
{
  const hostP = { clientId: 'pb_host', name: 'ホスト冒険者', jobId: 'swordmaster', avatar: '⚔️', upgrades: { hp: 3, atk: 3, spd: 2 } };
  const guestP = { clientId: 'pb_guest', name: 'ゲスト仲間', jobId: 'mage', avatar: '🔮', upgrades: { hp: 2, atk: 3, spd: 2 } };

  // 38-1: 通常フロア (1F -> 2F) ではボス前イベントは発動しないこと
  const normalFlowState = battleMod.createRunState([hostP], [], {}, 'normal');
  normalFlowState.phase = 'reward';
  normalFlowState.floor = 1;
  normalFlowState.lastBossReward = false;
  normalFlowState.rewardChoices = {
    pb_host: [{ kind: 'relic', id: 'relic_whetstone', name: '研ぎ石', icon: '🪨', rarity: 'common', description: 'ATK+10%' }],
  };
  normalFlowState.rewardSelections = {};
  const rw1 = battleMod.selectPlayerReward(normalFlowState, 'pb_host', 0);
  assert.ok(rw1.ok && rw1.allSelected, '1F報酬選択が完了すること');
  assert.equal(normalFlowState.phase, 'battle', '1F->2Fでは通常戦闘へ直行すること');
  assert.equal(normalFlowState.floor, 2, '2Fへ進んでいること');

  // 38-2: ボス直前 (9F -> 10Fボス前) では必ず pre_boss_event へ遷移し、merchant / chest 両方が出ること（4F->5Fは通常戦闘へ直行）
  const floor4State = battleMod.createRunState([hostP], [], {}, 'normal');
  floor4State.floor = 4;
  floor4State.maxClearedFloor = 4;
  floor4State.lastBossReward = false;
  floor4State.phase = 'reward';
  floor4State.rewardChoices = {
    pb_host: [{ kind: 'relic', id: 'relic_whetstone', name: '研ぎ石', icon: '🪨', rarity: 'common', description: 'ATK+10%' }],
  };
  floor4State.rewardSelections = {};
  battleMod.selectPlayerReward(floor4State, 'pb_host', 0);
  assert.equal(floor4State.phase, 'battle', '4F報酬完了後はボス前イベントに入らず5F通常戦へ直行すること');
  assert.equal(floor4State.floor, 5, '4F->5Fへ進んでいること');
  assert.equal(floor4State.enemies.some((e) => e.isBoss), false, 'Floor 5はボス階ではないこと');

  let sawMerchant = false;
  let sawChest = false;
  for (let trial = 0; trial < 40 && !(sawMerchant && sawChest); trial++) {
    const preState = battleMod.createRunState([hostP], [], {}, 'normal');
    preState.floor = 9;
    preState.maxClearedFloor = 9;
    preState.runStats.kills = 20;
    preState.lastBossReward = false;
    preState.phase = 'reward';
    preState.rewardChoices = {
      pb_host: [{ kind: 'relic', id: 'relic_whetstone', name: '研ぎ石', icon: '🪨', rarity: 'common', description: 'ATK+10%' }],
    };
    preState.rewardSelections = {};
    battleMod.selectPlayerReward(preState, 'pb_host', 0);
    assert.equal(preState.phase, 'pre_boss_event', '9F報酬完了後にボス前イベントフェーズへ入ること');
    assert.ok(
      preState.preBossEvent?.kind === 'merchant' || preState.preBossEvent?.kind === 'chest',
      '商人か宝箱部屋のどちらかが出現すること'
    );
    if (preState.preBossEvent.kind === 'merchant') sawMerchant = true;
    if (preState.preBossEvent.kind === 'chest') sawChest = true;
  }
  assert.ok(sawMerchant && sawChest, 'ボス部屋前で商人と宝箱部屋の両方がランダム出現すること');

  // 38-3: 旅の商人（品揃え2種・在庫1〜3個・取得魔石で買い物・持ち帰り不可＆上限超スタック・マルチ同期）
  const mState = battleMod.createRunState([hostP, guestP], [], {}, 'normal');
  mState.floor = 9;
  mState.maxClearedFloor = 9;
  mState.runStats.kills = 20;
  battleMod.enterPreBossEvent(mState, 'merchant');
  assert.equal(mState.phase, 'pre_boss_event');
  assert.equal(mState.preBossEvent.kind, 'merchant');
  assert.equal(mState.preBossEvent.offers.length, 2, '商人の品揃えは2種類であること');
  for (const off of mState.preBossEvent.offers) {
    assert.ok(
      off.initialStock >= 1 && off.initialStock <= 3,
      `商人在庫は1〜3個であること (got ${off.initialStock})`
    );
    assert.ok(dataMod.CONSUMABLE_ITEMS[off.itemId], '消費アイテムから出品されていること');
  }

  const hostBeforeGems = battleMod.getAvailableRunGems(mState, 'pb_host');
  const guestBeforeGems = battleMod.getAvailableRunGems(mState, 'pb_guest');
  assert.ok(hostBeforeGems >= 18, `9F到達時に十分な探索魔石を取得していること (got ${hostBeforeGems})`);

  // 在庫限界まで購入して在庫0売り切れ＆探索内スタック＆持ち帰り対象外を確認
  const firstOffer = mState.preBossEvent.offers[0];
  const initStock0 = firstOffer.initialStock;
  const hostUnit = mState.players.find((p) => p.clientId === 'pb_host');
  const startQty = hostUnit.items[firstOffer.itemId] || 0;
  let actualSpent = 0;
  const paidPrices = [];
  for (let i = 0; i < initStock0; i++) {
    const prePrice = battleMod.getMerchantOfferCurrentPrice(firstOffer, 'pb_host');
    const buyRes = battleMod.buyPreBossMerchantItem(mState, 'pb_host', 0);
    assert.ok(buyRes.ok, `在庫内購入 ${i + 1}/${initStock0} が成功すること`);
    assert.equal(buyRes.paidPrice, prePrice, '現在価格どおりに請求されること');
    actualSpent += buyRes.paidPrice;
    paidPrices.push(buyRes.paidPrice);
  }
  if (paidPrices.length >= 2) {
    assert.ok(
      paidPrices[1] > paidPrices[0],
      `同じ商人から追加購入するたびに値段が上がること (${paidPrices.join(' -> ')})`
    );
  }
  assert.equal(firstOffer.stockByPlayer.pb_host, 0, '購入後に在庫が0になること');
  assert.equal(
    hostUnit.items[firstOffer.itemId],
    startQty + initStock0,
    '購入したアイテムが探索内所持数へ加算されること'
  );
  assert.equal(
    battleMod.getReturnableItemCounts(hostUnit)[firstOffer.itemId] || 0,
    hostUnit.broughtItems?.[firstOffer.itemId] || 0,
    '商人からの現地購入品は持ち帰り不可（broughtItems以外）であること'
  );
  const soldOutRes = battleMod.buyPreBossMerchantItem(mState, 'pb_host', 0);
  assert.equal(soldOutRes.ok, false, '売り切れ商品は購入できないこと');

  const expectedSpent = actualSpent;
  assert.equal(
    battleMod.getAvailableRunGems(mState, 'pb_host'),
    hostBeforeGems - expectedSpent,
    '消費した探索魔石分だけ所持探索魔石が減少すること'
  );
  // 他プレイヤーの価格はまだ値上がりしていない（購入回数0のため初期価格）
  assert.equal(
    battleMod.getMerchantOfferCurrentPrice(firstOffer, 'pb_guest'),
    firstOffer.basePrice,
    '別メンバーの購入価格までは値上がりしないこと'
  );

  // 深層 (19F->20F前, 29F->30F前) では商人の基本価格も段々と高くなること
  const deepState20 = battleMod.createRunState([hostP], [], {}, 'normal');
  deepState20.floor = 19;
  battleMod.enterPreBossEvent(deepState20, 'merchant');
  const deepState30 = battleMod.createRunState([hostP], [], {}, 'normal');
  deepState30.floor = 29;
  battleMod.enterPreBossEvent(deepState30, 'merchant');
  for (const off20 of deepState20.preBossEvent.offers) {
    const cfgBase = dataMod.MERCHANT_OFFER_CONFIG[off20.itemId].price;
    assert.ok(off20.basePrice > cfgBase, `20F前商人は10F前より高額になること (${off20.itemId}: ${cfgBase} -> ${off20.basePrice})`);
  }
  for (const off30 of deepState30.preBossEvent.offers) {
    const cfgBase = dataMod.MERCHANT_OFFER_CONFIG[off30.itemId].price;
    assert.ok(off30.basePrice >= Math.round(cfgBase * 2), `30F前商人はさらに高額になること (${off30.itemId}: ${off30.basePrice})`);
  }
  assert.equal(
    battleMod.getAvailableRunGems(mState, 'pb_guest'),
    guestBeforeGems,
    '別メンバーの購入が他メンバーの探索魔石・在庫に影響しないこと'
  );
  // 魔石不足チェック
  mState.playerRunGemsSpent.pb_guest = guestBeforeGems; // ゲスト利用可能魔石を0にする
  const poorBuy = battleMod.buyPreBossMerchantItem(mState, 'pb_guest', 0);
  assert.equal(poorBuy.ok, false, '探索魔石不足時は商人から購入できないこと');

  // ホストだけ完了してもまだ次階層へ進まず、両者完了で10Fボス戦へ進む
  const doneHost = battleMod.finishPreBossEvent(mState, 'pb_host');
  assert.ok(doneHost.ok && !doneHost.allDone, '片方完了だけではまだボスへ進まないこと');
  assert.equal(mState.phase, 'pre_boss_event');
  const doneGuest = battleMod.finishPreBossEvent(mState, 'pb_guest');
  assert.ok(doneGuest.ok && doneGuest.allDone, '全員完了で進行すること');
  assert.equal(mState.phase, 'battle', '全員完了後に10Fバトルへ突入すること');
  assert.equal(mState.floor, 10, 'ボス階 Floor 10 へ到達していること');
  assert.ok(mState.enemies.some((e) => e.isBoss), 'Floor 10 にボスが出現していること');

  // 帰還清算計算で消費魔石が控除され、0未満にはならないこと
  const hostClearGems = battleMod.computePlayerFinalGems(mState, hostUnit, 'boss_clear');
  const expectedClearHost = Math.max(
    0,
    Math.round(battleMod.previewCurrentBaseGems(mState, 'boss_clear') * (1 + battleMod.computeUnitGemBonusRatio(hostUnit))) - expectedSpent
  );
  assert.equal(hostClearGems, expectedClearHost, 'クリア時魔石から商人消費分が控除されること');
  const guestUnit = mState.players.find((p) => p.clientId === 'pb_guest');
  const zeroClampGems = battleMod.computePlayerFinalGems(mState, guestUnit, 'defeat');
  assert.ok(zeroClampGems >= 0, '消費超過しても獲得魔石が負にならないこと');

  // 38-4: 宝箱部屋（魔石消費レア箱・無料レアor空箱・無料完全ランダム箱）の検証
  const cState = battleMod.createRunState([hostP], [], {}, 'normal');
  cState.floor = 9;
  cState.maxClearedFloor = 9;
  cState.runStats.kills = 20;
  battleMod.enterPreBossEvent(cState, 'chest');
  assert.equal(cState.phase, 'pre_boss_event');
  assert.equal(cState.preBossEvent.kind, 'chest');
  const chests = cState.preBossEvent.chests;
  assert.equal(chests.length, 3, '宝箱部屋に3種類の宝箱が提示されること');
  assert.ok(chests.some((c) => c.category === 'paid_rare' && c.cost > 0), '魔石消費レア宝箱が含まれること');
  assert.ok(chests.some((c) => c.category === 'free_gamble' && c.cost === 0), '無料レアor空宝箱が含まれること');
  assert.ok(chests.some((c) => c.category === 'free_random' && c.cost === 0), '無料完全ランダム宝箱が含まれること');

  // 魔石消費レア箱を開封
  const paidIdx = chests.findIndex((c) => c.category === 'paid_rare');
  const paidChest = chests[paidIdx];
  const gemsPreChest = battleMod.getAvailableRunGems(cState, 'pb_host');
  const openPaid = battleMod.openPreBossChest(cState, 'pb_host', paidIdx);
  assert.ok(openPaid.ok, '魔石消費レア箱の開封に成功すること');
  assert.equal(openPaid.result.isEmpty, false, '魔石消費レア箱は空っぽにならないこと');
  assert.ok(openPaid.result.drops.length >= 1, '魔石消費レア箱からドロップを獲得すること');
  assert.equal(
    battleMod.getAvailableRunGems(cState, 'pb_host'),
    gemsPreChest - paidChest.cost,
    '魔石消費レア箱のコスト分が消費されること'
  );
  // 2つ目を開けようとすると拒否
  const otherIdx = (paidIdx + 1) % chests.length;
  const openSecond = battleMod.openPreBossChest(cState, 'pb_host', otherIdx);
  assert.equal(openSecond.ok, false, '同じ部屋で宝箱は1つしか開けられないこと');

  // 魔石不足で魔石消費レア箱を開けようとすると拒否されること
  const poorChestState = battleMod.createRunState([hostP], [], {}, 'normal');
  poorChestState.floor = 4;
  poorChestState.maxClearedFloor = 4;
  poorChestState.runStats.kills = 10;
  battleMod.enterPreBossEvent(poorChestState, 'chest');
  const poorAvail = battleMod.getAvailableRunGems(poorChestState, 'pb_host');
  poorChestState.playerRunGemsSpent = { pb_host: Math.max(0, poorAvail - 1) }; // 利用可能魔石を ◆1 だけ残す
  const poorPaidIdx = poorChestState.preBossEvent.chests.findIndex((c) => c.category === 'paid_rare');
  const poorOpenPaid = battleMod.openPreBossChest(poorChestState, 'pb_host', poorPaidIdx);
  assert.equal(poorOpenPaid.ok, false, '探索魔石不足時は魔石消費レア宝箱を開けられないこと');

  // 無料レアor空宝箱の統計検証（当たりと空っぽの両方が起こること）
  let gambleHits = 0;
  let gambleEmpties = 0;
  for (let i = 0; i < 60 && !(gambleHits > 0 && gambleEmpties > 0); i++) {
    const gs = battleMod.createRunState([hostP], [], {}, 'normal');
    gs.floor = 4;
    gs.maxClearedFloor = 4;
    gs.runStats.kills = 10;
    battleMod.enterPreBossEvent(gs, 'chest');
    const gIdx = gs.preBossEvent.chests.findIndex((c) => c.category === 'free_gamble');
    const gRes = battleMod.openPreBossChest(gs, 'pb_host', gIdx);
    assert.ok(gRes.ok);
    assert.equal(gs.playerRunGemsSpent.pb_host || 0, 0, '無料宝箱は魔石を消費しないこと');
    if (gRes.result.isEmpty) gambleEmpties++;
    else gambleHits++;
  }
  assert.ok(gambleHits > 0 && gambleEmpties > 0, '無料ギャンブル宝箱で当たりと空っぽの両方が起きること');

  // 無料完全ランダム宝箱の検証（毎回空っぽなしで多彩な種別が出る）
  const randomKinds = new Set();
  for (let i = 0; i < 60; i++) {
    const rs = battleMod.createRunState([hostP], [], {}, 'normal');
    rs.floor = 4;
    rs.maxClearedFloor = 4;
    rs.runStats.kills = 10;
    battleMod.enterPreBossEvent(rs, 'chest');
    const rIdx = rs.preBossEvent.chests.findIndex((c) => c.category === 'free_random');
    const rRes = battleMod.openPreBossChest(rs, 'pb_host', rIdx);
    assert.ok(rRes.ok && !rRes.result.isEmpty && rRes.result.drops.length >= 1, '完全ランダム箱は空にならず確定獲得すること');
    assert.equal(rs.playerRunGemsSpent.pb_host || 0, 0, '完全ランダム箱は魔石消費0であること');
    for (const d of rRes.result.drops) randomKinds.add(d.kind);
  }
  assert.ok(randomKinds.size >= 3, `完全ランダム箱から多彩なドロップ種別が出ること (${[...randomKinds].join(',')})`);

  // 38-5: pre_boss_event 中の途中退出で残員が完了済みならボス戦へ進むこと
  const leaveState = battleMod.createRunState([hostP, guestP], [], {}, 'normal');
  leaveState.floor = 4;
  leaveState.maxClearedFloor = 4;
  leaveState.runStats.kills = 10;
  battleMod.enterPreBossEvent(leaveState, 'chest');
  battleMod.finishPreBossEvent(leaveState, 'pb_host');
  assert.equal(leaveState.phase, 'pre_boss_event');
  battleMod.removePlayerFromRun(leaveState, 'pb_guest');
  assert.equal(leaveState.phase, 'battle', '未完了メンバー退出時に残員全員完了ならボス階層へ進むこと');
  assert.equal(leaveState.floor, 5);

  // 38-6: HTML / CSS / app.js P2P・DOM 構造整合チェック
  assert.ok(html.includes('id="overlay-pre-boss-event"'), 'HTMLにボス前イベントオーバーレイが存在すること');
  assert.ok(html.includes('id="pre-boss-cards-grid"'), 'HTMLにイベントカードグリッドが存在すること');
  assert.ok(html.includes('id="btn-pre-boss-proceed"'), 'HTMLにボスへ進むボタンが存在すること');
  assert.ok(appJs.includes("case 'PRE_BOSS_MERCHANT_BUY'"), 'app.js に商人購入P2Pハンドラが存在すること');
  assert.ok(appJs.includes("case 'PRE_BOSS_CHEST_OPEN'"), 'app.js に宝箱開封P2Pハンドラが存在すること');
  assert.ok(appJs.includes("case 'PRE_BOSS_PROCEED'"), 'app.js にボス前イベント完了P2Pハンドラが存在すること');

  const cssSrc = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  const defVars = new Set([...cssSrc.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const usedVars = [...cssSrc.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,|\))/g)].map((m) => m[1]);
  const undefinedVars = usedVars.filter((v) => !defVars.has(v));
  assert.equal(undefinedVars.length, 0, `CSSに未定義カスタムプロパティがないこと (found: ${undefinedVars.join(',')})`);
}

// 39. v1.0.24 鷹の羽を召喚した味方 ＆ マルチプレイ味方にも使用できる検証
{
  assert.equal(dataMod.CONSUMABLE_ITEMS.hawk_feather.targetType, 'ally_single', '鷹の羽のtargetTypeがally_singleであること');
  const runF = battleMod.createRunState(
    [
      {
        clientId: 'HF-SUM',
        name: 'サモナー主',
        jobId: 'summoner',
        avatar: '🐾',
        upgrades: { hp: 2, atk: 2, spd: 2 },
        plannedItems: { potion: 1, hawk_feather: 3 },
      },
      {
        clientId: 'HF-ALLY',
        name: 'マルチ仲間',
        jobId: 'swordmaster',
        avatar: '⚔️',
        upgrades: { hp: 2, atk: 2, spd: 2 },
        plannedItems: { potion: 1 },
      },
    ],
    [],
    {},
    'normal'
  );
  const sumUnit = runF.players.find((p) => !p.isSummon && p.clientId === 'HF-SUM');
  const allyUnit = runF.players.find((p) => !p.isSummon && p.clientId === 'HF-ALLY');
  const summonUnit = runF.players.find((p) => p.isSummon && p.ownerId === sumUnit.id);
  const enemyTarget = runF.enemies.find((e) => e.alive);
  assert.ok(sumUnit && allyUnit && summonUnit && enemyTarget, '召喚主・マルチ仲間・召喚獣・敵が揃っていること');

  runF.activeUnitId = sumUnit.id;
  sumUnit.gauge = 100;
  allyUnit.gauge = 0;
  summonUnit.gauge = 0;
  enemyTarget.gauge = 0;

  // 39-1: マルチの別プレイヤー（allyUnit）へ使用
  const allyCrit0 = battleMod.getEffectiveStats(allyUnit).rawCritRate;
  const allyAcc0 = battleMod.getEffectiveStats(allyUnit).accuracy;
  const sumCrit0 = battleMod.getEffectiveStats(sumUnit).rawCritRate;
  const useOnAlly = battleMod.useBattleConsumable(runF, 'HF-SUM', 'hawk_feather', allyUnit.id);
  assert.equal(useOnAlly.ok, true, 'マルチ味方へ鷹の羽を使用できること');
  assert.equal(useOnAlly.remainingCount, 2);
  assert.ok(Math.abs(battleMod.getEffectiveStats(allyUnit).rawCritRate - (allyCrit0 + 0.40)) < 1e-6, '指定したマルチ味方の会心率が+40%すること');
  assert.ok(Math.abs(battleMod.getEffectiveStats(allyUnit).accuracy - (allyAcc0 + 0.40)) < 1e-6, '指定したマルチ味方の命中率が+40%すること');
  assert.equal(battleMod.getEffectiveStats(sumUnit).rawCritRate, sumCrit0, '使用者の会心率は変わらないこと');

  // 同じマルチ味方へ重複不可
  const dupAlly = battleMod.useBattleConsumable(runF, 'HF-SUM', 'hawk_feather', allyUnit.id);
  assert.equal(dupAlly.ok, false, '既に効果が付与された味方へは二重がけできないこと');

  // 39-2: 召喚した味方（summonUnit）へ使用
  const smCrit0 = battleMod.getEffectiveStats(summonUnit).rawCritRate;
  const smAcc0 = battleMod.getEffectiveStats(summonUnit).accuracy;
  const useOnSummon = battleMod.useBattleConsumable(runF, 'HF-SUM', 'hawk_feather', summonUnit.id);
  assert.equal(useOnSummon.ok, true, '召喚した味方へも同じターンに続けて鷹の羽を使用できること');
  assert.equal(useOnSummon.remainingCount, 1);
  assert.ok(Math.abs(battleMod.getEffectiveStats(summonUnit).rawCritRate - (smCrit0 + 0.40)) < 1e-6, '召喚獣の会心率が+40%すること');
  assert.ok(Math.abs(battleMod.getEffectiveStats(summonUnit).accuracy - (smAcc0 + 0.40)) < 1e-6, '召喚獣の命中率が+40%すること');

  // 召喚獣の行動後に召喚獣側の1T効果のみ満了し、マルチ味方側のバフはまだ残ること
  runF.activeUnitId = summonUnit.id;
  summonUnit.gauge = 100;
  battleMod.executeSummonTurn(runF);
  assert.equal(
    summonUnit.buffs.some((b) => b.buffKey === 'item_hawk_feather'),
    false,
    '召喚獣の行動終了後に鷹の羽1T効果が満了すること'
  );
  assert.equal(
    allyUnit.buffs.some((b) => b.buffKey === 'item_hawk_feather'),
    true,
    'まだ行動していないマルチ味方の鷹の羽効果は維持されること'
  );
}

// 40. v1.0.26 レリック重複仕様明記＆上限到達時除外 ＋ ユニットカード折りたたみUI ＋ 全体サイズ調整検証
{
  // 40-1: 全60種レリック説明文にスタック可否・加算仕様が明記されていること
  const allRelics = Object.values(dataMod.RELICS);
  assert.equal(allRelics.length, 60);
  for (const r of allRelics) {
    assert.ok(
      r.description.includes('スタック'),
      `レリック ${r.id} (${r.name}) の説明にスタック仕様が明記されていること: ${r.description}`
    );
  }

  // 40-2: 単一効果上限到達レリックのドロップ除外検証
  const capState = battleMod.createRunState(
    [
      {
        clientId: 'CAP-1',
        name: '上限テスト',
        jobId: 'swordmaster',
        avatar: '⚔️',
        upgrades: { hp: 2, atk: 2, spd: 2 },
      },
    ],
    Object.keys(dataMod.RELICS),
    {},
    'normal'
  );
  const capUnit = capState.players[0];
  assert.equal(battleMod.isRelicAtEffectCap(capUnit, 'relic_opening_dash'), false, '初期状態は上限未到達');
  capUnit.relics.relic_opening_dash = 3; // 15 + 105 >= 100
  capUnit.relics.relic_iron_plate = 11; // 77% -> 75%上限到達
  capUnit.relics.relic_twin_feather = 5; // 30% + 60% -> 85%上限到達
  capUnit.relics.relic_power_ring = 5; // 上限なし系

  assert.equal(battleMod.isRelicAtEffectCap(capUnit, 'relic_opening_dash'), true, '先制の懐中時計3個で上限除外');
  assert.equal(battleMod.isRelicAtEffectCap(capUnit, 'relic_iron_plate'), true, '鋼鉄の護符75%到達で上限除外');
  assert.equal(battleMod.isRelicAtEffectCap(capUnit, 'relic_twin_feather'), true, '双翼のフェザー85%到達で上限除外');
  assert.equal(battleMod.isRelicAtEffectCap(capUnit, 'relic_power_ring'), false, '上限のない剛力の腕輪は除外されない');

  // 報酬生成を多数回回しても上限到達3種が一度も候補に出ないこと
  capState.floor = 4;
  capState.maxClearedFloor = 4;
  capState.runStats.kills = 12;
  for (let i = 0; i < 80; i++) {
    battleMod.enterPreBossEvent(capState, 'chest');
    const cIdx = capState.preBossEvent.chests.findIndex((c) => c.category === 'paid_rare');
    const res = battleMod.openPreBossChest(capState, 'CAP-1', cIdx);
    assert.ok(res.ok, res.reason || '魔石消費宝箱開封成功');
    for (const d of res.result.drops) {
      assert.notEqual(d.id, 'relic_twin_feather', '上限到達レリックが宝箱レア枠からも除外されること');
    }
    capState.playerRunGemsSpent = {};
  }
  const simRwState = battleMod.createRunState(
    [
      {
        clientId: 'CAP-2',
        name: '報酬除外確認',
        jobId: 'swordmaster',
        avatar: '⚔️',
        upgrades: { hp: 2, atk: 2, spd: 2 },
      },
    ],
    Object.keys(dataMod.RELICS),
    {},
    'normal'
  );
  simRwState.players[0].relics = {
    relic_opening_dash: 3,
    relic_iron_plate: 11,
    relic_twin_feather: 5,
  };
  simRwState.players[0].baseAtk = 99999;
  simRwState.players[0].baseAccuracy = 2.0;
  for (let t = 0; t < 40; t++) {
    battleMod.setupFloorBattle(simRwState, 2);
    simRwState.enemies.slice(1).forEach((e) => {
      e.alive = false;
      e.hp = 0;
    });
    const lastE = simRwState.enemies[0];
    lastE.hp = 1;
    lastE.baseEvadeRate = 0;
    lastE.buffs = [];
    simRwState.activeUnitId = simRwState.players[0].id;
    simRwState.players[0].gauge = 100;
    const rw = battleMod.executePlayerAction(simRwState, 'CAP-2', 'slash', lastE.id);
    assert.ok(rw.ok);
    assert.equal(simRwState.phase, 'reward', '敵全滅で報酬フェーズへ進むこと');
    const choices = simRwState.rewardChoices['CAP-2'] || [];
    assert.equal(choices.length, 3, '報酬候補が3つ生成されること');
    for (const ch of choices) {
      assert.ok(
        !['relic_opening_dash', 'relic_iron_plate', 'relic_twin_feather'].includes(ch.id),
        `上限到達レリック ${ch.id} が通常報酬候補に出ていないこと`
      );
    }
  }

  // 40-3: パネル折りたたみボタン・デフォルトコンパクト・全体少し縮小CSSチェック
  assert.ok(appJs.includes('unit-collapse-btn'), '折りたたみトグルボタンが実装されていること');
  assert.ok(appJs.includes('unit-header-actions') && appJs.includes('unit-bars-wrap'), 'ヘッダーボタン群・バーコンテナがあること');
  assert.ok(
    appJs.includes('isUnitPanelCompact') &&
      appJs.includes('toggleUnitPanelCompact') &&
      appJs.includes('Boolean(unit.isSummon) || unit.clientId !== clientId'),
    '召喚獣と他プレイヤーがデフォルトでコンパクト状態になること'
  );
  const cssLatest = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  assert.ok(cssLatest.includes('font-size: 14.5px;'), '全体サイズをほんの少し小さくするルートフォントサイズが設定されていること');
  assert.ok(
    cssLatest.includes('.unit-collapse-btn') &&
      cssLatest.includes('.unit-card.is-compact') &&
      cssLatest.includes('.mini-warn-tag'),
    'コンパクトパネル用CSSが定義されていること'
  );
  assert.ok(
    cssLatest.includes('.units-col') &&
      cssLatest.includes('.units-grid.is-single-col') &&
      cssLatest.includes('flex-direction: column;') &&
      cssLatest.includes('align-items: start;') &&
      cssLatest.includes('.unit-card.is-compact .unit-name-text') &&
      appJs.includes('layoutUnitCardsInColumns') &&
      appJs.includes('unit-name-text'),
    '2列縦積みカラム配置による隙間解消と折りたたみ時の名前非表示が実装されていること'
  );
  const defVars = new Set([...cssLatest.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)].map((m) => m[1]));
  const usedVars = [...cssLatest.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,|\))/g)].map((m) => m[1]);
  const undefinedVars = usedVars.filter((v) => !defVars.has(v));
  assert.equal(undefinedVars.length, 0, `CSSに未定義カスタムプロパティがないこと (found: ${undefinedVars.join(',')})`);
}

// 41. v1.0.29 サモナー召喚・号令スキルテキスト動的変化検証
{
  const sumState = battleMod.createRunState(
    [
      {
        clientId: 'SUM-TXT',
        name: '召喚テキスト確認',
        jobId: 'summoner',
        avatar: '🐾',
        upgrades: { hp: 3, atk: 3, spd: 2 },
      },
    ],
    [],
    {},
    'normal'
  );
  const sPlayer = sumState.players.find((p) => !p.isSummon && p.clientId === 'SUM-TXT');
  sumState.enemies.forEach((e) => {
    e.hp = 99999;
    e.maxHp = 99999;
    e.gauge = 0;
  });

  // 初期状態（カーバンクル1体生存中）：イフリート・フェンリルは通常召喚テキスト、オーダーはカーバンクル号令テキスト
  const ifrit0 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_ifrit', sumState);
  const fenrir0 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_fenrir', sumState);
  const order0 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_order', sumState);
  assert.equal(ifrit0.name, '召喚：炎霊イフリート');
  assert.ok(ifrit0.description.includes('炎霊イフリートを顕現'), '未召喚時は顕現テキストであること');
  assert.equal(fenrir0.name, '召喚：疾風フェンリル');
  assert.ok(fenrir0.description.includes('疾風フェンリルを召喚'), '未召喚時は召喚テキストであること');
  assert.ok(order0.description.includes('カーバンクル'), '召喚中対象名がオーダーテキストに含まれること');
  assert.ok(!order0.name.includes('緊急召喚'), '召喚存在時は緊急召喚テキストにならないこと');

  // イフリート召喚完了後（相棒カーバンクル別枠 + イフリートの2体生存中）：イフリートは再共鳴テキスト、フェンリルは入替召喚にならず同時召喚可能
  sumState.activeUnitId = sPlayer.id;
  sPlayer.gauge = 100;
  const castIfrit = battleMod.executePlayerAction(sumState, 'SUM-TXT', 'summon_ifrit', sumState.enemies[0].id);
  assert.ok(castIfrit.ok && sPlayer.pendingCast);
  sumState.activeUnitId = sPlayer.id;
  sPlayer.gauge = 100;
  battleMod.executePendingCastTurn(sumState);

  const ifrit1 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_ifrit', sumState);
  const fenrir1 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_fenrir', sumState);
  const order1 = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_order', sumState);
  assert.ok(ifrit1.name.includes('再共鳴'), 'イフリート召喚後はスキル名に再共鳴が付くこと');
  assert.ok(
    ifrit1.description.includes('再共鳴') &&
      ifrit1.description.includes('HP全快') &&
      ifrit1.description.includes('ATK+35%') &&
      ifrit1.description.includes('ゲージ+70'),
    `イフリート召喚後は再共鳴効果テキストになること (got: ${ifrit1.description})`
  );
  assert.equal(
    fenrir1.category.includes('入替召喚'),
    false,
    `相棒カーバンクルは別枠のためイフリート召喚後もフェンリルが入替召喚にならないこと (got: ${fenrir1.category})`
  );
  assert.ok(
    fenrir1.description.includes('疾風フェンリルを召喚'),
    `通常召喚枠に空きがあるため通常召喚テキストであること (got: ${fenrir1.description})`
  );
  assert.ok(
    order1.description.includes('カーバンクル') && order1.description.includes('炎霊イフリート'),
    '2体召喚時はオーダー対象に両方の召喚名が表示されること'
  );

  // さらにフェンリルを召喚しても相棒カーバンクルが消えず3体同時共存できること
  sumState.activeUnitId = sPlayer.id;
  sPlayer.gauge = 100;
  sPlayer.hp = sPlayer.maxHp;
  const castFenrir = battleMod.executePlayerAction(sumState, 'SUM-TXT', 'summon_fenrir', sumState.enemies[0].id);
  assert.ok(castFenrir.ok && sPlayer.pendingCast);
  sumState.activeUnitId = sPlayer.id;
  sPlayer.gauge = 100;
  battleMod.executePendingCastTurn(sumState);
  const aliveSums = sumState.players.filter((p) => p.isSummon && p.alive);
  assert.equal(aliveSums.length, 3, 'カーバンクル・イフリート・フェンリルの3体が同時生存すること');
  assert.ok(aliveSums.some((p) => p.summonKey === 'carbuncle'), '相棒カーバンクルが残っていること');
  assert.ok(aliveSums.some((p) => p.summonKey === 'ifrit'), 'イフリートが存在すること');
  assert.ok(aliveSums.some((p) => p.summonKey === 'fenrir'), 'フェンリルが存在すること');

  // 全召喚獣が倒されて0体になった後は再び通常召喚＆緊急召喚オーダーへ戻ること
  for (const p of sumState.players) {
    if (p.isSummon) {
      p.hp = 0;
      p.alive = false;
    }
  }
  const ifritAfterDead = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_ifrit', sumState);
  const orderAfterDead = battleMod.getEffectiveSkillForActor(sPlayer, 'summon_order', sumState);
  assert.equal(ifritAfterDead.name, '召喚：炎霊イフリート', 'イフリート倒れた後は通常テキストへ戻ること');
  assert.ok(ifritAfterDead.description.includes('顕現させ'), '顕現テキストへ戻ること');
  assert.ok(
    orderAfterDead.name.includes('緊急召喚') && orderAfterDead.description.includes('カーバンクルを即座に召喚'),
    '召喚不在時はサモンオーダーが緊急召喚テキストへ変化すること'
  );
}

// 42. v1.0.30 バランス調整＆スキル改定（段階適応・5F以降出現・アサシン毒刃・魔術師全体攻撃化）検証
{
  // A. 適応スケーリング：開幕50%反映＋敵行動ごとに残り50%漸増
  const vetProf = {
    clientId: 'VET-ADAPT',
    name: '検証勇者',
    jobId: 'swordmaster',
    avatar: '🗡️',
    upgrades: { hp: 30, atk: 30, spd: 20, luck: 15 },
  };
  const adaptRun = battleMod.createRunState([vetProf], dataMod.getInitialUnlockedIds(), {}, 'normal');
  const adapt = adaptRun.adaptiveScaling;
  assert.ok(adapt && adapt.powerRating > 1.05, '育成済みパーティで適応補正が有効になること');
  assert.ok(adapt.hpMul > 1.8, `目標HP適応倍率が十分高いこと (${adapt.hpMul})`);
  const expectedInitHpMul = Number((1 + (adapt.hpMul - 1) * 0.5).toFixed(3));
  assert.equal(adapt.initialHpMul, expectedInitHpMul, '開幕適応倍率が増加分の50%に設定されること');
  assert.equal(adapt.currentHpMul, adapt.initialHpMul, '戦闘開始時の現在倍率が初期倍率と一致すること');
  assert.equal(adapt.rampRatio, 0);

  // Lv0 のときは強化されておらず漸増不要
  const novRun = battleMod.createRunState(
    [{ clientId: 'NOV', name: '初心者', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
    [],
    {},
    'normal'
  );
  assert.equal(novRun.adaptiveScaling.hpMul, 1);
  assert.equal(novRun.adaptiveScaling.currentHpMul, 1);

  // 敵ターンを進めて現在倍率が徐々に上がり最大目標へ到達することを確認
  const adaptEnemy = adaptRun.enemies[0];
  const adaptHero = adaptRun.players[0];
  adaptHero.hp = 999999;
  adaptHero.maxHp = 999999;
  adaptEnemy.baseEvadeRate = 0;
  const maxHp0 = adaptEnemy.maxHp;
  const atk0 = adaptEnemy.baseAtk;
  const spd0 = adaptEnemy.baseSpd;

  adaptRun.activeUnitId = adaptEnemy.id;
  adaptEnemy.gauge = 100;
  battleMod.executeEnemyTurn(adaptRun);
  assert.equal(adapt.rampSteps, 1, '敵1回行動で適応ステップが1進むこと');
  assert.ok(
    adapt.currentHpMul > adapt.initialHpMul && adapt.currentHpMul < adapt.hpMul,
    `敵1回行動で中間適応倍率へ上昇すること (${adapt.initialHpMul} < ${adapt.currentHpMul} < ${adapt.hpMul})`
  );
  assert.ok(adaptEnemy.maxHp > maxHp0 && adaptEnemy.baseAtk >= atk0 && adaptEnemy.baseSpd >= spd0);

  // 残りのステップを完走すると target 倍率に一致して停止する
  const remainSteps = adapt.rampMaxSteps - adapt.rampSteps;
  for (let i = 0; i < remainSteps + 2; i++) {
    if (!adaptEnemy.alive) break;
    adaptRun.phase = 'battle';
    adaptRun.activeUnitId = adaptEnemy.id;
    adaptEnemy.gauge = 100;
    battleMod.executeEnemyTurn(adaptRun);
  }
  assert.equal(adapt.rampRatio, 1, '最大ステップ到達で rampRatio=1 になること');
  assert.equal(adapt.currentHpMul, adapt.hpMul, '最終HP適応倍率が目標値と一致すること');
  assert.equal(adapt.currentAtkMul, adapt.atkMul, '最終ATK適応倍率が目標値と一致すること');
  assert.equal(adapt.currentSpdMul, adapt.spdMul, '最終SPD適応倍率が目標値と一致すること');

  // B. 回復敵(lifesprout)・高回避敵(mirage)・反撃敵(thorn_knight/mirror_golem)・増援敵(goblin_summoner/slime_mother)は階層10以降のみ出現
  const specialFloor10PlusEnemies = [
    'lifesprout',
    'mirage',
    'thorn_knight',
    'mirror_golem',
    'goblin_summoner',
    'slime_mother',
  ];
  for (const key of [1, 2, 3, 4, 'deep']) {
    const pool = (dataMod.FLOOR_ENCOUNTERS[key] || []).flat();
    for (const spKey of specialFloor10PlusEnemies) {
      assert.equal(
        pool.includes(spKey),
        false,
        `FLOOR_ENCOUNTERS[${key}] (1〜9層) に ${spKey} が含まれないこと`
      );
    }
  }
  const abyssPool = (dataMod.FLOOR_ENCOUNTERS.abyss || []).flat();
  for (const spKey of specialFloor10PlusEnemies) {
    assert.ok(abyssPool.includes(spKey), `abyss(10層以降) テーブルに ${spKey} が含まれること`);
  }

  const testRun = battleMod.createRunState([vetProf], [], {}, 'normal');
  for (let fl = 1; fl <= 9; fl++) {
    for (let trial = 0; trial < 25; trial++) {
      battleMod.setupFloorBattle(testRun, fl);
      const keys = testRun.enemies.map((e) => e.enemyKey);
      for (const spKey of specialFloor10PlusEnemies) {
        assert.equal(keys.includes(spKey), false, `${fl}F抽選に ${spKey} が出ないこと`);
      }
    }
  }
  const seen10Plus = new Set();
  for (let trial = 0; trial < 160; trial++) {
    battleMod.setupFloorBattle(testRun, 11);
    testRun.enemies.forEach((e) => seen10Plus.add(e.enemyKey));
  }
  for (const spKey of specialFloor10PlusEnemies) {
    assert.ok(
      seen10Plus.has(spKey),
      `階層10以降(11F抽選)では ${spKey} が出現すること (seen=${[...seen10Plus].join(',')})`
    );
  }

  // C. アサシンのヘビースマッシュ廃止＆毒持続ダメージスキル（ヴェノムエッジ）検証
  const assassinSkills = dataMod.JOBS.shadowrunner.starterSkills;
  assert.equal(assassinSkills.includes('heavy_smash'), false, 'アサシンからヘビースマッシュが廃止されていること');
  assert.ok(assassinSkills.includes('venom_edge'), 'アサシンにヴェノムエッジが追加されていること');
  assert.equal(dataMod.JOBS.swordmaster.starterSkills.includes('heavy_smash'), false, 'v1.0.34で剣士のヘビースマッシュは一閃へ刷新されていること');
  assert.ok(dataMod.JOBS.swordmaster.starterSkills.includes('issen'), '剣士に専用スキル「一閃」が設定されていること');

  const vSkill = dataMod.SKILLS.venom_edge;
  assert.ok(vSkill && vSkill.targetType === 'enemy_single' && vSkill.poisonDebuff?.turns === 4);
  assert.ok(appJs.includes("b.type === 'poison'"), 'app.js が毒デバフチップ判定を持つこと');

  const sinRun = battleMod.createRunState(
    [{ clientId: 'SIN-1', name: '影刃', jobId: 'shadowrunner', upgrades: { hp: 0, atk: 0, spd: 0 } }],
    [],
    {},
    'normal'
  );
  sinRun.players[0].hp = 9999;
  sinRun.players[0].maxHp = 9999;
  sinRun.players[0].baseAtk = 30;
  const pTarget = sinRun.enemies[0];
  pTarget.hp = 5000;
  pTarget.maxHp = 5000;
  pTarget.preAdaptMaxHp = 5000;
  pTarget.baseEvadeRate = 0;
  // 必ず命中させるため命中率を大きく上げて発動確認
  sinRun.players[0].baseAccuracy = 2.0;
  sinRun.activeUnitId = sinRun.players[0].id;
  sinRun.players[0].gauge = 100;
  const vRes = battleMod.executePlayerAction(sinRun, 'SIN-1', 'venom_edge', pTarget.id);
  assert.equal(vRes.ok, true);
  assert.equal(vRes.event.impacts[0].poisonApplied, true, 'ヴェノムエッジで猛毒が付与されること');
  const poisonBuff = pTarget.buffs.find((b) => b.type === 'poison');
  assert.ok(poisonBuff && poisonBuff.turns === 4 && poisonBuff.dotDamage > 0, '4ターンの猛毒バフが付くこと');

  // 敵ターン開始時に毒ダメージが発生しターン数 4 -> 3 -> 2 -> 1 -> 自然消滅すること
  const hpBeforeTick1 = pTarget.hp;
  sinRun.phase = 'battle';
  sinRun.activeUnitId = pTarget.id;
  pTarget.gauge = 100;
  const tick1Ev = battleMod.executeEnemyTurn(sinRun);
  assert.equal(pTarget.hp, hpBeforeTick1 - poisonBuff.dotDamage, '敵ターン時に毒ダメージが正確に減算されること');
  assert.equal(pTarget.buffs.find((b) => b.type === 'poison')?.turns, 3, '毒ターン数が4から3に減ること');
  assert.ok(tick1Ev.impacts.some((imp) => imp.targetId === pTarget.id && imp.isPoisonTick));

  for (const expectedNextTurns of [2, 1, 0]) {
    sinRun.phase = 'battle';
    sinRun.activeUnitId = pTarget.id;
    pTarget.gauge = 100;
    battleMod.executeEnemyTurn(sinRun);
    const curPoison = pTarget.buffs.find((b) => b.type === 'poison');
    if (expectedNextTurns > 0) {
      assert.equal(curPoison?.turns, expectedNextTurns, `毒ターン数が残${expectedNextTurns}Tに減ること`);
    } else {
      assert.equal(curPoison, undefined, '4回目の毒発動後はデバフが消滅すること');
    }
  }

  // 改めて毒を付与し、毒だけでHPが0になるケース：敵が攻撃せずに猛毒で撃破されること
  sinRun.phase = 'battle';
  sinRun.activeUnitId = sinRun.players[0].id;
  sinRun.players[0].cooldowns = {};
  sinRun.players[0].gauge = 100;
  const vRes2 = battleMod.executePlayerAction(sinRun, 'SIN-1', 'venom_edge', pTarget.id);
  assert.equal(vRes2.ok, true);
  const poisonBuff2 = pTarget.buffs.find((b) => b.type === 'poison');
  pTarget.hp = Math.max(1, (poisonBuff2?.dotDamage || poisonBuff.dotDamage) - 1);
  const heroHpBeforePoisonKill = sinRun.players[0].hp;
  const killsBefore = sinRun.runStats.kills;
  sinRun.enemies.slice(1).forEach((e) => {
    e.hp = 0;
    e.alive = false;
  });
  sinRun.phase = 'battle';
  sinRun.activeUnitId = pTarget.id;
  pTarget.gauge = 100;
  const killTickEv = battleMod.executeEnemyTurn(sinRun);
  assert.equal(pTarget.alive, false, '毒ダメージで敵が倒れること');
  assert.equal(sinRun.players[0].hp, heroHpBeforePoisonKill, '毒死した敵は攻撃を行わないこと');
  assert.equal(sinRun.runStats.kills, killsBefore + 1, '毒撃破でキル数が加算されること');
  assert.ok(killTickEv.skillName.includes('猛毒'), '毒死イベント名が設定されること');

  // D. 魔術師の攻撃スキルすべて全体攻撃化検証
  const mageSkills = dataMod.JOBS.chronomancer.starterSkills;
  const mageAtkSkills = mageSkills.map((id) => dataMod.SKILLS[id]).filter((s) => (s?.power || 0) > 0);
  assert.ok(mageAtkSkills.length >= 3, '魔術師に攻撃スキルが3つ以上存在すること');
  assert.equal(dataMod.SKILLS.chrono_bolt.targetType, 'enemy_single', 'v1.1.0でクロノボルトは単体攻撃へ調整されていること');
  assert.equal(dataMod.SKILLS.chrono_wave.targetType, 'enemy_all', 'クロノウェーブは全体攻撃であること');
  assert.equal(dataMod.SKILLS.gravity_slow.targetType, 'enemy_all', 'グラビティスロウは全体攻撃であること');
  const mageRun = battleMod.createRunState(
    [{ clientId: 'MG-ALL', name: '全体魔術', jobId: 'chronomancer', upgrades: { hp: 0, atk: 5, spd: 5 } }],
    [],
    {},
    'normal'
  );
  // 2体以上の敵が出ている状態でクロノボルトは単体ヒット・クロノウェーブは全敵にヒット＆遅延することを確認
  battleMod.setupFloorBattle(mageRun, 2);
  assert.ok(mageRun.enemies.length >= 2);
  mageRun.enemies.forEach((e) => {
    e.hp = 3000;
    e.maxHp = 3000;
    e.preAdaptMaxHp = 3000;
    e.baseEvadeRate = 0;
    e.gauge = 80;
  });
  mageRun.players[0].baseAccuracy = 2.0;
  mageRun.activeUnitId = mageRun.players[0].id;
  mageRun.players[0].gauge = 100;
  const boltRes = battleMod.executePlayerAction(mageRun, 'MG-ALL', 'chrono_bolt', mageRun.enemies[0].id);
  assert.equal(boltRes.ok, true);
  assert.equal(boltRes.event.impacts.length, 1, 'クロノボルトが指定した敵単体に命中すること');
  assert.ok(
    boltRes.event.impacts[0].damage > 0 &&
      boltRes.event.impacts[0].delay > 0 &&
      mageRun.enemies[0].hp < 3000 &&
      mageRun.enemies[1].hp === 3000,
    'クロノボルトで対象単体のみがダメージと遅延を受けること'
  );

  mageRun.activeUnitId = mageRun.players[0].id;
  mageRun.players[0].gauge = 100;
  const waveRes = battleMod.executePlayerAction(mageRun, 'MG-ALL', 'chrono_wave', mageRun.enemies[0].id);
  assert.equal(waveRes.ok, true);
  assert.equal(waveRes.event.impacts.length, mageRun.enemies.length, 'クロノウェーブが生存敵すべてに命中すること');
  assert.ok(
    waveRes.event.impacts.every((imp) => imp.damage > 0 && imp.delay > 0),
    'クロノウェーブで全敵がダメージと遅延を受けること'
  );
}

// 43. v1.0.31 全9ジョブ漢字名称統一検証
{
  const expectedMap = {
    swordmaster: '剣士',
    shadowrunner: '暗殺者',
    aegisknight: '騎士',
    chronomancer: '魔術師',
    saintpriest: '司祭',
    summoner: '召喚士',
    archer: '弓兵',
    berserker: '狂戦士',
    trickster: '奇術師',
  };
  for (const [jobId, expectedName] of Object.entries(expectedMap)) {
    assert.equal(dataMod.JOBS[jobId]?.name, expectedName, `JOBS.${jobId}.name が「${expectedName}」であること`);
  }
  const berserkerAch = dataMod.ACHIEVEMENTS.find((a) => a.unlockId === 'berserker');
  const tricksterAch = dataMod.ACHIEVEMENTS.find((a) => a.unlockId === 'trickster');
  assert.ok(berserkerAch.unlockName.includes('狂戦士'), '実績アンロック名が狂戦士になっていること');
  assert.ok(tricksterAch.unlockName.includes('奇術師'), '実績アンロック名が奇術師になっていること');

  const oldNamePattern = /アサシン|ナイト|プリースト|サモナー|アーチャー|バーサーカー|スナイパー|アルカナ使い/;
  const dataBeforeNotes = fs.readFileSync(path.join(ROOT, 'js/data.js'), 'utf8').split('export const RELEASE_NOTES')[0];
  const battleJs = fs.readFileSync(path.join(ROOT, 'js/battle.js'), 'utf8');
  for (const [label, content] of [
    ['js/data.js (before RELEASE_NOTES)', dataBeforeNotes],
    ['js/battle.js', battleJs],
    ['js/app.js', appJs],
    ['index.html', html],
    ['README.md', readme],
  ]) {
    assert.equal(oldNamePattern.test(content), false, `${label} に旧ジョブ表記が残っていないこと`);
  }
}

// 44. v1.0.32/v1.1.3 煙幕仕様変更（早回し撤廃・被ダメ軽減撤廃・自身回避+25%→+15%→+5%＆敵全体命中-25%→-15%→-5%）検証
{
  const smoke = dataMod.SKILLS.smoke_guard;
  assert.ok(smoke, 'SKILLS.smoke_guard が定義されていること');
  assert.equal(smoke.name, '煙幕', 'スキル名が「煙幕」へ変更されていること');
  assert.equal(smoke.gaugeCost, 100, '行動ゲージ残しを撤廃し gaugeCost=100 であること');
  assert.equal(smoke.selfBuff?.type, 'evade_up', 'ガード系ではなく純粋回避強化バフ(evade_up)であること');
  assert.equal(smoke.selfBuff?.value, 0.25, '初回の自身回避上昇量が +25% であること');
  assert.equal(smoke.selfBuff?.turns, 3, '継続ターンが 3 であること');
  assert.deepEqual(smoke.selfBuff?.evadeSteps, [0.25, 0.15, 0.05], '自身回避の段階減衰テーブルが 25%->15%->5% であること');
  assert.equal(smoke.enemyAllDebuff?.type, 'acc_down', '敵全体に命中ダウンデバフ(acc_down)が付与されること');
  assert.equal(smoke.enemyAllDebuff?.value, 0.25, '初回の敵命中低下量が -25% であること');
  assert.equal(smoke.enemyAllDebuff?.turns, 3, '敵命中デバフの継続ターンが 3 であること');
  assert.deepEqual(smoke.enemyAllDebuff?.accSteps, [0.25, 0.15, 0.05], '敵命中デバフの段階減衰テーブルが 25%->15%->5% であること');

  // 実戦テスト（暗殺者で煙幕発動後、ゲージ消費・被ダメ軽減なし・自身25%→15%→5%→消滅＆敵-25%→-15%→-5%→消滅を検証）
  const smokeRun = battleMod.createRunState(
    [{ clientId: 'SMK-1', name: '煙幕暗殺者', jobId: 'shadowrunner', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
    [],
    {},
    'normal'
  );
  // 序盤の加護(1〜3Fの被ダメ-20%)を外し、煙幕自身の軽減有無のみを純粋に検証するため 4F・ゴーレム以外の単体敵へ設定
  battleMod.setupFloorBattle(smokeRun, 4);
  const sin = smokeRun.players[0];
  sin.hp = 5000;
  sin.maxHp = 5000;
  // 素の回避率を 0.20 に調整し、25/15/5 の段階変化が上限90%に丸められず数値で観測できるようにする
  sin.baseEvadeRate = 0.20;
  smokeRun.enemies = [
    {
      ...smokeRun.enemies[0],
      enemyKey: 'goblin',
      name: 'テストゴブリン',
      hp: 9999,
      maxHp: 9999,
      preAdaptMaxHp: 9999,
      baseAtk: 20,
      baseSpd: 25,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      isCharging: false,
      buffs: [],
      gauge: 92, // 暗殺者が煙幕を使った後に敵の手番が来るよう調整（ゲージ残し撤廃で敵を追い越さない検証）
    },
  ];
  const foe = smokeRun.enemies[0];
  smokeRun.phase = 'battle';
  smokeRun.activeUnitId = sin.id;
  sin.gauge = 100;

  const smkRes = battleMod.executePlayerAction(smokeRun, 'SMK-1', 'smoke_guard', sin.id);
  assert.equal(smkRes.ok, true, '煙幕が発動できること');
  assert.equal(smokeRun.activeUnitId, foe.id, '行動ゲージ残し撤廃により敵(gauge=92)を追い越さず敵へ手番が移ること');

  const smkBuff1 = sin.buffs.find((b) => b.buffKey === 'smoke_guard');
  assert.ok(smkBuff1 && smkBuff1.value === 0.25 && smkBuff1.turns === 3, '発動直後は回避+25% 残3Tであること');
  assert.equal(smkBuff1.name, '煙幕(回避+25% 残3T)');
  const eff1 = battleMod.getEffectiveStats(sin);
  assert.equal(eff1.guardDmgReduction, 0, '被ダメージ軽減が撤廃されていること');
  assert.ok(Math.abs(eff1.evadeRate - 0.45) < 1e-6, `1T目回避率が素20%+25%=45%であること (got ${eff1.evadeRate})`);

  // 敵1回目行動前は onUnitTurnStart が呼ばれても -25% 残3T のまま維持されていること
  const foeDebuff1 = foe.buffs.find((b) => b.buffKey === 'smoke_guard_acc_down');
  assert.ok(foeDebuff1 && foeDebuff1.value === 0.25 && foeDebuff1.turns === 3, '敵1回目攻撃前は命中-25% 残3Tであること');
  assert.equal(foeDebuff1.name, '煙幕(命中-25% 残3T)');
  assert.ok(Math.abs(battleMod.getEffectiveStats(foe).accuracy - 0.75) < 1e-6, '敵1回目攻撃前の実効命中率が 1.00 - 0.25 = 0.75 であること');

  // 敵攻撃が命中した場合でも被ダメージ軽減(guarded)が発生しないことを乱数固定で確認
  const origRand = Math.random;
  try {
    Math.random = () => 0.99; // 確定命中の高乱数
    const hitEv = battleMod.executeEnemyTurn(smokeRun);
    const dmgImp = hitEv.impacts.find((i) => i.targetId === sin.id);
    assert.ok(dmgImp && dmgImp.damage > 0 && dmgImp.guarded === false, '煙幕中に被弾しても被ダメ軽減が付かないこと');
  } finally {
    Math.random = origRand;
  }

  // 敵1回目行動終了後、敵命中デバフが -15% (残2T) に減少、暗殺者の2巡目手番へ移行 -> +15% (残2T) に減少！
  const foeDebuff2 = foe.buffs.find((b) => b.buffKey === 'smoke_guard_acc_down');
  assert.ok(foeDebuff2 && foeDebuff2.value === 0.15 && foeDebuff2.turns === 2, '敵1回目行動後は命中-15% 残2Tに減ること');
  assert.equal(foeDebuff2.name, '煙幕(命中-15% 残2T)');
  assert.ok(Math.abs(battleMod.getEffectiveStats(foe).accuracy - 0.85) < 1e-6, '敵2回目攻撃前の実効命中率が 0.85 であること');

  assert.equal(smokeRun.activeUnitId, sin.id, '敵攻撃後に暗殺者の2巡目手番へ移ること');
  const smkBuff2 = sin.buffs.find((b) => b.buffKey === 'smoke_guard');
  assert.ok(smkBuff2 && smkBuff2.value === 0.15 && smkBuff2.turns === 2, '2T目の手番開始で回避+15% 残2Tに減ること');
  assert.equal(smkBuff2.name, '煙幕(回避+15% 残2T)');
  assert.ok(Math.abs(battleMod.getEffectiveStats(sin).evadeRate - 0.35) < 1e-6, '2T目回避率が20%+15%=35%であること');

  // 連撃の構え(double_act)による連続手番では余分に減衰しないこと
  sin.cooldowns = {};
  foe.gauge = 0;
  battleMod.executePlayerAction(smokeRun, 'SMK-1', 'double_act', sin.id);
  assert.equal(smokeRun.activeUnitId, sin.id, 'double_act で連続手番になること');
  assert.equal(sin.buffs.find((b) => b.buffKey === 'smoke_guard')?.value, 0.15, '連続手番では煙幕+15%が維持されること');

  // 通常攻撃で2巡目を終え、3巡目手番開始 -> 自身+5% (残1T)、敵-5% (残1T) に減少！
  sin.baseAccuracy = 2.0;
  foe.baseEvadeRate = 0;
  foe.gauge = 95;
  battleMod.executePlayerAction(smokeRun, 'SMK-1', 'twin_fang', foe.id);
  if (smokeRun.activeUnitId === foe.id) {
    battleMod.executeEnemyTurn(smokeRun);
  }
  assert.equal(smokeRun.activeUnitId, sin.id);
  const smkBuff3 = sin.buffs.find((b) => b.buffKey === 'smoke_guard');
  assert.ok(smkBuff3 && smkBuff3.value === 0.05 && smkBuff3.turns === 1, '3T目の手番開始で回避+5% 残1Tに減ること');
  assert.equal(smkBuff3.name, '煙幕(回避+5% 残1T)');
  assert.ok(Math.abs(battleMod.getEffectiveStats(sin).evadeRate - 0.25) < 1e-6, '3T目回避率が20%+5%=25%であること');
  const foeDebuff3 = foe.buffs.find((b) => b.buffKey === 'smoke_guard_acc_down');
  assert.ok(foeDebuff3 && foeDebuff3.value === 0.05 && foeDebuff3.turns === 1, '敵2回目行動後は命中-5% 残1Tに減ること');
  assert.equal(foeDebuff3.name, '煙幕(命中-5% 残1T)');
  assert.ok(Math.abs(battleMod.getEffectiveStats(foe).accuracy - 0.95) < 1e-6, '敵3回目攻撃前の実効命中率が 0.95 であること');

  // さらに1巡して4巡目手番開始 -> 自身煙幕バフ＆敵命中デバフが消滅し元の値へ戻る！
  foe.gauge = 95;
  battleMod.executePlayerAction(smokeRun, 'SMK-1', 'twin_fang', foe.id);
  if (smokeRun.activeUnitId === foe.id) {
    battleMod.executeEnemyTurn(smokeRun);
  }
  assert.equal(smokeRun.activeUnitId, sin.id);
  assert.equal(sin.buffs.find((b) => b.buffKey === 'smoke_guard'), undefined, '3T経過後の次の手番開始で煙幕が消滅すること');
  assert.ok(Math.abs(battleMod.getEffectiveStats(sin).evadeRate - 0.20) < 1e-6, '消滅後は素回避20%へ戻ること');
  assert.equal(foe.buffs.find((b) => b.buffKey === 'smoke_guard_acc_down'), undefined, '敵3回目行動後に命中デバフが消滅すること');
  assert.ok(Math.abs(battleMod.getEffectiveStats(foe).accuracy - 1.0) < 1e-6, '消滅後は敵命中100%へ戻ること');
}

// 45. v1.0.33 拠点カード並び替え機能撤廃＆更新履歴非収録検証
{
  for (const forbiddenHtml of ['sortable-card', 'drag-handle', 'btn-reset-card-order', 'data-card-id']) {
    assert.equal(html.includes(forbiddenHtml), false, `index.html から ${forbiddenHtml} が削除されていること`);
  }
  for (const forbiddenJs of ['initCardSorting', 'applyCardOrder', 'swapCardOrderById', 'CARD_ORDER_STORAGE_KEY', 'btn-reset-card-order']) {
    assert.equal(appJs.includes(forbiddenJs), false, `js/app.js から ${forbiddenJs} が削除されていること`);
  }
  for (const forbiddenCss of ['.drag-handle', '.sortable-card', '.lobby-only-handle']) {
    assert.equal(css.includes(forbiddenCss), false, `css/style.css から ${forbiddenCss} が削除されていること`);
  }
  assert.equal(/並び替え|並べ替え/.test(readme), false, 'README.md から並び替え機能の説明が削除されていること');
  const notesJson = JSON.stringify(dataMod.RELEASE_NOTES);
  assert.equal(/並び替え|並べ替え|ドラッグ/.test(notesJson), false, 'RELEASE_NOTES 内に並び替えに関する記載が存在しないこと');

  // ロビー1列表示用 display:contents とアコーディオン群自体は維持されていること
  assert.ok(css.includes('body:not(.in-battle) #screen-lobby.active') && css.includes('display: contents'));
  for (const cardId of ['acc-profile', 'acc-job', 'lobby-room-panel', 'lobby-sortie-card', 'acc-shop', 'acc-upgrades', 'acc-comm', 'acc-achievements', 'acc-savedata']) {
    assert.ok(html.includes(`id="${cardId}"`), `ロビーカード ${cardId} が維持されていること`);
  }
}

// 46. v1.0.34 剣士の差別化（専用スキル「🗡️ 一閃」／ボス特攻／討伐成長／強化割引／道中獲得魔石+20%）検証
{
  const sm = dataMod.JOBS.swordmaster;
  assert.equal(sm.bossDamageBonus, 0.30, '剣士にボス特攻 +30% が設定されていること');
  assert.deepEqual(
    sm.killGrowth,
    { hpPerKill: 0.03, atkPerKill: 0.03, maxStacks: null },
    '剣士に上限なしの討伐成長(HP+3%/ATK+3%)が設定されていること'
  );
  assert.equal(sm.upgradeCostMul, 0.75, '剣士に恒久強化コスト -25% が設定されていること');
  assert.equal(sm.gemBonusAdd, 0.20, '剣士に道中の獲得魔石 +20% が設定されていること');

  // 46-1. 「🗡️ 一閃」定義・命中率補正(+20%)・攻撃後ATK+25% 2Tバフ＆剣気集中(+15%)連動検証
  const issen = dataMod.SKILLS.issen;
  assert.ok(issen, 'SKILLS.issen が定義されていること');
  assert.equal(issen.icon, '🗡️', '一閃のアイコンが 🗡️ であること');
  assert.equal(issen.name, '一閃', 'スキル名が「一閃」であること');
  assert.equal(issen.targetType, 'enemy_single', '単体攻撃であること');
  assert.equal(issen.power, 1.75, '倍率が ATK×1.75 であること');
  assert.equal(Boolean(issen.sureHit), false, 'v1.1.0で必中フラグは撤廃されていること');
  assert.equal(issen.bonusAccuracy, 0.20, 'v1.1.0で命中率補正が +20% (0.20) であること');
  assert.equal(issen.selfBuff?.type, 'atk_up', '自己攻撃力UPバフを持つこと');
  assert.equal(issen.selfBuff?.value, 0.25, '攻撃力UPが +25% であること');
  assert.equal(issen.selfBuff?.turns, 2, '攻撃力UPが 2T 継続すること');
  assert.equal(dataMod.SKILLS.heavy_smash, undefined, '旧 heavy_smash は廃止されていること');

  const origRandom = Math.random;
  try {
    // 回避55%の敵に対し、命中100%+20%補正=120% → 最終命中率 65%（通常攻撃45%より+20%高い）かつ攻撃後バフ付与を検証
    Math.random = () => 0.50;
    const hitRun = battleMod.createRunState(
      [{ clientId: 'SM-HIT', name: '剣豪', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const hero = hitRun.players[0];
    hero.hp = 9999;
    hero.maxHp = 9999;
    hero.baseAtk = 100;
    hero.rawBaseCritRate = 0;
    hero.baseCritRate = 0;
    hero.buffs = []; // 序盤の加護(命中+10%)を除いて純粋な+20%補正を検証
    const evaEnemy = hitRun.enemies[0];
    evaEnemy.isBoss = false;
    evaEnemy.hp = 50000;
    evaEnemy.maxHp = 50000;
    evaEnemy.baseEvadeRate = 0.55;
    evaEnemy.buffs = [];

    const preAtk = battleMod.getEffectiveStats(hero).atk;
    assert.equal(preAtk, 100, 'バフ前の実効ATKが100であること');
    hitRun.phase = 'battle';
    hitRun.activeUnitId = hero.id;
    hero.cooldowns = {};
    const execIssen = battleMod.executePlayerAction(hitRun, hero.clientId, 'issen', evaEnemy.id);
    assert.equal(execIssen.ok, true, '一閃が正常に発動できること');
    const hitImp = hitRun.lastActionEvent.impacts.find((i) => i.targetId === evaEnemy.id);
    assert.equal(hitImp.missed, false, '命中+20%補正により最終命中65%で乱数0.50が命中すること');
    assert.equal(hitImp.sureHit, false, 'sureHitはfalseであること');
    assert.ok(
      Math.abs(hitImp.hitChance - 0.65) < 0.001,
      `回避55%敵への一閃hitChanceが0.65であること (got ${hitImp.hitChance})`
    );
    // 攻撃後バフなので、1発目の一閃ダメージはバフ前ATK100×1.75×variance(0.94+0.12*0.50=1.00)=175
    assert.ok(
      hitImp.damage >= 165 && hitImp.damage <= 200,
      `バフは攻撃後付与のため初撃はバフ前ATK基準であること (got ${hitImp.damage})`
    );
    const atkBuff = hero.buffs.find((b) => b.buffKey === 'issen' && b.type === 'atk_up');
    assert.ok(atkBuff && atkBuff.turns === 2, '攻撃後に残2Tの剣気(ATK+25%)バフが付与されていること');
    const postAtk = battleMod.getEffectiveStats(hero).atk;
    assert.equal(postAtk, 140, `剣気(+25%)＋剣気集中(+15%)で実効ATKが140になること (got ${postAtk})`);

    // 46-2. ボス特攻 (+30%) 検証
    Math.random = () => 0.5;
    const bossRun = battleMod.createRunState(
      [
        { clientId: 'SM-BOSS', name: '竜殺し剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
        { clientId: 'AR-BOSS', name: '比較弓兵', jobId: 'archer', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      ],
      [],
      {},
      'normal'
    );
    const smB = bossRun.players[0];
    const arB = bossRun.players[1];
    smB.baseAtk = 100;
    smB.rawBaseCritRate = 0;
    smB.baseCritRate = 0;
    arB.baseAtk = 100;
    arB.rawBaseCritRate = 0;
    arB.baseCritRate = 0;
    const dummyNorm = bossRun.enemies[0];
    dummyNorm.isBoss = false;
    dummyNorm.hp = 50000;
    dummyNorm.maxHp = 50000;
    dummyNorm.baseEvadeRate = 0;
    const dummyBoss = { ...dummyNorm, id: 'E-BOSS-TEST', name: '試験ボス', isBoss: true, hp: 50000, maxHp: 50000 };
    bossRun.enemies.push(dummyBoss);

    bossRun.phase = 'battle';
    bossRun.activeUnitId = smB.id;
    smB.buffs = [];
    battleMod.executePlayerAction(bossRun, smB.clientId, 'slash', dummyNorm.id);
    const dmgVsNorm = bossRun.lastActionEvent.impacts.find((i) => i.targetId === dummyNorm.id);

    bossRun.phase = 'battle';
    bossRun.activeUnitId = smB.id;
    smB.buffs = [];
    battleMod.executePlayerAction(bossRun, smB.clientId, 'slash', dummyBoss.id);
    const dmgVsBoss = bossRun.lastActionEvent.impacts.find((i) => i.targetId === dummyBoss.id);

    assert.equal(dmgVsNorm.bossSlayer, false, '通常敵にはボス特攻が発動しないこと');
    assert.equal(dmgVsBoss.bossSlayer, true, 'ボス敵にはボス特攻が発動すること');
    assert.equal(
      dmgVsBoss.damage,
      Math.round(dmgVsNorm.damage * 1.3),
      `ボスへの与ダメージが通常敵の1.30倍であること (norm=${dmgVsNorm.damage}, boss=${dmgVsBoss.damage})`
    );
    assert.ok(
      bossRun.logs.some((l) => l.text.includes('ボス特攻+30%')),
      '戦闘ログにボス特攻+30%が記録されること'
    );

    bossRun.phase = 'battle';
    bossRun.activeUnitId = arB.id;
    arB.buffs = [];
    battleMod.executePlayerAction(bossRun, arB.clientId, 'quick_arrow', dummyBoss.id);
    const arBossImp = bossRun.lastActionEvent.impacts.find((i) => i.targetId === dummyBoss.id);
    assert.equal(arBossImp.bossSlayer, false, '他ジョブ（弓兵）にはボス特攻が発動しないこと');
  } finally {
    Math.random = origRandom;
  }

  // 46-3. パーティ撃破連動のラン内累積成長（HP+3%・ATK+3%／上限なし／階層跨ぎ維持／他メンバー・召喚・毒撃破対応）検証
  const growthRun = battleMod.createRunState(
    [
      { clientId: 'SM-G', name: '成長剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      { clientId: 'SU-G', name: '相棒召喚士', jobId: 'summoner', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
    ],
    [],
    {},
    'normal'
  );
  const gSword = growthRun.players.find((p) => p.clientId === 'SM-G');
  const gSummoner = growthRun.players.find((p) => p.clientId === 'SU-G');
  const gCarbuncle = growthRun.players.find((p) => p.isSummon && p.ownerId === gSummoner.id);
  const initMaxHp = battleMod.getEffectiveStats(gSword).maxHp;
  const initAtk = battleMod.getEffectiveStats(gSword).atk;
  gSword.hp = initMaxHp - 20; // 少し削れた状態からHP増加分が加算されるかも確認

  // ① 別メンバー（召喚士）が敵を1体撃破 → 剣士が1スタック成長（HP+3%・ATK+3%・現在HPも最大HP増加分だけ回復）
  const e1 = growthRun.enemies[0];
  e1.hp = 1;
  e1.baseEvadeRate = 0;
  const e2 = { ...e1, id: 'E-GROW-2', name: '成長試験2', hp: 1, maxHp: 50, alive: true, buffs: [] };
  const e3 = { ...e1, id: 'E-GROW-3', name: '成長試験3', hp: 5, maxHp: 50, alive: true, buffs: [] };
  const e4 = { ...e1, id: 'E-GROW-4', name: '生存ダミー', hp: 9999, maxHp: 9999, alive: true, buffs: [] };
  growthRun.enemies = [e1, e2, e3, e4];
  growthRun.phase = 'battle';
  growthRun.activeUnitId = gSummoner.id;
  const hpBeforeKill1 = gSword.hp;
  battleMod.executePlayerAction(growthRun, gSummoner.clientId, 'spirit_shot', e1.id);
  assert.equal(gSword.runKillStacks, 1, '味方の撃破で剣士の討伐成長スタックが1になること');
  assert.equal(gSummoner.runKillStacks, 0, 'killGrowth未設定の他ジョブはスタックが増えないこと');
  const effAfter1 = battleMod.getEffectiveStats(gSword);
  assert.equal(effAfter1.maxHp, Math.round(gSword.baseMaxHp * 1.03), '1撃破で最大HPが+3%上昇すること');
  assert.equal(effAfter1.atk, Math.round(gSword.baseAtk * 1.03), '1撃破でATKが+3%上昇すること');
  assert.equal(gSword.hp, hpBeforeKill1 + (effAfter1.maxHp - initMaxHp), '最大HP増加分だけ現在HPも増加すること');

  // ② 召喚獣が敵を1体撃破 → 剣士が2スタック成長
  growthRun.phase = 'battle';
  growthRun.activeUnitId = gCarbuncle.id;
  gCarbuncle.gauge = 100;
  const origRandG = Math.random;
  try {
    Math.random = () => 0.1;
    battleMod.executeSummonTurn(growthRun);
  } finally {
    Math.random = origRandG;
  }
  assert.ok(gSword.runKillStacks >= 2, `召喚獣の撃破でも討伐成長が進むこと (stacks=${gSword.runKillStacks})`);

  // ③ 毒ダメージによる敵撃破でも剣士が成長
  const stacksBeforePoison = gSword.runKillStacks;
  e3.hp = 5;
  e3.alive = true;
  e3.buffs = [{ type: 'poison', buffKey: 'poison:venom_edge', name: '猛毒', dotDamage: 30, turns: 2 }];
  growthRun.phase = 'battle';
  growthRun.activeUnitId = e3.id;
  battleMod.executeEnemyTurn(growthRun);
  assert.equal(e3.alive, false, '毒ダメージで敵が倒れること');
  assert.equal(gSword.runKillStacks, stacksBeforePoison + 1, '毒撃破でも討伐成長が+1されること');

  // ④ 上限なし（例：30体撃破で +90%）＆ 階層を跨いでも維持されること
  gSword.runKillStacks = 30;
  const eff30 = battleMod.getEffectiveStats(gSword);
  assert.equal(eff30.killGrowthStacks, 30, '上限なしで30スタック到達できること');
  assert.ok(Math.abs(eff30.killGrowthHpBonus - 0.90) < 1e-9, '30撃破でHP+90%であること');
  assert.ok(Math.abs(eff30.killGrowthAtkBonus - 0.90) < 1e-9, '30撃破でATK+90%であること');
  assert.equal(eff30.maxHp, Math.round(gSword.baseMaxHp * 1.90));
  assert.equal(eff30.atk, Math.round(gSword.baseAtk * 1.90));
  assert.ok(eff30.atk > initAtk * 1.8);

  battleMod.setupFloorBattle(growthRun, 2);
  assert.equal(gSword.runKillStacks, 30, '次階層へ進んでも討伐成長スタックが維持されること');
  assert.equal(gSword.maxHp, Math.round(gSword.baseMaxHp * 1.90), '次階層でも成長後の最大HPが維持されること');

  // 46-4. 恒久強化コスト -25% ＆ リセット返還の整合性検証
  localStorage.clear();
  storageMod.recordStatsAndCheckUnlocks({ gems: 100000 });
  const hpDef = dataMod.PERMANENT_UPGRADES.find((u) => u.id === 'hp');
  const normalCost0 = storageMod.getUpgradeCost(hpDef, 0, 'aegisknight');
  const swordCost0 = storageMod.getUpgradeCost(hpDef, 0, 'swordmaster');
  assert.equal(normalCost0, 15, '通常ジョブのHP Lv0→1コストが15であること');
  assert.equal(swordCost0, Math.floor(15 * 0.75), '剣士のHP Lv0→1コストが25%割引(11)であること');

  const normalBulk10 = storageMod.getUpgradeBulkCost(hpDef, 0, 10, 'aegisknight');
  const swordBulk10 = storageMod.getUpgradeBulkCost(hpDef, 0, 10, 'swordmaster');
  assert.ok(swordBulk10 < normalBulk10 && swordBulk10 > 0, `剣士の+10コストが通常より安いこと (${swordBulk10} < ${normalBulk10})`);

  const gemsBeforeSmBuy = storageMod.loadSaveData().gems;
  const smBuy = storageMod.purchaseUpgrade('swordmaster', 'hp', 10);
  assert.equal(smBuy.ok, true);
  assert.equal(smBuy.cost, swordBulk10, '購入時の消費魔石が剣士割引コストと一致すること');
  assert.equal(smBuy.save.gems, gemsBeforeSmBuy - swordBulk10);

  const smReset = storageMod.resetJobUpgrade('swordmaster', 'hp');
  assert.equal(smReset.ok, true);
  assert.equal(smReset.totalSpent, swordBulk10, 'リセット基準の累計消費が割引後コストと一致すること');
  assert.equal(smReset.refundGems, Math.floor(swordBulk10 * 0.5), 'リセット返還額が割引後コストの50%であること（魔石増殖不可）');

  // 46-5. 道中の獲得魔石 +20%（探索中商人利用可能額 ＆ クリア/自主/全滅持ち帰り魔石）検証
  assert.equal(storageMod.computePlayerBaseStats({}, 'swordmaster').gemBonusRatio, 0.20, '剣士Lv0の基礎魔石ボーナスが+20%であること');
  assert.equal(storageMod.computePlayerBaseStats({}, 'archer').gemBonusRatio, 0, '他ジョブLv0の基礎魔石ボーナスが0%であること');

  const gemRun = battleMod.createRunState(
    [
      { clientId: 'SM-GEM', name: '稼ぎ剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      { clientId: 'AR-GEM', name: '標準弓兵', jobId: 'archer', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
    ],
    [],
    {},
    'normal'
  );
  gemRun.floor = 4;
  gemRun.maxClearedFloor = 4;
  gemRun.runStats.kills = 12;
  const smGemUnit = gemRun.players.find((p) => p.clientId === 'SM-GEM');
  const arGemUnit = gemRun.players.find((p) => p.clientId === 'AR-GEM');

  const baseGems100 = battleMod.previewCurrentBaseGems(gemRun, 'boss_clear'); // 4*2 + 12*1 = 20
  assert.equal(baseGems100, 20);
  assert.equal(battleMod.getAvailableRunGems(gemRun, 'AR-GEM'), 20, '標準ジョブの道中獲得魔石が20であること');
  assert.equal(battleMod.getAvailableRunGems(gemRun, 'SM-GEM'), 24, '剣士の道中獲得魔石が+20%の24であること');
  assert.equal(battleMod.computePlayerFinalGems(gemRun, arGemUnit, 'boss_clear'), 20);
  assert.equal(battleMod.computePlayerFinalGems(gemRun, smGemUnit, 'boss_clear'), 24);
  assert.equal(battleMod.computePlayerFinalGems(gemRun, arGemUnit, 'retreat'), 15);
  assert.equal(battleMod.computePlayerFinalGems(gemRun, smGemUnit, 'retreat'), 18);
  assert.equal(battleMod.computePlayerFinalGems(gemRun, arGemUnit, 'defeat'), 10);
  assert.equal(battleMod.computePlayerFinalGems(gemRun, smGemUnit, 'defeat'), 12);

  // 46-6. UI / RELEASE_NOTES 反映確認
  assert.ok(appJs.includes('getJobUpgradeCostMul'), 'app.js が強化割引倍率UI表示に対応していること');
  assert.ok(appJs.includes('killGrowthStacks'), 'app.js が討伐成長チップ＆詳細表示に対応していること');
  assert.ok(appJs.includes('imp.bossSlayer'), 'app.js がボス特攻ポップアップ表示に対応していること');
  const note1034 = dataMod.RELEASE_NOTES.find((r) => r.version === '1.0.34');
  assert.ok(
    note1034 &&
      note1034.items.some((t) => t.includes('一閃')) &&
      note1034.items.some((t) => t.includes('20%')),
    'v1.0.34のRELEASE_NOTESに一閃と剣士特性が記録されていること'
  );
}

// 47. v1.0.35 PWA対応（manifest.webmanifest / アイコンPNG検証 / Service Worker ライフサイクル＆オフラインフォールバック）検証
{
  const manifestPath = path.join(ROOT, 'manifest.webmanifest');
  assert.ok(fs.existsSync(manifestPath), 'manifest.webmanifest が存在すること');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'Dungeon', 'manifest.name が Dungeon であること');
  assert.equal(manifest.short_name, 'Dungeon', 'manifest.short_name が Dungeon であること');
  assert.equal(manifest.start_url, './', 'GitHub Pagesサブパス互換のため start_url が相対パス ./ であること');
  assert.equal(manifest.scope, './', 'scope が相対パス ./ であること');
  assert.equal(manifest.display, 'standalone', 'display が standalone であること');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3, 'PWAアイコンが定義されていること');

  const checkPngDimensions = (relFile, expectedW, expectedH) => {
    const abs = path.join(ROOT, relFile);
    assert.ok(fs.existsSync(abs), `${relFile} が存在すること`);
    const buf = fs.readFileSync(abs);
    assert.ok(buf.length > 24, `${relFile} が有効なファイルサイズであること`);
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    assert.equal(buf[0], 0x89);
    assert.equal(buf[1], 0x50);
    assert.equal(buf[2], 0x4e);
    assert.equal(buf[3], 0x47);
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    assert.equal(w, expectedW, `${relFile} の幅が ${expectedW}px であること (got ${w})`);
    assert.equal(h, expectedH, `${relFile} の高さが ${expectedH}px であること (got ${h})`);
  };

  for (const ic of manifest.icons) {
    assert.ok(ic.src.startsWith('./icons/'), `アイコンパスが相対 ./icons/ であること (${ic.src})`);
    assert.ok(fs.existsSync(path.join(ROOT, ic.src)), `アイコン実ファイルが存在すること (${ic.src})`);
    assert.notEqual(ic.purpose, 'any maskable', 'purpose に any と maskable を混在させないこと');
  }
  assert.ok(manifest.icons.some((ic) => ic.purpose === 'any' && ic.sizes === '192x192'));
  assert.ok(manifest.icons.some((ic) => ic.purpose === 'any' && ic.sizes === '512x512'));
  assert.ok(manifest.icons.some((ic) => ic.purpose === 'maskable' && ic.sizes === '512x512'));

  checkPngDimensions('icons/icon-192.png', 192, 192);
  checkPngDimensions('icons/icon-512.png', 512, 512);
  checkPngDimensions('icons/icon-maskable-512.png', 512, 512);
  checkPngDimensions('icons/apple-touch-icon.png', 180, 180);

  // HTML / CSS / app.js の PWA メタタグ・テーマカラー同期・SW登録チェック
  assert.ok(html.includes('href="./manifest.webmanifest"'), 'index.html に manifest リンクがあること');
  assert.ok(html.includes('id="meta-theme-color"'), 'index.html に動的 theme-color メタタグがあること');
  assert.ok(html.includes('href="./icons/apple-touch-icon.png"'), 'index.html に apple-touch-icon があること');
  assert.ok(html.includes('id="btn-pwa-install"'), 'index.html に PWA インストールボタンがあること');
  assert.ok(appJs.includes("navigator.serviceWorker") && appJs.includes("register('./sw.js'"), 'app.js が ./sw.js を登録すること');
  assert.ok(appJs.includes('beforeinstallprompt') && appJs.includes('appinstalled'), 'app.js が PWA インストールイベントを処理すること');
  assert.ok(appJs.includes("$('meta-theme-color')"), 'app.js がテーマ切替時に meta-theme-color を同期すること');
  assert.ok(css.includes('.app-pwa-install-btn') && css.includes('safe-area-inset-bottom'), 'style.css に PWA スタイルと safe-area 対応があること');

  // sw.js のバージョン同期・プリキャッシュ資産実在・ライフサイクル＆オフライン動作シミュレーション検証
  const swPath = path.join(ROOT, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'sw.js が存在すること');
  const swSrc = fs.readFileSync(swPath, 'utf8');
  const swVerMatch = swSrc.match(/const SW_VERSION\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(swVerMatch, 'sw.js に SW_VERSION 定数があること');
  assert.equal(swVerMatch[1], dataMod.GAME_CONFIG.APP_VERSION, 'sw.js の SW_VERSION が APP_VERSION と一致していること');
  const swRevMatch = swSrc.match(/const SW_CACHE_REV\s*=\s*['"]([^'"]+)['"]/);
  assert.ok(swRevMatch, 'sw.js に内部キャッシュリビジョン SW_CACHE_REV 定数があること');
  const expectedCacheName = `dungeon-pwa-v${swVerMatch[1]}-r${swRevMatch[1]}`;
  assert.ok(appJs.includes("updateViaCache: 'none'"), 'app.js が updateViaCache: none で sw.js を登録すること');

  // モック ServiceWorkerGlobalScope で sw.js を実行して install / activate / fetch を動作検証
  const swListeners = {};
  const cacheStore = new Map();
  // 古いキャッシュ（旧バージョン・旧リビジョン）と別アプリのキャッシュを仕込んでおき、activate で古い dungeon-pwa-* のみ消えることを検証
  cacheStore.set('dungeon-pwa-v1.0.34', new Map([['./index.html', new Response('OLD')]]));
  cacheStore.set(`dungeon-pwa-v${swVerMatch[1]}`, new Map([['./index.html', new Response('OLD_REV')]]));
  cacheStore.set('unrelated-cache-v1', new Map([['./other', new Response('KEEP')]]));

  let skipWaitingCalled = false;
  let clientsClaimed = false;
  const mockCaches = {
    async open(name) {
      if (!cacheStore.has(name)) cacheStore.set(name, new Map());
      const bucket = cacheStore.get(name);
      return {
        async addAll(urls) {
          for (const u of urls) {
            const relClean = u.replace(/^\.\//, '').split('?')[0];
            if (relClean) {
              assert.ok(
                fs.existsSync(path.join(ROOT, relClean)),
                `sw.js PRECACHE_URLS の実ファイルが存在すること (${u} -> ${relClean})`
              );
            }
            bucket.set(u, new Response(`CACHED:${u}`, { status: 200 }));
          }
        },
        async put(req, res) {
          const key = typeof req === 'string' ? req : new URL(req.url).pathname.replace(/^\/dungeon-game\//, './') + new URL(req.url).search;
          bucket.set(key, res);
        },
        async match(req) {
          const key = typeof req === 'string' ? req : new URL(req.url).pathname.replace(/^\/dungeon-game\//, './') + new URL(req.url).search;
          return bucket.get(key);
        },
      };
    },
    async keys() {
      return [...cacheStore.keys()];
    },
    async delete(name) {
      return cacheStore.delete(name);
    },
    async match(req) {
      const key = typeof req === 'string' ? req : new URL(req.url).pathname.replace(/^\/dungeon-game\//, './') + new URL(req.url).search;
      for (const bucket of cacheStore.values()) {
        if (bucket.has(key)) return bucket.get(key);
      }
      return undefined;
    },
  };

  let mockFetchImpl = async () => new Response('ONLINE', { status: 200 });
  const mockSelf = {
    location: { origin: 'https://cure88200.github.io' },
    addEventListener(type, fn) {
      swListeners[type] = fn;
    },
    skipWaiting() {
      skipWaitingCalled = true;
      return Promise.resolve();
    },
    clients: {
      claim() {
        clientsClaimed = true;
        return Promise.resolve();
      },
    },
  };

  const swRunner = new Function('self', 'caches', 'fetch', swSrc);
  swRunner(mockSelf, mockCaches, (...args) => mockFetchImpl(...args));

  // install 実行
  let installPromise;
  swListeners.install({ waitUntil(p) { installPromise = p; } });
  await installPromise;
  assert.equal(skipWaitingCalled, true, 'install で skipWaiting() が呼ばれること');
  assert.ok(cacheStore.has(expectedCacheName), '現行バージョン＋内部リビジョン名のキャッシュが作成されること');

  // activate 実行
  let activatePromise;
  swListeners.activate({ waitUntil(p) { activatePromise = p; } });
  await activatePromise;
  assert.equal(clientsClaimed, true, 'activate で clients.claim() が呼ばれること');
  assert.equal(cacheStore.has('dungeon-pwa-v1.0.34'), false, '古い dungeon-pwa-* キャッシュが自動削除されること');
  assert.equal(cacheStore.has(`dungeon-pwa-v${swVerMatch[1]}`), false, '同バージョン旧リビジョンのキャッシュも自動削除されること');
  assert.equal(cacheStore.has('unrelated-cache-v1'), true, '無関係なキャッシュは削除されないこと');

  // クロスオリジン（PeerJS CDN等）は SW が横取りしないこと
  let responded = false;
  swListeners.fetch({
    request: { method: 'GET', mode: 'cors', url: 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js' },
    respondWith() { responded = true; },
  });
  assert.equal(responded, false, 'クロスオリジン通信は Service Worker で横取りしないこと');

  // オンライン時は同バージョンJS資産でもネットワーク優先で最新を取得しキャッシュも更新されること
  let onlineAssetPromise = null;
  swListeners.fetch({
    request: { method: 'GET', mode: 'cors', url: `https://cure88200.github.io/dungeon-game/js/data.js?v=${dataMod.GAME_CONFIG.APP_VERSION}` },
    respondWith(p) { onlineAssetPromise = p; },
  });
  assert.ok(onlineAssetPromise, 'オンライン時のバージョン付きJS資産を SW が処理すること');
  const onlineAssetRes = await onlineAssetPromise;
  assert.equal(await onlineAssetRes.text(), 'ONLINE', 'オンライン時は最新資産をネットワークから取得すること');

  // オフライン時の招待URLアクセス（?room=ABCDEF）でもキャッシュ済み index.html へフォールバックすること
  mockFetchImpl = async () => { throw new Error('Network offline'); };
  let navResPromise = null;
  swListeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://cure88200.github.io/dungeon-game/?room=ABCDEF' },
    respondWith(p) { navResPromise = p; },
  });
  assert.ok(navResPromise, 'ナビゲーション要求を SW が処理すること');
  const navRes = await navResPromise;
  assert.equal(await navRes.text(), 'CACHED:./index.html', 'オフライン時は ./index.html キャッシュを返すこと');

  // オフライン時でも現バージョン固定クエリ付きJS資産がキャッシュから即座に返ること
  let assetResPromise = null;
  swListeners.fetch({
    request: { method: 'GET', mode: 'cors', url: `https://cure88200.github.io/dungeon-game/js/app.js?v=${dataMod.GAME_CONFIG.APP_VERSION}` },
    respondWith(p) { assetResPromise = p; },
  });
  assert.ok(assetResPromise, 'バージョン付きJS資産を SW が処理すること');
  const assetRes = await assetResPromise;
  assert.equal(await assetRes.text(), `CACHED:./js/app.js?v=${dataMod.GAME_CONFIG.APP_VERSION}`);

  const note1035 = dataMod.RELEASE_NOTES.find((r) => r.version === '1.0.35');
  assert.ok(
    note1035 && note1035.items.some((t) => t.includes('PWA')),
    'v1.0.35のRELEASE_NOTESにPWA対応が記載されていること'
  );
}

// 48. v1.0.36 マルチプレイ時のリザルト／報酬／ボス部屋前イベント／続行選択の代理進行修正検証
{
  const hostP = { clientId: 'H-PX', name: 'ホスト剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } };
  const guestP = { clientId: 'G-PX', name: '代理ゲスト', jobId: 'archer', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } };

  // 48-1. 戦闘終了後の報酬リザルト画面 (reward) で既に代理中のゲストが自動代行され、ホスト選択後に即次階へ進むこと
  const run1 = battleMod.createRunState([hostP, guestP], dataMod.getInitialUnlockedIds(), {}, 'normal');
  // 敵を全滅させて reward フェーズへ遷移
  run1.enemies.forEach((e, idx) => {
    if (idx === 0) {
      e.hp = 1;
      e.baseEvadeRate = 0;
    } else {
      e.hp = 0;
      e.alive = false;
    }
  });
  run1.phase = 'battle';
  run1.activeUnitId = 'H-PX';
  battleMod.executePlayerAction(run1, 'H-PX', 'issen', run1.enemies[0].id);
  assert.equal(run1.phase, 'reward', '敵全滅後に報酬選択画面(reward)へ入ること');
  assert.equal(run1.rewardSelections['G-PX'], undefined);

  const pxRes1 = battleMod.resolveProxyPendingPhases(run1, ['G-PX'], 'H-PX');
  assert.equal(pxRes1.resolvedCount, 1, '代理中ゲストの報酬選択が自動代行されること');
  assert.ok(run1.rewardSelections['G-PX'], '代理中ゲストの報酬が確定していること');
  assert.equal(run1.rewardSelections['H-PX'], undefined, 'ホスト自身の報酬選択は勝手に進まないこと');
  assert.equal(run1.phase, 'reward', 'ホスト未選択のうちは reward に留まること');

  const hostPick1 = battleMod.selectPlayerReward(run1, 'H-PX', 0);
  assert.equal(hostPick1.ok, true);
  assert.equal(hostPick1.allSelected, true);
  assert.equal(run1.phase, 'battle', 'ホストが選択した瞬間に次階層へ進むこと');
  assert.equal(run1.floor, 2);

  // 48-2. Floor 9 報酬→ボス部屋前イベント(pre_boss_event) への連鎖遷移でも代理中ゲストが自動代行されること
  battleMod.setupFloorBattle(run1, 9);
  run1.enemies.forEach((e, idx) => {
    if (idx === 0) {
      e.hp = 1;
      e.baseEvadeRate = 0;
    } else {
      e.hp = 0;
      e.alive = false;
    }
  });
  run1.phase = 'battle';
  run1.activeUnitId = 'H-PX';
  run1.players.find((p) => p.clientId === 'H-PX').cooldowns = {};
  battleMod.executePlayerAction(run1, 'H-PX', 'issen', run1.enemies[0].id);
  assert.equal(run1.phase, 'reward');

  // ホストが先に報酬選択した後に代理進行を実行 → reward解決→pre_boss_eventへ遷移→pre_boss_eventの代理完了まで連鎖解決
  battleMod.selectPlayerReward(run1, 'H-PX', 0);
  const pxRes4 = battleMod.resolveProxyPendingPhases(run1, ['G-PX'], 'H-PX');
  assert.equal(pxRes4.resolvedCount, 2, 'reward と pre_boss_event の2段階を連鎖で代行進行すること');
  assert.equal(run1.phase, 'pre_boss_event', 'ボス部屋前イベントへ遷移しホストの操作を待つこと');
  assert.equal(run1.preBossEvent.completedPlayers['G-PX'], true, '代理中ゲストがボス部屋前イベントで完了済みになること');
  assert.equal(Boolean(run1.preBossEvent.completedPlayers['H-PX']), false, 'ホストは自由に商人／宝箱を操作できること');

  const hostProceed4 = battleMod.finishPreBossEvent(run1, 'H-PX');
  assert.equal(hostProceed4.ok, true);
  assert.equal(hostProceed4.allDone, true);
  assert.equal(run1.phase, 'battle', 'ホスト準備完了で即10Fボス戦へ進むこと');
  assert.equal(run1.floor, 10);

  // 48-3. 選択肢が空のエッジケースでも代理進行がデッドロックせずスキップ完了すること
  run1.phase = 'reward';
  run1.lastBossReward = true;
  run1.rewardChoices = { 'H-PX': [{ kind: 'relic', id: 'relic_power_ring', icon: '💍', name: '力の指輪' }], 'G-PX': [] };
  run1.rewardSelections = {};
  const emptyPick = battleMod.resolveProxyPendingPhases(run1, ['G-PX'], 'H-PX');
  assert.equal(emptyPick.resolvedCount, 1, '空候補でもスキップで代行進行できること');
  assert.equal(run1.rewardSelections['G-PX']?.id, 'skip');
  battleMod.selectPlayerReward(run1, 'H-PX', 0);
  assert.equal(run1.phase, 'continue_choice', 'ボス報酬後に続行選択へ進むこと');

  // 48-4. continue_choice でホスト未投票のうちは勝手に遷移せず、ホスト選択で即座にリザルトへ進めること
  const contRes = battleMod.resolveProxyPendingPhases(run1, ['G-PX'], 'H-PX');
  assert.equal(contRes.resolvedCount, 0, 'ホスト未選択の continue_choice を勝手に確定させないこと');
  assert.equal(run1.phase, 'continue_choice');
  battleMod.chooseContinueOrClear(run1, 'H-PX', 'clear', true);
  assert.equal(run1.phase, 'result', 'ホストの帰還クリア選択で即リザルト画面へ遷移すること');

  // 48-5. app.js 側の修正箇所（既存代理中への再クリック許可・ホスト更新時自動代行・続行画面ボタン・ゲスト帰還前清算）検証
  assert.ok(appJs.includes('resolvePendingPhasesForAllProxyMembers'), 'onHostGameStateUpdated で代理中メンバーを一括自動進行すること');
  assert.ok(appJs.includes('if (wasSame && !resolvedNow) return;'), '既に代理操作ONでも未解決フェーズがあれば代理進行を実行すること');
  assert.ok(
    appJs.includes('appendOverlayMemberHostActions(wrap, p)'),
    '続行選択画面にも代理進行・退出ボタンを配置していること'
  );
  assert.ok(
    appJs.includes("if (appState.gameState?.phase === 'result' && !appState.resultProcessedForRun)"),
    'ゲストがリザルト演出中にホスト帰還を受信しても魔石清算してからロビーへ戻ること'
  );
}

// 49. v1.0.37 招待リンク確認ポップアップ撤廃・PWAインストール時?room=削除・launch_handler/launchQueue検証
{
  // 49-1. 旧招待確認ポップアップ（#modal-invite-join 等）が完全に撤廃されていること
  for (const removedId of ['modal-invite-join', 'btn-close-invite-modal', 'btn-invite-start', 'btn-invite-cancel', 'invite-modal-message', 'invite-modal-sub']) {
    assert.equal(htmlIds.has(removedId), false, `旧招待確認モーダルID ${removedId} が index.html から撤廃されていること`);
    assert.equal(appJs.includes(removedId), false, `旧招待確認モーダルID ${removedId} が js/app.js に残っていないこと`);
  }
  for (const removedFn of ['openInviteJoinPrompt', 'showInviteJoinModal', 'closeInviteJoinModal', 'cancelAndCloseInviteModal', 'startInviteUrlJoin']) {
    assert.equal(appJs.includes(removedFn), false, `旧招待確認関数 ${removedFn} が js/app.js から撤廃されていること`);
  }
  // 他の確認モーダル（自主帰還・退出・強化リセット）および共通CSSクラスは壊れていないこと
  for (const keptId of ['modal-retreat-confirm', 'modal-kick-confirm', 'modal-upgrade-reset-confirm']) {
    assert.ok(htmlIds.has(keptId), `既存モーダル ${keptId} が維持されていること`);
  }
  assert.ok(css.includes('.invite-modal-box'), '他モーダル共有の .invite-modal-box CSS が維持されていること');

  // 49-2. 招待リンク受信時はルームID入力欄を開いて自動入力するのみで、URLから ?room= を削除すること
  const applyFnMatch = appJs.match(/function applyInviteRoomCode[\s\S]*?\n\}/);
  assert.ok(applyFnMatch, 'applyInviteRoomCode が定義されていること');
  assert.ok(applyFnMatch[0].includes('stripRoomParamFromCurrentUrl()'), 'applyInviteRoomCode 内で ?room= をURLから削除すること');
  assert.ok(applyFnMatch[0].includes("$('input-room-code')"), 'ルームID入力欄へセットすること');
  assert.ok(applyFnMatch[0].includes("$('lobby-sortie-card')") && applyFnMatch[0].includes('sortieAcc.open = true'), 'ルームID入力欄を含む出撃カードを開くこと');
  assert.ok(applyFnMatch[0].includes('roomInput.focus('), 'ルームID入力欄へフォーカスすること');
  assert.equal(applyFnMatch[0].includes('joinRoomFlow('), false, '招待URL受信時に自動接続しないこと');

  // 49-3. PWAインストール前・プロンプト・完了時およびルーム作成時に ?room= がURLへ残らないこと
  const pwaFnMatch = appJs.match(/function initPwaSupport[\s\S]*?\n\}/);
  assert.ok(pwaFnMatch, 'initPwaSupport が定義されていること');
  const pwaSrc = pwaFnMatch[0];
  const installClickIdx = pwaSrc.indexOf('stripRoomParamFromCurrentUrl();');
  const promptCallIdx = pwaSrc.indexOf('await promptEvt.prompt();');
  assert.ok(installClickIdx > 0 && promptCallIdx > installClickIdx, 'PWAインストールボタン押下時は prompt() 前に ?room= を削除すること');
  assert.ok(/beforeinstallprompt[\s\S]*?stripRoomParamFromCurrentUrl\(\)/.test(pwaSrc), 'beforeinstallprompt 発火時にも ?room= を削除すること');
  assert.ok(/appinstalled[\s\S]*?stripRoomParamFromCurrentUrl\(\)/.test(pwaSrc), 'appinstalled 発火時にも ?room= を削除すること');

  const createRoomFnMatch = appJs.match(/async function createRoomFlow[\s\S]*?\n\}/);
  assert.ok(createRoomFnMatch, 'createRoomFlow が存在すること');
  assert.equal(createRoomFnMatch[0].includes('buildInviteUrl('), false, 'ルーム作成時にアドレスバーへ ?room= を書き込まないこと');
  assert.ok(createRoomFnMatch[0].includes('stripRoomParamFromCurrentUrl()'), 'ルーム作成時もURLに ?room= を残さないこと');

  // 49-4. インストール済みPWAのリンク起動（manifest launch_handler / handle_links ＆ window.launchQueue）
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './', 'manifest start_url に ?room= が含まれず ./ であること');
  assert.equal(manifest.scope, './', 'manifest scope が ./ であること');
  assert.equal(manifest.id, './', 'manifest id が ./ であること');
  assert.ok(
    Array.isArray(manifest.launch_handler?.client_mode) &&
      manifest.launch_handler.client_mode.includes('focus-existing'),
    'manifest launch_handler.client_mode に focus-existing が含まれること'
  );
  assert.equal(manifest.handle_links, 'preferred', 'manifest handle_links が preferred であること');
  assert.ok(
    pwaSrc.includes('window.launchQueue.setConsumer') &&
      pwaSrc.includes('launchParams?.targetURL') &&
      pwaSrc.includes('applyInviteRoomCode(launchedRoom, { fromLaunchQueue: true })'),
    'launchQueue から targetURL の ?room= を受け取りルームID入力欄へセットすること'
  );

  // 49-5. stripRoomParamFromCurrentUrl のURL整理挙動を単体検証（他クエリ・ハッシュは保持しつつ room のみ削除）
  const stripFnSrc = appJs.match(/function stripRoomParamFromCurrentUrl[\s\S]*?\n\}/)?.[0];
  assert.ok(stripFnSrc, 'stripRoomParamFromCurrentUrl が定義されていること');
  const replacedUrls = [];
  const runStrip = (href) => {
    replacedUrls.length = 0;
    const mockWin = {
      location: { href },
      history: {
        replaceState: (_s, _t, nextUrl) => replacedUrls.push(nextUrl),
      },
    };
    const fn = new Function('window', `${stripFnSrc}; return stripRoomParamFromCurrentUrl();`);
    return { removed: fn(mockWin), nextUrl: replacedUrls[0] ?? null };
  };
  const r1 = runStrip('https://cure88200.github.io/dungeon-game/?room=A7K9P2');
  assert.deepEqual(r1, { removed: true, nextUrl: '/dungeon-game/' }, '?room= のみのURLから綺麗に削除されること');
  const r2 = runStrip('https://cure88200.github.io/dungeon-game/?room=A7K9P2&guest_test=1#lobby');
  assert.deepEqual(r2, { removed: true, nextUrl: '/dungeon-game/?guest_test=1#lobby' }, '他クエリやハッシュを保持しつつ room のみ削除されること');
  const r3 = runStrip('https://cure88200.github.io/dungeon-game/');
  assert.deepEqual(r3, { removed: false, nextUrl: null }, '?room= が無いURLでは不要な replaceState を呼ばないこと');

  // 49-6. Service Worker バージョンとリリースノート検証
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrc.includes(`const SW_VERSION = '${dataMod.GAME_CONFIG.APP_VERSION}';`), 'sw.js の SW_VERSION が APP_VERSION と一致すること');
  const note1037 = dataMod.RELEASE_NOTES.find((r) => r.version === '1.0.37');
  assert.ok(
    note1037 &&
      note1037.items.some((t) => t.includes('ポップアップ')) &&
      note1037.items.some((t) => t.includes('launchQueue')),
    '1.0.37 の更新履歴に招待リンクとPWA対応内容が記載されていること'
  );
}

// 50. v1.0.38 ラン中進行度の自動保存・再開選択・clientId付け替え・未使用アイテム返却検証
{
  // 50-1. saveActiveRunSnapshot / loadActiveRunSnapshot / clearActiveRunSnapshot / hasActiveRunSnapshot 動作検証
  storageMod.clearActiveRunSnapshot();
  assert.equal(storageMod.hasActiveRunSnapshot(), false, '初期状態では保存済みランが無いこと');
  assert.equal(storageMod.loadActiveRunSnapshot(), null);

  const soloProf = {
    clientId: 'OLD-CID-01',
    name: '中断検証者',
    avatar: '🗡️',
    jobId: 'summoner',
    unlockedIds: dataMod.getInitialUnlockedIds(),
    upgrades: { hp: 3, atk: 2, spd: 1, luck: 0 },
    plannedItems: { potion: 3, hawk_feather: 1, curse_charm: 0 },
  };
  const run = battleMod.createRunState([soloProf], soloProf.unlockedIds, {}, 'hard');
  assert.ok(typeof run.runId === 'string' && run.runId.startsWith('RUN-'), 'createRunState が固有 runId を付与すること');
  run.floor = 4;
  run.maxClearedFloor = 3;
  run.runStats.kills = 9;

  const savedSolo = storageMod.saveActiveRunSnapshot({
    mode: 'solo',
    roomCode: '',
    runId: run.runId,
    hostClientId: 'OLD-CID-01',
    selectedDifficulty: 'hard',
    roomParticipants: [soloProf],
    unionUnlockedIds: soloProf.unlockedIds,
    unlockOwnersMap: {},
    localRunPotionsConsumed: true,
    runNewUnlocks: [],
    gameState: run,
  });
  assert.ok(savedSolo, 'ソロ進行中ランを localStorage へ保存できること');
  assert.equal(storageMod.hasActiveRunSnapshot(), true);

  const loadedSolo = storageMod.loadActiveRunSnapshot();
  assert.ok(loadedSolo, '保存済みソロランを正常に読み込めること');
  assert.equal(loadedSolo.mode, 'solo');
  assert.equal(loadedSolo.summary.floor, 4);
  assert.equal(loadedSolo.summary.difficultyId, 'hard');
  assert.equal(loadedSolo.summary.kills, 9);
  assert.equal(loadedSolo.localRunPotionsConsumed, true);
  assert.equal(loadedSolo.gameState.runId, run.runId);

  // 破損JSONが紛れ込んでも落ちずに自動破棄して null を返すこと
  localStorage.setItem('yuru_rogue_active_run_v1', '{broken json!!!');
  assert.equal(storageMod.loadActiveRunSnapshot(), null, '破損JSONは安全に null として処理されること');
  assert.equal(localStorage.getItem('yuru_rogue_active_run_v1'), null, '破損スナップショットは自動掃除されること');

  // 恒久セーブのリセット／インポート時に古い進行中ランもクリアされること
  storageMod.saveActiveRunSnapshot({
    mode: 'solo',
    hostClientId: 'OLD-CID-01',
    selectedDifficulty: 'normal',
    gameState: run,
  });
  assert.equal(storageMod.hasActiveRunSnapshot(), true);
  storageMod.resetSaveData();
  assert.equal(storageMod.hasActiveRunSnapshot(), false, 'resetSaveData 実行時に進行中ランもクリアされること');

  const exportCode = storageMod.exportSaveString('code');
  storageMod.saveActiveRunSnapshot({
    mode: 'solo',
    hostClientId: 'OLD-CID-01',
    selectedDifficulty: 'normal',
    gameState: run,
  });
  storageMod.importSaveString(exportCode);
  assert.equal(storageMod.hasActiveRunSnapshot(), false, 'importSaveString 実行時に進行中ランもクリアされること');

  // ゲスト再合流スナップショットの保存・読込検証
  const savedGuest = storageMod.saveActiveRunSnapshot({
    mode: 'guest',
    roomCode: 'AB12CD34',
    runId: 'RUN-GUEST-1',
    hostClientId: 'GUEST-CID-9',
    selectedDifficulty: 'normal',
    localRunPotionsConsumed: true,
    broughtItems: { potion: 2, hawk_feather: 1, curse_charm: 0 },
    summary: { difficultyId: 'normal', difficultyLabel: 'NORMAL', floor: 6, phase: 'battle', playerName: 'ゲスト', playerJobId: 'archer', playerHp: 80, playerMaxHp: 110, humanCount: 3, kills: 15 },
  });
  assert.ok(savedGuest && savedGuest.mode === 'guest' && savedGuest.roomCode === 'AB12CD34');
  assert.equal(storageMod.loadActiveRunSnapshot()?.roomCode, 'AB12CD34');
  storageMod.clearActiveRunSnapshot();

  // 50-2. ブラウザ終了後の clientId 変化に対する remapClientIdInRunState 網羅検証
  const remapRun = battleMod.createRunState([soloProf], soloProf.unlockedIds, {}, 'normal');
  const summonerUnit = remapRun.players.find((p) => !p.isSummon);
  const summonUnit = remapRun.players.find((p) => p.isSummon);
  assert.ok(summonerUnit && summonUnit, '召喚士と初期召喚獣カーバンクルが生成されていること');
  assert.equal(summonUnit.ownerId, 'OLD-CID-01');

  remapRun.activeUnitId = 'OLD-CID-01';
  summonerUnit.pendingCast = { skillId: 'summon_ifrit', targetId: 'OLD-CID-01', remainingTurns: 1 };
  remapRun.rewardChoices = { 'OLD-CID-01': [{ kind: 'relic', id: 'relic_power_ring' }] };
  remapRun.rewardSelections = { 'OLD-CID-01': { kind: 'relic', id: 'relic_power_ring' } };
  remapRun.continueVotes = { 'OLD-CID-01': 'continue' };
  remapRun.playerRunGemsSpent = { 'OLD-CID-01': 10 };
  remapRun.playerRunGemsBonus = { 'OLD-CID-01': 5 };
  remapRun.preBossEvent = {
    kind: 'merchant',
    completedPlayers: { 'OLD-CID-01': false },
    purchasesByPlayer: { 'OLD-CID-01': [{ itemId: 'potion', price: 3 }] },
    openedByPlayer: { 'OLD-CID-01': 0 },
    resultsByPlayer: { 'OLD-CID-01': { ok: true } },
    offers: [{ itemId: 'potion', stockByPlayer: { 'OLD-CID-01': 2 }, boughtByPlayer: { 'OLD-CID-01': 1 } }],
  };
  remapRun.lastActionEvent = {
    seq: 12,
    actorId: 'OLD-CID-01',
    statsDelta: { actorClientId: 'OLD-CID-01', damage: 50 },
    impacts: [{ targetId: 'OLD-CID-01', heal: 20 }],
  };
  remapRun.floorTransitionHeals = { seq: 5, floor: 2, heals: [{ id: 'OLD-CID-01', name: '中断検証者', heal: 30 }] };

  battleMod.remapClientIdInRunState(remapRun, 'OLD-CID-01', 'NEW-CID-99');
  assert.equal(summonerUnit.id, 'NEW-CID-99', '人間ユニット id が新 clientId へ付け替わること');
  assert.equal(summonerUnit.clientId, 'NEW-CID-99', '人間ユニット clientId が新 clientId へ付け替わること');
  assert.equal(summonUnit.ownerId, 'NEW-CID-99', '召喚獣の ownerId が新 clientId へ付け替わること');
  assert.equal(summonerUnit.pendingCast.targetId, 'NEW-CID-99', '詠唱中 targetId が新 clientId へ付け替わること');
  assert.equal(remapRun.activeUnitId, 'NEW-CID-99', 'activeUnitId が新 clientId へ付け替わること');
  assert.ok(remapRun.rewardChoices['NEW-CID-99'] && !remapRun.rewardChoices['OLD-CID-01']);
  assert.ok(remapRun.rewardSelections['NEW-CID-99'] && !remapRun.rewardSelections['OLD-CID-01']);
  assert.equal(remapRun.continueVotes['NEW-CID-99'], 'continue');
  assert.equal(remapRun.playerRunGemsSpent['NEW-CID-99'], 10);
  assert.equal(remapRun.playerRunGemsBonus['NEW-CID-99'], 5);
  assert.equal(remapRun.preBossEvent.completedPlayers['NEW-CID-99'], false);
  assert.equal(remapRun.preBossEvent.offers[0].stockByPlayer['NEW-CID-99'], 2);
  assert.equal(remapRun.preBossEvent.offers[0].boughtByPlayer['NEW-CID-99'], 1);
  assert.equal(remapRun.lastActionEvent.actorId, 'NEW-CID-99');
  assert.equal(remapRun.lastActionEvent.statsDelta.actorClientId, 'NEW-CID-99');
  assert.equal(remapRun.lastActionEvent.impacts[0].targetId, 'NEW-CID-99');
  assert.equal(remapRun.floorTransitionHeals.heals[0].id, 'NEW-CID-99');
  assert.ok(
    remapRun.timeline.every((s) => s.unitId !== 'OLD-CID-01'),
    '再計算されたタイムラインに旧 clientId が残っていないこと'
  );

  // 50-3. ensureBattleStateResumable が手番欠損状態を安全に復旧すること
  const stalledRun = battleMod.createRunState([soloProf], soloProf.unlockedIds, {}, 'normal');
  stalledRun.activeUnitId = 'MISSING-DEAD-UNIT';
  battleMod.ensureBattleStateResumable(stalledRun);
  assert.notEqual(stalledRun.activeUnitId, 'MISSING-DEAD-UNIT', '欠損手番から自動で生存ユニットへ復旧すること');
  assert.ok(stalledRun.timeline.length > 0, '復旧後のタイムラインが再構築されていること');

  // 50-4. HTML/CSS/JS の再開選択UI・自動保存フック・二重カウント防止の整合性検証
  for (const id of [
    'modal-resume-run',
    'resume-modal-title',
    'btn-close-resume-modal',
    'resume-modal-main',
    'resume-modal-summary',
    'resume-modal-desc',
    'btn-resume-run-confirm',
    'btn-resume-run-discard',
    'btn-resume-run-later',
    'lobby-resume-banner',
    'lobby-resume-badge',
    'lobby-resume-title',
    'lobby-resume-meta',
    'btn-lobby-resume-run',
    'btn-lobby-discard-run',
  ]) {
    assert.ok(htmlIds.has(id), `再開選択UIのID ${id} が index.html に存在すること`);
  }
  assert.ok(css.includes('.resume-run-banner') && css.includes('.resume-summary-box'), '再開バナー・要約CSSが定義されていること');
  assert.ok(appJs.includes('persistCurrentActiveRunIfNeeded()'), '状態更新時に自動保存が呼ばれること');
  assert.ok(appJs.includes("window.addEventListener('beforeunload'"), 'beforeunload で退避保存すること');
  assert.ok(appJs.includes("window.addEventListener('pagehide'"), 'pagehide で退避保存すること');
  assert.ok(appJs.includes("document.addEventListener('visibilitychange'"), 'visibilitychange(hidden) で退避保存すること');
  assert.ok(appJs.includes('openResumeRunModal(savedActiveRun)'), '起動時に保存済みランがあれば再開モーダルを開くこと');
  assert.ok(appJs.includes('appState.lastProcessedActionSeq = Math.max('), '再開時に既処理アクションの二重統計カウントを防ぐこと');
  assert.ok(appJs.includes('returnUnusedItemsToStock(returnableMap)'), '破棄時に未使用の持込アイテムを拠点ストックへ戻すこと');
  assert.ok(appJs.includes('pendingGuestResumeRoomCode'), 'ゲスト再合流時のアイテム二重消費を防止すること');

  const note1038 = dataMod.RELEASE_NOTES.find((r) => r.version === '1.0.38');
  assert.ok(
    note1038 &&
      note1038.items.some((t) => t.includes('自動')) &&
      note1038.items.some((t) => t.includes('続きから再開')),
    '1.0.38 の更新履歴にラン中自動保存と再開選択が記載されていること'
  );
}

// 51. v1.1.0 大型アップデート（採用38項目）総合検証
{
  const origRandom = Math.random;
  try {
    // 51-1. 既存「剛力のルビー」→「剛力の腕輪」改名 ＆ 新規レリック11種＋誕生石12種定義
    assert.equal(dataMod.RELICS.relic_power_ring.name, '剛力の腕輪', 'relic_power_ring が剛力の腕輪へ改名されていること');
    const new11Ids = [
      'relic_afterglow_watch',
      'relic_silent_rosary',
      'relic_improv_dice',
      'relic_double_edged_pact',
      'relic_last_stand_charm',
      'relic_venom_catalyst',
      'relic_mirage_mantle',
      'relic_thorn_seal',
      'relic_bond_collar',
      'relic_comrade_beacon',
      'relic_straw_doll',
    ];
    for (const rId of new11Ids) {
      assert.ok(dataMod.RELICS[rId], `新規レリック ${rId} が定義されていること`);
    }
    assert.equal(dataMod.BIRTHSTONE_RING_IDS.length, 12, '誕生石の指輪シリーズが12ヶ月分定義されていること');
    for (const rId of dataMod.BIRTHSTONE_RING_IDS) {
      assert.ok(dataMod.RELICS[rId]?.birthstoneRing, `誕生石レリック ${rId} に birthstoneRing フラグがあること`);
    }

    // 51-2. 戦術レリック群の戦闘効果検証（残光の懐中時計 / 静寂のロザリオ / 即興のダイス / 諸刃の契り / 猛毒の触媒 / 陽炎のマント / 棘の聖印 / 絆の首輪 / 戦友の狼煙 / 身代わりの藁人形 / 背水の護符）
    Math.random = () => 0.05;
    const relRun = battleMod.createRunState(
      [
        { clientId: 'REL-1', name: '戦術家', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
        { clientId: 'REL-2', name: '支援者', jobId: 'saintpriest', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      ],
      Object.keys(dataMod.RELICS),
      {},
      'normal'
    );
    const p1 = relRun.players[0];
    const p2 = relRun.players[1];
    p1.buffs = [];
    p2.buffs = [];
    p1.baseMaxHp = 200;
    p1.baseAtk = 100;
    p1.baseCritRate = 0;
    p1.rawBaseCritRate = 0;

    // 諸刃の契り（HP -25% / 与ダメ +35%）
    const baseHp1 = battleMod.getEffectiveStats(p1).maxHp;
    p1.relics.relic_double_edged_pact = 1;
    const pactEff = battleMod.getEffectiveStats(p1);
    assert.equal(pactEff.maxHp, Math.round(baseHp1 * 0.75), '諸刃の契りで最大HPが-25%されること');
    assert.ok(Math.abs(pactEff.damageBonusMul - 1.35) < 0.001, '諸刃の契りで与ダメージ+35%されること');

    // 静寂のロザリオ（詠唱中のみ被ダメ軽減）
    p1.relics.relic_silent_rosary = 4; // 12%
    assert.equal(battleMod.getEffectiveStats(p1).castDmgReduction, 0, '非詠唱時は静寂のロザリオ軽減0');
    p1.pendingCast = { skillId: 'meteor_burst', skillName: 'メテオバースト', remainingTurns: 1 };
    assert.ok(Math.abs(battleMod.getEffectiveStats(p1).castDmgReduction - 0.12) < 0.001, '詠唱中は静寂のロザリオが適用されること');
    p1.pendingCast = null;

    // 残光の懐中時計（撃破時ゲージ+10/スタック）＆ 即興のダイス（CT即時完了）＆ 絆の首輪（味方攻撃で回復）＆ 猛毒の触媒（デバフ数×+12%）
    p1.relics.relic_afterglow_watch = 2; // +20
    p1.relics.relic_improv_dice = 2; // 30% (> random 0.05)
    p1.relics.relic_venom_catalyst = 1; // +12% / debuff type
    p2.relics.relic_bond_collar = 2; // 6% heal when ally attacks
    p2.relics.relic_comrade_beacon = 3; // +6% next attack dmg on ally heal/buff
    p2.maxHp = battleMod.getEffectiveStats(p2).maxHp;
    p2.hp = Math.round(p2.maxHp * 0.5);
    const p2HpBeforeAllyAtk = p2.hp;

    // 戦友の狼煙：p2が全体回復(heal_pulse)を使うと p1・p2 双方に nextAttackDmgBonus +6%
    relRun.phase = 'battle';
    relRun.activeUnitId = p2.id;
    p2.gauge = 100;
    p2.cooldowns = {};
    const beaconRes = battleMod.executePlayerAction(relRun, p2.clientId, 'heal_pulse', p1.id);
    assert.equal(beaconRes.ok, true);
    assert.ok(Math.abs((p1.nextAttackDmgBonus || 0) - 0.06) < 0.001, '戦友の狼煙で対象味方に次攻撃+6%が付与されること');
    assert.ok(Math.abs((p2.nextAttackDmgBonus || 0) - 0.06) < 0.001, '戦友の狼煙で術者本人にも次攻撃+6%が付与されること');

    // 猛毒の触媒＋撃破時 残光の懐中時計＋即興のダイス＋絆の首輪
    const e1 = relRun.enemies[0];
    e1.alive = true;
    e1.hp = 10;
    e1.maxHp = 1000;
    e1.baseEvadeRate = 0;
    e1.buffs = [
      { type: 'poison', name: '猛毒', dotDamage: 5, turns: 3 },
      { type: 'curse_charm', name: '呪詛', spdMulDelta: -0.25, healTakenMul: 0.4, turns: 3 },
    ];
    assert.equal(battleMod.countEnemyDebuffTypes(e1), 2, '敵のデバフ種類数が2種とカウントされること');
    const e2 = { ...e1, id: 'E-ALIVE-2', hp: 5000, maxHp: 5000, alive: true, gauge: 0, baseSpd: 5 };
    relRun.enemies = [e1, e2];
    p2.hp = Math.round(p2.maxHp * 0.5);
    const p2BeforeBond = p2.hp;
    relRun.activeUnitId = p1.id;
    p1.gauge = 100;
    p1.cooldowns = { delay_strike: 2 };
    p1.relics.relic_twin_feather = 0;
    const killRes = battleMod.executePlayerAction(relRun, p1.clientId, 'slash', e1.id);
    assert.equal(killRes.ok, true);
    assert.equal(e1.alive, false, '対象敵が撃破されること');
    assert.ok(p1.gauge >= 20, `残光の懐中時計×2で撃破後ゲージが+20進むこと (got ${p1.gauge})`);
    assert.equal(p1.cooldowns.delay_strike, undefined, '即興のダイスでCT中スキルのCTが即完了すること');
    assert.equal(p1.nextAttackDmgBonus, 0, '戦友の狼煙の次攻撃ボーナスが攻撃後に消費されること');
    assert.ok(p2.hp > p2BeforeBond, '絆の首輪保有者が味方の攻撃に呼応してHP回復すること');

    // 陽炎のマント（回避時ゲージ+2＆次攻撃会心威力+3%×最大3重複）
    const dodgeRun = battleMod.createRunState(
      [{ clientId: 'MR-1', name: '回避士', jobId: 'archer', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const dp = dodgeRun.players[0];
    dp.relics.relic_mirage_mantle = 2; // +4 gauge, +6% crit dmg / evade
    dp.gauge = 20;
    dp.baseEvadeRate = 0.85;
    const dEnemy = dodgeRun.enemies[0];
    dEnemy.baseAccuracy = 0.5;
    dodgeRun.activeUnitId = dEnemy.id;
    dEnemy.gauge = 100;
    Math.random = () => 0.01; // effectiveEvade = 0.85 -> 0.01 < 0.85 -> 回避確定
    battleMod.executeEnemyTurn(dodgeRun);
    assert.equal(dp.mirageDodgeStacks, 1, '陽炎のマントで回避スタックが+1されること');
    assert.ok(Math.abs(dp.mirageCritDmgBonus - 0.06) < 0.001, '陽炎のマント×2で会心威力+6%が蓄積されること');
    assert.ok(dp.gauge >= 24, '陽炎のマント×2で回避時にゲージが+4進むこと');

    // 棘の聖印（防御／無敵被弾時に攻撃敵へ最大HP×6%固定ダメージ反撃）
    const thornRun = battleMod.createRunState(
      [{ clientId: 'TH-1', name: '棘騎士', jobId: 'aegisknight', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const tp = thornRun.players[0];
    tp.relics.relic_thorn_seal = 2; // 12% maxHP fixed counter
    tp.baseEvadeRate = 0;
    tp.buffs = [{ type: 'invincible_taunt', name: '挑発＆無敵', taunt: true, invincible: true, turns: 1 }];
    const tEnemy = thornRun.enemies[0];
    tEnemy.hp = 1000;
    tEnemy.maxHp = 1000;
    tEnemy.enemyKey = 'goblin';
    thornRun.activeUnitId = tEnemy.id;
    tEnemy.gauge = 100;
    Math.random = () => 0.9;
    battleMod.executeEnemyTurn(thornRun);
    const expectedThornDmg = Math.round(battleMod.getEffectiveStats(tp).maxHp * 0.12);
    assert.equal(
      tEnemy.hp,
      1000 - expectedThornDmg,
      `棘の聖印×2で無敵被弾時に敵へ最大HP12%(${expectedThornDmg})固定反撃すること`
    );

    // 3層食いしばり優先順（1:狂戦士固有 -> 2:身代わりの藁人形 -> 3:背水の護符）
    const gutsRun = battleMod.createRunState(
      [{ clientId: 'GT-1', name: '不屈狂戦士', jobId: 'berserker', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const gp = gutsRun.players[0];
    gp.baseEvadeRate = 0;
    gp.buffs = [];
    gp.relics.relic_straw_doll = 2; // HP1 + gauge +20
    gp.relics.relic_last_stand_charm = 1; // HP1% + invincible_shield
    const gEnemy = gutsRun.enemies[0];
    gEnemy.enemyKey = 'goblin';
    gEnemy.baseAtk = 99999;
    gEnemy.baseAccuracy = 2.0;
    Math.random = () => 0.9;

    // 1回目の致死被弾: 狂戦士固有パッシブ『不屈の闘志』
    gp.hp = 10;
    gp.gauge = 10;
    gutsRun.activeUnitId = gEnemy.id;
    gEnemy.gauge = 100;
    battleMod.executeEnemyTurn(gutsRun);
    assert.equal(gp.alive, true, '1回目は狂戦士パッシブで生存すること');
    assert.equal(gp.hp, 1, '1回目はHP1で食いしばること');
    assert.equal(gp.berserkerGutsUsed, true);
    assert.equal(gp.strawDollGutsUsed, false);

    // 2回目の致死被弾: 身代わりの藁人形（HP1 + ゲージ+20）
    gp.gauge = 10;
    gutsRun.activeUnitId = gEnemy.id;
    gEnemy.gauge = 100;
    battleMod.executeEnemyTurn(gutsRun);
    assert.equal(gp.alive, true, '2回目は身代わりの藁人形で生存すること');
    assert.equal(gp.hp, 1);
    assert.equal(gp.strawDollGutsUsed, true);
    assert.ok(gp.gauge >= 30, `身代わりの藁人形×2でゲージが+20進むこと (got ${gp.gauge})`);
    assert.equal(gp.lastStandUsed, false);

    // 3回目の致死被弾: 背水の護符（HP1% + 次行動まで無敵）
    gutsRun.activeUnitId = gEnemy.id;
    gEnemy.gauge = 100;
    battleMod.executeEnemyTurn(gutsRun);
    assert.equal(gp.alive, true, '3回目は背水の護符で生存すること');
    assert.equal(gp.lastStandUsed, true);
    assert.ok(gp.buffs.some((b) => b.type === 'invincible_shield' && b.invincible), '背水の護符で無敵バフが付与されること');

    // 4回目の被弾は無敵で0ダメージ！
    const hpDuringInv = gp.hp;
    gutsRun.activeUnitId = gEnemy.id;
    gEnemy.gauge = 100;
    battleMod.executeEnemyTurn(gutsRun);
    assert.equal(gp.hp, hpDuringInv, '背水の護符の無敵中は被ダメージ0であること');

    // 51-3. 誕生石の指輪12種の発動＆全12種コンプリート『十二の星環』（通常攻撃全体化＋実績解放）
    Math.random = () => 0.01; // ムーンストーン(10%)・サファイア(5%)も確実に発動
    const ringRun = battleMod.createRunState(
      [{ clientId: 'RING-1', name: '星環騎士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      Object.keys(dataMod.RELICS),
      {},
      'normal'
    );
    battleMod.setupFloorBattle(ringRun, 2); // 敵2体
    const rp = ringRun.players[0];
    rp.buffs = [{ type: 'spd_down', name: '鈍足デバフ', value: 0.2, isDebuff: true, turns: 3 }];
    rp.cooldowns = { delay_strike: 2 };
    for (const rId of dataMod.BIRTHSTONE_RING_IDS) {
      rp.relics[rId] = 1;
    }
    assert.equal(battleMod.getBirthstoneRingCount(rp), 12);
    assert.equal(battleMod.hasCompletedBirthstoneRings(rp), true);
    const effSlash = battleMod.getEffectiveSkillForActor(rp, 'slash', ringRun);
    assert.equal(effSlash.targetType, 'enemy_all', '誕生石12種コンプリートで通常攻撃が全体化(enemy_all)すること');
    assert.equal(effSlash.isBirthstoneAoE, true);

    const preRingMaxHp = battleMod.getEffectiveStats(rp).maxHp;
    rp.hp = Math.round(preRingMaxHp * 0.5);
    const preRingHp = rp.hp;
    ringRun.enemies.forEach((e) => {
      e.hp = 5000;
      e.maxHp = 5000;
      e.baseEvadeRate = 0;
    });
    ringRun.activeUnitId = rp.id;
    rp.gauge = 100;
    const ringAtkRes = battleMod.executePlayerAction(ringRun, rp.clientId, 'slash', ringRun.enemies[0].id);
    assert.equal(ringAtkRes.ok, true);
    assert.ok(ringRun.enemies.every((e) => e.hp < 5000), '十二の星環の通常攻撃が敵全員に命中すること');
    assert.ok(rp.ringFloorBonus.hpPct >= 0.01, '1月ガーネット: 最大HP+1%が発動すること');
    assert.ok(rp.ringFloorBonus.debuffResist >= 0.03, '2月アメジスト: デバフ抵抗+3%が発動すること');
    assert.ok(rp.buffs.some((b) => b.buffKey === 'ring_aquamarine'), '3月アクアマリン: SPD+2%(3T)が発動すること');
    assert.ok(rp.buffs.some((b) => b.buffKey === 'ring_diamond'), '4月ダイヤモンド: 次手番まで被ダメ-2%が発動すること');
    assert.ok(rp.hp > preRingHp, '5月エメラルド: HP2%回復が発動すること');
    assert.equal(rp.cooldowns.delay_strike, 1, '6月ムーンストーン: 残りCTが-1Tされること');
    assert.ok(rp.ringFloorBonus.atkPct >= 0.02, '7月ルビー: ATK+2%が発動すること');
    assert.ok(rp.ringFloorBonus.accPct >= 0.02, '8月ペリドット: 命中+2%が発動すること');
    assert.equal(rp.buffs.some((b) => b.type === 'spd_down'), false, '9月サファイア: デバフが解除されること');
    assert.ok(rp.ringFloorBonus.critPct >= 0.02, '10月オパール: 会心+2%が発動すること');
    assert.ok(rp.ringFloorBonus.nextSpecialDmgPct >= 0.02, '11月トパーズ: 次特殊スキルダメ+2%が蓄積されること');
    assert.ok(rp.ringFloorBonus.chargeDmgRed >= 0.03, '12月ターコイズ: 強撃被ダメ軽減-3%が発動すること');

    // 実績『十二の星環』解放＆報酬魔石50検証
    const prevSave = storageMod.loadSaveData();
    const gemsBeforeAch = prevSave.gems;
    const achRes = storageMod.recordStatsAndCheckUnlocks({ birthstoneCompletes: 1 });
    assert.ok(
      achRes.newlyUnlocked.some((a) => a.id === 'ach_twelve_star_rings' && a.rewardGems === 50),
      '実績『十二の星環』が解放され報酬魔石50を獲得すること'
    );
    assert.ok(achRes.save.gems >= gemsBeforeAch + 50);

    // 51-4. ガーネットのペンダント（1T詠唱・召喚士は無詠唱で通常カーバンクルとは別枠召喚・再共鳴はガーネットのカーバンクルのみ対象・階層跨ぎ維持・説明文修正）
    assert.equal(
      dataMod.CONSUMABLE_ITEMS.garnet_pendant.description.includes('（他ジョブは'),
      false,
      'ガーネットのペンダント説明文が（他ジョブは）から始まらないこと'
    );
    assert.ok(
      dataMod.CONSUMABLE_ITEMS.garnet_pendant.description.includes('1Tの詠唱後、召喚士は詠唱せず'),
      'ガーネットのペンダント説明文が自然な詠唱表記へ修正されていること'
    );
    const v110ReleaseNote = dataMod.RELEASE_NOTES.find((n) => n.version === '1.1.0');
    assert.ok(v110ReleaseNote, 'v1.1.0 更新履歴が存在すること');
    assert.equal(
      v110ReleaseNote.items.some((s) => s.includes('（他ジョブは')),
      false,
      'v1.1.0 更新履歴に（他ジョブは）の表現が残っていないこと'
    );
    assert.ok(
      v110ReleaseNote.items.some((s) => s.includes('1Tの詠唱後、召喚士は詠唱せず')),
      'v1.1.0 更新履歴に修正後のガーネットのペンダント表記が含まれること'
    );

    Math.random = () => 0.5;
    const pendRun = battleMod.createRunState(
      [
        { clientId: 'PD-SW', name: 'ペンダント剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
        { clientId: 'PD-SM', name: 'ペンダント召喚士', jobId: 'summoner', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      ],
      [],
      {},
      'normal'
    );
    const pSw = pendRun.players.find((p) => p.clientId === 'PD-SW');
    const pSm = pendRun.players.find((p) => p.clientId === 'PD-SM');
    pSw.items.garnet_pendant = 2;
    pSm.items.garnet_pendant = 2;
    // 他ジョブ（剣士）は1T詠唱開始
    pendRun.activeUnitId = pSw.id;
    pSw.gauge = 100;
    const swUse1 = battleMod.useBattleConsumable(pendRun, pSw.clientId, 'garnet_pendant', pSw.id);
    assert.equal(swUse1.ok, true);
    assert.equal(swUse1.castingStarted, true, '他ジョブのガーネットのペンダントは1T詠唱開始になること');
    assert.equal(pSw.pendingCast?.itemId, 'garnet_pendant');
    // 詠唱完了実行 -> pendant_carbuncle 出現（階層跨ぎ維持）
    pendRun.activeUnitId = pSw.id;
    pSw.gauge = 100;
    battleMod.executePendingCastTurn(pendRun);
    const swCarb = pendRun.players.find((p) => p.isSummon && p.ownerId === pSw.id && p.summonKey === 'pendant_carbuncle');
    assert.ok(swCarb && swCarb.persistAcrossFloors === true, '詠唱完了で階層跨ぎ維持のカーバンクル(魔導)が召喚されること');

    // 召喚士は通常のカーバンクルを連れた状態で無詠唱発動 -> 別枠でもう1体カーバンクル(魔導)が出現すること
    const smCarb = pendRun.players.find((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'carbuncle');
    assert.ok(smCarb, '召喚士は開幕カーバンクルを連れていること');
    assert.ok(
      dataMod.SUMMONS.carbuncle.hpScale > dataMod.SUMMONS.pendant_carbuncle.hpScale &&
        dataMod.SUMMONS.carbuncle.atkScale > dataMod.SUMMONS.pendant_carbuncle.atkScale &&
        dataMod.SUMMONS.carbuncle.healRatio > dataMod.SUMMONS.pendant_carbuncle.healRatio,
      '召喚士のカーバンクルがペンダント版より高性能であること'
    );
    smCarb.hp = 1;
    pendRun.activeUnitId = pSm.id;
    pSm.gauge = 100;
    const smUse1 = battleMod.useBattleConsumable(pendRun, pSm.clientId, 'garnet_pendant', pSm.id);
    assert.equal(smUse1.ok, true);
    assert.equal(Boolean(smUse1.castingStarted), false, '召喚士はガーネットのペンダントを無詠唱で即発動できること');
    assert.equal(Boolean(smUse1.refreshed), false, 'ペンダントのカーバンクル未召喚時は再共鳴ではなく新規召喚になること');
    const smPendantCarb = pendRun.players.find(
      (p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'pendant_carbuncle'
    );
    assert.ok(smPendantCarb && smPendantCarb.alive, '召喚士は自身のカーバンクルとは別枠でカーバンクル(魔導)をもう1体召喚できること');
    assert.equal(smCarb.hp, 1, '1回目使用時は通常カーバンクルにバフや全快がかからないこと');
    assert.equal(
      smCarb.buffs.some((b) => b.buffKey === 'garnet_resonate'),
      false,
      '通常カーバンクルにはガーネット共鳴バフが付かないこと'
    );

    // 召喚済みの状態で同アイテムを再使用 -> ガーネットのカーバンクルのみ再共鳴（HP全快＋即行動＋3T ATK+35%）
    smPendantCarb.hp = 1;
    const smUse2 = battleMod.useBattleConsumable(pendRun, pSm.clientId, 'garnet_pendant', pSm.id);
    assert.equal(smUse2.ok, true);
    assert.equal(Boolean(smUse2.castingStarted), false, '2回目も召喚士は無詠唱で即発動できること');
    assert.equal(smUse2.refreshed, true, 'ペンダントのカーバンクル召喚済み時は再共鳴になること');
    assert.equal(smPendantCarb.hp, smPendantCarb.maxHp, '再共鳴でガーネットのカーバンクルがHP全快すること');
    assert.equal(smPendantCarb.freeTurnActive, true, '再共鳴でガーネットのカーバンクルに即行動フラグが立つこと');
    assert.ok(
      smPendantCarb.buffs.some((b) => b.buffKey === 'garnet_resonate' && b.turns === 3 && b.value === 0.35),
      '再共鳴でガーネットのカーバンクルに3T ATK+35%が付与されること'
    );
    assert.equal(smCarb.hp, 1, '再共鳴時も召喚士自身の通常カーバンクルは対象外であること');
    assert.equal(
      smCarb.buffs.some((b) => b.buffKey === 'garnet_resonate'),
      false,
      '再共鳴時も通常カーバンクルにはガーネット共鳴バフが付かないこと'
    );

    // 召喚士が通常召喚（イフリート）を追加してもペンダントのカーバンクルが上限で押し出されないこと
    const ifritPreviewWithPendant = battleMod.getEffectiveSkillForActor(pSm, 'summon_ifrit', pendRun);
    assert.equal(
      ifritPreviewWithPendant.category.includes('入替召喚'),
      false,
      '通常カーバンクル1体＋ペンダント版1体の状態ではイフリートが入替召喚にならないこと'
    );
    pendRun.activeUnitId = pSm.id;
    pSm.gauge = 100;
    pSm.hp = pSm.maxHp;
    battleMod.executePlayerAction(pendRun, pSm.clientId, 'summon_ifrit', pendRun.enemies[0].id);
    pendRun.activeUnitId = pSm.id;
    pSm.gauge = 100;
    battleMod.executePendingCastTurn(pendRun);
    assert.ok(
      pendRun.players.some((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'pendant_carbuncle' && p.alive) &&
        pendRun.players.some((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'carbuncle' && p.alive) &&
        pendRun.players.some((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'ifrit' && p.alive),
      'ペンダント版は別枠のため通常カーバンクル・イフリート・カーバンクル(魔導)の3体が同時共存できること'
    );

    // 階層を跨いでも剣士・召喚士双方のペンダントのカーバンクルが維持され、召喚士は通常カーバンクルも開幕召喚されること
    battleMod.setupFloorBattle(pendRun, 2);
    const swCarbFloor2 = pendRun.players.find((p) => p.isSummon && p.ownerId === pSw.id && p.summonKey === 'pendant_carbuncle');
    assert.ok(swCarbFloor2 && swCarbFloor2.alive, '剣士のガーネットのペンダントのカーバンクルが次階層へ引き継がれること');
    const smPendantFloor2 = pendRun.players.find((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'pendant_carbuncle');
    const smNormalFloor2 = pendRun.players.find((p) => p.isSummon && p.ownerId === pSm.id && p.summonKey === 'carbuncle');
    assert.ok(smPendantFloor2 && smPendantFloor2.alive, '召喚士のガーネットのペンダントのカーバンクルも次階層へ引き継がれること');
    assert.ok(smNormalFloor2 && smNormalFloor2.alive, '次階層でも召喚士自身の通常カーバンクルが別枠で自動召喚されること');

    // 51-5. カウンター型エネミー（攻撃した相手へ確実に反撃） ＆ 召喚・増援型エネミー ＆ 階層別敵数スケーリング ＆ 10層ごとボス更新履歴
    assert.equal(dataMod.GAME_CONFIG.BOSS_INTERVAL, 10, 'GAME_CONFIG.BOSS_INTERVAL が10であること');
    for (const d of Object.values(dataMod.DIFFICULTIES)) {
      assert.equal(d.bossInterval, 10, `難易度 ${d.id} の bossInterval が10であること`);
    }
    const v110NoteForBoss = dataMod.RELEASE_NOTES.find((n) => n.version === '1.1.0');
    assert.ok(
      v110NoteForBoss && v110NoteForBoss.items.some((s) => s.includes('ボス戦') && s.includes('10層ごと')),
      'v1.1.0 更新履歴にボス戦10層ごと変更が記載されていること'
    );
    assert.ok(dataMod.FLOOR_ENCOUNTERS[1].every((pat) => pat.length <= 2), '1Fは最大2体以下であること');
    assert.ok(dataMod.FLOOR_ENCOUNTERS.deep.every((pat) => pat.length === 3), 'deep(5〜9F)は3体編成であること');
    assert.ok(dataMod.FLOOR_ENCOUNTERS.abyss.every((pat) => pat.length === 4), 'abyss(10F〜)は4体編成であること');

    const aiRun = battleMod.createRunState(
      [
        { clientId: 'AI-1', name: '検証暗殺者', jobId: 'shadowrunner', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
        { clientId: 'AI-2', name: '検証騎士', jobId: 'aegisknight', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
        { clientId: 'AI-3', name: '検証召喚士', jobId: 'summoner', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } },
      ],
      [],
      {},
      'normal'
    );
    const aHero = aiRun.players.find((p) => p.clientId === 'AI-1');
    const aKnight = aiRun.players.find((p) => p.clientId === 'AI-2');
    const aSummon = aiRun.players.find((p) => p.isSummon && p.ownerId === aiRun.players.find((x) => x.clientId === 'AI-3').id);
    for (const u of [aHero, aKnight, aSummon]) {
      u.baseEvadeRate = 0;
      u.baseAccuracy = 2.0;
      u.hp = 500;
      u.maxHp = 500;
    }
    // 騎士が挑発バフを持っていても、暗殺者が攻撃したときの反撃は暗殺者本人に返ること
    aKnight.buffs.push({ type: 'invincible_taunt', name: '聖盾挑発', taunt: true, turns: 2 });
    aiRun.enemies = [
      {
        id: 'E-THORN',
        enemyKey: 'thorn_knight',
        name: '棘の騎士',
        icon: '🥀',
        side: 'enemy',
        isBoss: false,
        hp: 2000,
        maxHp: 2000,
        baseAtk: 30,
        baseSpd: 20,
        baseEvadeRate: 0,
        baseAccuracy: 2.0,
        gauge: 100,
        alive: true,
        isCharging: false,
        counterStance: false,
        delayStacks: 0,
        buffs: [],
        aiTurnCount: 0,
      },
      {
        id: 'E-GSUM',
        enemyKey: 'goblin_summoner',
        name: 'ゴブリン召喚師',
        icon: '🧙',
        side: 'enemy',
        isBoss: false,
        hp: 2000,
        maxHp: 2000,
        baseAtk: 20,
        baseSpd: 20,
        baseEvadeRate: 0,
        baseAccuracy: 1.0,
        gauge: 100,
        alive: true,
        isCharging: false,
        counterStance: false,
        delayStacks: 0,
        buffs: [],
        aiTurnCount: 0,
      },
    ];
    // 棘の騎士 1T目 -> 反撃態勢 ON
    aiRun.activeUnitId = 'E-THORN';
    battleMod.executeEnemyTurn(aiRun);
    assert.equal(aiRun.enemies[0].counterStance, true, '棘の騎士が1T目に反撃態勢へ入ること');
    // 暗殺者が直接攻撃 -> 挑発騎士や召喚獣ではなく攻撃した暗殺者本人へ反撃すること
    const hpBeforeCounter = aHero.hp;
    const knightHpBefore = aKnight.hp;
    const summonHpBefore = aSummon.hp;
    aiRun.activeUnitId = aHero.id;
    aHero.gauge = 100;
    const counterActRes = battleMod.executePlayerAction(aiRun, aHero.clientId, 'twin_fang', 'E-THORN');
    assert.ok(aHero.hp < hpBeforeCounter, '反撃態勢中の敵へ直接攻撃すると攻撃した本人へ反撃ダメージが返ること');
    assert.equal(aKnight.hp, knightHpBefore, '攻撃していない挑発騎士には反撃が飛ばないこと');
    assert.equal(aSummon.hp, summonHpBefore, '攻撃していない召喚獣には反撃が飛ばないこと');
    const cImp = counterActRes.event.impacts.find((i) => i.counterHit);
    assert.ok(
      cImp && cImp.targetId === aHero.id && cImp.counterById === 'E-THORN',
      '反撃インパクトに攻撃者 targetId と反撃元 counterById が記録されること'
    );
    // 召喚獣が直接攻撃 -> 攻撃した召喚獣本人へ反撃すること
    const heroHpAfter1 = aHero.hp;
    aiRun.enemies[1].alive = false;
    aiRun.enemies[1].hp = 0; // 召喚獣が確実に棘の騎士を攻撃するようにする
    aiRun.activeUnitId = aSummon.id;
    aSummon.gauge = 100;
    battleMod.executeSummonTurn(aiRun);
    assert.ok(aSummon.hp < summonHpBefore, '召喚獣が攻撃したときは召喚獣本人へ反撃が返ること');
    assert.equal(aHero.hp, heroHpAfter1, '召喚獣の攻撃に対する反撃が他メンバーへ飛ばないこと');
    aiRun.enemies[1].alive = true;
    aiRun.enemies[1].hp = 2000;
    // ゴブリン召喚師 1T目 -> ゴブリン子分を増援召喚
    const countBeforeSummon = aiRun.enemies.length;
    aiRun.activeUnitId = 'E-GSUM';
    aiRun.enemies[1].gauge = 100;
    battleMod.executeEnemyTurn(aiRun);
    assert.equal(aiRun.enemies.length, countBeforeSummon + 1, 'ゴブリン召喚師がゴブリン子分を増援召喚すること');
    assert.equal(aiRun.enemies[aiRun.enemies.length - 1].enemyKey, 'goblin_minion');

    // 51-6. 6ジョブ調整（魔術師遅延貫通50% / 奇術師ミミック被ダメ-40%・ヘイトUP・複製+20% / 狂戦士ギガクラッシュ撃破25%回復 / 司祭ホーリーレイ超過HP強化）
    // 魔術師遅延耐性50%貫通
    const pierceRes = battleMod.computeDecayedDelay(100, 4, 0.50);
    assert.equal(pierceRes.resisted, false, '遅延耐性MAX(stack 4)でも50%貫通時は無効化されないこと');
    assert.equal(pierceRes.appliedDelay, 50, '遅延耐性MAX(0%)に対して50%貫通で50%通ること');

    // 奇術師ミミック（被ダメ-40%・ヘイトUP・複製技威力+20%）
    assert.equal(dataMod.SKILLS.arcana_mimic.selfBuff.dmgReduction, 0.40, 'アルカナ・ミミック待機中の被ダメ軽減が40%であること');
    assert.ok((dataMod.SKILLS.arcana_mimic.selfBuff.tauntWeightBonus || 0) >= 4, 'アルカナ・ミミック待機中にヘイトUPが付与されること');
    const mimicRun = battleMod.createRunState(
      [{ clientId: 'TR-M', name: '鏡奇術師', jobId: 'trickster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const tr = mimicRun.players[0];
    tr.baseEvadeRate = 0;
    mimicRun.activeUnitId = tr.id;
    tr.gauge = 100;
    battleMod.executePlayerAction(mimicRun, tr.clientId, 'arcana_mimic', tr.id);
    const mEnemy = mimicRun.enemies[0];
    mEnemy.enemyKey = 'goblin'; // power 1.0 -> boosted 1.2
    mEnemy.baseAccuracy = 2.0;
    mimicRun.activeUnitId = mEnemy.id;
    mEnemy.gauge = 100;
    battleMod.executeEnemyTurn(mimicRun);
    assert.ok(tr.copiedSkill && Math.abs(tr.copiedSkill.power - 1.2) < 0.01, `複製した技の威力が+20%強化(1.20)されること (got ${tr.copiedSkill?.power})`);

    // 狂戦士 ギガクラッシュ撃破時 HP 25% 吸収
    const bzRun = battleMod.createRunState(
      [{ clientId: 'BZ-K', name: '吸収狂戦士', jobId: 'berserker', upgrades: { hp: 0, atk: 5, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const bz = bzRun.players[0];
    bz.hp = Math.round(bz.maxHp * 0.4);
    const bzHpBefore = bz.hp;
    bzRun.enemies[0].hp = 1;
    bzRun.enemies[0].baseEvadeRate = 0;
    bzRun.activeUnitId = bz.id;
    bz.gauge = 100;
    battleMod.executePlayerAction(bzRun, bz.clientId, 'giga_crush', bzRun.enemies[0].id);
    assert.ok(bz.hp >= bzHpBefore + Math.round(bz.maxHp * 0.24), 'ギガクラッシュ撃破時に最大HPの25%が吸収回復されること');

    // 司祭 ホーリーレイ 超過HP(150%)時に威力+60%
    const prRun = battleMod.createRunState(
      [{ clientId: 'PR-O', name: '光撃司祭', jobId: 'saintpriest', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
      [],
      {},
      'normal'
    );
    const pr = prRun.players[0];
    pr.baseAtk = 100;
    pr.rawBaseCritRate = 0;
    pr.baseCritRate = 0;
    pr.buffs = [];
    const prE = prRun.enemies[0];
    prE.hp = 50000;
    prE.maxHp = 50000;
    prE.baseEvadeRate = 0;
    Math.random = () => 0.5;
    pr.hp = pr.maxHp; // 100% HP
    prRun.activeUnitId = pr.id;
    pr.gauge = 100;
    const normalRay = battleMod.executePlayerAction(prRun, pr.clientId, 'holy_ray', prE.id);
    const normalDmg = normalRay.event.impacts[0].damage;

    pr.hp = Math.round(pr.maxHp * 1.5); // 150% オーバーヒール
    prRun.activeUnitId = pr.id;
    pr.gauge = 100;
    const overRay = battleMod.executePlayerAction(prRun, pr.clientId, 'holy_ray', prE.id);
    const overDmg = overRay.event.impacts[0].damage;
    assert.ok(
      overDmg >= Math.round(normalDmg * 1.55),
      `150%オーバーヒール時のホーリーレイ威力(${overDmg})が通常時(${normalDmg})より約+60%上昇すること`
    );

    // 51-7. UI・レイアウト・PWA（フローティング縦積み上げ・PC 2カラム・更新履歴）
    assert.ok(css.includes('--pop-stack: 0;'), 'CSSに --pop-stack 変数が定義されていること');
    assert.ok(css.includes('margin-top: calc(var(--pop-stack, 0) * -26px)'), 'フローティング表示が縦オフセット積み上げされること');
    assert.ok(css.includes('@media (min-width: 820px), (orientation: landscape) and (min-width: 560px)') && css.includes('grid-template-columns: minmax(0, 1.18fr) minmax(380px, 0.82fr)'), 'ワイド・横画面＆PC向け2カラム戦闘レイアウトが定義されていること');
    assert.ok(appJs.includes('dataset.popLane') && appJs.includes("'--pop-stack'"), 'app.jsのspawnFloatingTextがレーン別縦積み上げを行うこと');
    assert.ok(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').includes("SW_VERSION = '1.1.7'"), 'sw.js のバージョンが 1.1.7 であること');
    const v110NoteCheck = dataMod.RELEASE_NOTES.find((n) => n.version === '1.1.0');
    assert.ok(v110NoteCheck, 'v1.1.0 の更新履歴が存在すること');
    assert.equal(
      v110NoteCheck.title,
      '大型アップデート：新レリック23種・新エネミー・ジョブ＆UI刷新',
      'v1.1.0のアップデートタイトルが指定文言であること'
    );
    assert.equal(
      v110NoteCheck.items.some((s) => s.includes('誕生石') || s.includes('十二の星環')),
      false,
      'v1.1.0の更新履歴に誕生石や十二の星環の記載が含まれないこと'
    );
    assert.equal(
      v110NoteCheck.items[0],
      '新レリック11種（残光の懐中時計・静寂のロザリオ・即興のダイス・諸刃の契り・背水の護符・猛毒の触媒・陽炎のマント・棘の聖印・絆の首輪・戦友の狼煙・身代わりの藁人形）と、通常スキル発動ごとに多彩な効果を得る指輪シリーズ12種を追加しました（既存「剛力のルビー」は「剛力の腕輪」へ改名）',
      'v1.1.0の更新履歴1項目目が指定文言であること'
    );
    for (const rId of dataMod.BIRTHSTONE_RING_IDS) {
      assert.equal(
        dataMod.RELICS[rId].description.includes('誕生石'),
        false,
        `指輪レリック ${rId} の説明文に誕生石の記載が含まれないこと`
      );
    }
    assert.equal(appJs.includes('ring-progress-chip'), false, '戦闘中バフパネルに誕生石所持数チップが表示されないこと');
    assert.equal(css.includes('.ring-progress-chip'), false, '未使用の ring-progress-chip CSS が削除されていること');
  } finally {
    Math.random = origRandom;
  }
}

// 52. v1.1.1 マルチプレイ元キャラ復帰・追いつきレリック2回獲得・ソロ中ルーム開放 総合検証
{
  const networkMod = await import(pathToFileURL(path.join(ROOT, 'js/network.js')).href);

  // 52-1. 永続クライアントID & 直近ルームセッション保存
  localStorage.clear();
  sessionStorage.clear();
  const deviceId1 = storageMod.getPersistentClientId(false);
  const deviceId2 = storageMod.getPersistentClientId(false);
  assert.ok(deviceId1.startsWith('D-'), '永続クライアントIDが D- 接頭辞で発行されること');
  assert.equal(deviceId1, deviceId2, '永続クライアントIDが再読込後も安定すること');

  const guestTabId = storageMod.getPersistentClientId(true);
  assert.notEqual(guestTabId, deviceId1, '2窓テストタブでは永続IDではなくセッション独立IDが使われること');

  storageMod.saveLastRoomSession('ab12cd34', 'C-OLDGUEST', 'RUN-999');
  const loadedRoom = storageMod.loadLastRoomSession('AB12CD34');
  assert.ok(loadedRoom && loadedRoom.clientId === 'C-OLDGUEST' && loadedRoom.runId === 'RUN-999', '直近ルームセッションが大文字小文字非依存で復元できること');
  assert.equal(storageMod.loadLastRoomSession('OTHER999'), null, '別ルームIDでは一致しないこと');
  storageMod.clearLastRoomSession('OTHER999');
  assert.ok(storageMod.loadLastRoomSession('AB12CD34'), '別ルームIDでのクリアは対象セッションを消さないこと');
  storageMod.clearLastRoomSession('AB12CD34');
  assert.equal(storageMod.loadLastRoomSession('AB12CD34'), null, '一致ルームIDでセッションをクリアできること');

  // 52-2. findRejoinParticipantIndex & remapClientIdInRunState & NetworkManager.detachGuestConnection
  const mockParts = [
    { clientId: 'H-1', deviceClientId: 'D-HOST', isHost: true, disconnected: false },
    { clientId: 'G-OLD', deviceClientId: 'D-GUEST1', isHost: false, disconnected: true },
    { clientId: 'G-ACTIVE', deviceClientId: 'D-GUEST2', isHost: false, disconnected: false },
  ];
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-ACTIVE', deviceClientId: 'D-OTHER', isInDungeon: true }),
    2,
    '完全一致する clientId が最優先でマッチすること'
  );
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-NEW', resumeClientId: 'G-OLD', deviceClientId: 'D-OTHER', isInDungeon: true }),
    1,
    'resumeClientId 一致で抜けたゲスト枠にマッチすること'
  );
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-NEW2', resumeClientId: 'H-1', deviceClientId: 'D-HOST', isInDungeon: true }),
    -1,
    'ホスト枠は resumeClientId / deviceClientId で誤乗っ取りされないこと'
  );
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-NEW3', deviceClientId: 'D-GUEST1', isInDungeon: true }),
    1,
    '切断済みゲスト枠に永続 deviceClientId で復帰マッチすること'
  );
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-NEW4', deviceClientId: 'D-GUEST2', isInDungeon: true, isGuestTestTab: false }),
    2,
    'ラン中にWebRTC切断検知前の即再接続でも非テストタブなら deviceClientId で元キャラ復帰できること'
  );
  assert.equal(
    battleMod.findRejoinParticipantIndex(mockParts, { clientId: 'G-NEW5', deviceClientId: 'D-GUEST2', isInDungeon: true, isGuestTestTab: true }),
    -1,
    '2窓テストタブでは非切断のアクティブ枠へ誤合流しないこと'
  );

  // remapClientIdInRunState が召喚の ownerClientId・追いつきマップ・イベントIDまで漏れなく付け替えること
  const allUnlocks = dataMod.getInitialUnlockedIds();
  const hProf = { clientId: 'HOST-1', name: 'ホスト', avatar: '🛡️', jobId: 'aegisknight', unlockedIds: allUnlocks, upgrades: { hp: 20, atk: 5, spd: 5, luck: 0 } };
  const gProf = { clientId: 'GUEST-OLD', name: '召喚ゲスト', avatar: '🔮', jobId: 'summoner', unlockedIds: allUnlocks, upgrades: { hp: 20, atk: 5, spd: 5, luck: 0 } };
  const remapRun = battleMod.createRunState([hProf, gProf], allUnlocks, {}, 'normal');
  const summonUnit = remapRun.players.find((u) => u.isSummon);
  assert.ok(summonUnit, '召喚士のカーバンクルが生成されていること');
  remapRun.rewardPicksTotal = { 'HOST-1': 1, 'GUEST-OLD': 2 };
  remapRun.rewardPicksDone = { 'HOST-1': 0, 'GUEST-OLD': 1 };
  remapRun.rewardPickHistory = { 'HOST-1': [], 'GUEST-OLD': [{ kind: 'relic', id: 'rusty_dagger', name: '錆びた短剣', icon: '🗡️' }] };
  remapRun.lastActionEvent = { actorId: 'GUEST-OLD', actorClientId: 'GUEST-OLD', impacts: [] };
  remapRun.floorTransitionEvent = { heals: [{ id: 'GUEST-OLD', heal: 10 }] };

  const remapped = battleMod.remapClientIdInRunState(remapRun, 'GUEST-OLD', 'GUEST-NEW');
  assert.equal(remapped, remapRun, 'remapClientIdInRunState が更新済み state を返すこと');
  const remappedGuest = remapRun.players.find((u) => !u.isSummon && u.clientId === 'GUEST-NEW');
  assert.ok(remappedGuest && remappedGuest.id === 'GUEST-NEW', 'ゲストの clientId と id が新IDへ付け替わること');
  assert.equal(summonUnit.ownerId, 'GUEST-NEW', '召喚ユニットの ownerId が新IDへ付け替わること');
  assert.equal(summonUnit.ownerClientId, 'GUEST-NEW', '召喚ユニットの ownerClientId が新IDへ付け替わること');
  assert.equal(remapRun.rewardPicksTotal['GUEST-NEW'], 2, 'rewardPicksTotal のキーが新IDへ付け替わること');
  assert.equal(remapRun.rewardPicksDone['GUEST-NEW'], 1, 'rewardPicksDone のキーが新IDへ付け替わること');
  assert.equal(remapRun.rewardPickHistory['GUEST-NEW'].length, 1, 'rewardPickHistory のキーが新IDへ付け替わること');
  assert.equal(remapRun.lastActionEvent.actorClientId, 'GUEST-NEW', 'lastActionEvent.actorClientId が新IDへ付け替わること');
  assert.equal(remapRun.floorTransitionEvent.heals[0].id, 'GUEST-NEW', 'floorTransitionEvent.heals のIDが新IDへ付け替わること');

  // NetworkManager.detachGuestConnection が切断コールバックを発火させずに古い接続を切り離すこと
  let disconnectCalled = false;
  const fakeNet = new networkMod.NetworkManager({
    onGuestDisconnected: () => {
      disconnectCalled = true;
    },
  });
  fakeNet.role = 'host';
  let closedOld = false;
  const oldRawConn = { peer: 'peer-old-1' };
  fakeNet.peerToClientMap.set('peer-old-1', 'GUEST-OLD');
  fakeNet.guestConns.set('GUEST-OLD', {
    rawConn: oldRawConn,
    send: () => {},
    close: () => {
      closedOld = true;
      // 実際の PeerJS のように close() 時に on('close') ハンドラ相当が走っても切断通知が出ないこと
      const cid = fakeNet.peerToClientMap.get(oldRawConn.peer);
      if (cid && fakeNet.guestConns.get(cid)?.rawConn === oldRawConn) {
        fakeNet.callbacks.onGuestDisconnected?.(cid);
      }
    },
  });
  fakeNet.detachGuestConnection('GUEST-OLD');
  assert.equal(closedOld, true, 'detachGuestConnection が古いコネクションの close を呼ぶこと');
  assert.equal(disconnectCalled, false, 'detachGuestConnection では onGuestDisconnected が誤発火しないこと');
  assert.equal(fakeNet.guestConns.has('GUEST-OLD'), false, 'guestConns から古い clientId が削除されること');
  assert.equal(fakeNet.peerToClientMap.has('peer-old-1'), false, 'peerToClientMap から古い peerId が削除されること');

  // 52-3. 報酬受取数ベースの追いつき2回獲得ボーナス（レリック・追加スキル・消費アイテム含む）
  const origRand52 = Math.random;
  try {
    Math.random = () => 0.42;

    // 52-3a. ソロでは報酬受取数に関わらず常に1回 & 旧セーブ互換フォールバック検証
    const soloRun = battleMod.createRunState([hProf], allUnlocks, {}, 'normal');
    soloRun.players[0].rewardsReceivedCount = 3;
    assert.equal(battleMod.getPlayerRewardCount(soloRun.players[0]), 3, '報酬受取数が正しく取得できること');
    assert.equal(
      battleMod.getPlayerRewardCount({
        jobId: 'aegisknight',
        relics: { relic_power_ring: 2 },
        skills: [...dataMod.JOBS.aegisknight.starterSkills, 'heal_pulse'],
      }),
      3,
      'rewardsReceivedCount 未記録の旧セーブでもレリック＋追加スキル数へフォールバックすること'
    );
    soloRun.enemies.forEach((e) => { e.hp = 1; e.baseEvadeRate = 0; });
    soloRun.activeUnitId = soloRun.players[0].id;
    soloRun.players[0].gauge = 100;
    battleMod.executePlayerAction(soloRun, soloRun.players[0].clientId, 'shield_bash', soloRun.enemies[0].id);
    if (soloRun.phase !== 'reward') {
      for (const e of soloRun.enemies) {
        if (e.alive) {
          soloRun.activeUnitId = soloRun.players[0].id;
          soloRun.players[0].gauge = 100;
          battleMod.executePlayerAction(soloRun, soloRun.players[0].clientId, 'shield_bash', e.id);
        }
      }
    }
    assert.equal(soloRun.phase, 'reward', 'ソロで報酬フェーズへ遷移すること');
    assert.equal(soloRun.rewardPicksTotal[hProf.clientId], 1, 'ソロでは常に1回取得であること');

    // 52-3b. マルチプレイでホストがスキルや消費アイテムのみ受け取っていた（レリック0個・報酬受取3回）場合でも、
    // 報酬受取数0回の後発ゲストへ追いつき2回取得が付与されること
    const gProf2 = { clientId: 'GUEST-CATCHUP', name: '後発ゲスト', avatar: '⚔️', jobId: 'swordmaster', unlockedIds: allUnlocks, upgrades: { hp: 20, atk: 5, spd: 5, luck: 0 } };
    const multiRun = battleMod.createRunState([hProf, gProf2], allUnlocks, {}, 'normal');
    const hostUnit = multiRun.players.find((u) => u.clientId === hProf.clientId);
    const guestUnit = multiRun.players.find((u) => u.clientId === gProf2.clientId);
    hostUnit.relics = {}; // レリックは0個だがスキル・アイテム等で計3回報酬受取済み
    hostUnit.rewardsReceivedCount = 3;
    guestUnit.relics = {};
    guestUnit.rewardsReceivedCount = 0;
    multiRun.enemies = [multiRun.enemies[0]];
    multiRun.enemies[0].hp = 1;
    multiRun.enemies[0].baseEvadeRate = 0;
    multiRun.activeUnitId = hostUnit.id;
    hostUnit.gauge = 100;
    battleMod.executePlayerAction(multiRun, hostUnit.clientId, 'shield_bash', multiRun.enemies[0].id);
    assert.equal(multiRun.phase, 'reward', 'マルチ戦闘勝利で報酬フェーズへ遷移すること');
    assert.equal(multiRun.rewardPicksTotal[hostUnit.clientId], 1, '最大報酬受取者(ホスト)は通常1回取得であること');
    assert.equal(multiRun.rewardPicksTotal[guestUnit.clientId], 2, '報酬受取数が少ないゲストは追いつき2回取得になること');

    // ゲスト1回目選択（消費アイテムでも報酬受取数+1）→ まだ確定せず、2回目の追いつきレリック専用3択が提示される
    multiRun.rewardChoices[guestUnit.clientId][0] = {
      kind: 'consumable',
      id: 'potion',
      itemId: 'potion',
      quantity: 1,
      name: '消費アイテム：回復薬 ×1',
      icon: '🧪',
      rarity: 'common',
      description: 'HPを回復する',
    };
    const firstPick = battleMod.selectPlayerReward(multiRun, guestUnit.clientId, 0);
    assert.equal(firstPick.ok, true, '追いつき1回目選択（消費アイテム）が成功すること');
    assert.equal(firstPick.hasMorePicks, true, '1回目後に hasMorePicks: true が返ること');
    assert.equal(firstPick.picksDone, 1);
    assert.equal(firstPick.picksTotal, 2);
    assert.equal(battleMod.getPlayerRewardCount(guestUnit), 1, '消費アイテム取得でも報酬受取数が+1されること');
    assert.equal(Boolean(multiRun.rewardSelections[guestUnit.clientId]), false, '1回目直後はまだ rewardSelections が確定しないこと');
    const catchupOpts = multiRun.rewardChoices[guestUnit.clientId] || [];
    assert.equal(catchupOpts.length, 3, '2回目の追いつき選択肢が3択生成されること');
    assert.ok(catchupOpts.every((o) => o.kind === 'relic' && o.isCatchupRelic === true), '2回目の選択肢がすべて isCatchupRelic: true のレリックであること');

    // ホストが追加スキルを選択しても報酬受取数が+1され、ゲスト2回目が終わるまで次階層へ進まない
    multiRun.rewardChoices[hostUnit.clientId][0] = {
      kind: 'skill',
      id: 'heal_pulse',
      name: 'スキル習得：ヒールパルス',
      icon: '💚',
      rarity: 'uncommon',
      description: '回復スキル',
    };
    const hostPick = battleMod.selectPlayerReward(multiRun, hostUnit.clientId, 0);
    assert.equal(hostPick.ok, true);
    assert.equal(battleMod.getPlayerRewardCount(hostUnit), 4, '追加スキル取得でも報酬受取数が+1されること');
    assert.equal(hostPick.allSelected, false, 'ゲストの2回目未完了のうちは全員完了にならないこと');
    assert.equal(multiRun.phase, 'reward');

    // ゲスト2回目選択 → 完了して報酬受取数+2・次階層へ進む
    const guestRelicsBefore2nd = battleMod.getPlayerTotalRelicCount(guestUnit);
    const secondPick = battleMod.selectPlayerReward(multiRun, guestUnit.clientId, 0);
    assert.equal(secondPick.ok, true, '追いつき2回目選択が成功すること');
    assert.equal(secondPick.hasMorePicks, false, '2回目完了で hasMorePicks: false になること');
    assert.equal(secondPick.allSelected, true, '全員完了で次階層へ進むこと');
    assert.equal(battleMod.getPlayerRewardCount(guestUnit), 2, '2回選択完了で報酬受取数が計2になること');
    assert.equal(battleMod.getPlayerTotalRelicCount(guestUnit), guestRelicsBefore2nd + 1, '2回目の追いつき選択でレリックが確実に増えること');
    assert.equal(multiRun.floor, 2, '報酬完了後に2階層へ進行すること');

    // 52-3c. 報酬フェーズ中の途中参加 & 代理進行（2回分）で詰まらないこと
    const soloToMultiRun = battleMod.createRunState([hProf], allUnlocks, {}, 'normal');
    soloToMultiRun.players[0].rewardsReceivedCount = 2; // レリック0でも報酬2回受取済み
    soloToMultiRun.enemies = [soloToMultiRun.enemies[0]];
    soloToMultiRun.enemies[0].hp = 1;
    soloToMultiRun.enemies[0].baseEvadeRate = 0;
    soloToMultiRun.activeUnitId = soloToMultiRun.players[0].id;
    soloToMultiRun.players[0].gauge = 100;
    battleMod.executePlayerAction(soloToMultiRun, hProf.clientId, 'shield_bash', soloToMultiRun.enemies[0].id);
    assert.equal(soloToMultiRun.phase, 'reward');
    const lateJoinRes = battleMod.addLateJoinerToRun(soloToMultiRun, gProf2);
    assert.equal(lateJoinRes.ok, true, '報酬フェーズ中の途中参加が成功すること');
    assert.equal(soloToMultiRun.rewardPicksTotal[gProf2.clientId], 2, '報酬フェーズ中の途中参加者にも報酬受取数基準で追いつき2回が付与されること');

    // ホストが先に選択し、途中参加者が切断・代理進行になっても2回分が自動消化されて次階層へ進める
    battleMod.selectPlayerReward(soloToMultiRun, hProf.clientId, 0);
    soloToMultiRun.proxyClientIds = [gProf2.clientId];
    const proxyRes = battleMod.resolveProxyPendingPhases(soloToMultiRun, [gProf2.clientId]);
    assert.ok(proxyRes.resolvedCount >= 1 && proxyRes.resolvedClientIds.includes(gProf2.clientId), '代理進行が追いつき2回選択を完了すること');
    assert.equal(soloToMultiRun.floor, 2, '代理進行後に2階層へ進行して詰まらないこと');

    // 52-3d. レリック数に差があっても報酬受取数が同数（例：ホスト=追加スキル2回 / ゲスト=レリック2回）なら全員通常1回取得であること
    const tiedRun = battleMod.createRunState([hProf, gProf2], allUnlocks, {}, 'normal');
    tiedRun.players[0].relics = {};
    tiedRun.players[0].rewardsReceivedCount = 2; // スキルやアイテムで2回受取
    tiedRun.players[1].relics = { relic_swift_boots: 2 };
    tiedRun.players[1].rewardsReceivedCount = 2; // レリックで2回受取
    tiedRun.enemies = [tiedRun.enemies[0]];
    tiedRun.enemies[0].hp = 1;
    tiedRun.enemies[0].baseEvadeRate = 0;
    tiedRun.activeUnitId = tiedRun.players[0].id;
    tiedRun.players[0].gauge = 100;
    battleMod.executePlayerAction(tiedRun, hProf.clientId, 'shield_bash', tiedRun.enemies[0].id);
    assert.equal(tiedRun.phase, 'reward');
    assert.equal(tiedRun.rewardPicksTotal[hProf.clientId], 1, 'スキル・アイテム選択でレリック0でも報酬受取数が同数ならホストは通常1回取得');
    assert.equal(tiedRun.rewardPicksTotal[gProf2.clientId], 1, '報酬受取数が同数ならゲストも通常1回取得');
  } finally {
    Math.random = origRand52;
  }

  // 52-4. ソロ中ルーム開放・UI/プロトコル配線・SWキャッシュリビジョン・更新履歴・README検証
  assert.ok(htmlIds.has('btn-battle-open-room'), 'index.html にソロ中ルーム開放ボタン btn-battle-open-room があること');
  assert.ok(html.includes('B1F (ボス B10F)'), 'index.html の初期フロア表示がボスB10F基準の地下表記になっていること');
  assert.ok(appJs.includes('async function openRoomFromSoloRun()'), 'js/app.js に openRoomFromSoloRun 関数が実装されていること');
  assert.ok(appJs.includes("case 'RECLAIM_CONFIRMED':"), 'js/app.js に RECLAIM_CONFIRMED ハンドラが実装されていること');
  assert.ok(appJs.includes('net.detachGuestConnection(oldCid)'), 'js/app.js が元キャラ復帰時に古い接続を切り離すこと');
  assert.ok(appJs.includes('findRejoinParticipantIndex('), 'js/app.js が findRejoinParticipantIndex で復帰枠を判定すること');
  assert.ok(appJs.includes('getPersistentClientId(') && appJs.includes('saveLastRoomSession('), 'js/app.js が永続クライアントIDと直近ルームセッションを使用すること');
  assert.ok(appJs.includes('getPlayerRewardCount('), 'js/app.js が報酬受取数ヘルパーを使用すること');
  assert.ok(appJs.includes('CATCH-UP BONUS'), '報酬画面に追いつきボーナス表示が組み込まれていること');
  assert.ok(/const SW_CACHE_REV = '\d+';/.test(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8')), 'sw.js にキャッシュリビジョンが定義されていること');
  assert.ok(html.includes('🎯 命中率・回避率の詳しい仕様') && html.includes('高命中相殺') && html.includes('最低 <strong>10%</strong>'), 'ルールモーダルに命中率・回避率の詳細仕様が記載されていること');

  const v111Note = dataMod.RELEASE_NOTES.find((n) => n.version === '1.1.1');
  assert.ok(v111Note, 'v1.1.1 の更新履歴が存在すること');
  assert.ok(v111Note.items.some((s) => s.includes('離脱前のキャラクター')), 'v1.1.1 更新履歴に元キャラ復帰が記載されていること');
  assert.ok(v111Note.items.some((s) => s.includes('報酬受取数') && s.includes('追いつきボーナス')), 'v1.1.1 更新履歴に報酬受取数ベースの追いつきボーナスが記載されていること');
  assert.ok(v111Note.items.some((s) => s.includes('ルームを開く')), 'v1.1.1 更新履歴にソロ中ルーム開放が記載されていること');
  assert.ok(readme.includes('離脱前の元キャラクター') && readme.includes('報酬受取数') && readme.includes('追いつきボーナス') && readme.includes('ルームを開く'), 'README.md に v1.1.1 の3機能が記載されていること');
}

// 53. v1.1.2 召喚士カーバンクル維持・煙幕回避加算/高命中相殺・マルチ後方支援・ワイド＆横画面2カラム 総合検証
{
  const allUnlocks = dataMod.getInitialUnlockedIds();

  // 53-1. 召喚士の相棒カーバンクルは別枠で維持され、イフリート＋フェンリル＋ペンダント版と同時共存（計4体）できること
  const smProf = { clientId: 'SM-53', name: '召喚主', avatar: '🔮', jobId: 'summoner', unlockedIds: allUnlocks, upgrades: { hp: 20, atk: 10, spd: 5, luck: 0 } };
  const smRun = battleMod.createRunState([smProf], allUnlocks, {}, 'normal');
  const sm = smRun.players.find((u) => !u.isSummon);
  sm.items.garnet_pendant = 1;
  smRun.enemies.forEach((e) => { e.hp = 99999; e.maxHp = 99999; e.baseEvadeRate = 0; });

  // イフリート召喚
  smRun.activeUnitId = sm.id;
  sm.gauge = 100;
  sm.hp = sm.maxHp;
  battleMod.executePlayerAction(smRun, sm.clientId, 'summon_ifrit', smRun.enemies[0].id);
  smRun.activeUnitId = sm.id;
  sm.gauge = 100;
  battleMod.executePendingCastTurn(smRun);

  // フェンリル召喚
  smRun.activeUnitId = sm.id;
  sm.gauge = 100;
  sm.hp = sm.maxHp;
  battleMod.executePlayerAction(smRun, sm.clientId, 'summon_fenrir', smRun.enemies[0].id);
  smRun.activeUnitId = sm.id;
  sm.gauge = 100;
  battleMod.executePendingCastTurn(smRun);

  // ガーネットのペンダント召喚（無詠唱）
  smRun.activeUnitId = sm.id;
  sm.gauge = 100;
  battleMod.useBattleConsumable(smRun, sm.clientId, 'garnet_pendant', sm.id);

  const smSummons = smRun.players.filter((u) => u.isSummon && u.alive && u.ownerId === sm.id);
  assert.equal(smSummons.length, 4, `相棒カーバンクル・イフリート・フェンリル・ペンダント版の4体が同時共存すること (got ${smSummons.length})`);
  for (const key of ['carbuncle', 'ifrit', 'fenrir', 'pendant_carbuncle']) {
    assert.ok(smSummons.some((u) => u.summonKey === key), `召喚獣 ${key} が消えずに残っていること`);
  }

  // 更新履歴に「寂しいから」が含まれること
  const v112Note = dataMod.RELEASE_NOTES.find((r) => r.version === '1.1.2');
  assert.ok(v112Note, 'v1.1.2 の更新履歴が存在すること');
  assert.ok(v112Note.items.some((s) => s.includes('寂しいから') && s.includes('カーバンクル')), 'v1.1.2 更新履歴に「寂しいから」の記載があること');

  // 53-2. 暗殺者の煙幕は加算(base+buff+relic)され、敵命中低下＋90%超分のかすり軽減＆高命中相殺へ正しく反映されること
  const sinProf = { clientId: 'SIN-53', name: '暗殺検証', avatar: '🥷', jobId: 'shadowrunner', unlockedIds: allUnlocks, upgrades: { hp: 20, atk: 5, spd: 5, luck: 0 } };
  const evRun = battleMod.createRunState([sinProf], allUnlocks, {}, 'normal');
  battleMod.setupFloorBattle(evRun, 10);
  const sin = evRun.players[0];
  sin.hp = 9999;
  sin.maxHp = 9999;
  const boss = evRun.enemies[0];
  boss.baseAccuracy = 1.08;
  boss.baseEvadeRate = 0;
  boss.isCharging = false;
  boss.hp = 99999;
  boss.maxHp = 99999;

  evRun.activeUnitId = sin.id;
  sin.gauge = 100;
  battleMod.executePlayerAction(evRun, sin.clientId, 'smoke_guard', sin.id);
  const effSmoke = battleMod.getEffectiveStats(sin);
  assert.ok(Math.abs(effSmoke.evadeRate - 0.85) < 1e-6, `素60%+煙幕25%=85%であること (got ${effSmoke.evadeRate})`);
  assert.ok(Math.abs(effSmoke.rawEvadeRate - 0.85) < 1e-6, `素60%+煙幕25%が上書きされず加算で 0.85 になること (got ${effSmoke.rawEvadeRate})`);
  const effBossDebuffed = battleMod.getEffectiveStats(boss);
  assert.ok(Math.abs(effBossDebuffed.accuracy - 0.83) < 1e-6, `煙幕でボス命中が 1.08 - 0.25 = 0.83 になること (got ${effBossDebuffed.accuracy})`);

  // 陽炎のマント1個追加時もさらに加算され、90%超過分の半分がかすり軽減へ変換されること
  sin.relics.relic_phantom_cloak = 1; // +12% -> 0.97
  const effSmokeRelic = battleMod.getEffectiveStats(sin);
  assert.ok(Math.abs(effSmokeRelic.rawEvadeRate - 0.97) < 1e-6, `レリック+12%も加算され 0.97 になること (got ${effSmokeRelic.rawEvadeRate})`);
  assert.ok(Math.abs(effSmokeRelic.evadeRate - 0.90) < 1e-6, `表示上限は 0.90 にキャップされること (got ${effSmokeRelic.evadeRate})`);
  assert.ok(Math.abs(effSmokeRelic.evadeOverflowDmgRed - 0.035) < 1e-6, `超過0.07の50%がかすり軽減 0.035 になること (got ${effSmokeRelic.evadeOverflowDmgRed})`);

  // 煙幕で命中低下したボス(0.83)に対し、素+煙幕(0.85)で下限10%命中(=回避90%)になること
  assert.ok(Math.abs(battleMod.resolveHitChance(effBossDebuffed.accuracy, effSmoke.rawEvadeRate) - 0.10) < 1e-6, '煙幕発動時は高命中ボスに対しても被弾率10%(回避90%)まで到達すること');
  const origRand53 = Math.random;
  try {
    // 乱数 0.85 -> effectiveEvade = 0.90 なので確実に回避
    Math.random = () => 0.85;
    evRun.activeUnitId = boss.id;
    boss.gauge = 100;
    const bossEv = battleMod.executeEnemyTurn(evRun);
    const sinImp = bossEv.impacts.find((i) => i.targetId === sin.id);
    assert.ok(sinImp && sinImp.evaded === true && sinImp.damage === 0, '乱数0.85で高命中ボス攻撃を煙幕の回避+敵命中低下により回避できること');
  } finally {
    Math.random = origRand53;
  }

  // 53-3. マルチプレイ後方支援（後方に下がる・祈り・全5消費アイテム・後方召喚維持・全滅判定・次階層復帰）
  const p1Prof = { clientId: 'P1-REAR', name: '前衛騎士', avatar: '🛡️', jobId: 'aegisknight', unlockedIds: allUnlocks, upgrades: { hp: 30, atk: 5, spd: 5, luck: 0 } };
  const p2Prof = { clientId: 'P2-REAR', name: '後方司祭', avatar: '🌿', jobId: 'saintpriest', unlockedIds: allUnlocks, upgrades: { hp: 10, atk: 5, spd: 5, luck: 0 } };

  // ソロで力尽きた場合は後方支援にならず敗北終了すること
  const soloDeadRun = battleMod.createRunState([p2Prof], allUnlocks, {}, 'normal');
  soloDeadRun.players[0].hp = 1;
  soloDeadRun.players[0].baseEvadeRate = 0;
  soloDeadRun.enemies[0].baseAtk = 9999;
  soloDeadRun.enemies[0].baseAccuracy = 2.0;
  soloDeadRun.activeUnitId = soloDeadRun.enemies[0].id;
  soloDeadRun.enemies[0].gauge = 100;
  const origRandSolo = Math.random;
  try {
    Math.random = () => 0.99;
    battleMod.executeEnemyTurn(soloDeadRun);
  } finally {
    Math.random = origRandSolo;
  }
  assert.equal(soloDeadRun.phase, 'result', 'ソロ全滅時は後方支援にならず即敗北終了すること');

  // マルチでP2のみ倒れた場合 -> 後方支援状態へ移行
  const mpRun = battleMod.createRunState([p1Prof, p2Prof], allUnlocks, {}, 'normal');
  const frontP = mpRun.players.find((p) => p.clientId === 'P1-REAR');
  const rearP = mpRun.players.find((p) => p.clientId === 'P2-REAR');
  frontP.hp = Math.max(10, Math.round(frontP.maxHp * 0.4));
  rearP.hp = 1;
  rearP.baseEvadeRate = 0;
  rearP.buffs = [];
  rearP.relics = { relic_regen_orb: 1 }; // 後方支援中の自動再生で誤復活しない検証用
  rearP.items = { potion: 2, hawk_feather: 2, curse_charm: 2, substitute_doll: 1, garnet_pendant: 1 };
  rearP.potions = 2;
  const mpEnemy = mpRun.enemies[0];
  mpEnemy.hp = 99999;
  mpEnemy.maxHp = 99999;
  mpEnemy.baseAtk = 9999;
  mpEnemy.baseAccuracy = 2.0;
  mpRun.enemies = [mpEnemy];

  // P2を倒して後方支援へ移行させる（確実にP2へ当たるよう非無敵の挑発でP2を狙わせる）
  rearP.buffs = [{ type: 'taunt_only', taunt: true, turns: 1 }];
  mpRun.activeUnitId = mpEnemy.id;
  mpEnemy.gauge = 100;
  const origRandRear = Math.random;
  try {
    Math.random = () => 0.99;
    battleMod.executeEnemyTurn(mpRun);
  } finally {
    Math.random = origRandRear;
  }
  assert.equal(mpRun.phase, 'battle', 'マルチで1人倒れても戦闘継続すること');
  assert.equal(rearP.alive, false, 'P2のHPは0で戦闘不能扱いであること');
  assert.equal(battleMod.isUnitInRearSupport(mpRun, rearP), true, 'P2が後方支援状態になっていること');
  assert.ok(mpRun.logs.some((l) => l.text.includes('後方へ下がった')), '後方支援移行ログが出力されること');

  // タイムラインに後方支援P2が表示されること
  const tlWithRear = battleMod.predictTimeline(mpRun, null, 9);
  assert.ok(tlWithRear.some((slot) => slot.unitId === rearP.id && slot.isRearSupport === true), 'タイムラインに後方支援ターンのノードが含まれること');

  // 後方支援P2のターンを回しても自動再生/司祭パッシブでHPが回復しないこと
  rearP.gauge = 100;
  frontP.gauge = 0;
  mpEnemy.gauge = 0;
  const frontHpBeforeRearTurn = frontP.hp;
  battleMod.advanceToNextTurn(mpRun);
  assert.equal(mpRun.activeUnitId, rearP.id, '後方支援P2へ手番が回ること');
  assert.equal(rearP.hp, 0, '後方支援中は自動再生でHPが回復しないこと');
  assert.equal(rearP.alive, false, '後方支援中は誤復活しないこと');
  assert.equal(frontP.hp, frontHpBeforeRearTurn, '後方支援中の司祭パッシブ自動回復は発動しないこと');

  // 後方支援中は通常スキル不可、rear_pray のみ使用可能（回避/会心/命中のいずれか+10% 2T）
  const blockedNormal = battleMod.executePlayerAction(mpRun, rearP.clientId, 'holy_ray', mpEnemy.id);
  assert.equal(blockedNormal.ok, false, '後方支援中は通常スキルを使用できないこと');
  const prayRes = battleMod.executePlayerAction(mpRun, rearP.clientId, 'rear_pray', frontP.id);
  assert.equal(prayRes.ok, true, '後方支援中に rear_pray が発動できること');
  const prayBuff = frontP.buffs.find((b) => ['rear_pray_evade', 'rear_pray_crit', 'rear_pray_acc'].includes(b.buffKey));
  assert.ok(prayBuff && prayBuff.value === 0.10 && prayBuff.turns === 2, '祈りで回避/会心/命中のいずれか+10%(2T)が付与されること');

  // 全5種の消費アイテムが後方支援中に使用でき、自分自身への誤回復や召喚即消滅が起きないこと
  mpRun.activeUnitId = rearP.id;
  rearP.gauge = 100;
  const potUse = battleMod.useBattleConsumable(mpRun, rearP.clientId, 'potion', rearP.id); // 自身IDを渡しても前線味方へフォールバック
  assert.equal(potUse.ok, true, '後方支援中にポーション使用できること');
  assert.equal(rearP.hp, 0, '後方支援者自身は回復しないこと');
  assert.ok(frontP.hp > frontHpBeforeRearTurn, '前線味方がポーション回復されること');

  const hawkUse = battleMod.useBattleConsumable(mpRun, rearP.clientId, 'hawk_feather', rearP.id);
  assert.equal(hawkUse.ok, true, '後方支援中に鷹の羽を使用できること');
  assert.ok(frontP.buffs.some((b) => b.buffKey === 'item_hawk_feather'), '前線味方に鷹の羽が付与されること');

  const curseUse = battleMod.useBattleConsumable(mpRun, rearP.clientId, 'curse_charm', mpEnemy.id);
  assert.equal(curseUse.ok, true, '後方支援中に呪いの札を使用できること');
  assert.ok(mpEnemy.buffs.some((b) => b.buffKey === 'curse_charm'), '敵に呪いの札が付与されること');

  const dollUse = battleMod.useBattleConsumable(mpRun, rearP.clientId, 'substitute_doll', rearP.id);
  assert.equal(dollUse.ok, true, '後方支援中に身代わり人形を召喚できること');
  const rearDoll = mpRun.players.find((u) => u.isDoll && u.ownerId === rearP.id && u.alive);
  assert.ok(rearDoll && rearDoll.allowWhileOwnerInRear === true, '後方支援中召喚の人形が消えず維持されること');

  // 祈り後にターン進行しても後方支援の人形が消えないこと
  battleMod.executePlayerAction(mpRun, rearP.clientId, 'rear_pray', frontP.id);
  assert.equal(rearDoll.alive, true, 'ターン経過後も後方支援召喚の身代わり人形が生存維持されること');

  // 非召喚士の後方支援ガーネットのペンダント（1T詠唱→次手番で召喚＆維持）
  mpRun.activeUnitId = rearP.id;
  rearP.gauge = 100;
  const pendantStart = battleMod.useBattleConsumable(mpRun, rearP.clientId, 'garnet_pendant', rearP.id);
  assert.equal(pendantStart.ok, true && pendantStart.castingStarted, '後方支援中にガーネットのペンダント詠唱を開始できること');
  mpRun.activeUnitId = rearP.id;
  rearP.gauge = 100;
  const pendantDone = battleMod.executePendingCastTurn(mpRun);
  assert.ok(pendantDone && pendantDone.isCastRelease, '後方支援中のペンダント1T詠唱が完了すること');
  const rearCarb = mpRun.players.find((u) => u.summonKey === 'pendant_carbuncle' && u.ownerId === rearP.id && u.alive);
  assert.ok(rearCarb && rearCarb.allowWhileOwnerInRear === true, '後方支援中ペンダント召喚カーバンクルが消滅せず維持されること');

  // 次階層へ進むと通常復帰すること
  battleMod.setupFloorBattle(mpRun, 2);
  assert.equal(rearP.alive, true, '次階層で後方支援味方が蘇生復帰すること');
  assert.equal(battleMod.isUnitInRearSupport(mpRun, rearP), false, '次階層で後方支援状態が解除されること');

  // 53-4. ワイド画面＆スマホ横向き2カラムレイアウト（スキル一覧も右カラム）検証
  assert.ok(html.includes('class="battle-left-pane"'), 'index.html に .battle-left-pane ラッパーが存在すること');
  assert.ok(css.includes('@media (min-width: 820px), (orientation: landscape) and (min-width: 560px)'), 'ワイド画面＆スマホ横向き2カラムメディアクエリが定義されていること');
  assert.ok(css.includes('body.in-battle .command-card') && css.includes('grid-column: 2;'), '2カラム時にスキル/アイテム一覧(.command-card)が右カラム(grid-column: 2)に配置されること');
  assert.ok(css.includes('@media (orientation: landscape) and (min-width: 560px) and (max-height: 540px)'), 'スマホ横向き向けの省スペース調整メディアクエリが存在すること');
  assert.ok(css.includes('.unit-card.rear-support') && css.includes('.rear-support-tag'), '後方支援カード用のCSSが定義されていること');
  assert.ok(appJs.includes('isUnitInRearSupport(') && appJs.includes("['rear_pray']"), 'app.js が後方支援時に祈りコマンドへ切り替えること');
}

// 54. v1.1.3 回避上限90%＆超過かすり軽減・煙幕敵全体命中低下・動的ランダム編成＆ゴーレム/ユニーク出現制限 総合検証
{
  // 54-1. 回避上限90%・最低命中10%・超過かすり軽減（50%変換・最大25%キャップ）＆実戦被ダメ軽減
  assert.equal(dataMod.GAME_CONFIG.MAX_EVADE_RATE, 0.90, 'GAME_CONFIG.MAX_EVADE_RATE が 0.90 であること');
  assert.equal(dataMod.GAME_CONFIG.MIN_HIT_CHANCE, 0.10, 'GAME_CONFIG.MIN_HIT_CHANCE が 0.10 であること');
  assert.equal(dataMod.GAME_CONFIG.EVADE_OVERFLOW_DMG_RED_RATIO, 0.50, '超過回避の変換率が 0.50 であること');
  assert.equal(dataMod.GAME_CONFIG.EVADE_OVERFLOW_DMG_RED_CAP, 0.25, 'かすり軽減の上限が 0.25 であること');

  const grazeProf = { clientId: 'GRZ-54', name: 'かすり検証', avatar: '🏹', jobId: 'archer', unlockedIds: dataMod.getInitialUnlockedIds(), upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } };
  const grazeRun = battleMod.createRunState([grazeProf], dataMod.getInitialUnlockedIds(), {}, 'normal');
  battleMod.setupFloorBattle(grazeRun, 4);
  const baseUnit = grazeRun.players[0];
  baseUnit.hp = 10000;
  baseUnit.maxHp = 10000;
  baseUnit.buffs = [];
  baseUnit.relics = {};
  baseUnit.baseEvadeRate = 0.75;
  const effNoOverflow = battleMod.getEffectiveStats(baseUnit);
  assert.equal(effNoOverflow.evadeOverflow, 0);
  assert.equal(effNoOverflow.evadeOverflowDmgRed, 0);

  // 回避 0.75 + 0.35 = 1.10 -> 上限0.90, 超過0.20 -> かすり軽減0.10
  baseUnit.buffs = [{ type: 'evade_up', buffKey: 't_eva', name: '検証回避', value: 0.35, turns: 2 }];
  const effMid = battleMod.getEffectiveStats(baseUnit);
  assert.equal(effMid.evadeRate, 0.90);
  assert.ok(Math.abs(effMid.evadeOverflow - 0.20) < 1e-6);
  assert.ok(Math.abs(effMid.evadeOverflowDmgRed - 0.10) < 1e-6);
  assert.ok(Math.abs(effMid.passiveDmgReduction - 0.10) < 1e-6);

  // 極端な回避 0.75 + 0.85 = 1.60 -> 超過0.70 -> かすり軽減は最大0.25にキャップ
  baseUnit.buffs = [{ type: 'evade_up', buffKey: 't_eva', name: '極限回避', value: 0.85, turns: 2 }];
  const effCap = battleMod.getEffectiveStats(baseUnit);
  assert.ok(Math.abs(effCap.evadeOverflowDmgRed - 0.25) < 1e-6, 'かすり軽減が最大25%でキャップされること');

  // 実戦被弾時にかすり軽減25%が実際にダメージを減らすこと（乱数固定で比較）
  grazeRun.enemies = [
    {
      ...grazeRun.enemies[0],
      id: 'E-GRZ',
      enemyKey: 'goblin',
      name: '検証ゴブリン',
      hp: 99999,
      maxHp: 99999,
      baseAtk: 200,
      baseSpd: 25,
      baseEvadeRate: 0,
      baseAccuracy: 2.0,
      isCharging: false,
      buffs: [],
      gauge: 100,
    },
  ];
  const origRand54 = Math.random;
  let dmgNoGraze = 0;
  let dmgWithGraze = 0;
  try {
    Math.random = () => 0.99; // 確定命中・最大分散付近で統一
    baseUnit.buffs = [];
    baseUnit.hp = 10000;
    grazeRun.activeUnitId = 'E-GRZ';
    grazeRun.enemies[0].gauge = 100;
    const evNo = battleMod.executeEnemyTurn(grazeRun);
    dmgNoGraze = evNo.impacts.find((i) => i.targetId === baseUnit.id).damage;

    baseUnit.buffs = [{ type: 'evade_up', buffKey: 't_eva', name: '極限回避', value: 0.85, turns: 2 }];
    baseUnit.hp = 10000;
    grazeRun.activeUnitId = 'E-GRZ';
    grazeRun.enemies[0].gauge = 100;
    const evYes = battleMod.executeEnemyTurn(grazeRun);
    const impYes = evYes.impacts.find((i) => i.targetId === baseUnit.id);
    dmgWithGraze = impYes.damage;
    assert.equal(impYes.guarded, true, 'かすり軽減発動時は軽減扱いになること');
  } finally {
    Math.random = origRand54;
  }
  const ratio = dmgWithGraze / dmgNoGraze;
  assert.ok(ratio >= 0.72 && ratio <= 0.78, `かすり軽減25%により被ダメージが約75%に抑えられること (no=${dmgNoGraze}, with=${dmgWithGraze}, ratio=${ratio.toFixed(3)})`);

  // 54-2. 煙幕の敵全体命中デバフ（複数敵同時付与・猛毒の触媒カウント・味方への被弾率低下）
  const sinProf54 = { clientId: 'SIN-54', name: '煙幕検証忍', avatar: '🥷', jobId: 'shadowrunner', unlockedIds: dataMod.getInitialUnlockedIds(), upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } };
  const swdProf54 = { clientId: 'SWD-54', name: '味方剣士', avatar: '🗡️', jobId: 'swordmaster', unlockedIds: dataMod.getInitialUnlockedIds(), upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } };
  const multiSmokeRun = battleMod.createRunState([sinProf54, swdProf54], dataMod.getInitialUnlockedIds(), {}, 'normal');
  battleMod.setupFloorBattle(multiSmokeRun, 4);
  const sin54 = multiSmokeRun.players.find((p) => p.clientId === 'SIN-54');
  const swd54 = multiSmokeRun.players.find((p) => p.clientId === 'SWD-54');
  multiSmokeRun.enemies = ['goblin', 'wisp', 'slime'].map((k, i) => ({
    id: `E-SMK-${i}`,
    enemyKey: k,
    name: `検証敵${i + 1}`,
    icon: '👺',
    side: 'enemy',
    isBoss: false,
    hp: 9999,
    maxHp: 9999,
    baseAtk: 20,
    baseSpd: 20,
    baseEvadeRate: 0,
    baseAccuracy: 1.0,
    gauge: 10,
    alive: true,
    isCharging: false,
    counterStance: false,
    buffs: [],
    aiTurnCount: 0,
  }));
  multiSmokeRun.activeUnitId = sin54.id;
  sin54.gauge = 100;
  const multiSmkRes = battleMod.executePlayerAction(multiSmokeRun, sin54.clientId, 'smoke_guard', sin54.id);
  assert.equal(multiSmkRes.ok, true);
  for (const foe of multiSmokeRun.enemies) {
    const db = foe.buffs.find((b) => b.buffKey === 'smoke_guard_acc_down');
    assert.ok(db && db.type === 'acc_down' && db.value === 0.25 && db.turns === 3, `${foe.name} へ煙幕命中-25%が付与されること`);
    assert.equal(battleMod.countEnemyDebuffTypes(foe), 1, 'countEnemyDebuffTypes が smoke_guard の acc_down を1種として数えること');
    assert.ok(Math.abs(battleMod.getEffectiveStats(foe).accuracy - 0.75) < 1e-6);
  }
  // 別オブジェクトであることの確認（1体の減衰が他へ波及しない）
  multiSmokeRun.enemies[0].gauge = 100;
  multiSmokeRun.activeUnitId = multiSmokeRun.enemies[0].id;
  battleMod.executeEnemyTurn(multiSmokeRun);
  assert.equal(multiSmokeRun.enemies[0].buffs.find((b) => b.buffKey === 'smoke_guard_acc_down')?.value, 0.15, '行動した敵1体目は-15%へ減衰すること');
  assert.equal(multiSmokeRun.enemies[1].buffs.find((b) => b.buffKey === 'smoke_guard_acc_down')?.value, 0.25, '未行動の敵2体目は-25%のまま独立保持されること');
  // 味方剣士から見ても敵命中低下がそのまま有効なこと
  const swdEff = battleMod.getEffectiveStats(swd54);
  assert.ok(
    battleMod.resolveHitChance(battleMod.getEffectiveStats(multiSmokeRun.enemies[1]).accuracy, swdEff.evadeRate) <
      battleMod.resolveHitChance(1.0, swdEff.evadeRate),
    '煙幕の敵全体命中ダウンは味方剣士への命中率も低下させること'
  );

  // 54-3. generateFloorEncounterPattern モンテカルロ検証（150回/階層）
  const uniqueSet = new Set(dataMod.UNIQUE_ENEMY_KEYS);
  assert.equal(uniqueSet.size, 6, 'UNIQUE_ENEMY_KEYS に6体のユニーク敵が定義されていること');

  // 静的互換テーブル FLOOR_ENCOUNTERS.deep / abyss にもゴーレム2体同時が無いこと
  for (const tblName of ['deep', 'abyss']) {
    for (const pat of dataMod.FLOOR_ENCOUNTERS[tblName] || []) {
      const golemCnt = pat.filter((k) => k === 'golem').length;
      assert.ok(golemCnt <= 1, `FLOOR_ENCOUNTERS.${tblName} にゴーレム2体同時が含まれないこと (${pat.join(',')})`);
    }
  }

  const checkTier = (floors, allowedUniqueMin, allowedUniqueMax, allowGolem, requireBothUniqueRange = false) => {
    for (const fl of floors) {
      const seenUniqueCounts = new Set();
      const seenPatterns = new Set();
      for (let i = 0; i < 150; i++) {
        const pat = battleMod.generateFloorEncounterPattern(fl, 2);
        const golemCnt = pat.filter((k) => k === 'golem').length;
        const uniques = pat.filter((k) => uniqueSet.has(k));
        assert.ok(golemCnt <= (allowGolem ? 1 : 0), `${fl}F で golem が ${golemCnt} 体出現 (${pat.join(',')})`);
        assert.ok(
          uniques.length >= allowedUniqueMin && uniques.length <= allowedUniqueMax,
          `${fl}F でユニーク強敵数が範囲外 (${uniques.length}, expected ${allowedUniqueMin}..${allowedUniqueMax}, pat=${pat.join(',')})`
        );
        assert.equal(new Set(uniques).size, uniques.length, `${fl}F で同一ユニーク強敵が重複しないこと (${pat.join(',')})`);
        seenUniqueCounts.add(uniques.length);
        seenPatterns.add(pat.join(','));
      }
      assert.ok(seenPatterns.size >= 4, `${fl}F の編成に十分なランダム多様性があること (kinds=${seenPatterns.size})`);
      if (requireBothUniqueRange && allowedUniqueMax > allowedUniqueMin) {
        assert.ok(
          seenUniqueCounts.has(allowedUniqueMin) && seenUniqueCounts.has(allowedUniqueMax),
          `${fl}F でユニーク数 ${allowedUniqueMin}〜${allowedUniqueMax} の両方が出現すること (seen=${[...seenUniqueCounts].join(',')})`
        );
      }
    }
  };

  checkTier([1, 2, 3], 0, 0, false);
  checkTier([4, 5, 7, 9], 0, 0, true);
  checkTier([11, 15, 19], 0, 1, true, true);
  checkTier([21, 25, 29], 1, 2, true, true);
  checkTier([35], 2, 3, true, true);

  // 54-4. SW・ガイド・UI表示・更新履歴の整合確認
  const swSrc54 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(/const SW_VERSION = '\d+\.\d+\.\d+';/.test(swSrc54) && /const SW_CACHE_REV = '\d+';/.test(swSrc54), 'sw.js にバージョンとキャッシュリビジョンが定義されていること');
  assert.ok(html.includes('(100 − 現在ゲージ) ÷ SPD') && html.includes('現在ゲージ ＋ SPD × minDt'), 'ガイドモーダルに速度(SPD)と行動ゲージの計算式が記載されていること');
  assert.ok(html.includes('clamp(攻撃側の命中率 − 防御側の回避率, 10%, 100%)'), 'ガイドモーダルに最低命中10%の計算式が記載されていること');
  assert.ok(html.includes('かすり軽減') && html.includes('90%'), 'ガイドモーダルに上限90%・かすり軽減の解説があること');
  assert.ok(html.includes('B11F〜B20Fは0〜1体') && html.includes('B21F〜B30Fは1〜2体'), 'ガイドモーダルに階層別ユニーク出現制限が記載されていること');
  assert.ok(appJs.includes("b.type === 'acc_down'") && appJs.includes('かすり軽減+'), 'app.js が acc_down デバフチップとかすり軽減表示に対応していること');
  const v113Note = dataMod.RELEASE_NOTES.find((r) => r.version === '1.1.3');
  assert.ok(v113Note, 'v1.1.3 の更新履歴が存在すること');
  assert.ok(v113Note.items.some((s) => s.includes('90%') && s.includes('かすり軽減')));
  assert.ok(v113Note.items.some((s) => s.includes('煙幕') && s.includes('命中率ダウン')));
  assert.ok(v113Note.items.some((s) => s.includes('ゴーレム') && s.includes('20層までは0〜1体')));
}

// 55. v1.1.4 スキル2段階確認発動・タイムライン変化アニメ・行動後更新＆同アイコン敵アルファベット表示 総合検証
{
  // 55-1. resolveEnemyTimelineLetters ＆ predictTimeline letterTag 検証
  const singleMap = battleMod.resolveEnemyTimelineLetters([
    { id: 'E-SINGLE', enemyKey: 'slime', name: 'ジェリースライム', icon: '🟢' },
  ]);
  assert.equal(singleMap.get('E-SINGLE'), '', '単体アイコンの敵にはアルファベットを付けないこと');

  const pairEnemies = [
    { id: 'E-SL-1', enemyKey: 'slime', name: 'ジェリースライム A', letterTag: 'A', icon: '🟢', alive: false, hp: 0 },
    { id: 'E-SL-2', enemyKey: 'slime', name: 'ジェリースライム B', letterTag: 'B', icon: '🟢', alive: true, hp: 50 },
  ];
  const pairMap = battleMod.resolveEnemyTimelineLetters(pairEnemies);
  assert.equal(pairMap.get('E-SL-1'), 'A');
  assert.equal(pairMap.get('E-SL-2'), 'B', 'Aが撃破されてもBの識別文字が変わらないこと');

  // 異種同アイコン（goblin + goblin_minion / slime + mini_slime）にも重複せず A / B が付くこと
  const mixedMap = battleMod.resolveEnemyTimelineLetters([
    { id: 'E-G1', enemyKey: 'goblin', name: 'ゴブリン斥候', icon: '👺' },
    { id: 'E-G2', enemyKey: 'goblin_minion', name: 'ゴブリン子分', icon: '👺' },
    { id: 'E-S1', enemyKey: 'slime', name: 'ジェリースライム', icon: '🟢' },
    { id: 'E-S2', enemyKey: 'mini_slime', name: 'ミニスライム', icon: '🟢' },
  ]);
  assert.equal(mixedMap.get('E-G1'), 'A');
  assert.equal(mixedMap.get('E-G2'), 'B');
  assert.equal(mixedMap.get('E-S1'), 'A');
  assert.equal(mixedMap.get('E-S2'), 'B');

  // 増援2体目召喚時に1体目へ A が補完され、predictTimeline にも letterTag が載ること
  const sumRun = battleMod.createRunState(
    [{ clientId: 'SUM-55', name: '検証剣士', jobId: 'swordmaster', upgrades: { hp: 0, atk: 0, spd: 0, luck: 0 } }],
    dataMod.getInitialUnlockedIds(),
    {},
    'normal'
  );
  battleMod.setupFloorBattle(sumRun, 11);
  sumRun.enemies = [
    {
      id: 'E-SUM-HOST',
      enemyKey: 'goblin_summoner',
      name: 'ゴブリン召喚師',
      letterTag: '',
      icon: '🧙',
      side: 'enemy',
      isBoss: false,
      hp: 9999,
      maxHp: 9999,
      baseAtk: 10,
      baseSpd: 25,
      baseEvadeRate: 0,
      baseAccuracy: 1.0,
      gauge: 100,
      alive: true,
      isCharging: false,
      counterStance: false,
      buffs: [],
      aiTurnCount: 0,
    },
  ];
  sumRun.activeUnitId = 'E-SUM-HOST';
  battleMod.executeEnemyTurn(sumRun); // 1体目 goblin_minion 出現
  assert.equal(sumRun.enemies.length, 2);
  sumRun.enemies[0].aiTurnCount = 2; // 次ターン % 2 === 1 で2体目を召喚
  sumRun.enemies[0].gauge = 100;
  sumRun.activeUnitId = 'E-SUM-HOST';
  battleMod.executeEnemyTurn(sumRun); // 2体目 goblin_minion 出現
  const minions = sumRun.enemies.filter((e) => e.enemyKey === 'goblin_minion');
  assert.equal(minions.length, 2);
  assert.equal(minions[0].letterTag, 'A', '2体目の増援出現時に1体目へ letterTag A が補完されること');
  assert.ok(minions[0].name.endsWith(' A'), `1体目の名前に A が付くこと (${minions[0].name})`);
  assert.equal(minions[1].letterTag, 'B', '2体目に letterTag B が付くこと');
  assert.ok(minions[1].name.endsWith(' B'), `2体目の名前に B が付くこと (${minions[1].name})`);

  const tl55 = battleMod.predictTimeline(sumRun, null, 9);
  const tlMinionA = tl55.find((t) => t.unitId === minions[0].id);
  const tlMinionB = tl55.find((t) => t.unitId === minions[1].id);
  assert.equal(tlMinionA?.letterTag, 'A', 'predictTimeline のスロットに letterTag A が含まれること');
  assert.equal(tlMinionB?.letterTag, 'B', 'predictTimeline のスロットに letterTag B が含まれること');

  // 55-2. ヘッダー確認発動トグル・2段階タップ選択ロジック検証
  const header55 = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.ok(header55.includes('id="btn-skill-confirm-toggle"'), 'ヘッダーに確認発動切替ボタンがあること');
  assert.ok(appJs.includes('SKILL_CONFIRM_STORAGE_KEY') && appJs.includes('function toggleSkillConfirmPref('), '確認発動トグル設定と切替関数があること');
  assert.ok(appJs.includes('appState.prefSkillConfirm && appState.selectedSkillId !== skId'), 'スキルの2段階タップ選択ロジックがあること');
  assert.ok(appJs.includes('appState.prefSkillConfirm && appState.selectedItemId !== itemDef.id'), 'アイテムの2段階タップ選択ロジックがあること');
  assert.ok(appJs.includes('btn-cancel-skill-select') && css.includes('.skill-btn.is-selected') && css.includes('.btn-cancel-skill-select'), '選択解除ボタンと選択済みCSSがあること');

  // 55-3. タイムライン変化プレビュー＆FLIPアニメ・同アイコン表示CSS/JS検証
  assert.ok(html.includes('id="timeline-mode-label"'), 'index.html に #timeline-mode-label があること');
  for (const token of ['is-previewing', 'is-shift-up', 'is-shift-down', 'is-shift-new', 'tl-shift-badge', 'tl-icon-letter', 'unit-avatar-letter']) {
    assert.ok(css.includes(token) && appJs.includes(token), `css/style.css と js/app.js に ${token} が実装されていること`);
  }
  assert.ok(appJs.includes('translateX(') && appJs.includes('lastRenderedTimelineSig'), 'FLIPスライドアニメーションと重複描画スキップガードがあること');

  // 55-4. 行動中＆最終撃破時のタイムライン保持・詳細クリック修正検証
  for (const token of ['captureTimelineSnapshot', 'lastSnapshotTimeline', 'heldTimeline', 'holdVictoryOverlays', 'simState.timeline = JSON.parse(JSON.stringify(preTimeline))']) {
    assert.ok(appJs.includes(token), `js/app.js に ${token} が実装されていること`);
  }
  assert.ok(appJs.includes('(u) => u.id === unitId'), 'タイムライン詳細クリックが item.unitId を参照するよう修正されていること');

  // 55-5. SW・ガイド・README・更新履歴の整合確認
  const swSrc55 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(/const SW_VERSION = '\d+\.\d+\.\d+';/.test(swSrc55) && /const SW_CACHE_REV = '\d+';/.test(swSrc55), 'sw.js にバージョンとキャッシュリビジョンが定義されていること');
  const v114Note = dataMod.RELEASE_NOTES.find((r) => r.version === '1.1.4');
  assert.ok(v114Note, 'v1.1.4 の更新履歴が存在すること');
  assert.ok(v114Note.items.some((s) => s.includes('確認発動')));
  assert.ok(v114Note.items.some((s) => s.includes('アニメーション') && s.includes('行動順予測')));
  assert.ok(v114Note.items.some((s) => s.includes('最後の敵を撃破')));
  assert.ok(v114Note.items.some((s) => s.includes('アルファベット')));
  assert.ok(html.includes('確認発動モード') && html.includes('識別アルファベット'), 'ガイドモーダルに v1.1.4 の仕様が記載されていること');
  assert.ok(readme.includes('確認発動: ON/OFF') && readme.includes('識別アルファベット'), 'README.md に v1.1.4 の仕様が記載されていること');

  // 55-6. ルール先頭の基本概要（エンドレスローグライト）＆セーブデータなし初回自動表示検証
  const guideStartIdx = html.indexOf('class="guide-scroll-body"');
  assert.ok(guideStartIdx >= 0, 'index.html に .guide-scroll-body があること');
  const firstGuideSection = html.slice(guideStartIdx).match(/<section class="guide-section">[\s\S]*?<\/section>/)?.[0] || '';
  assert.ok(
    firstGuideSection.includes('このゲームのルール') &&
      firstGuideSection.includes('エンドレスローグライト') &&
      firstGuideSection.includes('敵を倒して') &&
      firstGuideSection.includes('レリック') &&
      firstGuideSection.includes('ダンジョンの奥'),
    'ルールモーダルの先頭セクションにエンドレスローグライトの基本ルールが記載されていること'
  );
  localStorage.clear();
  assert.equal(storageMod.hasExistingSaveData(), false, 'セーブデータ未作成時は hasExistingSaveData() が false であること');
  storageMod.loadSaveData();
  assert.equal(storageMod.hasExistingSaveData(), true, 'セーブデータ作成後は hasExistingSaveData() が true であること');
  const hasInitIdx = appJs.indexOf('const hasInitialSaveData = hasExistingSaveData();');
  const loadSaveIdx = appJs.indexOf('let saveData = loadSaveData();');
  assert.ok(hasInitIdx > 0 && hasInitIdx < loadSaveIdx, 'loadSaveData() 呼び出し前に hasExistingSaveData() を判定していること');
  assert.ok(
    appJs.includes('!isGuestTestTab && !hasInitialSaveData') && appJs.includes('openGameGuideModal();'),
    'セーブデータがない初回起動時に openGameGuideModal() を自動で開くこと'
  );
}

// 56. v1.1.5 ゲームスピード「超速(turbo)」追加検証
{
  const { BATTLE_SPEED_MODES, resolveRoomBattlePreferences } = battleMod;
  assert.ok(BATTLE_SPEED_MODES.turbo, 'BATTLE_SPEED_MODES.turbo が定義されていること');
  assert.equal(BATTLE_SPEED_MODES.turbo.label, '超速');
  assert.ok(
    BATTLE_SPEED_MODES.turbo.enemyTurnMs < BATTLE_SPEED_MODES.fast.enemyTurnMs &&
      BATTLE_SPEED_MODES.turbo.allyAutoTurnMs < BATTLE_SPEED_MODES.fast.allyAutoTurnMs &&
      BATTLE_SPEED_MODES.turbo.seqImpactStepMs < BATTLE_SPEED_MODES.fast.seqImpactStepMs,
    '超速モードが倍速モードより全項目で高速であること'
  );
  assert.equal(
    resolveRoomBattlePreferences([
      { prefSpeed: 'fast', prefDisplayMode: 'sequential', disconnected: false },
      { prefSpeed: 'turbo', prefDisplayMode: 'sequential', disconnected: false },
    ]).speed,
    'turbo',
    '倍速と超速の同数引き分け時は超速が優先されること'
  );
  assert.ok(appJs.includes('function normalizeBattleSpeedPref('), 'app.js に normalizeBattleSpeedPref があること');
  assert.ok(
    appJs.includes("cur === 'normal' ? 'fast' : cur === 'fast' ? 'turbo' : 'normal'"),
    '速度切替が 通常 -> 倍速 -> 超速 -> 通常 で循環すること'
  );
  assert.ok(css.includes("[data-battle-speed='turbo'] .floating-pop"), 'CSSに超速フローティング時間短縮があること');
  assert.ok(html.includes('通常 / 倍速 / 超速') && readme.includes('通常 / 倍速 / 超速'), 'HTMLツールチップとREADMEに超速が記載されていること');
  const swSrc56 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(/const SW_VERSION = '\d+\.\d+\.\d+';/.test(swSrc56) && /const SW_CACHE_REV = '\d+';/.test(swSrc56), 'sw.js にバージョンとキャッシュリビジョンが定義されていること');
  const v115Note = dataMod.RELEASE_NOTES.find((r) => r.version === '1.1.5');
  assert.ok(v115Note, 'v1.1.5 の更新履歴が存在すること');
  assert.ok(v115Note.items.some((s) => s.includes('超速')));
}

// 57. v1.1.6 地下ダンジョン表記統一（B1F/B9F/B10F）＆ ボス部屋前8フロア戻り機能（レリック保持） 総合検証
{
  const { formatFloorLabel, GAME_CONFIG, ACHIEVEMENTS, DIFFICULTIES, RELEASE_NOTES } = dataMod;
  const {
    createRunState,
    setupFloorBattle,
    enterPreBossEvent,
    buyPreBossMerchantItem,
    openPreBossChest,
    finishPreBossEvent,
    backtrackFromPreBossEvent,
    getPreBossBacktrackFloor,
    useBattleConsumable,
    executePlayerAction,
    selectPlayerReward,
    resolveProxyPendingPhases,
    removePlayerFromRun,
    remapClientIdInRunState,
    retreatRun,
  } = battleMod;

  // 57-1. formatFloorLabel & getPreBossBacktrackFloor 基本検証
  assert.equal(GAME_CONFIG.PRE_BOSS_BACKTRACK_FLOORS, 8, 'ボス前戻り段数が8フロアであること');
  assert.equal(formatFloorLabel(1), 'B1F');
  assert.equal(formatFloorLabel(9), 'B9F');
  assert.equal(formatFloorLabel(10), 'B10F');
  assert.equal(formatFloorLabel(19), 'B19F');
  assert.equal(formatFloorLabel(100), 'B100F');
  assert.equal(formatFloorLabel(0), 'B1F');
  assert.equal(formatFloorLabel(0, '未クリア'), '未クリア');
  assert.equal(formatFloorLabel(0, '未到達'), '未到達');

  assert.equal(getPreBossBacktrackFloor(9), 1, 'B9Fの8フロア前はB1Fであること');
  assert.equal(getPreBossBacktrackFloor(19), 11, 'B19Fの8フロア前はB11Fであること');
  assert.equal(getPreBossBacktrackFloor(29), 21, 'B29Fの8フロア前はB21Fであること');
  assert.equal(getPreBossBacktrackFloor(3), 1, '8フロア前が1未満になる場合はB1Fにクランプされること');

  const allUnlocks57 = dataMod.getInitialUnlockedIds();
  const mkProf57 = (clientId, name, jobId, isHost = false, extra = {}) => ({
    clientId,
    name,
    avatar: jobId === 'saintpriest' ? '🌿' : '⚔️',
    jobId,
    isHost,
    unlockedIds: allUnlocks57,
    upgrades: { hp: 3, atk: 3, spd: 2, luck: 0 },
    plannedItems: { potion: 2, hawk_feather: 1, curse_charm: 1, substitute_doll: 1 },
    ...extra,
  });

  // 57-2. ソロ＆2人での B9F->B1F（商人購入後・オーバーヒール・討伐成長・永続召喚保持）、B19F->B11F（宝箱開封後）、B29F->B21F、B9F再到達検証
  {
    const soloRun = createRunState(
      [mkProf57('BT-SW', '帰還検証剣士', 'swordmaster', true)],
      allUnlocks57,
      {},
      'normal'
    );
    const sw = soloRun.players[0];
    setupFloorBattle(soloRun, 9);
    soloRun.maxClearedFloor = 9;
    soloRun.runStats.kills = 25;
    sw.relics.relic_power_ring = 3;
    sw.relics.relic_swift_boots = 2;
    sw.skills.push('heal_pulse');
    sw.rewardsReceivedCount = 8;
    sw.runKillStacks = 14;
    // 身代わり人形を召喚（負傷させて B9F->B1F 戻りでも回復せず引き継がれるか確認）
    soloRun.activeUnitId = sw.id;
    sw.gauge = 100;
    const dollUse = useBattleConsumable(soloRun, 'BT-SW', 'substitute_doll', sw.id);
    assert.equal(dollUse.ok, true);
    const dollUnit = soloRun.players.find((u) => u.isDoll && u.alive);
    assert.ok(dollUnit, '身代わり人形が召喚されていること');
    dollUnit.hp = 33;
    sw.cooldowns = { issen: 3 };
    sw.pendingCast = { skillId: 'meteor_burst', targetId: sw.id, remainingTurns: 1 };
    sw.buffs.push({ type: 'atk_up', buffKey: 'temp_bt', name: '一時バフ', value: 0.2, turns: 2 });

    // 少し負傷した状態で B9F 商人部屋へ入り、1点購入してから B1F へ戻る
    const maxHpAt9 = battleMod.getEffectiveStats(sw).maxHp;
    sw.maxHp = maxHpAt9;
    sw.hp = Math.round(maxHpAt9 * 0.4);
    const hpBeforeBacktrack = sw.hp;
    enterPreBossEvent(soloRun, 'merchant');
    assert.equal(soloRun.phase, 'pre_boss_event');
    assert.equal(soloRun.preBossEvent.fromFloor, 9);
    assert.equal(soloRun.preBossEvent.nextFloor, 10);
    assert.equal(soloRun.preBossEvent.backtrackFloor, 1);

    const boughtItemId = soloRun.preBossEvent.offers[0].itemId;
    const qtyBeforeBuy = sw.items[boughtItemId] || 0;
    const buyRes = buyPreBossMerchantItem(soloRun, 'BT-SW', 0);
    assert.equal(buyRes.ok, true, '戻る前に商人から購入できること');
    const spentAfterBuy = soloRun.playerRunGemsSpent['BT-SW'];
    assert.ok(spentAfterBuy > 0, '商人での魔石消費が記録されること');

    const logLenBeforeBt = soloRun.logs.length;
    const btRes = backtrackFromPreBossEvent(soloRun, 'BT-SW', { hostClientId: 'BT-SW' });
    assert.equal(btRes.ok, true, 'B9FからB1Fへの戻りが成功すること');
    assert.equal(btRes.allDone, true);
    assert.equal(btRes.decision, 'backtrack');
    assert.equal(btRes.resolvedDecision, 'backtrack');
    assert.equal(btRes.targetFloor, 1);
    assert.equal(soloRun.floor, 1, 'B1Fへ戻っていること');
    assert.equal(soloRun.phase, 'battle', 'B1Fの戦闘フェーズへ遷移していること');
    assert.equal(soloRun.preBossEvent, null, 'preBossEventがクリアされていること');
    assert.equal(soloRun.backtrackCount, 1, 'backtrackCountが1に増えること');
    assert.equal(soloRun.maxClearedFloor, 9, 'maxClearedFloorが9のまま後退しないこと');
    assert.equal(soloRun.maxReachedFloor, 9, 'maxReachedFloorが9のまま後退しないこと');
    assert.equal(soloRun.enemies.some((e) => e.isBoss), false, 'B1Fにボスが出ないこと');

    // 保持項目の検証
    assert.equal(sw.relics.relic_power_ring, 3, '所持レリック(剛力の腕輪×3)が保持されること');
    assert.equal(sw.relics.relic_swift_boots, 2, '所持レリック(疾風のブーツ×2)が保持されること');
    assert.equal(sw.skills.includes('heal_pulse'), true, '習得済み追加スキルが保持されること');
    assert.equal(sw.items[boughtItemId], qtyBeforeBuy + 1, '商人で購入した消費アイテムが保持されること');
    assert.equal(sw.rewardsReceivedCount, 8, '報酬受取数が保持されること');
    assert.equal(sw.runKillStacks, 14, '剣士の討伐成長スタックが保持されること');
    assert.equal(soloRun.playerRunGemsSpent['BT-SW'], spentAfterBuy, '商人での魔石消費額が保持されること');
    const keptDoll = soloRun.players.find((u) => u.isDoll && u.alive);
    assert.ok(keptDoll && keptDoll.hp === 33, '身代わり人形が回復せずHPそのままB1Fへ引き継がれること');

    // リセット＆B1F遷移（isFloorTransition）の検証
    assert.deepEqual(sw.cooldowns, {}, 'スキルCTがリセットされること');
    assert.equal(sw.pendingCast, null, '詠唱中状態がクリアされること');
    assert.equal(sw.buffs.some((b) => b.buffKey === 'temp_bt'), false, '一時バフがクリアされること');
    assert.equal(sw.buffs.some((b) => b.type === 'early_blessing'), true, 'B1Fでは序盤の加護が再付与されること');
    assert.ok(sw.hp > hpBeforeBacktrack && sw.hp < sw.maxHp, `B9F->B1Fで全快上書きではなく22%移動休息回復が行われること (${hpBeforeBacktrack} -> ${sw.hp} / ${sw.maxHp})`);
    assert.ok(soloRun.floorTransitionEvent && soloRun.floorTransitionEvent.floor === 1 && soloRun.floorTransitionEvent.isBacktrack === true, 'floorTransitionEventにB1Fへの戻り回復が記録されること');

    const btLogs = soloRun.logs.slice(logLenBeforeBt).map((l) => l.text).join('\n');
    assert.ok(btLogs.includes('B9F') && btLogs.includes('B1F'), `戻りログにB9FとB1Fが出力されること: ${btLogs}`);

    // B1Fから再度B9Fへ到達して倒すと、新しいボス前イベントへ問題なく入れてB10Fボスへ進めること
    setupFloorBattle(soloRun, 9);
    soloRun.enemies.forEach((e, i) => {
      if (i === 0) {
        e.hp = 1;
        e.baseEvadeRate = 0;
      } else {
        e.hp = 0;
        e.alive = false;
      }
    });
    soloRun.activeUnitId = sw.id;
    sw.gauge = 100;
    sw.baseAccuracy = 2.0;
    executePlayerAction(soloRun, 'BT-SW', 'slash', soloRun.enemies[0].id);
    assert.equal(soloRun.phase, 'reward', '再到達したB9F撃破後に報酬フェーズへ入ること');
    selectPlayerReward(soloRun, 'BT-SW', 0);
    assert.equal(soloRun.phase, 'pre_boss_event', '再到達したB9Fの報酬完了後に新たなボス前イベントへ入ること');
    assert.equal(soloRun.preBossEvent.fromFloor, 9);
    assert.equal(soloRun.preBossEvent.backtrackFloor, 1);
    const proceedBoss = finishPreBossEvent(soloRun, 'BT-SW', 'boss');
    assert.equal(proceedBoss.ok, true);
    assert.equal(proceedBoss.resolvedDecision, 'boss');
    assert.equal(soloRun.floor, 10, '再到達後にボス部屋へ進むとB10Fへ遷移すること');
    assert.ok(soloRun.enemies.some((e) => e.isBoss), 'B10Fにボスが出現すること');

    // 不正タイミング・不正選択の拒否
    assert.equal(backtrackFromPreBossEvent(soloRun, 'BT-SW').ok, false, '戦闘中にbacktrackFromPreBossEventは失敗すること');
    enterPreBossEvent(soloRun, 'merchant');
    assert.equal(finishPreBossEvent(soloRun, 'BT-SW', 'invalid_choice').ok, false, '無効なdecisionは拒否されること');

    // 司祭のオーバーヒールが B9F->B1F 戻りで削られないこと ＆ B3F自主帰還でも reachedFloor は最高到達階層(9)を維持すること
    const ohRun = createRunState(
      [mkProf57('BT-PR', '超過司祭', 'saintpriest', true)],
      allUnlocks57,
      {},
      'normal'
    );
    const pr = ohRun.players[0];
    setupFloorBattle(ohRun, 9);
    ohRun.maxClearedFloor = 9;
    pr.hp = Math.round(pr.maxHp * 1.4);
    const overhealBefore = pr.hp;
    enterPreBossEvent(ohRun, 'chest');
    backtrackFromPreBossEvent(ohRun, 'BT-PR');
    assert.equal(ohRun.floor, 1);
    assert.ok(pr.hp >= overhealBefore && pr.hp > pr.maxHp, `B9F->B1F戻りで司祭オーバーヒールが削られないこと (${overhealBefore} -> ${pr.hp} / maxHp=${pr.maxHp})`);
    setupFloorBattle(ohRun, 3);
    retreatRun(ohRun);
    assert.equal(ohRun.resultSummary.reachedFloor, 9, '戻った後にB3Fで帰還してもreachedFloorは最高到達階層B9Fを維持すること');
    assert.equal(ohRun.resultSummary.currentFloor, 3, 'currentFloorは帰還時のB3Fであること');
    assert.equal(ohRun.resultSummary.backtrackCount, 1, 'resultSummaryにbacktrackCountが記録されること');
    assert.ok(ohRun.logs.some((l) => l.text.includes('B3F から自主帰還')), '自主帰還ログがB3F表記であること');

    // B19F -> B11F（宝箱部屋で無料ランダム箱を開封後、レリック・宝箱ドロップ保持、B11Fでは序盤の加護なし）
    const deepRun = createRunState(
      [mkProf57('BT-DEEP', '深層検証', 'swordmaster', true)],
      allUnlocks57,
      {},
      'normal'
    );
    const dp = deepRun.players[0];
    setupFloorBattle(deepRun, 19);
    deepRun.maxClearedFloor = 19;
    deepRun.runStats.kills = 40;
    dp.relics.relic_power_ring = 4;
    enterPreBossEvent(deepRun, 'chest');
    assert.equal(deepRun.preBossEvent.fromFloor, 19);
    assert.equal(deepRun.preBossEvent.nextFloor, 20);
    assert.equal(deepRun.preBossEvent.backtrackFloor, 11);
    const randChestIdx = deepRun.preBossEvent.chests.findIndex((c) => c.category === 'free_random');
    const chestOpen = openPreBossChest(deepRun, 'BT-DEEP', randChestIdx);
    assert.equal(chestOpen.ok, true, 'B19F宝箱部屋で宝箱を開封できること');
    const logLen19 = deepRun.logs.length;
    const bt19 = backtrackFromPreBossEvent(deepRun, 'BT-DEEP');
    assert.equal(bt19.ok, true);
    assert.equal(bt19.targetFloor, 11);
    assert.equal(deepRun.floor, 11, 'B19Fから8フロア前のB11Fへ戻ること');
    assert.equal(deepRun.maxReachedFloor, 19, 'B19F->B11FでもmaxReachedFloorが19を維持すること');
    assert.ok(dp.relics.relic_power_ring >= 4, 'B19F->B11Fでレリックが保持されること');
    assert.equal(dp.buffs.some((b) => b.type === 'early_blessing'), false, 'B11F戻りでは序盤の加護が付かないこと');
    const bt19Logs = deepRun.logs.slice(logLen19).map((l) => l.text).join('\n');
    assert.ok(bt19Logs.includes('B19F') && bt19Logs.includes('B11F'), `B19F->B11Fログが出ること: ${bt19Logs}`);

    // B29F -> B21F
    setupFloorBattle(deepRun, 29);
    enterPreBossEvent(deepRun, 'merchant');
    assert.equal(deepRun.preBossEvent.backtrackFloor, 21);
    const bt29 = backtrackFromPreBossEvent(deepRun, 'BT-DEEP');
    assert.equal(bt29.ok, true);
    assert.equal(deepRun.floor, 21, 'B29Fから8フロア前のB21Fへ戻ること');
  }

  // 57-3. マルチプレイ投票（全員一致・2Pホスト同数優先・投票切替・3P多数決・AFK代理棄権・退出・remapClientId・v1.1.5旧スナップショット互換）
  {
    const h = mkProf57('MP-H', 'ホスト', 'swordmaster', true);
    const g1 = mkProf57('MP-G1', 'ゲスト1', 'archer', false);
    const g2 = mkProf57('MP-G2', 'ゲスト2', 'saintpriest', false);

    // (a) 2P全員一致で戻る（ホスト先行投票中は遷移せず、ゲスト投票でB1Fへ）
    const r2u = createRunState([h, g1], allUnlocks57, {}, 'normal');
    setupFloorBattle(r2u, 9);
    enterPreBossEvent(r2u, 'merchant');
    const hVote = backtrackFromPreBossEvent(r2u, 'MP-H', { hostClientId: 'MP-H' });
    assert.equal(hVote.ok, true);
    assert.equal(hVote.allDone, false, 'ゲストの買い物/準備完了前は遷移しないこと');
    assert.equal(r2u.phase, 'pre_boss_event');
    assert.equal(r2u.preBossEvent.decisionsByPlayer['MP-H'], 'backtrack');
    const gVote = backtrackFromPreBossEvent(r2u, 'MP-G1', { hostClientId: 'MP-H' });
    assert.equal(gVote.ok, true);
    assert.equal(gVote.allDone, true);
    assert.equal(gVote.resolvedDecision, 'backtrack');
    assert.equal(r2u.floor, 1, '2P全員が戻るを選んだらB1Fへ遷移すること');

    // (b) 2P同数引き分け：ホスト='backtrack' vs ゲスト='boss' -> ホスト優先でB1F（投票切替も確認）
    const r2tieBack = createRunState([h, g1], allUnlocks57, {}, 'normal');
    setupFloorBattle(r2tieBack, 9);
    enterPreBossEvent(r2tieBack, 'chest');
    finishPreBossEvent(r2tieBack, 'MP-H', 'boss', { hostClientId: 'MP-H' });
    assert.equal(r2tieBack.preBossEvent.decisionsByPlayer['MP-H'], 'boss');
    // 待機中にホストが戻るへ投票切替
    backtrackFromPreBossEvent(r2tieBack, 'MP-H', { hostClientId: 'MP-H' });
    assert.equal(r2tieBack.preBossEvent.decisionsByPlayer['MP-H'], 'backtrack', '待機中に進行先投票を切り替えられること');
    const tieRes1 = finishPreBossEvent(r2tieBack, 'MP-G1', 'boss', { hostClientId: 'MP-H' });
    assert.equal(tieRes1.allDone, true);
    assert.equal(tieRes1.resolvedDecision, 'backtrack', '2P同数時はホストの最新投票(backtrack)が優先されること');
    assert.equal(r2tieBack.floor, 1);

    // (c) 2P同数引き分け：ホスト='boss' vs ゲスト='backtrack' -> ホスト優先でB10Fボス
    const r2tieBoss = createRunState([h, g1], allUnlocks57, {}, 'normal');
    setupFloorBattle(r2tieBoss, 9);
    enterPreBossEvent(r2tieBoss, 'merchant');
    backtrackFromPreBossEvent(r2tieBoss, 'MP-G1', { hostClientId: 'MP-H' });
    const tieRes2 = finishPreBossEvent(r2tieBoss, 'MP-H', 'boss', { hostClientId: 'MP-H' });
    assert.equal(tieRes2.allDone, true);
    assert.equal(tieRes2.resolvedDecision, 'boss', '2P同数時にホストがbossならB10Fボスへ進むこと');
    assert.equal(r2tieBoss.floor, 10);
    assert.ok(r2tieBoss.enemies.some((e) => e.isBoss));

    // (d) 3P多数決：ホスト='boss' vs ゲスト2名='backtrack' -> 2対1でB1Fへ
    const r3maj = createRunState([h, g1, g2], allUnlocks57, {}, 'normal');
    setupFloorBattle(r3maj, 9);
    enterPreBossEvent(r3maj, 'merchant');
    finishPreBossEvent(r3maj, 'MP-H', 'boss', { hostClientId: 'MP-H' });
    backtrackFromPreBossEvent(r3maj, 'MP-G1', { hostClientId: 'MP-H' });
    const majRes = backtrackFromPreBossEvent(r3maj, 'MP-G2', { hostClientId: 'MP-H' });
    assert.equal(majRes.allDone, true);
    assert.equal(majRes.resolvedDecision, 'backtrack', '3Pで2名がbacktrackを選んだら多数決でB1Fへ戻ること');
    assert.equal(r3maj.floor, 1);

    // (e) 3Pでゲスト2名が代理操作(AFK)中：'auto'棄権となりホストのbacktrack決定を邪魔しないこと
    const r3proxy = createRunState([h, g1, g2], allUnlocks57, {}, 'normal');
    setupFloorBattle(r3proxy, 19);
    enterPreBossEvent(r3proxy, 'chest');
    const px = resolveProxyPendingPhases(r3proxy, ['MP-G1', 'MP-G2'], 'MP-H');
    assert.equal(px.resolvedCount, 2, '代理ゲスト2名がボス前イベントを自動完了すること');
    assert.equal(r3proxy.preBossEvent.decisionsByPlayer['MP-G1'], 'auto', '代理ゲストはauto棄権として記録されること');
    assert.equal(r3proxy.preBossEvent.decisionsByPlayer['MP-G2'], 'auto');
    const hostBackRes = backtrackFromPreBossEvent(r3proxy, 'MP-H', { hostClientId: 'MP-H' });
    assert.equal(hostBackRes.allDone, true);
    assert.equal(hostBackRes.resolvedDecision, 'backtrack', '代理ゲスト2名がいてもホストのbacktrackがそのまま通ること');
    assert.equal(r3proxy.floor, 11, 'B19FからB11Fへ戻ること');

    // (f) removePlayerFromRun：ホストがbacktrack投票済みで未投票ゲストが退出したらB1Fへ遷移すること
    const rLeave = createRunState([h, g1], allUnlocks57, {}, 'normal');
    setupFloorBattle(rLeave, 9);
    enterPreBossEvent(rLeave, 'merchant');
    backtrackFromPreBossEvent(rLeave, 'MP-H', { hostClientId: 'MP-H' });
    assert.equal(rLeave.phase, 'pre_boss_event');
    const lvRes = removePlayerFromRun(rLeave, 'MP-G1');
    assert.equal(lvRes.ok, true);
    assert.equal(rLeave.phase, 'battle');
    assert.equal(rLeave.floor, 1, '残存ホストのbacktrack投票を尊重してB1Fへ遷移すること');

    // (g) remapClientIdInRunState が hostClientId と decisionsByPlayer を付け替えること
    const rRemap = createRunState([h, g1], allUnlocks57, {}, 'normal');
    setupFloorBattle(rRemap, 9);
    enterPreBossEvent(rRemap, 'merchant');
    backtrackFromPreBossEvent(rRemap, 'MP-H', { hostClientId: 'MP-H' });
    remapClientIdInRunState(rRemap, 'MP-H', 'MP-H-NEW');
    assert.equal(rRemap.hostClientId, 'MP-H-NEW', 'hostClientIdが新IDへ付け替わること');
    assert.equal(rRemap.preBossEvent.decisionsByPlayer['MP-H-NEW'], 'backtrack', 'decisionsByPlayerのキーが新IDへ付け替わること');
    assert.equal(rRemap.preBossEvent.decisionsByPlayer['MP-H'], undefined);

    // (h) 旧v1.1.5スナップショット（fromFloor/backtrackFloor/decisionsByPlayer/hostClientId欠損）でも安全に復元・戻りできること
    storageMod.clearActiveRunSnapshot();
    const oldSnapRun = createRunState([mkProf57('OLD-1', '旧保存', 'swordmaster', true)], allUnlocks57, {}, 'normal');
    setupFloorBattle(oldSnapRun, 9);
    enterPreBossEvent(oldSnapRun, 'merchant');
    delete oldSnapRun.hostClientId;
    delete oldSnapRun.maxReachedFloor;
    delete oldSnapRun.backtrackCount;
    delete oldSnapRun.preBossEvent.fromFloor;
    delete oldSnapRun.preBossEvent.backtrackFloor;
    delete oldSnapRun.preBossEvent.decisionsByPlayer;
    storageMod.saveActiveRunSnapshot({
      mode: 'solo',
      roomCode: '',
      runId: oldSnapRun.runId,
      hostClientId: 'OLD-1',
      selectedDifficulty: 'normal',
      gameState: oldSnapRun,
    });
    const restoredOld = storageMod.loadActiveRunSnapshot();
    assert.ok(restoredOld && restoredOld.gameState.phase === 'pre_boss_event');
    const oldBtRes = backtrackFromPreBossEvent(restoredOld.gameState, 'OLD-1');
    assert.equal(oldBtRes.ok, true, '旧スナップショット形式でもB9F->B1F戻りが安全に動作すること');
    assert.equal(restoredOld.gameState.floor, 1);
    assert.equal(restoredOld.gameState.backtrackCount, 1);
    storageMod.clearActiveRunSnapshot();
  }

  // 57-4. 地下ダンジョン・B表記のエンジン/UI/HTML/CSS/README/SW/RELEASE_NOTES 網羅検証
  {
    // マスターデータの地下ダンジョン化確認
    for (const d of Object.values(DIFFICULTIES)) {
      assert.ok(d.description.includes('地下10階層ごと') && d.description.includes('B10F'), `難易度 ${d.id} が地下表記であること`);
    }
    assert.equal(ACHIEVEMENTS.find((a) => a.id === 'ach_clear_floor_15')?.title, '深蒼の踏破者');
    assert.equal(ACHIEVEMENTS.find((a) => a.id === 'ach_clear_floor_50')?.unlockName, 'B50Fクリア記念魔石');
    assert.ok(ACHIEVEMENTS.find((a) => a.id === 'ach_clear_floor_50')?.unlockEffectDesc.includes('最深域の証'));
    assert.equal(ACHIEVEMENTS.find((a) => a.id === 'ach_floor_100')?.title, '地下百階層の伝説');
    assert.ok(ACHIEVEMENTS.find((a) => a.id === 'ach_floor_10')?.description.includes('B10F'));

    // 戦闘ログのB表記確認
    const logCheckRun = createRunState([mkProf57('LOG-1', 'ログ検証', 'swordmaster', true)], allUnlocks57, {}, 'normal');
    assert.ok(logCheckRun.logs.some((l) => l.text.includes('B1F') && l.text.includes('B10F')), '初期戦闘ログが B1F / B10F 表記であること');
    assert.ok(logCheckRun.logs.some((l) => l.text.includes('B1F〜B3F')), '序盤の加護ログが B1F〜B3F 表記であること');

    // アクティブソースに bare Floor N / bare NF / 上向き塔表現が残っていないこと（v1.1.5以前の歴史RELEASE_NOTES・JSコメント除外）
    const activeFilesToAudit = ['js/data.js', 'js/battle.js', 'js/storage.js', 'js/app.js', 'index.html', 'README.md'];
    const bareFloorRegex = /\bFloor\s*\d|\bFLOOR\s*\d|\bFloor\s*\$\{|\bFLOOR\s*\$\{|(?<![A-Za-z0-9_B])\d+F\b|(?<!B)\$\{[^}]*\}F\b/;
    const upwardTermRegex = /塔|登る|上る|最上階|最上層|蒼穹|頂点の証/;
    for (const rel of activeFilesToAudit) {
      const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n');
      const v115Idx = rel === 'js/data.js' ? lines.findIndex((l) => l.includes("version: '1.1.5'")) : Infinity;
      lines.forEach((line, idx) => {
        if (rel === 'js/data.js' && idx >= v115Idx) return;
        if (rel.endsWith('.js') && /^\s*(\/\/|\*|\/\*)/.test(line)) return;
        assert.equal(bareFloorRegex.test(line), false, `${rel}:${idx + 1} にB無しのフロア表記が残っていないこと: ${line.trim()}`);
        assert.equal(upwardTermRegex.test(line), false, `${rel}:${idx + 1} に地上・塔・上向き表現が残っていないこと: ${line.trim()}`);
      });
    }

    // UI DOM ID・CSS・app.js P2P/モーダル配線・ルールモーダル・README・SW・RELEASE_NOTES検証
    for (const id of [
      'btn-pre-boss-backtrack',
      'pre-boss-backtrack-hint',
      'modal-backtrack-confirm',
      'backtrack-modal-title',
      'btn-close-backtrack-modal',
      'backtrack-confirm-main',
      'backtrack-confirm-desc',
      'backtrack-confirm-warn',
      'btn-confirm-backtrack',
      'btn-cancel-backtrack',
    ]) {
      assert.ok(htmlIds.has(id), `ボス前8フロア戻り用ID ${id} が index.html に存在すること`);
    }
    for (const cls of ['.btn-pre-boss-backtrack', '.is-voted', '.pre-boss-backtrack-hint', '.backtrack-confirm-warn']) {
      assert.ok(css.includes(cls), `css/style.css に ${cls} が定義されていること`);
    }
    for (const sym of [
      "case 'PRE_BOSS_BACKTRACK':",
      'function openBacktrackConfirmModal(',
      'function closeBacktrackConfirmModal(',
      'function executeConfirmedPreBossBacktrack(',
      'function triggerPreBossBacktrack(',
      'backtrackFromPreBossEvent(',
      'formatFloorLabel(',
      'state.backtrackCount || 0',
    ]) {
      assert.ok(appJs.includes(sym), `js/app.js に ${sym} が実装されていること`);
    }
    assert.ok(
      html.includes('地下ダンジョン') &&
        html.includes('B9F→B1F') &&
        html.includes('B19F→B11F') &&
        html.includes('8フロア前'),
      'index.html のルールモーダルに地下ダンジョンと8フロア戻り仕様が記載されていること'
    );
    assert.ok(
      readme.includes('地下ダンジョン') &&
        readme.includes('B9F→B1F') &&
        readme.includes('B19F→B11F') &&
        readme.includes('8フロア前'),
      'README.md に地下ダンジョンと8フロア戻り仕様が記載されていること'
    );
    const swSrc57 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.ok(/const SW_VERSION = '\d+\.\d+\.\d+';/.test(swSrc57) && /const SW_CACHE_REV = '\d+';/.test(swSrc57), 'sw.js にバージョンとキャッシュリビジョンが定義されていること');
    const v116Note = RELEASE_NOTES.find((r) => r.version === '1.1.6');
    assert.ok(v116Note, 'v1.1.6 のリリースノートが存在すること');
    assert.ok(v116Note.items.some((s) => s.includes('8フロア前') && s.includes('B1F') && s.includes('B11F')));
    assert.ok(v116Note.items.some((s) => s.includes('地下ダンジョン') && s.includes('B1F')));
  }
}

// 58. v1.1.7 魔術師スキル「クイックシフト」クールタイム +1 (CT: 2 → 3) 検証
{
  const { SKILLS, RELEASE_NOTES } = dataMod;
  const { createRunState, executePlayerAction, executeEnemyTurn } = battleMod;

  assert.equal(SKILLS.quick_shift.cooldown, 3, 'クイックシフトのクールタイムが 2 → 3 に増加していること');
  assert.equal(SKILLS.quick_shift.hasteAmount, 70, 'クイックシフトの行動ゲージ加速(+70)が維持されていること');
  assert.equal(SKILLS.quick_shift.gaugeCost, 85, 'クイックシフトの消費ゲージ(85)が維持されていること');

  // 2人パーティで別味方へクイックシフトを使用し、直後のCT=3から自ターン経過ごとの減衰(3→2→1→使用可能)を厳密検証
  const mkProf58 = (clientId, name, jobId, isHost = false) => ({
    clientId,
    name,
    jobId,
    emoji: '🧙',
    isHost,
    upgrades: { hp: 0, atk: 0, spd: 20, luck: 0 },
  });
  const allUnlocks58 = new Set(dataMod.ACHIEVEMENTS.map((a) => a.unlockId).filter(Boolean));
  const run58 = createRunState(
    [mkProf58('M-CT', '時空魔術師', 'chronomancer', true), mkProf58('K-CT', '騎士相棒', 'aegisknight', false)],
    allUnlocks58,
    {},
    'normal'
  );
  const mage58 = run58.players[0];
  const ally58 = run58.players[1];
  const enemy58 = run58.enemies[0];
  enemy58.maxHp = enemy58.hp = 999999;
  enemy58.baseSpd = 10;
  for (const e of run58.enemies.slice(1)) {
    e.alive = false;
    e.hp = 0;
  }

  // 魔術師の手番で相棒へクイックシフト発動 -> 別キャラへ手番が移るため直後の CT は厳密に 3
  mage58.gauge = 100;
  ally58.gauge = 99;
  enemy58.gauge = 0;
  run58.activeUnitId = mage58.id;
  assert.equal(executePlayerAction(run58, 'M-CT', 'quick_shift', ally58.id).ok, true, 'クイックシフトが発動できること');
  assert.equal(mage58.cooldowns.quick_shift, 3, 'クイックシフト発動直後の残りCTが 3 であること');

  // 味方＆敵の手番を消化しつつ、魔術師の自ターンが3回巡るまで再使用不可で、3回目に再使用可能となること
  const stepToNextMageTurn = () => {
    let guard = 0;
    while (run58.activeUnitId !== mage58.id && guard < 20) {
      guard += 1;
      const actUnit = [...run58.players, ...run58.enemies].find((u) => u.id === run58.activeUnitId);
      assert.ok(actUnit, '行動中ユニットが存在すること');
      if (actUnit.side === 'player') {
        assert.equal(executePlayerAction(run58, actUnit.clientId, 'guard', actUnit.id).ok, true);
      } else {
        assert.equal(executeEnemyTurn(run58).ok, true);
      }
    }
    assert.equal(run58.activeUnitId, mage58.id, '魔術師の手番へ到達すること');
  };

  // 1回目の自ターン（3 -> 2）: まだ使用不可
  stepToNextMageTurn();
  assert.equal(mage58.cooldowns.quick_shift, 2, '1回目の自ターン開始時に残りCTが 2 へ減ること');
  const cdFail1 = executePlayerAction(run58, 'M-CT', 'quick_shift', ally58.id);
  assert.equal(cdFail1.ok, false, '残りCT 2 ではクイックシフトを使用できないこと');
  assert.equal(executePlayerAction(run58, 'M-CT', 'chrono_bolt', enemy58.id).ok, true);

  // 2回目の自ターン（2 -> 1）: 旧仕様ならここで使えていたが新仕様ではまだ使用不可
  stepToNextMageTurn();
  assert.equal(mage58.cooldowns.quick_shift, 1, '2回目の自ターン開始時に残りCTが 1 へ残ること（旧CT:2と異なり再使用不可）');
  const cdFail2 = executePlayerAction(run58, 'M-CT', 'quick_shift', ally58.id);
  assert.equal(cdFail2.ok, false, '残りCT 1 ではまだクイックシフトを使用できないこと');
  assert.equal(executePlayerAction(run58, 'M-CT', 'chrono_bolt', enemy58.id).ok, true);

  // 3回目の自ターン（1 -> 0 / 解除）: 再使用可能
  stepToNextMageTurn();
  assert.equal(mage58.cooldowns.quick_shift, undefined, '3回目の自ターン開始時にクールダウンが完了すること');
  assert.equal(executePlayerAction(run58, 'M-CT', 'quick_shift', ally58.id).ok, true, '3回目の自ターンでクイックシフトを再発動できること');
  assert.equal(mage58.cooldowns.quick_shift, 3, '再発動後も残りCTが 3 に設定されること');

  const swSrc58 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrc58.includes("SW_VERSION = '1.1.7'") && /const SW_CACHE_REV = '\d+';/.test(swSrc58), 'sw.js が v1.1.7 であること');
  assert.equal(RELEASE_NOTES[0].version, '1.1.7', '最新リリースノートが 1.1.7 であること');
  assert.ok(RELEASE_NOTES[0].items.some((s) => s.includes('クイックシフト') && s.includes('3ターン')));
}

// 59. フッター下部固定表示（ヘッダー同様・スマホ戦闘中は解除）＆ SWキャッシュ更新検証
{
  const appFooterMatch = css.match(/\.app-footer\s*\{[\s\S]*?\}/);
  assert.ok(appFooterMatch, 'css/style.css に .app-footer ルールが存在すること');
  assert.ok(
    appFooterMatch[0].includes('position: sticky;') && appFooterMatch[0].includes('bottom: 0;'),
    '.app-footer が画面下部に sticky 固定されること'
  );
  const mobileMediaIdx = css.indexOf('@media (max-width: 720px)');
  const wideMediaIdx = css.indexOf('@media (min-width: 820px), (orientation: landscape) and (min-width: 560px)');
  const landscapeLowIdx = css.indexOf('@media (orientation: landscape) and (min-width: 560px) and (max-height: 540px)');
  assert.ok(mobileMediaIdx >= 0 && wideMediaIdx > mobileMediaIdx && landscapeLowIdx > wideMediaIdx);
  const mobileCssBlock = css.slice(mobileMediaIdx, wideMediaIdx);
  const landscapeLowCssBlock = css.slice(landscapeLowIdx);
  assert.ok(
    mobileCssBlock.includes('body.in-battle .app-footer') && mobileCssBlock.includes('position: static;'),
    'スマホ縦幅(<=720px)の戦闘中では .app-footer の固定を解除すること'
  );
  assert.ok(
    landscapeLowCssBlock.includes('body.in-battle .app-footer') && landscapeLowCssBlock.includes('position: static;'),
    'スマホ横向き低画面(<=540px)の戦闘中では .app-footer の固定を解除すること'
  );
  const swSrc59 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(
    swSrc59.includes("SW_VERSION = '1.1.7'") && /const SW_CACHE_REV = '\d+';/.test(swSrc59),
    'sw.js のバージョンが 1.1.7 でキャッシュリビジョンが定義されていること'
  );
  assert.equal(dataMod.GAME_CONFIG.APP_VERSION, '1.1.7', 'APP_VERSION が 1.1.7 据え置きであること');
  assert.equal(dataMod.RELEASE_NOTES[0].version, '1.1.7', '更新履歴が追加されていないこと');
}

// 60. 隠し機能：チャットで「Neubrutalism」送信によるUIスタイル切替（ログ非保存・バージョン＆更新履歴据え置き・SW r3）検証
{
  assert.ok(
    html.includes("localStorage.getItem('yuru_rogue_ui_style_v1')") &&
      html.includes("root.dataset.uiStyle = 'neubrutalism'"),
    'index.html の先行スクリプトで保存済み Neubrutalism スタイルが初期復元されること'
  );
  assert.ok(
    appJs.includes("const UI_STYLE_STORAGE_KEY = 'yuru_rogue_ui_style_v1';") &&
      appJs.includes('function applyUiStyle(') &&
      appJs.includes('function toggleNeubrutalismStyle(') &&
      appJs.includes('function tryHandleSecretChatCommand('),
    'js/app.js に隠しUIスタイル切替関数が定義されていること'
  );

  // chat-form submit と sendChatOrReaction の両方でチャット配信・ログ記録より前にコマンドを捕捉すること
  const chatFormMatch = appJs.match(/\$\('chat-form'\)\.addEventListener\('submit'[\s\S]*?\n  \}\);/);
  assert.ok(chatFormMatch, 'chat-form submit ハンドラが見つかること');
  const formBody = chatFormMatch[0];
  assert.ok(
    formBody.includes('if (tryHandleSecretChatCommand(text)) return;') &&
      formBody.indexOf('tryHandleSecretChatCommand(text)') < formBody.indexOf('sendChatOrReaction(text)'),
    'chat-form submit が sendChatOrReaction より前に隠しコマンドを捕捉すること'
  );

  const sendFnMatch = appJs.match(/function sendChatOrReaction\(text\)\s*\{[\s\S]*?\n\}/);
  assert.ok(sendFnMatch, 'sendChatOrReaction 関数が見つかること');
  const sendBody = sendFnMatch[0];
  assert.ok(
    sendBody.includes('if (tryHandleSecretChatCommand(text)) return;') &&
      sendBody.indexOf('tryHandleSecretChatCommand(text)') < sendBody.indexOf('deliverChatLocally(') &&
      sendBody.indexOf('tryHandleSecretChatCommand(text)') < sendBody.indexOf('broadcastToGuests(') &&
      sendBody.indexOf('tryHandleSecretChatCommand(text)') < sendBody.indexOf('sendToHost('),
    'sendChatOrReaction でもチャットログ出力・P2P送信より前に隠しコマンドを遮断すること'
  );

  // 関数単体実行シミュレーション：Neubrutalism 送信で ON/OFF 切替・localStorage 保存・通常文は素通り
  const themeBlockMatch = appJs.match(
    /function getThemeMetaColor[\s\S]*?function tryHandleSecretChatCommand[\s\S]*?\n\}/
  );
  assert.ok(themeBlockMatch, 'getThemeMetaColor〜tryHandleSecretChatCommand ブロックが抽出できること');
  const mockStore = new Map();
  const mockDataset = { theme: 'dark-hc' };
  let metaColor = '#0a0c10';
  const toasts = [];
  const harness = new Function(
    'mockStore',
    'mockDataset',
    'onMetaColor',
    'toasts',
    `
    const UI_STYLE_STORAGE_KEY = 'yuru_rogue_ui_style_v1';
    let currentTheme = 'dark-hc';
    let currentUiStyle = 'default';
    const document = { documentElement: { dataset: mockDataset } };
    const localStorage = {
      setItem: (k, v) => mockStore.set(k, v),
      getItem: (k) => mockStore.get(k) ?? null,
    };
    const $ = (id) => id === 'meta-theme-color' ? { setAttribute: (_k, v) => onMetaColor(v) } : null;
    const sound = { play: () => {}, haptic: () => {} };
    const showToast = (t, b) => toasts.push({ t, b });
    ${themeBlockMatch[0]}
    return {
      run: (txt) => tryHandleSecretChatCommand(txt),
      getStyle: () => currentUiStyle,
      setTheme: (th) => { currentTheme = th; mockDataset.theme = th; },
    };
    `
  )(mockStore, mockDataset, (v) => { metaColor = v; }, toasts);

  assert.equal(harness.run('こんにちは'), false, '通常チャット文は隠しコマンドとして消費されないこと');
  assert.equal(harness.getStyle(), 'default');
  assert.equal(mockDataset.uiStyle, undefined);

  assert.equal(harness.run('Neubrutalism'), true, 'Neubrutalism 送信が隠しコマンドとして処理されること');
  assert.equal(harness.getStyle(), 'neubrutalism');
  assert.equal(mockDataset.uiStyle, 'neubrutalism');
  assert.equal(mockStore.get('yuru_rogue_ui_style_v1'), 'neubrutalism');
  assert.equal(metaColor, '#0a0c10');
  assert.equal(toasts.length, 1);

  harness.setTheme('light-hc');
  assert.equal(harness.run('  neubrutalism  '), true, '大文字小文字・前後空白を問わず再送信でOFFへ戻せること');
  assert.equal(harness.getStyle(), 'default');
  assert.equal(mockDataset.uiStyle, undefined);
  assert.equal(mockStore.get('yuru_rogue_ui_style_v1'), 'default');
  assert.equal(metaColor, '#ffffff');
  assert.equal(toasts.length, 2);

  // CSS：モノトーン維持＆角とシャドウの角の間を埋める押し出しシャドウが Dark/Light 両対応で定義されていること
  const nbCssStart = css.indexOf("[data-ui-style='neubrutalism']");
  assert.ok(nbCssStart > 0, "css/style.css に [data-ui-style='neubrutalism'] が存在すること");
  const nbCssBlock = css.slice(nbCssStart);
  assert.ok(
    nbCssBlock.includes("[data-ui-style='neubrutalism'][data-theme='light-hc']") &&
      nbCssBlock.includes('--nb-extrude-5:') &&
      nbCssBlock.includes('0.5px 0.5px 0 var(--nb-shadow)') &&
      nbCssBlock.includes('5px 5px 0 var(--nb-shadow)') &&
      nbCssBlock.includes('box-shadow: var(--nb-extrude-5);'),
    'css/style.css に角埋め押し出しシャドウの Neubrutalism スタイルが定義されていること'
  );
  assert.equal(
    nbCssBlock.includes('--bg-canvas:') || nbCssBlock.includes('--fg-default:'),
    false,
    'Neubrutalism スタイルが基本のモノトーン配色（--bg-canvas / --fg-default 等）を上書きしていないこと'
  );
  assert.equal(
    nbCssBlock.includes('--radius-') || nbCssBlock.includes('border-radius: 0'),
    false,
    'Neubrutalism スタイルが元の角丸（--radius-* / border-radius）を角落ちさせず維持していること'
  );
  // 選択時レイアウト崩れ防止（通常/Neubrutalism共通の余白事前確保）＆ 支援対象/手番カードの outline-shadow 重なり解消検証
  const unitCardBase = css.match(/\.unit-card\s*\{[\s\S]*?\}/);
  const skillBtnBase = css.match(/\.skill-btn\s*\{[\s\S]*?\}/);
  const jobCardBase = css.match(/\.job-card\s*\{[\s\S]*?\}/);
  const diffCardBase = css.match(/\.diff-card\s*\{[\s\S]*?\}/);
  assert.ok(
    unitCardBase?.[0].includes('margin: 1px;') &&
      skillBtnBase?.[0].includes('margin: 1px;') &&
      jobCardBase?.[0].includes('margin: 1px;') &&
      diffCardBase?.[0].includes('margin: 1px;'),
    '選択時に枠が太くなる主要カード/ボタンが最初から1pxマージンを確保してレイアウト崩れを防いでいること'
  );
  assert.ok(
    nbCssBlock.includes("[data-ui-style='neubrutalism'] .unit-card.selected-ally-target") &&
      nbCssBlock.includes("[data-ui-style='neubrutalism'] .unit-card.active-turn") &&
      nbCssBlock.includes('outline: none;') &&
      nbCssBlock.includes("[data-ui-style='neubrutalism'] .timeline-wrapper") &&
      nbCssBlock.includes("[data-ui-style='neubrutalism'] .units-grid"),
    'Neubrutalism 時に支援対象・手番カードの outline とシャドウの重なりが解消され、親枠内余白が確保されていること'
  );

  // バージョン・更新履歴・README は据え置き（隠し機能）、SW キャッシュリビジョンのみ r5 へ更新
  assert.equal(dataMod.GAME_CONFIG.APP_VERSION, '1.1.7', 'APP_VERSION が 1.1.7 据え置きであること');
  assert.equal(dataMod.RELEASE_NOTES[0].version, '1.1.7', '更新履歴に新規バージョンが追加されていないこと');
  assert.equal(
    dataMod.RELEASE_NOTES.some((r) => JSON.stringify(r).toLowerCase().includes('neubrutalism')),
    false,
    '更新履歴に隠し機能 Neubrutalism が記載されていないこと'
  );
  const swSrc60 = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(
    swSrc60.includes("SW_VERSION = '1.1.7'") && swSrc60.includes("SW_CACHE_REV = '5'"),
    'sw.js が v1.1.7-r5 であること'
  );
}

console.log('✅ v1.1.7 隠しNeubrutalismスタイル＆選択枠ズレ防止(SW r5)を含む全検証に完全合格しました！');
