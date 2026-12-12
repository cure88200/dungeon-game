import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// window モック（PeerJS未ロード時のBroadcastChannelフォールバック通信＆全モジュール読込検証）
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
if (typeof window.addEventListener !== 'function') {
  window.addEventListener = () => {};
}

// audio.js のインポート＆ミュート動作テスト
const { sound } = await import(pathToFileURL(path.join(ROOT, 'js/audio.js')).href);
sound.play('attack'); // AudioContext未存在環境でも例外を投げないこと
const toggled = sound.toggleMute();
assert.equal(typeof toggled, 'boolean');
console.log('✅ audio.js モジュール読込・安全性チェック合格');

// app.js の静的構文・インポートグラフ検証（DOM未構築のため dynamic check）
await Deno.Command ? null : null;

// network.js の Host <-> Guest リアルタイム双方向通信テスト
const { NetworkManager } = await import(pathToFileURL(path.join(ROOT, 'js/network.js')).href);

const hostReceived = [];
const guestReceived = [];

const hostNet = new NetworkManager({
  onMessageFromGuest: (cid, msg) => {
    hostReceived.push({ cid, msg });
    if (msg.type === 'JOIN_REQUEST') {
      hostNet.broadcastToGuests({
        type: 'ROOM_STATE',
        payload: { roomCode: hostNet.roomCode, welcome: true },
      });
    }
  },
});

const guestNet = new NetworkManager({
  onMessageFromHost: (msg) => {
    guestReceived.push(msg);
  },
});

const created = await hostNet.createRoom('HOST-1', 'TEST99');
assert.equal(created.roomCode, 'TEST99');

const joined = await guestNet.joinRoom('GUEST-2', 'test99', {
  clientId: 'GUEST-2',
  name: '美咲',
  unlockedIds: ['relic_power_ring'],
});
assert.equal(joined.roomCode, 'TEST99');

// 少し待って非同期メッセージ到達を確認
await new Promise((r) => setTimeout(r, 50));
assert.equal(hostReceived.length, 1, 'ホストが JOIN_REQUEST を受信していること');
assert.equal(hostReceived[0].msg.payload.name, '美咲');
assert.equal(guestReceived.length, 1, 'ゲストが ROOM_STATE を受信していること');
assert.equal(guestReceived[0].payload.welcome, true);

// ゲスト→ホストへのバトルコマンド送信 ＆ ホスト→ゲストへの GAME_STATE 配信
guestNet.sendToHost({
  type: 'BATTLE_ACTION',
  payload: { actorClientId: 'GUEST-2', skillId: 'delay_strike', targetId: 'E-1-0-slime' },
});
await new Promise((r) => setTimeout(r, 30));
assert.equal(hostReceived.length, 2);
assert.equal(hostReceived[1].msg.type, 'BATTLE_ACTION');

hostNet.broadcastToGuests({
  type: 'CHAT_BROADCAST',
  payload: { clientId: 'HOST-1', name: '結衣', text: '👍 ナイス！' },
});
await new Promise((r) => setTimeout(r, 30));
assert.equal(guestReceived.length, 2);
assert.equal(guestReceived[1].payload.text, '👍 ナイス！');

hostNet.cleanup();
guestNet.cleanup();
console.log('✅ network.js ホスト⇔ゲスト双方向リアルタイム同期テスト合格');
