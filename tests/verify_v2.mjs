import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

localStorage.clear();
sessionStorage.clear();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. HTML内のIDと app.js 内の $('...') 参照の完全一致チェック
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const jsReferencedIds = [...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const missingIds = jsReferencedIds.filter((id) => !htmlIds.has(id));
assert.deepEqual(
  missingIds,
  [],
  `index.html に存在しないIDが app.js で参照されています: ${missingIds.join(', ')}`
);
console.log(`✅ DOM ID整合性チェック合格 (HTML ID数: ${htmlIds.size}, JS参照箇所: ${jsReferencedIds.length})`);

// 2. 全絵文字モジュールの検証（750種以上のカタログ＆ZWJ複合絵文字1文字抽出）
const emojiMod = await import(pathToFileURL(path.join(ROOT, 'js/emojis.js')).href);
assert.ok(emojiMod.ALL_PRESET_EMOJIS.length > 500, `絵文字プリセット数が十分あること (${emojiMod.ALL_PRESET_EMOJIS.length}種)`);
assert.equal(emojiMod.extractSingleEmoji('🧑‍🚀ロケット'), '🧑‍🚀', 'ZWJ結合絵文字も壊さず1文字抽出できること');
assert.equal(emojiMod.extractSingleEmoji('❤️‍🔥炎'), '❤️‍🔥', '異体字＋ZWJ絵文字も1文字抽出できること');
assert.equal(emojiMod.extractSingleEmoji('   ', '🐱'), '🐱', '空文字はフォールバックを返すこと');
console.log(`✅ 全絵文字モジュール検証合格 (収録プリセット数: ${emojiMod.ALL_PRESET_EMOJIS.length}種 + 任意Unicode直接入力対応)`);

// 3. 全8ジョブ定義・スキル参照整合性チェック
const dataMod = await import(pathToFileURL(path.join(ROOT, 'js/data.js')).href);
const storageMod = await import(pathToFileURL(path.join(ROOT, 'js/storage.js')).href);
const battleMod = await import(pathToFileURL(path.join(ROOT, 'js/battle.js')).href);

const jobList = Object.values(dataMod.JOBS);
assert.equal(jobList.length, 9, '全9ジョブが定義されていること');
for (const job of jobList) {
  for (const skId of job.starterSkills) {
    assert.ok(dataMod.SKILLS[skId], `ジョブ ${job.id} の初期スキル ${skId} が SKILLS に存在すること`);
  }
}

// 4. アンロック時の達成理由（description）＆効果説明（unlockEffectDesc）チェック
const achRes = storageMod.recordStatsAndCheckUnlocks({ kills: 5, skillsUsed: 6 });
// 3体撃破(バーサーカー), 5体撃破(時空の歯車), 6回スキル使用(トリックスター) の3つが解放されるはず！
assert.equal(achRes.newlyUnlocked.length, 3);
for (const ach of achRes.newlyUnlocked) {
  assert.ok(ach.description && ach.description.length > 5, '達成理由(description)が明記されていること');
  assert.ok(ach.unlockEffectDesc && ach.unlockEffectDesc.length > 5, '解放要素の効果詳細が明記されていること');
}
assert.ok(achRes.save.unlockedIds.includes('berserker'), 'バーサーカーが解放されていること');
assert.ok(achRes.save.unlockedIds.includes('trickster'), 'トリックスターが解放されていること');
console.log('✅ ジョブアンロック＆達成理由メタデータ検証合格');

// 5. 全7ジョブそれぞれでバトル状態を生成し、全初期スキルを発動してもエラーが起きないか総当たり検証！
for (const job of jobList) {
  const run = battleMod.createRunState(
    [
      {
        clientId: `C-${job.id}`,
        name: job.name,
        avatar: '🦖',
        jobId: job.id,
        unlockedIds: achRes.save.unlockedIds,
        upgrades: { hp: 1, atk: 1, spd: 1, luck: 1 },
      },
    ],
    achRes.save.unlockedIds,
    {}
  );
  const player = run.players[0];
  assert.equal(player.icon, '🦖', 'カスタム絵文字がバトルユニットに反映されること');
  assert.equal(player.jobId, job.id);

  // 各初期スキルのタイムライン予測プレビュー＆実発動テスト
  for (const skId of job.starterSkills) {
    // 敵が全滅していたら次のフロアを補充
    if (!run.enemies.some((e) => e.alive)) {
      battleMod.setupFloorBattle(run, 2);
    }
    run.phase = 'battle';
    run.activeUnitId = player.id;
    player.cooldowns = {};
    const targetId =
      dataMod.SKILLS[skId].targetType === 'enemy_single'
        ? run.enemies.find((e) => e.alive).id
        : player.id;

    const tl = battleMod.predictTimeline(run, {
      actorId: player.id,
      skillId: skId,
      targetId,
    }, 9);
    assert.ok(tl.length > 0, `${job.name} のスキル ${skId} の予測タイムラインが計算できること`);

    const exec = battleMod.executePlayerAction(run, player.clientId, skId, targetId);
    assert.equal(exec.ok, true, `${job.name} のスキル ${skId} が正常に発動できること`);
    if (exec.castingStarted) {
      run.phase = 'battle';
      run.activeUnitId = player.id;
      battleMod.executePendingCastTurn(run);
    }
  }
}
console.log('✅ 全9ジョブ・全専用スキルの予測タイムライン＆バトル発動総当たり検証合格！');
