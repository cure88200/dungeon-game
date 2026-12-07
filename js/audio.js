/**
 * Web Audio API 効果音 ＋ Web Vibration API スマホ触覚フィードバックモジュール
 * 外部音声ファイル不要・非対応端末（PCや一部ブラウザ）でも安全にスキップされる
 */

const MUTE_STORAGE_KEY = 'yuru_rogue_muted_v1';
const VIBE_STORAGE_KEY = 'yuru_rogue_vibrate_v1';

export const HAPTIC_PATTERNS = {
  turn: [22, 72, 20], // 自分のターン到来：他通知と区別しやすい専用2連振動
  remind: [34, 65, 34, 65, 58], // ホストからのReady催促：3連通知リズム
  tap: [10], // UIタップ：極小1回
  attack: [40], // 通常攻撃：1回しっかり
  heavy: [60], // 強攻撃・全体攻撃：重めに1回
  crit: [78], // 会心の一撃：強く鋭く1回
  delay: [44, 42, 18], // 遅延攻撃：押し戻す長短2連
  summon: [28, 42, 66], // 召喚発動：小→大へ共鳴
  hit: [22, 36, 22, 36, 22], // 被ダメージ時：短い振動が3回（ダ・ダ・ダ）
  hit_heavy: [32, 36, 32, 36, 48], // 強撃・ボスブレス被弾時：強めの短振動3回
  hit_guard: [30, 80, 16], // 防御軽減時：受け止めて止める2拍
  evade: [14, 24, 34], // 回避成功時：軽やかに抜ける振動
  heal: [20, 45, 42], // 回復・バフ：短→中
  unlock: [24, 35, 24, 35, 24, 45, 90], // 実績解除・勝利：祝福の4拍リズム
};

class SoundManager {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem(MUTE_STORAGE_KEY) === 'true';
    this.vibrateEnabled = localStorage.getItem(VIBE_STORAGE_KEY) !== 'false';
  }

  /** ユーザー操作後にAudioContextを初期化する */
  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_STORAGE_KEY, String(this.muted));
    if (!this.muted) {
      this.play('click');
    }
    return this.muted;
  }

  toggleVibrate() {
    this.vibrateEnabled = !this.vibrateEnabled;
    localStorage.setItem(VIBE_STORAGE_KEY, String(this.vibrateEnabled));
    if (this.vibrateEnabled) {
      this.haptic('turn');
    }
    return this.vibrateEnabled;
  }

  /** スマホ向け触覚フィードバック（非対応環境では無害に無視） */
  haptic(kind) {
    if (!this.vibrateEnabled) return;
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    const pattern = HAPTIC_PATTERNS[kind];
    if (!pattern) return;
    try {
      navigator.vibrate(pattern);
    } catch (_) {}
  }

  /** 単音オシレーター再生ヘルパー */
  _tone(freq, type, duration, gainVal = 0.12, slideTo = null, delaySec = 0) {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    const now = this.ctx.currentTime + delaySec;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
    }

    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  /** 効果音プリセット再生 */
  play(name) {
    if (this.muted) return;
    switch (name) {
      case 'click':
        this._tone(660, 'sine', 0.06, 0.08, 880);
        break;
      case 'turn':
        this._tone(587.33, 'sine', 0.08, 0.09, null, 0);
        this._tone(880, 'triangle', 0.14, 0.11, null, 0.07);
        break;
      case 'attack':
        this._tone(280, 'triangle', 0.12, 0.15, 95);
        this._tone(520, 'sawtooth', 0.07, 0.08, 180);
        break;
      case 'heavy':
        this._tone(160, 'sawtooth', 0.24, 0.18, 45);
        this._tone(340, 'square', 0.14, 0.10, 80, 0.03);
        break;
      case 'crit':
        this._tone(880, 'square', 0.08, 0.12, 1320);
        this._tone(220, 'sawtooth', 0.20, 0.16, 60, 0.04);
        break;
      case 'evade':
        this._tone(580, 'sine', 0.11, 0.10, 1080);
        break;
      case 'delay':
        this._tone(740, 'sine', 0.18, 0.13, 240);
        this._tone(520, 'triangle', 0.20, 0.10, 160, 0.06);
        break;
      case 'buff':
        this._tone(440, 'sine', 0.10, 0.10, 660);
        this._tone(660, 'sine', 0.14, 0.11, 990, 0.08);
        break;
      case 'guard':
        this._tone(320, 'triangle', 0.12, 0.12, 420);
        this._tone(480, 'sine', 0.14, 0.10, 480, 0.05);
        break;
      case 'heal':
        this._tone(523.25, 'sine', 0.14, 0.10);
        this._tone(659.25, 'sine', 0.14, 0.10, null, 0.08);
        this._tone(783.99, 'sine', 0.22, 0.11, null, 0.16);
        break;
      case 'enemy_hit':
        this._tone(190, 'sawtooth', 0.15, 0.14, 70);
        break;
      case 'charge':
        this._tone(180, 'sawtooth', 0.30, 0.12, 540);
        break;
      case 'chat':
        this._tone(784, 'sine', 0.07, 0.07, 987);
        break;
      case 'unlock':
        this._tone(523.25, 'triangle', 0.12, 0.13, null, 0);
        this._tone(659.25, 'triangle', 0.12, 0.13, null, 0.09);
        this._tone(783.99, 'triangle', 0.12, 0.13, null, 0.18);
        this._tone(1046.5, 'triangle', 0.32, 0.15, null, 0.27);
        break;
      case 'victory':
        this._tone(440, 'triangle', 0.12, 0.12, null, 0);
        this._tone(554.37, 'triangle', 0.12, 0.12, null, 0.10);
        this._tone(659.25, 'triangle', 0.12, 0.12, null, 0.20);
        this._tone(880, 'triangle', 0.35, 0.15, null, 0.30);
        break;
      case 'defeat':
        this._tone(330, 'sawtooth', 0.22, 0.11, 277, 0);
        this._tone(261, 'sawtooth', 0.25, 0.11, 220, 0.20);
        this._tone(196, 'sawtooth', 0.45, 0.12, 130, 0.40);
        break;
      default:
        break;
    }
  }
}

export const sound = new SoundManager();
