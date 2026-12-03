/**
 * Web Audio API による軽量プロシージャル効果音モジュール
 * 外部音声ファイル不要・GitHub Pages単体で軽快に動作
 */

const MUTE_STORAGE_KEY = 'yuru_rogue_muted_v1';

class SoundManager {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem(MUTE_STORAGE_KEY) === 'true';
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
