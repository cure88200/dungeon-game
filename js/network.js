/**
 * P2Pネットワーク・同期レイヤー (WebRTC / PeerJS + ローカルBroadcastChannelフォールバック)
 * ホスト権威（Host-Authoritative）モデルで状態と入力イベントを送受信する
 */

const PEER_ID_PREFIX = 'yuru-rogue-v1-';
const DEFAULT_PEER_OPTIONS = {
  debug: 1,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  },
};

/** 読みやすく入力しやすい8文字のルームIDを生成 (32^8 ≒ 1.1兆通りで総当たり防止) */
export function generateRoomCode(len = 8) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint32Array(len);
    crypto.getRandomValues(arr);
    for (let i = 0; i < len; i++) {
      code += chars[arr[i] % chars.length];
    }
    return code;
  }
  for (let i = 0; i < len; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/** ルームID文字列を正規化 */
export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
}

export class NetworkManager {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.role = 'none'; // 'none' | 'solo' | 'host' | 'guest'
    this.roomCode = '';
    this.transportType = 'webrtc'; // 'webrtc' | 'local-bc' | 'solo'
    this.peer = null;
    this.hostConn = null; // ゲスト時のホストへの接続
    this.guestConns = new Map(); // ホスト時の clientId -> connection アダプタ
    this.peerToClientMap = new Map(); // PeerID -> clientId
    this.bc = null; // BroadcastChannel (フォールバック用)
    this.localClientId = '';
  }

  /** 現在の接続をすべてクリーンアップ */
   cleanup() {
    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch (_) {}
      this.hostConn = null;
    }
    for (const adapter of this.guestConns.values()) {
      try {
        adapter.close();
      } catch (_) {}
    }
    this.guestConns.clear();
    this.peerToClientMap.clear();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch (_) {}
      this.peer = null;
    }
    if (this.bc) {
      try {
        this.bc.close();
      } catch (_) {}
      this.bc = null;
    }

    this.role = 'none';
    this.roomCode = '';
  }

  /** ソロモードとして即時開始（P2P待機なし） */
  startSolo(localClientId) {
    this.cleanup();
    this.localClientId = localClientId;
    this.role = 'solo';
    this.transportType = 'solo';
    this.roomCode = 'SOLO';
    this._emitStatus('ソロプレイ中');
  }

  /** ホストとして部屋を作成する */
  async createRoom(localClientId, preferredCode = '') {
    this.cleanup();
    this.localClientId = localClientId;
    this.role = 'host';
    this.roomCode = normalizeRoomCode(preferredCode) || generateRoomCode(8);

    // 同一ブラウザ内オフライン時の保険として BroadcastChannel も待機させておく
    this._setupHostBroadcastFallback(this.roomCode);

    const hasPeerLib = await this._waitForPeerReady(5000);
    if (!hasPeerLib || typeof window.Peer === 'undefined') {
      // PeerJS CDNが読み込めないオフライン環境ではローカルチャンネルモードで起動
      this.transportType = 'local-bc';
      this._emitStatus(`ルーム [${this.roomCode}] で待機中`);
      return { roomCode: this.roomCode, transport: this.transportType };
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const fullPeerId = PEER_ID_PREFIX + this.roomCode;

      const fallbackTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.transportType = 'local-bc';
          this._emitStatus(`ルーム [${this.roomCode}] で待機中`);
          resolve({ roomCode: this.roomCode, transport: this.transportType });
        }
      }, 9000);

      try {
        const peer = new window.Peer(fullPeerId, DEFAULT_PEER_OPTIONS);
        this.peer = peer;

        peer.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallbackTimer);
          this.transportType = 'webrtc';
          this._emitStatus(`ルーム [${this.roomCode}] で待機中`);
          resolve({ roomCode: this.roomCode, transport: 'webrtc' });
        });

        peer.on('connection', (conn) => {
          this._handleIncomingPeerConnection(conn);
        });

        peer.on('error', (err) => {
          console.warn('PeerJS Host Error:', err);
          if (!settled) {
            clearTimeout(fallbackTimer);
            if (err && err.type === 'unavailable-id') {
              settled = true;
              this.cleanup();
              reject(new Error('そのルームIDは既に使用中です。別のIDをお試しください。'));
              return;
            }
            settled = true;
            this.transportType = 'local-bc';
            this._emitStatus(`ルーム [${this.roomCode}] で待機中`);
            resolve({ roomCode: this.roomCode, transport: 'local-bc' });
          }
        });
      } catch (err) {
        clearTimeout(fallbackTimer);
        if (!settled) {
          settled = true;
          this.transportType = 'local-bc';
          resolve({ roomCode: this.roomCode, transport: 'local-bc' });
        }
      }
    });
  }

  /** PeerJSスクリプト読込完了を待機する（招待URL直後の競合防止） */
  async _waitForPeerReady(timeoutMs = 5000) {
    if (typeof window.Peer !== 'undefined') return true;
    const deadline = Date.now() + timeoutMs;
    while (typeof window.Peer === 'undefined' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    return typeof window.Peer !== 'undefined';
  }

  /** ゲストとして指定ルームIDへ接続する */
  async joinRoom(localClientId, roomCode, joinPayload) {
    const cleanCode = normalizeRoomCode(roomCode);
    if (!cleanCode) {
      throw new Error('ルームIDを入力してください。');
    }

    this.cleanup();
    this.localClientId = localClientId;
    this.role = 'guest';
    this.roomCode = cleanCode;
    this._emitStatus(`ルーム [${cleanCode}] に接続中...`);

    try {
      const hasPeerLib = await this._waitForPeerReady(5000);
      if (hasPeerLib && typeof window.Peer !== 'undefined') {
        try {
          await this._joinViaWebRTC(cleanCode, joinPayload);
          return { roomCode: cleanCode, transport: 'webrtc' };
        } catch (webrtcErr) {
          console.warn('WebRTC接続失敗、同一ブラウザBroadcastChannelを試行します:', webrtcErr);
        }
      }

      // フォールバック：同一ブラウザ別タブのホストを探す
      await this._joinViaBroadcastChannel(cleanCode, joinPayload);
      return { roomCode: cleanCode, transport: 'local-bc' };
    } catch (err) {
      this.cleanup();
      throw err;
    }
  }

  _joinViaWebRTC(cleanCode, joinPayload) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const targetPeerId = PEER_ID_PREFIX + cleanCode;
      const peer = new window.Peer(DEFAULT_PEER_OPTIONS);
      this.peer = peer;

      const releasePeer = () => {
        try {
          peer.destroy();
        } catch (_) {}
        if (this.peer === peer) {
          this.peer = null;
        }
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          releasePeer();
          reject(new Error('WebRTC接続がタイムアウトしました。'));
        }
      }, 12000);

      peer.on('open', () => {
        const conn = peer.connect(targetPeerId, { reliable: true });

        conn.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.transportType = 'webrtc';
          this.hostConn = {
            send: (msg) => conn.send(msg),
            close: () => conn.close(),
          };
          this._emitStatus(`ルーム [${cleanCode}] に参加中`);

          // 参加リクエスト（アンロックリスト・育成データ付き）を送信
          this.sendToHost({
            type: 'JOIN_REQUEST',
            payload: joinPayload,
          });
          resolve();
        });

        conn.on('data', (data) => {
          this.callbacks.onMessageFromHost?.(data);
        });

        conn.on('close', () => {
          if (this.role === 'guest') {
            this.callbacks.onHostDisconnected?.();
          }
        });

        conn.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            releasePeer();
            reject(err);
          }
        });
      });

      peer.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          releasePeer();
          reject(err);
        }
      });
    });
  }

  /** ホスト側：WebRTCの着信コネクション処理 */
  _handleIncomingPeerConnection(conn) {
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      let boundClientId = this.peerToClientMap.get(conn.peer);

      if (msg.type === 'JOIN_REQUEST') {
        const requestedId =
          typeof msg.payload?.clientId === 'string'
            ? msg.payload.clientId.trim().slice(0, 32)
            : '';
        if (!requestedId || requestedId === this.localClientId) {
          try {
            conn.close();
          } catch (_) {}
          return;
        }
        // 再接続／再合流時は古い死にコネクションを残さず新しい生存コネクションへ差し替える
        if (!boundClientId && this.guestConns.has(requestedId)) {
          const prevAdapter = this.guestConns.get(requestedId);
          this.guestConns.delete(requestedId);
          if (prevAdapter?.rawConn) {
            this.peerToClientMap.delete(prevAdapter.rawConn.peer);
          }
          try {
            prevAdapter?.close?.();
          } catch (_) {}
        }

        boundClientId = requestedId;
        this.peerToClientMap.set(conn.peer, boundClientId);
        this.guestConns.set(boundClientId, {
          rawConn: conn,
          send: (outMsg) => {
            if (conn.open) conn.send(outMsg);
          },
          close: () => conn.close(),
        });
      }

      // 未登録のコネクションからは JOIN_REQUEST 以外を受け付けない（なりすまし・不正操作防止）
      if (!boundClientId) return;

      this.callbacks.onMessageFromGuest?.(boundClientId, msg);
    });

    conn.on('close', () => {
      const cid = this.peerToClientMap.get(conn.peer);
      this.peerToClientMap.delete(conn.peer);
      if (cid) {
        const current = this.guestConns.get(cid);
        // すでに新しいコネクションへ差し替え済みなら切断通知を発火しない
        if (current && current.rawConn === conn) {
          this.guestConns.delete(cid);
          this.callbacks.onGuestDisconnected?.(cid);
        }
      }
    });
  }

  /** ホスト側：BroadcastChannel によるローカル別タブフォールバック待機 */
  _setupHostBroadcastFallback(roomCode) {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel(`yuru_rogue_bc_${roomCode}`);
    this.bc = bc;

    bc.onmessage = (ev) => {
      const packet = ev.data;
      if (!packet || packet.to !== 'HOST') return;
      const fromClientId = typeof packet.from === 'string' ? packet.from.trim().slice(0, 32) : '';
      const msg = packet.msg;
      if (!fromClientId || fromClientId === this.localClientId) return;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'JOIN_REQUEST') {
        if (!this.guestConns.has(fromClientId)) {
          this.guestConns.set(fromClientId, {
            send: (outMsg) => {
              bc.postMessage({
                to: fromClientId,
                from: 'HOST',
                msg: outMsg,
              });
            },
            close: () => {},
          });
        }
      } else if (!this.guestConns.has(fromClientId)) {
        return;
      }

      if (msg.type === 'GUEST_LEAVE') {
        this.guestConns.delete(fromClientId);
        this.callbacks.onGuestDisconnected?.(fromClientId);
        return;
      }
      this.callbacks.onMessageFromGuest?.(fromClientId, msg);
    };

    window.addEventListener('beforeunload', () => {
      if (this.role === 'host' && this.bc) {
        try {
          this.bc.postMessage({ to: 'ALL', from: 'HOST', msg: { type: 'HOST_CLOSED' } });
        } catch (_) {}
      }
    });
  }

  /** ゲスト側：BroadcastChannel によるローカル別タブ接続 */
  _joinViaBroadcastChannel(cleanCode, joinPayload) {
    return new Promise((resolve, reject) => {
      if (typeof BroadcastChannel === 'undefined') {
        reject(new Error('指定されたルームが見つかりませんでした。'));
        return;
      }

      const bc = new BroadcastChannel(`yuru_rogue_bc_${cleanCode}`);
      this.bc = bc;
      let connected = false;

      const timer = setTimeout(() => {
        if (!connected) {
          bc.close();
          this.bc = null;
          reject(new Error(`ルーム [${cleanCode}] が見つからないか、ホストが不在です。`));
        }
      }, 2500);

      bc.onmessage = (ev) => {
        const packet = ev.data;
        if (!packet || packet.from !== 'HOST') return;
        if (packet.to !== 'ALL' && packet.to !== this.localClientId) return;

        if (packet.msg?.type === 'HOST_CLOSED') {
          this.callbacks.onHostDisconnected?.();
          return;
        }

        if (!connected) {
          connected = true;
          clearTimeout(timer);
          this.transportType = 'local-bc';
          this._emitStatus(`ルーム [${cleanCode}] に参加中`);
          resolve();
        }
        this.callbacks.onMessageFromHost?.(packet.msg);
      };

      this.hostConn = {
        send: (msg) => {
          bc.postMessage({
            to: 'HOST',
            from: this.localClientId,
            msg,
          });
        },
        close: () => {
          try {
            bc.postMessage({
              to: 'HOST',
              from: this.localClientId,
              msg: { type: 'GUEST_LEAVE', payload: { clientId: this.localClientId } },
            });
          } catch (_) {}
          bc.close();
        },
      };

      // 参加リクエストを送信（ホストがいれば ROOM_STATE 等が返ってきて connected になる）
      this.sendToHost({
        type: 'JOIN_REQUEST',
        payload: joinPayload,
      });
    });
  }

  /** ゲスト→ホストへメッセージ送信 */
  sendToHost(message) {
    if (this.role === 'guest' && this.hostConn) {
      this.hostConn.send(message);
    }
  }

  /** ホスト→全ゲストへブロードキャスト送信 */
  broadcastToGuests(message) {
    if (this.role !== 'host') return;
    for (const adapter of this.guestConns.values()) {
      try {
        adapter.send(message);
      } catch (err) {
        console.warn('ゲストへの送信エラー:', err);
      }
    }
  }

  /** ホスト→特定のゲスト1人へ送信 */
  sendToGuest(clientId, message) {
    if (this.role !== 'host') return;
    const adapter = this.guestConns.get(clientId);
    if (adapter) {
      try {
        adapter.send(message);
      } catch (_) {}
    }
  }

  /** ホスト側：指定ゲストの接続を管理テーブルから即時除外し、通知パケット到達猶予の後に回線を閉じる */
  disconnectGuest(clientId) {
    if (this.role !== 'host' || !clientId) return;
    const adapter = this.guestConns.get(clientId);
    if (!adapter) return;
    this.guestConns.delete(clientId);
    if (adapter.rawConn?.peer) {
      this.peerToClientMap.delete(adapter.rawConn.peer);
    }
    setTimeout(() => {
      try {
        adapter.close?.();
      } catch (_) {}
    }, 120);
  }

  /** ホスト側：元キャラ復帰時に古いclientIdの残存コネクションを切断イベント発火なしで切り離す */
  detachGuestConnection(oldClientId) {
    if (this.role !== 'host' || !oldClientId) return;
    const adapter = this.guestConns.get(oldClientId);
    if (!adapter) return;
    this.guestConns.delete(oldClientId);
    if (adapter.rawConn?.peer) {
      this.peerToClientMap.delete(adapter.rawConn.peer);
    }
    try {
      adapter.close?.();
    } catch (_) {}
  }

  _emitStatus(text) {
    this.callbacks.onStatusChange?.(text);
  }
}
