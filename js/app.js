/**
 * メインアプリケーション＆UIコントローラー
 * ロビー / ジョブ別育成 / 難易度選択 / 全絵文字ピッカー / P2Pルーム管理 / CTB固定枠タイムライン / 報酬・リザルト / アコーディオンログを制御
 */

import {
  GAME_CONFIG,
  DIFFICULTIES,
  JOBS,
  SKILLS,
  ENEMIES,
  RELICS,
  SHOP_ITEMS,
  ACHIEVEMENTS,
  PERMANENT_UPGRADES,
  QUICK_REACTIONS,
  CONSUMABLE_ITEMS,
  RELEASE_NOTES,
} from './data.js?v=1.0.24';
import {
  EMOJI_CATEGORIES,
  ALL_PRESET_EMOJIS,
  extractSingleEmoji,
} from './emojis.js?v=1.0.24';
import {
  getSessionClientId,
  loadSaveData,
  saveDataToStorage,
  resetSaveData,
  recordStatsAndCheckUnlocks,
  getJobUpgrades,
  getJobTotalUpgradeLevel,
  getUpgradeCost,
  getUpgradeBulkCost,
  getUpgradeTotalSpentGems,
  getUpgradeRefundGems,
  purchaseUpgrade,
  resetJobUpgrade,
  purchaseShopItem,
  purchasePotionPack,
  consumeRunEntryItems,
  consumeRunEntryPotions,
  returnUnusedItemsToStock,
  returnUnusedPotionsToStock,
  computePlayerBaseStats,
  exportSaveString,
  importSaveString,
} from './storage.js?v=1.0.24';
import {
  BATTLE_SPEED_MODES,
  ACTION_DISPLAY_MODES,
  resolveRoomBattlePreferences,
  resolveHitChance,
  getEffectiveStats,
  getEffectiveSkillForActor,
  computeDecayedDelay,
  createRunState,
  addLateJoinerToRun,
  removePlayerFromRun,
  predictTimeline,
  executePlayerAction,
  useBattleConsumable,
  useBattlePotion,
  getReturnableItemCounts,
  executePendingCastTurn,
  executeEnemyTurn,
  executeSummonTurn,
  selectPlayerReward,
  chooseContinueOrClear,
  retreatRun,
  previewCurrentBaseGems,
  getAvailableRunGems,
  computePlayerFinalGems,
  computeUnitGemBonusRatio,
  buyPreBossMerchantItem,
  getMerchantOfferCurrentPrice,
  openPreBossChest,
  finishPreBossEvent,
} from './battle.js?v=1.0.24';
import { NetworkManager, normalizeRoomCode } from './network.js?v=1.0.24';
import { sound } from './audio.js?v=1.0.24';

// ==================== アプリケーション状態 ＆ カード並び順管理 ====================
const clientId = getSessionClientId();
let saveData = loadSaveData();

// 同一ブラウザ2窓テスト用パラメータがある場合、見分けやすいようセッション表示名と絵文字を自動調整
const urlParams = new URLSearchParams(window.location.search);
const isGuestTestTab = urlParams.get('guest_test') === '1';
let sessionDisplayName = isGuestTestTab
  ? `${saveData.playerName.slice(0, 10)}(2P)`
  : saveData.playerName;
let sessionAvatar = isGuestTestTab ? '🥷' : saveData.avatar;
let sessionJobId = isGuestTestTab ? 'chronomancer' : saveData.selectedJobId || 'swordmaster';

const FIXED_TIMELINE_SLOTS = 9;
const BATTLE_SPEED_STORAGE_KEY = 'yuru_rogue_speed_v1';
const DISPLAY_MODE_STORAGE_KEY = 'yuru_rogue_display_mode_v1';
const CARD_ORDER_STORAGE_KEY = 'yuru_rogue_card_order_v1';

function loadBattleSpeedPref() {
  try {
    return localStorage.getItem(BATTLE_SPEED_STORAGE_KEY) === 'fast' ? 'fast' : 'normal';
  } catch (_) {
    return 'normal';
  }
}

function loadDisplayModePref() {
  try {
    return localStorage.getItem(DISPLAY_MODE_STORAGE_KEY) === 'simultaneous'
      ? 'simultaneous'
      : 'sequential';
  } catch (_) {
    return 'sequential';
  }
}
const DEFAULT_CARD_ORDER = [
  'profile',
  'job',
  'room',
  'sortie',
  'shop',
  'upgrades',
  'comm',
  'achievements',
  'savedata',
];
const RARITY_LABELS = {
  common: 'COMMON',
  uncommon: 'UNCOMMON',
  rare: 'RARE',
  legendary: 'LEGENDARY',
};

function loadCardOrder() {
  try {
    const raw = localStorage.getItem(CARD_ORDER_STORAGE_KEY);
    if (!raw) return [...DEFAULT_CARD_ORDER];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CARD_ORDER];
    const valid = parsed.filter((id) => DEFAULT_CARD_ORDER.includes(id));
    for (const defId of DEFAULT_CARD_ORDER) {
      if (!valid.includes(defId)) valid.push(defId);
    }
    return valid;
  } catch (_) {
    return [...DEFAULT_CARD_ORDER];
  }
}

function saveCardOrder(order) {
  try {
    localStorage.setItem(CARD_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch (_) {
    // ストレージ制限時は無視
  }
}

const appState = {
  screen: 'lobby', // 'lobby' | 'battle'
  inWaitingRoom: false,
  selectedDifficulty: saveData.preferredDifficulty || 'normal',
  upgradeTargetJobId: sessionJobId,
  prefSpeed: loadBattleSpeedPref(), // 'normal' | 'fast'
  prefDisplayMode: loadDisplayModePref(), // 'sequential' | 'simultaneous'
  roomPreferences: null,
  cardOrder: loadCardOrder(),
  roomParticipants: [], // [{ clientId, name, avatar, jobId, unlockedIds, upgrades, isHost, disconnected }]
  unionUnlockedIds: [...saveData.unlockedIds],
  unlockOwnersMap: {},
  gameState: null,
  selectedEnemyId: null,
  selectedAllyId: clientId,
  selectedAllyPref: { id: clientId, isSummon: false, ownerId: clientId, summonKey: null },
  hoveredSkillId: null,
  hoveredItemId: null,
  enemyTurnTimer: null,
  sequenceTimers: [],
  isSequencePlaying: false,
  sequenceDisplayState: null,
  sequenceFocus: null,
  lastSnapshotUnits: null,
  lastProcessedActionSeq: 0,
  lastObservedFloor: 0,
  lastObservedClearedFloor: 0,
  lastFloorTransitionSeq: 0,
  lastBossCutinFloor: 0,
  lastVibratedTurnKey: '',
  lastTurnFlashKey: '',
  lastDividerRunId: '',
  lastRewardOpenedKey: '',
  lastPreBossOpenedKey: '',
  potionGlowAlert: false,
  localGuestReady: false,
  readyReminded: false,
  allReadyNotifiedKey: '',
  bossCutinTimer: null,
  turnFlashTimer: null,
  remindPulseTimer: null,
  resultProcessedForRun: false,
  localRunPotionsConsumed: false,
  runNewUnlocks: [], // 現在のラン中に達成した実績配列
  renderedLogIds: new Set(),
  activeEmojiCatId: EMOJI_CATEGORIES[0].id,
  inviteJoinCancelled: false,
  inviteStartAuthorized: false,
  inviteRoomTarget: '',
  inviteAutoCloseTimer: null,
  isJoiningRoom: false,
  kickTargetClientId: '',
  upgradeResetTarget: null,
};

// ==================== P2Pネットワーク初期化 ====================
const net = new NetworkManager({
  onStatusChange: (statusText) => {
    updateConnectionBadge(statusText);
  },
  onMessageFromGuest: (senderClientId, msg) => {
    handleHostReceiveMessage(senderClientId, msg);
  },
  onMessageFromHost: (msg) => {
    handleGuestReceiveMessage(msg);
  },
  onGuestDisconnected: (guestClientId) => {
    handleGuestDisconnect(guestClientId);
  },
  onHostDisconnected: () => {
    showToast('通信終了', 'ホストとの接続が切断されました。拠点へ戻ります。');
    leaveToTitleLobby();
  },
});

// ==================== テーマ管理 (GitHub High Contrast: Dark / Light) ====================
const THEME_STORAGE_KEY = 'yuru_rogue_hc_theme_v1';
let currentTheme =
  localStorage.getItem(THEME_STORAGE_KEY) === 'light-hc' ? 'light-hc' : 'dark-hc';
document.documentElement.dataset.theme = currentTheme;

function applyTheme(theme) {
  currentTheme = theme === 'light-hc' ? 'light-hc' : 'dark-hc';
  document.documentElement.dataset.theme = currentTheme;
  document.documentElement.style.colorScheme = currentTheme === 'light-hc' ? 'light' : 'dark';
  document.documentElement.style.backgroundColor = '';
  localStorage.setItem(THEME_STORAGE_KEY, currentTheme);
  const btn = $('btn-theme-toggle');
  if (btn) {
    btn.textContent = currentTheme === 'dark-hc' ? 'Dark' : 'Light';
  }
}

function getEffectiveBattlePreferences() {
  const isRoom = (net.role === 'host' || net.role === 'guest') && appState.inWaitingRoom;
  if (isRoom) {
    if (net.role === 'host') {
      return resolveRoomBattlePreferences(appState.roomParticipants);
    }
    if (appState.roomPreferences) {
      return appState.roomPreferences;
    }
    return resolveRoomBattlePreferences(appState.roomParticipants);
  }
  return resolveRoomBattlePreferences([
    {
      prefSpeed: appState.prefSpeed,
      prefDisplayMode: appState.prefDisplayMode,
      disconnected: false,
    },
  ]);
}

function updateBattlePrefButtonsUI() {
  const eff = getEffectiveBattlePreferences();
  document.documentElement.dataset.battleSpeed = eff.speed;

  const isRoom = (net.role === 'host' || net.role === 'guest') && appState.inWaitingRoom;
  const mySp = BATTLE_SPEED_MODES[appState.prefSpeed] || BATTLE_SPEED_MODES.normal;
  const effSp = BATTLE_SPEED_MODES[eff.speed] || BATTLE_SPEED_MODES.normal;
  const myDm = ACTION_DISPLAY_MODES[appState.prefDisplayMode] || ACTION_DISPLAY_MODES.sequential;
  const effDm = ACTION_DISPLAY_MODES[eff.displayMode] || ACTION_DISPLAY_MODES.sequential;

  const speedBtn = $('btn-speed-toggle');
  if (speedBtn) {
    speedBtn.classList.toggle('is-alt-mode', appState.prefSpeed === 'fast');
    if (isRoom) {
      speedBtn.textContent =
        mySp.id === effSp.id
          ? `${effSp.icon} 速度: ${effSp.label}`
          : `${mySp.icon} 速度: ${mySp.label}→${effSp.label}`;
      speedBtn.title = `あなたの選択: ${mySp.label} ／ ルーム採用: ${effSp.label} (通常:${eff.speedVotes.normal} vs 倍速:${eff.speedVotes.fast}・同数は倍速優先)`;
    } else {
      speedBtn.textContent = `${mySp.icon} 速度: ${mySp.label}`;
      speedBtn.title = `ゲームスピード: ${mySp.label}（クリックで 通常 / 倍速 を切替）`;
    }
  }

  const displayBtn = $('btn-display-toggle');
  if (displayBtn) {
    displayBtn.classList.toggle('is-alt-mode', appState.prefDisplayMode === 'simultaneous');
    if (isRoom) {
      displayBtn.textContent =
        myDm.id === effDm.id
          ? `${effDm.icon} 表示: ${effDm.label}`
          : `${myDm.icon} 表示: ${myDm.label}→${effDm.label}`;
      displayBtn.title = `あなたの選択: ${myDm.label} ／ ルーム採用: ${effDm.label} (順番:${eff.displayVotes.sequential} vs 同時:${eff.displayVotes.simultaneous}・同数は同時優先)`;
    } else {
      displayBtn.textContent = `${myDm.icon} 表示: ${myDm.label}`;
      displayBtn.title = `行動と結果の表示: ${myDm.label}（クリックで 順番 / 同時 を切替）`;
    }
  }

  const roomSummary = $('room-prefs-summary');
  if (roomSummary) {
    const spTie = eff.speedVotes.isTie ? '(同数優先)' : '';
    const dmTie = eff.displayVotes.isTie ? '(同数優先)' : '';
    roomSummary.textContent = `速度:${effSp.label}${spTie} / 表示:${effDm.label}${dmTie}`;
  }
}

function toggleBattleSpeedPref() {
  sound.play('click');
  appState.prefSpeed = appState.prefSpeed === 'fast' ? 'normal' : 'fast';
  try {
    localStorage.setItem(BATTLE_SPEED_STORAGE_KEY, appState.prefSpeed);
  } catch (_) {}
  syncLocalProfileChange();
  updateBattlePrefButtonsUI();
}

function toggleActionDisplayPref() {
  sound.play('click');
  appState.prefDisplayMode =
    appState.prefDisplayMode === 'simultaneous' ? 'sequential' : 'simultaneous';
  try {
    localStorage.setItem(DISPLAY_MODE_STORAGE_KEY, appState.prefDisplayMode);
  } catch (_) {}
  // 同時へ切り替えたタイミングで順番再生中なら即最新へ追いつく
  if (getEffectiveBattlePreferences().displayMode === 'simultaneous' && appState.isSequencePlaying) {
    flushPendingSequenceToLatest();
  }
  syncLocalProfileChange();
  updateBattlePrefButtonsUI();
}

// ==================== DOM要素参照ヘルパー ====================
const $ = (id) => document.getElementById(id);

// ==================== 初期化処理 ====================
window.addEventListener('DOMContentLoaded', () => {
  applyTheme(currentTheme);
  applyCardOrder();
  bindUIEvents();
  renderQuickReactions();
  refreshAllLobbyUI();
  updateMuteButtonUI();
  updateVibrateButtonUI();
  updateBattlePrefButtonsUI();

  const verEl = $('app-version-label');
  if (verEl && GAME_CONFIG.APP_VERSION) {
    verEl.textContent = `v${GAME_CONFIG.APP_VERSION}`;
  }

  // 初回起動時（未設定時）はプレイヤー名・アイコン入力欄を開いた状態で表示する
  const profileAcc = $('acc-profile');
  if (profileAcc && !isGuestTestTab && !saveData.playerNameCustomized) {
    profileAcc.open = true;
  }

  // URLクエリ ?room=XXXX が指定されていれば自動入力＆合流確認ダイアログを表示
  const roomParam = normalizeRoomCode(urlParams.get('room') || '');
  if (roomParam) {
    const roomInput = $('input-room-code');
    if (roomInput) roomInput.value = roomParam;
    openInviteJoinPrompt(roomParam);
  }
});

// ==================== UIイベントバインド ====================
function bindUIEvents() {
  // ハイコントラストテーマ（Dark HC / Light HC）切替
  $('btn-theme-toggle').addEventListener('click', () => {
    sound.play('click');
    applyTheme(currentTheme === 'dark-hc' ? 'light-hc' : 'dark-hc');
  });

  // ゲームルール＆ステータス解説モーダル開閉
  $('btn-open-guide')?.addEventListener('click', () => {
    sound.play('click');
    openGameGuideModal();
  });

  $('btn-close-guide')?.addEventListener('click', () => {
    sound.play('click');
    closeGameGuideModal();
  });

  $('modal-game-guide')?.addEventListener('click', (e) => {
    if (e.target === $('modal-game-guide')) {
      closeGameGuideModal();
    }
  });

  // バージョンタップ時のアップデート更新履歴モーダル開閉
  $('btn-open-changelog')?.addEventListener('click', () => {
    sound.play('click');
    openChangelogModal();
  });

  $('btn-close-changelog')?.addEventListener('click', () => {
    sound.play('click');
    closeChangelogModal();
  });

  $('modal-changelog')?.addEventListener('click', (e) => {
    if (e.target === $('modal-changelog')) {
      closeChangelogModal();
    }
  });

  // 招待URL合流ダイアログ操作
  $('btn-close-invite-modal')?.addEventListener('click', () => {
    sound.play('click');
    cancelAndCloseInviteModal();
  });

  $('btn-invite-cancel')?.addEventListener('click', () => {
    sound.play('click');
    cancelAndCloseInviteModal();
  });

  $('btn-invite-start')?.addEventListener('click', async () => {
    sound.play('click');
    if (appState.inviteRoomTarget) {
      appState.inviteStartAuthorized = true;
      await startInviteUrlJoin(appState.inviteRoomTarget);
    }
  });

  $('modal-invite-join')?.addEventListener('click', (e) => {
    if (e.target === $('modal-invite-join')) {
      cancelAndCloseInviteModal();
    }
  });

  // ゲームスピード切替（通常 / 倍速）
  $('btn-speed-toggle')?.addEventListener('click', () => {
    toggleBattleSpeedPref();
  });

  // 行動と結果の表示順切替（順番 / 同時）
  $('btn-display-toggle')?.addEventListener('click', () => {
    toggleActionDisplayPref();
  });

  // 振動フィードバック（スマホ向け）切替
  $('btn-vibrate').addEventListener('click', () => {
    sound.toggleVibrate();
    updateVibrateButtonUI();
  });

  // サウンドミュート切替
  $('btn-mute').addEventListener('click', () => {
    sound.toggleMute();
    updateMuteButtonUI();
  });

  // 全絵文字アイコンピッカー開閉＆操作
  $('btn-open-emoji-picker').addEventListener('click', () => {
    sound.play('click');
    openEmojiPickerModal();
  });

  $('btn-close-emoji-picker').addEventListener('click', () => {
    sound.play('click');
    closeEmojiPickerModal();
  });

  $('modal-emoji-picker').addEventListener('click', (e) => {
    if (e.target === $('modal-emoji-picker')) {
      closeEmojiPickerModal();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('modal-emoji-picker').classList.contains('hidden')) {
        closeEmojiPickerModal();
      }
      const guideModal = $('modal-game-guide');
      if (guideModal && !guideModal.classList.contains('hidden')) {
        closeGameGuideModal();
      }
      const inviteModal = $('modal-invite-join');
      if (inviteModal && !inviteModal.classList.contains('hidden')) {
        cancelAndCloseInviteModal();
      }
      const changelogModal = $('modal-changelog');
      if (changelogModal && !changelogModal.classList.contains('hidden')) {
        closeChangelogModal();
      }
      const retreatModal = $('modal-retreat-confirm');
      if (retreatModal && !retreatModal.classList.contains('hidden')) {
        closeRetreatConfirmModal();
      }
      const kickModal = $('modal-kick-confirm');
      if (kickModal && !kickModal.classList.contains('hidden')) {
        closeKickConfirmModal();
      }
      const upgradeResetModal = $('modal-upgrade-reset-confirm');
      if (upgradeResetModal && !upgradeResetModal.classList.contains('hidden')) {
        closeUpgradeResetConfirmModal();
      }
    }
  });

  $('btn-apply-custom-emoji').addEventListener('click', () => {
    const raw = $('input-custom-emoji').value;
    if (!raw.trim()) {
      showToast('絵文字入力', '設定したい絵文字を1文字入力してください。');
      return;
    }
    selectMyEmoji(extractSingleEmoji(raw, sessionAvatar));
    closeEmojiPickerModal();
  });

  $('input-custom-emoji').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('btn-apply-custom-emoji').click();
    }
  });

  $('btn-random-emoji').addEventListener('click', () => {
    const rand = ALL_PRESET_EMOJIS[Math.floor(Math.random() * ALL_PRESET_EMOJIS.length)];
    selectMyEmoji(rand);
    $('input-custom-emoji').value = rand;
    renderEmojiPickerGrid();
  });

  // プレイヤー名変更（設定済みフラグを立てて次回からプロフィール枠の自動展開を抑止）
  $('input-player-name').addEventListener('change', (e) => {
    const val = e.target.value.trim().slice(0, 14) || '冒険者';
    sessionDisplayName = val;
    if (!isGuestTestTab) {
      saveData = loadSaveData();
      saveData.playerName = val;
      saveData.playerNameCustomized = true;
      saveData = saveDataToStorage(saveData);
    }
    syncLocalProfileChange();
    refreshAllLobbyUI();
  });

  // ソロで今すぐ出撃
  $('btn-start-solo').addEventListener('click', () => {
    sound.play('click');
    startSoloRun();
  });

  // 部屋を作成（ホスト）
  $('btn-create-room').addEventListener('click', async () => {
    sound.play('click');
    await createRoomFlow();
  });

  // ルームIDで合流（ゲスト）
  $('btn-join-room').addEventListener('click', async () => {
    sound.play('click');
    const code = $('input-room-code').value;
    await joinRoomFlow(code);
  });

  $('input-room-code').addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      await joinRoomFlow($('input-room-code').value);
    }
  });

  // ルームIDコピー ＆ 招待URLコピー ＆ ルーム閉じる/抜ける
  $('btn-copy-code').addEventListener('click', () => {
    copyTextToClipboard(net.roomCode, `ルームID [${net.roomCode}] をコピーしました！`);
  });

  $('btn-copy-url').addEventListener('click', () => {
    const inviteUrl = buildInviteUrl(net.roomCode);
    copyTextToClipboard(inviteUrl, '招待URLをクリップボードにコピーしました！');
  });

  $('btn-battle-retreat')?.addEventListener('click', () => {
    triggerRetreatFromBattle();
  });

  $('btn-close-retreat-modal')?.addEventListener('click', () => {
    sound.play('click');
    closeRetreatConfirmModal();
  });
  $('btn-cancel-retreat')?.addEventListener('click', () => {
    sound.play('click');
    closeRetreatConfirmModal();
  });
  $('btn-confirm-retreat')?.addEventListener('click', () => {
    executeConfirmedRetreat();
  });
  $('modal-retreat-confirm')?.addEventListener('click', (e) => {
    if (e.target === $('modal-retreat-confirm')) {
      closeRetreatConfirmModal();
    }
  });

  $('btn-guest-ready')?.addEventListener('click', () => {
    toggleGuestReadyState();
  });
  $('btn-remind-ready')?.addEventListener('click', () => {
    sendHostReadyReminder();
  });

  // ホスト用：寝落ちメンバー退出・代理移行確認モーダル
  $('btn-close-kick-modal')?.addEventListener('click', () => {
    sound.play('click');
    closeKickConfirmModal();
  });
  $('btn-cancel-kick')?.addEventListener('click', () => {
    sound.play('click');
    closeKickConfirmModal();
  });
  $('modal-kick-confirm')?.addEventListener('click', (e) => {
    if (e.target === $('modal-kick-confirm')) {
      closeKickConfirmModal();
    }
  });
  $('btn-confirm-kick')?.addEventListener('click', () => {
    const targetId = appState.kickTargetClientId;
    closeKickConfirmModal();
    if (targetId) {
      sound.play('click');
      kickMemberFromRoom(targetId);
    }
  });
  $('btn-switch-to-proxy')?.addEventListener('click', () => {
    const targetId = appState.kickTargetClientId;
    closeKickConfirmModal();
    if (targetId) {
      sound.play('click');
      setMemberProxyControl(targetId, true);
    }
  });

  // 恒久強化リセット確認モーダル
  $('btn-close-upgrade-reset')?.addEventListener('click', () => {
    sound.play('click');
    closeUpgradeResetConfirmModal();
  });
  $('btn-cancel-upgrade-reset')?.addEventListener('click', () => {
    sound.play('click');
    closeUpgradeResetConfirmModal();
  });
  $('modal-upgrade-reset-confirm')?.addEventListener('click', (e) => {
    if (e.target === $('modal-upgrade-reset-confirm')) {
      closeUpgradeResetConfirmModal();
    }
  });
  $('btn-confirm-upgrade-reset')?.addEventListener('click', () => {
    executeConfirmedUpgradeReset();
  });

  $('btn-battle-copy-url').addEventListener('click', () => {
    const inviteUrl = buildInviteUrl(net.roomCode);
    copyTextToClipboard(inviteUrl, '途中参加用の招待URLをコピーしました！');
  });

  $('btn-room-exit').addEventListener('click', () => {
    handleRoomExitAction();
  });

  $('btn-battle-room-exit').addEventListener('click', () => {
    handleRoomExitAction();
  });

  // マルチ部屋からダンジョン出撃（ホストのみ）
  $('btn-launch-coop').addEventListener('click', () => {
    if (net.role !== 'host') return;
    sound.play('click');
    launchDungeonFromHost();
  });

  // ロビーカードのドラッグ＆キーボード任意並び替え ＆ 並び順リセット
  initCardSorting();
  $('btn-reset-card-order')?.addEventListener('click', () => {
    sound.play('click');
    appState.cardOrder = [...DEFAULT_CARD_ORDER];
    saveCardOrder(appState.cardOrder);
    applyCardOrder();
    showToast('配置リセット', 'カードの並び順を初期状態に戻しました。');
  });

  // セーブデータ入出力（通常は圧縮コード専用）＆ 管理者隠しJSONモード
  const applyRestoredSave = (nextSave, toastMsg) => {
    saveData = nextSave;
    sessionDisplayName = saveData.playerName;
    sessionAvatar = saveData.avatar;
    sessionJobId = saveData.selectedJobId || 'swordmaster';
    sound.play('unlock');
    syncLocalProfileChange();
    refreshAllLobbyUI();
    showToast('インポート完了', toastMsg);
  };

  $('btn-export-code').addEventListener('click', () => {
    const code = exportSaveString('code');
    $('textarea-save-io').value = code;
    copyTextToClipboard(code, '引き継ぎコード(YR1:...)を出力＆コピーしました！');
  });

  $('btn-import-save').addEventListener('click', () => {
    const raw = $('textarea-save-io').value;
    try {
      const nextSave = importSaveString(raw, { allowJson: false });
      applyRestoredSave(nextSave, '圧縮コードからセーブデータを復元しました！');
    } catch (err) {
      showToast('インポート失敗', err.message || '圧縮コード（YR1:...）を確認してください。');
    }
  });

  // 隠しトリガー: 説明文の "localStorage" 5回連打 または Alt+Shift+J で管理者用JSON I/Oを展開
  let secretTapCount = 0;
  let secretTapTimer = null;
  const toggleAdminJsonPanel = () => {
    const panel = $('admin-json-panel');
    if (!panel) return;
    const willOpen = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);
    if (willOpen) {
      sound.play('unlock');
      showToast('Admin JSON I/O', 'JSON書き出し・読み込みモードを開きました。');
    }
  };

  $('save-secret-trigger').addEventListener('click', () => {
    secretTapCount += 1;
    clearTimeout(secretTapTimer);
    secretTapTimer = setTimeout(() => {
      secretTapCount = 0;
    }, 2200);
    if (secretTapCount >= 5) {
      secretTapCount = 0;
      toggleAdminJsonPanel();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyJ') {
      e.preventDefault();
      toggleAdminJsonPanel();
    }
  });

  $('btn-admin-hide-json').addEventListener('click', () => {
    $('admin-json-panel').classList.add('hidden');
  });

  $('btn-admin-export-json').addEventListener('click', () => {
    const json = exportSaveString('json');
    $('textarea-save-io').value = json;
    copyTextToClipboard(json, 'セーブJSONを出力＆コピーしました！');
  });

  $('btn-admin-import-json').addEventListener('click', () => {
    const raw = $('textarea-save-io').value;
    try {
      const nextSave = importSaveString(raw, { allowJson: true });
      applyRestoredSave(nextSave, 'JSONからセーブデータを復元しました！');
    } catch (err) {
      showToast('JSON読込失敗', err.message || 'JSON形式を確認してください。');
    }
  });

  $('btn-reset-save').addEventListener('click', () => {
    const ok = window.confirm(
      '本当にセーブデータ（恒久育成・実績・アンロック）を初期状態にリセットしますか？'
    );
    if (!ok) return;
    saveData = resetSaveData();
    sessionDisplayName = saveData.playerName;
    sessionAvatar = saveData.avatar;
    sessionJobId = saveData.selectedJobId || 'swordmaster';
    $('textarea-save-io').value = '';
    syncLocalProfileChange();
    refreshAllLobbyUI();
    showToast('データ初期化', 'セーブデータを初期状態にリセットしました。');
  });

  // ボス討伐後のクリア帰還 ／ 深層続行 選択ボタン
  $('btn-choose-clear').addEventListener('click', () => {
    sound.play('click');
    sound.haptic('tap');
    triggerContinueDecision('clear');
  });

  $('btn-choose-continue').addEventListener('click', () => {
    sound.play('click');
    sound.haptic('tap');
    triggerContinueDecision('continue');
  });

  // ボス部屋前イベント：ボス部屋へ進むボタン
  $('btn-pre-boss-proceed').addEventListener('click', () => {
    sound.play('click');
    sound.haptic('tap');
    triggerPreBossProceed();
  });

  // リザルトからロビーへ帰還
  $('btn-return-lobby').addEventListener('click', () => {
    sound.play('click');
    if (net.role === 'host') {
      returnPartyToWaitingRoom();
    } else if (net.role === 'solo') {
      leaveToTitleLobby();
    } else {
      appState.screen = 'lobby';
      renderScreenVisibility();
      refreshAllLobbyUI();
    }
  });

  // チャット送信
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('input-chat-text');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    sendChatOrReaction(text);
  });
}

// ==================== 全絵文字ピッカー制御 ====================
function openEmojiPickerModal() {
  $('modal-emoji-picker').classList.remove('hidden');
  $('input-custom-emoji').value = sessionAvatar;
  renderEmojiCategoryTabs();
  renderEmojiPickerGrid();
  $('input-custom-emoji').focus();
}

function closeEmojiPickerModal() {
  $('modal-emoji-picker').classList.add('hidden');
  $('btn-open-emoji-picker').focus();
}

function renderEmojiCategoryTabs() {
  const tabsWrap = $('emoji-category-tabs');
  tabsWrap.innerHTML = '';

  for (const cat of EMOJI_CATEGORIES) {
    const isActive = cat.id === appState.activeEmojiCatId;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.setAttribute('aria-selected', String(isActive));
    btn.className = `emoji-cat-btn ${isActive ? 'active' : ''}`;
    btn.textContent = `${cat.icon} ${cat.label}`;
    btn.addEventListener('click', () => {
      sound.play('click');
      appState.activeEmojiCatId = cat.id;
      renderEmojiCategoryTabs();
      renderEmojiPickerGrid();
    });
    tabsWrap.appendChild(btn);
  }
}

function renderEmojiPickerGrid() {
  const grid = $('emoji-picker-grid');
  grid.innerHTML = '';
  const cat =
    EMOJI_CATEGORIES.find((c) => c.id === appState.activeEmojiCatId) || EMOJI_CATEGORIES[0];

  const frag = document.createDocumentFragment();
  for (const em of cat.emojis) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `emoji-cell-btn ${em === sessionAvatar ? 'is-current-emoji' : ''}`;
    btn.textContent = em;
    btn.title = `${em} を選択`;
    btn.setAttribute('aria-label', `絵文字 ${em} を選択`);
    btn.addEventListener('click', () => {
      selectMyEmoji(em);
      closeEmojiPickerModal();
    });
    frag.appendChild(btn);
  }
  grid.appendChild(frag);
}

function openGameGuideModal() {
  const modal = $('modal-game-guide');
  if (modal) modal.classList.remove('hidden');
}

function closeGameGuideModal() {
  const modal = $('modal-game-guide');
  if (modal) modal.classList.add('hidden');
}

function renderChangelogModal() {
  const container = $('changelog-list-body');
  if (!container) return;
  const notes = Array.isArray(RELEASE_NOTES) ? RELEASE_NOTES : [];
  container.innerHTML = notes
    .map((entry, idx) => {
      const itemsHtml = (entry.items || [])
        .map((line) => `<li>${escapeHtml(line)}</li>`)
        .join('');
      return `
        <section class="changelog-version-card">
          <div class="changelog-version-head">
            <span class="changelog-ver-badge">v${escapeHtml(entry.version)}</span>
            <strong class="changelog-ver-title">${escapeHtml(entry.title || '')}</strong>
            ${idx === 0 ? '<span class="changelog-latest-tag">LATEST</span>' : ''}
          </div>
          <ul class="changelog-list">
            ${itemsHtml}
          </ul>
        </section>
      `;
    })
    .join('');
}

function openChangelogModal() {
  renderChangelogModal();
  const modal = $('modal-changelog');
  if (modal) modal.classList.remove('hidden');
}

function closeChangelogModal() {
  const modal = $('modal-changelog');
  if (modal) modal.classList.add('hidden');
}

function showInviteJoinModal(roomCode, subText, options = {}) {
  const modal = $('modal-invite-join');
  if (!modal) return;
  if (appState.inviteAutoCloseTimer) {
    clearTimeout(appState.inviteAutoCloseTimer);
    appState.inviteAutoCloseTimer = null;
  }
  const msgEl = $('invite-modal-message');
  const subEl = $('invite-modal-sub');
  const startBtn = $('btn-invite-start');
  const cancelBtn = $('btn-invite-cancel');

  if (msgEl) {
    msgEl.textContent = options.mainText || `ルーム [${roomCode}] に合流します。`;
  }
  if (subEl) {
    subEl.textContent = subText || '';
    subEl.classList.toggle('is-error', Boolean(options.isError));
    subEl.classList.toggle('is-success', Boolean(options.isSuccess));
  }
  if (startBtn) {
    const showStart = options.showStart ?? true;
    startBtn.classList.toggle('hidden', !showStart);
    startBtn.disabled = Boolean(options.startDisabled);
    startBtn.textContent = options.startLabel || '接続開始';
  }
  if (cancelBtn) {
    cancelBtn.textContent = options.closeLabel || 'キャンセル';
  }
  modal.classList.remove('hidden');
}

function openInviteJoinPrompt(roomCode) {
  appState.inviteJoinCancelled = false;
  appState.inviteStartAuthorized = false;
  appState.inviteRoomTarget = roomCode;
  appendFeedItem(
    `🔗 招待URL（ルーム [${roomCode}]）を検知しました。「接続開始」で合流します。`,
    'system'
  );
  showInviteJoinModal(roomCode, '「接続開始」を押すとルームへ入室します。', {
    showStart: true,
    startDisabled: false,
    startLabel: '接続開始',
    closeLabel: 'キャンセル',
  });
}

function closeInviteJoinModal() {
  if (appState.inviteAutoCloseTimer) {
    clearTimeout(appState.inviteAutoCloseTimer);
    appState.inviteAutoCloseTimer = null;
  }
  const modal = $('modal-invite-join');
  if (modal) modal.classList.add('hidden');
}

function cancelAndCloseInviteModal() {
  const wasJoining = !appState.inWaitingRoom;
  appState.inviteJoinCancelled = true;
  appState.inviteStartAuthorized = false;
  closeInviteJoinModal();
  if (wasJoining && net.role === 'guest') {
    net.cleanup();
    refreshAllLobbyUI();
  }
}

/**
 * 探索中のターゲット選択敵を生存中の敵へ自動補正する
 */
function ensureValidEnemyTarget(state) {
  if (!state || !Array.isArray(state.enemies)) {
    appState.selectedEnemyId = null;
    return null;
  }
  const aliveEnemies = state.enemies.filter((e) => e && e.alive && (Number(e.hp) || 0) > 0);
  if (aliveEnemies.length === 0) {
    appState.selectedEnemyId = null;
    return null;
  }
  const current = aliveEnemies.find((e) => e.id === appState.selectedEnemyId);
  if (current) return current;
  appState.selectedEnemyId = aliveEnemies[0].id;
  return aliveEnemies[0];
}

/**
 * 新しいダンジョン探索開始時にログ区切りバナーを挿入する（同一ランの二重挿入を防止）
 */
function insertNewRunLogSeparator(state) {
  const runKey = String(state?.runId || `${Date.now()}`);
  if (appState.lastDividerRunId === runKey) return;
  appState.lastDividerRunId = runKey;
  const feed = $('comm-feed');
  if (!feed) return;
  const diff = DIFFICULTIES[state?.difficulty] || DIFFICULTIES.normal;
  const divider = document.createElement('div');
  divider.className = 'feed-run-divider';
  divider.textContent = `━━ 新規探索開始 [${diff?.label || 'NORMAL'}] Floor ${Number(state?.floor) || 1} ━━`;
  feed.appendChild(divider);
  trimAndScrollFeed(feed);
}

/**
 * ボス階到達時の非ブロッキング演出カットインを表示する
 */
function triggerBossCutin(state) {
  const banner = $('boss-cutin-banner');
  if (!banner || !state) return;
  const bosses = (state.enemies || []).filter((e) => e && e.isBoss);
  const bossTitleEl = $('boss-cutin-title');
  const bossSubEl = $('boss-cutin-sub');
  const mainName = bosses.length > 0 ? bosses.map((b) => `${b.avatar || '👹'} ${b.name}`).join(' ＆ ') : '強力な守護者';
  if (bossTitleEl) {
    bossTitleEl.textContent = `Floor ${state.floor} BOSS BATTLE`;
  }
  if (bossSubEl) {
    bossSubEl.textContent = `${mainName} が立ちはだかる！`;
  }
  if (appState.bossCutinTimer) {
    clearTimeout(appState.bossCutinTimer);
    appState.bossCutinTimer = null;
  }
  banner.classList.remove('hidden');
  // CSSアニメーション再発火用リフロー
  void banner.offsetWidth;
  sound.play('boss');
  appState.bossCutinTimer = setTimeout(() => {
    banner.classList.add('hidden');
    appState.bossCutinTimer = null;
  }, 3200);
}

/**
 * 自分のターン到来時に効果音・固有バイブレーション・画面点滅を実行する
 */
function announceOwnTurnIfNeeded(state) {
  if (!state || state.phase !== 'battle' || appState.isSequencePlaying) return;
  const controllable = getControllableActivePlayer(state);
  if (!controllable) return;

  const turnKey = `${state.runId || 'run'}:${state.floor}:${state.turnCount}:${state.actionSeq || 0}:${controllable.id}`;
  if (appState.lastTurnFlashKey === turnKey) return;
  appState.lastTurnFlashKey = turnKey;
  appState.lastVibratedTurnKey = turnKey;

  sound.play('turn');
  sound.haptic('turn');

  const screenEl = $('screen-battle');
  const bannerEl = $('turn-status-banner');
  if (appState.turnFlashTimer) {
    clearTimeout(appState.turnFlashTimer);
    appState.turnFlashTimer = null;
  }
  if (screenEl) {
    screenEl.classList.remove('turn-flash-active');
    void screenEl.offsetWidth;
    screenEl.classList.add('turn-flash-active');
  }
  if (bannerEl) {
    bannerEl.classList.remove('turn-arrival-flash');
    void bannerEl.offsetWidth;
    bannerEl.classList.add('turn-arrival-flash');
  }
  appState.turnFlashTimer = setTimeout(() => {
    if (screenEl) screenEl.classList.remove('turn-flash-active');
    if (bannerEl) bannerEl.classList.remove('turn-arrival-flash');
    appState.turnFlashTimer = null;
  }, 980);
}

/**
 * 階層クリア時の自動回復ポップアップ演出を発火する
 */
function triggerFloorHealPopups(state) {
  const evt = state?.floorTransitionEvent;
  if (!evt || !Array.isArray(evt.heals) || evt.heals.length === 0) return;
  if (appState.lastFloorTransitionSeq === evt.seq) return;
  appState.lastFloorTransitionSeq = evt.seq;

  sound.play('heal');
  for (const h of evt.heals) {
    const unitEl = h.id
      ? document.querySelector(`[data-unit-id="${escapeSelector(h.id)}"]`)
      : null;
    if (unitEl && h.heal > 0) {
      spawnFloatingText(
        unitEl,
        `+${h.heal} 階クリア回復${h.revived ? ' (蘇生)' : ''}`,
        'pop-heal'
      );
    }
  }
}

/**
 * 自主帰還カスタム確認モーダルを開く
 */
function openRetreatConfirmModal() {
  const modal = $('modal-retreat-confirm');
  const state = appState.gameState;
  if (!modal || !state) return;
  const myUnit = (state.players || []).find((p) => !p.isSummon && p.clientId === clientId);
  const estGems = computePlayerFinalGems(state, myUnit, 'retreat');
  const descEl = $('retreat-confirm-desc');
  if (descEl) {
    if (estGems <= 0) {
      descEl.innerHTML =
        'まだ敵の撃破や階層クリアがないため、このまま自主帰還しても獲得魔石は <strong>◆ 0</strong> となります。';
    } else {
      descEl.innerHTML = `現在までに獲得した魔石の <strong>75%</strong>（獲得見込み: <strong>◆ ${estGems.toLocaleString()}</strong>）を拠点へ持ち帰って探索を終了します。`;
    }
  }
  modal.classList.remove('hidden');
}

function closeRetreatConfirmModal() {
  const modal = $('modal-retreat-confirm');
  if (modal) modal.classList.add('hidden');
}

function executeConfirmedRetreat() {
  const state = appState.gameState;
  closeRetreatConfirmModal();
  if (!state || state.phase === 'result' || state.phase === 'continue_choice') return;
  if (net.role !== 'host' && net.role !== 'solo') return;

  sound.play('click');
  sound.haptic('tap');
  clearEnemyTurnTimer();
  clearSequencePlayback();
  const res = retreatRun(state);
  if (res.ok) {
    appState.potionGlowAlert = false;
    onHostGameStateUpdated();
  }
}

/**
 * ホスト：待機中のアクティブゲスト全員がReadyになったか評価・通知する
 */
function evaluateHostAllReadyNotification() {
  if (net.role !== 'host') return;
  const activeGuests = appState.roomParticipants.filter((p) => !p.isHost && !p.disconnected);
  const allReady = activeGuests.length > 0 && activeGuests.every((g) => Boolean(g.ready));
  if (!allReady) {
    appState.allReadyNotifiedKey = '';
    return;
  }
  const readyKey = activeGuests.map((g) => g.clientId).sort().join(',');
  if (appState.allReadyNotifiedKey !== readyKey) {
    appState.allReadyNotifiedKey = readyKey;
    sound.play('buff');
    showToast('全員 Ready！', 'パーティ全員が準備完了になりました。出撃できます！');
    appendFeedItem('✅ ゲスト全員が Ready になりました！出撃可能です。', 'system');
  }
}

/**
 * ホスト：現在の代理操作対象クライアントID一覧を gameState へ同期する
 */
function syncProxyClientIdsOnState(state) {
  if (!state) return;
  state.proxyClientIds = appState.roomParticipants
    .filter((p) => !p.isHost && (p.proxyControlled || p.disconnected))
    .map((p) => p.clientId);
}

/**
 * ホスト：ダンジョン中の退出・代理移行確認モーダルを開く
 */
function openKickConfirmModal(targetClientId, targetName) {
  if (net.role !== 'host' || !targetClientId || targetClientId === clientId) return;
  const modal = $('modal-kick-confirm');
  if (!modal) return;
  appState.kickTargetClientId = targetClientId;

  const member = appState.roomParticipants.find((m) => m.clientId === targetClientId);
  const mainEl = $('kick-confirm-main');
  const descEl = $('kick-confirm-desc');
  const proxyBtn = $('btn-switch-to-proxy');
  const isInDungeon = appState.screen === 'battle' && Boolean(appState.gameState);

  if (mainEl) {
    mainEl.textContent = `「${targetName || member?.name || 'メンバー'}」さんをパーティから退出させますか？`;
  }
  if (descEl) {
    descEl.textContent = isInDungeon
      ? '退出させると対象メンバーのキャラも探索から離脱します。キャラを残したまま「代理操作」へ移行してホストが代わりに操作することもできます。'
      : '対象メンバーを待機ルームから退出させます。';
  }
  if (proxyBtn) {
    const showProxyChoice = isInDungeon && !member?.proxyControlled && !member?.disconnected;
    proxyBtn.classList.toggle('hidden', !showProxyChoice);
  }
  modal.classList.remove('hidden');
}

function closeKickConfirmModal() {
  appState.kickTargetClientId = '';
  const modal = $('modal-kick-confirm');
  if (modal) modal.classList.add('hidden');
}

/**
 * 恒久強化のリセット確認モーダルを開く
 */
function openUpgradeResetConfirmModal(jobId, upgradeId) {
  const modal = $('modal-upgrade-reset-confirm');
  if (!modal) return;
  const job = JOBS[jobId];
  const def = PERMANENT_UPGRADES.find((u) => u.id === upgradeId);
  if (!job || !def) return;

  const jobUpgrades = getJobUpgrades(saveData, jobId);
  const curLv = Math.max(0, Math.floor(Number(jobUpgrades[upgradeId]) || 0));
  if (curLv <= 0) return;

  const totalSpent = getUpgradeTotalSpentGems(def, curLv);
  const refundGems = getUpgradeRefundGems(def, curLv);
  appState.upgradeResetTarget = { jobId, upgradeId };

  const mainEl = $('upgrade-reset-main');
  const descEl = $('upgrade-reset-desc');
  if (mainEl) {
    mainEl.textContent = `${job.icon} ${job.name} の『${def.icon} ${def.name} (Lv.${curLv})』を Lv.0 へリセットしますか？`;
  }
  if (descEl) {
    descEl.innerHTML = `⚠️ <strong>ご注意：</strong>リセットするとレベルは 0 に戻り、これまでの累計使用魔石（<strong>◆ ${totalSpent.toLocaleString()}</strong>）の半分である <strong>◆ ${refundGems.toLocaleString()}</strong> のみ返還されます（残りの魔石は戻りません）。`;
  }
  modal.classList.remove('hidden');
}

function closeUpgradeResetConfirmModal() {
  appState.upgradeResetTarget = null;
  const modal = $('modal-upgrade-reset-confirm');
  if (modal) modal.classList.add('hidden');
}

function executeConfirmedUpgradeReset() {
  const target = appState.upgradeResetTarget;
  closeUpgradeResetConfirmModal();
  if (!target) return;

  const res = resetJobUpgrade(target.jobId, target.upgradeId);
  if (!res.ok) {
    if (res.reason) showToast('リセット不可', res.reason);
    return;
  }
  saveData = res.save;
  sound.play('heal');
  const job = JOBS[target.jobId];
  const def = PERMANENT_UPGRADES.find((u) => u.id === target.upgradeId);
  showToast(
    '強化をリセットしました',
    `${job?.name || ''} の ${def?.name || ''} (Lv.${res.prevLevel} → 0) をリセットし、◆ ${res.refundGems.toLocaleString()} 魔石が戻りました。`
  );
  syncLocalProfileChange();
  refreshAllLobbyUI();
}

/**
 * ホスト：代理操作中のメンバーが報酬・続行選択で止まっている場合に自動で代行進行させる
 */
function resolvePendingPhasesForProxyMember(targetClientId) {
  const state = appState.gameState;
  if (!state) return;
  if (state.phase === 'reward' && !state.rewardSelections?.[targetClientId]) {
    selectPlayerReward(state, targetClientId, 0);
  } else if (
    state.phase === 'pre_boss_event' &&
    state.preBossEvent &&
    !state.preBossEvent.completedPlayers?.[targetClientId]
  ) {
    if (
      state.preBossEvent.kind === 'chest' &&
      !state.preBossEvent.resultsByPlayer?.[targetClientId]
    ) {
      const chests = state.preBossEvent.chests || [];
      let freeIdx = chests.findIndex((c) => Number(c.cost) === 0 && c.category === 'free_random');
      if (freeIdx < 0) freeIdx = chests.findIndex((c) => Number(c.cost) === 0);
      if (freeIdx >= 0) {
        openPreBossChest(state, targetClientId, freeIdx);
      }
    }
    finishPreBossEvent(state, targetClientId);
  } else if (state.phase === 'continue_choice' && !state.continueVotes?.[targetClientId]) {
    const hostVote = state.continueVotes?.[clientId] || 'continue';
    chooseContinueOrClear(state, targetClientId, hostVote, false);
  }
}

/**
 * ホスト：指定メンバーの代理操作モードを設定する
 */
function setMemberProxyControl(targetClientId, enabled) {
  if (net.role !== 'host' || !targetClientId || targetClientId === clientId) return;
  const member = appState.roomParticipants.find((p) => p.clientId === targetClientId);
  if (!member || member.isHost) return;

  const nextVal = Boolean(enabled);
  if (Boolean(member.proxyControlled) === nextVal) return;
  member.proxyControlled = nextVal;

  const msg = nextVal
    ? `🤖 ホストが ${member.name} さんを代理操作モードへ移行しました。`
    : `✋ ${member.name} さんの代理操作モードを解除しました。`;
  appendFeedItem(msg, 'system');
  net.broadcastToGuests({ type: 'SYSTEM_FEED', payload: { text: msg } });

  if (appState.gameState) {
    syncProxyClientIdsOnState(appState.gameState);
    if (nextVal) {
      resolvePendingPhasesForProxyMember(targetClientId);
    }
  }

  broadcastRoomState();
  if (appState.screen === 'battle' && appState.gameState) {
    onHostGameStateUpdated();
  } else {
    refreshAllLobbyUI();
  }
}

function toggleMemberProxyControl(targetClientId) {
  const member = appState.roomParticipants.find((p) => p.clientId === targetClientId);
  if (!member) return;
  sound.play('click');
  setMemberProxyControl(targetClientId, !member.proxyControlled);
}

/**
 * ホスト：待機中・探索中のメンバーを強制退出させる
 */
function kickMemberFromRoom(targetClientId) {
  if (net.role !== 'host' || !targetClientId || targetClientId === clientId) return;
  const idx = appState.roomParticipants.findIndex((p) => p.clientId === targetClientId);
  if (idx < 0) return;

  const target = appState.roomParticipants[idx];
  if (target.isHost) return;

  net.sendToGuest(targetClientId, {
    type: 'KICKED_FROM_ROOM',
    payload: { reason: 'ホストによりパーティ／ルームから退出されました。' },
  });
  net.disconnectGuest(targetClientId);

  appState.roomParticipants.splice(idx, 1);

  const kickMsg = `🚪 ホストが ${target.name} さんをパーティから退出させました。`;
  appendFeedItem(kickMsg, 'system');
  net.broadcastToGuests({
    type: 'SYSTEM_FEED',
    payload: { text: kickMsg },
  });

  if (appState.screen === 'battle' && appState.gameState) {
    removePlayerFromRun(appState.gameState, targetClientId);
    syncProxyClientIdsOnState(appState.gameState);
    recomputeHostUnionPool();
    broadcastRoomState();
    onHostGameStateUpdated();
  } else {
    evaluateHostAllReadyNotification();
    recomputeHostUnionPool();
    broadcastRoomState();
    refreshAllLobbyUI();
  }
}

/**
 * ゲスト：自分が代理操作モードにされているときに操作権限へ復帰する
 */
function resumeMyGuestControl() {
  if (net.role !== 'guest') return;
  sound.play('click');
  net.sendToHost({ type: 'GUEST_RESUME_CONTROL', payload: {} });
}

/**
 * ゲスト自身の Ready（準備完了）状態を切り替えてホストへ送信する
 */
function toggleGuestReadyState() {
  if (net.role !== 'guest' || !appState.inWaitingRoom) return;
  sound.play('click');
  appState.localGuestReady = !appState.localGuestReady;
  appState.readyReminded = false;
  const btn = $('btn-guest-ready');
  if (btn) btn.classList.remove('is-reminded');
  net.sendToHost({
    type: 'GUEST_READY_UPDATE',
    payload: { ready: appState.localGuestReady },
  });
  renderWaitingRoomPanel();
}

/**
 * ホストが未Readyメンバーへ準備完了の催促通知を送る
 */
function sendHostReadyReminder() {
  if (net.role !== 'host' || !appState.inWaitingRoom) return;
  const unreadyGuests = appState.roomParticipants.filter(
    (p) => !p.isHost && !p.disconnected && !p.ready
  );
  if (unreadyGuests.length === 0) {
    showToast('Ready確認', '参加中のメンバーは全員すでに準備完了です！');
    return;
  }
  sound.play('click');
  const hostName = sessionDisplayName || 'ホスト';
  const unreadyIds = unreadyGuests.map((g) => g.clientId);
  const names = unreadyGuests.map((g) => g.name).join('・');
  net.broadcast({
    type: 'HOST_REMIND_READY',
    payload: { unreadyIds, hostName },
  });
  appendFeedItem(`🔔 ${names} さんへReady（準備完了）を催促しました。`, 'system');
  showToast('催促を送信', `${names} さんへReady通知を送りました。`);
}

function selectMyEmoji(emojiStr) {
  sound.play('click');
  sessionAvatar = extractSingleEmoji(emojiStr, '🗡️');
  if (!isGuestTestTab) {
    saveData = loadSaveData();
    saveData.avatar = sessionAvatar;
    saveData = saveDataToStorage(saveData);
  }
  syncLocalProfileChange();
  refreshAllLobbyUI();
}

function selectMyJob(jobId) {
  saveData = loadSaveData();
  const job = JOBS[jobId];
  if (!job) return;
  const isUnlocked = job.initialUnlocked || saveData.unlockedIds.includes(jobId);
  if (!isUnlocked) return;

  sound.play('click');
  sessionJobId = jobId;
  appState.upgradeTargetJobId = jobId; // ジョブを選んだら育成タブの対象ジョブも連動
  if (!isGuestTestTab) {
    saveData.selectedJobId = jobId;
    saveData = saveDataToStorage(saveData);
  }
  syncLocalProfileChange();
  refreshAllLobbyUI();
}

function selectDifficulty(diffId) {
  if (!DIFFICULTIES[diffId]) return;
  if (net.role === 'guest') {
    showToast('難易度変更不可', 'マルチプレイの難易度はホストが設定します。');
    return;
  }
  sound.play('click');
  appState.selectedDifficulty = diffId;
  if (!isGuestTestTab) {
    saveData = loadSaveData();
    saveData.preferredDifficulty = diffId;
    saveData = saveDataToStorage(saveData);
  }
  if (net.role === 'host') {
    broadcastRoomState();
  }
  refreshAllLobbyUI();
}

// ==================== プロフィール構築＆同期 ====================
function sanitizePlannedItems(rawPlannedItems, legacyPlannedPotions = 0) {
  const res = {};
  for (const [id, def] of Object.entries(CONSUMABLE_ITEMS)) {
    const cap = Math.max(0, Math.floor(Number(def.maxCarryPerRun) || 3));
    let val =
      rawPlannedItems && typeof rawPlannedItems === 'object' ? rawPlannedItems[id] : undefined;
    if (val === undefined && id === 'potion') {
      val = legacyPlannedPotions;
    }
    res[id] = Math.min(cap, Math.max(0, Math.floor(Number(val) || 0)));
  }
  return res;
}

function buildMyPlannedItems() {
  const stocks = saveData.itemStocks || { potion: saveData.potionStock || 0 };
  return sanitizePlannedItems(stocks, saveData.potionStock || 0);
}

function buildMyParticipantProfile(isHostFlag = false) {
  saveData = loadSaveData();
  const jobDef = JOBS[sessionJobId];
  const validJobId =
    jobDef && (jobDef.initialUnlocked || saveData.unlockedIds.includes(sessionJobId))
      ? sessionJobId
      : 'swordmaster';
  const plannedItems = buildMyPlannedItems();

  return {
    clientId,
    name: sessionDisplayName,
    avatar: sessionAvatar,
    jobId: validJobId,
    unlockedIds: [...saveData.unlockedIds],
    upgrades: getJobUpgrades(saveData, validJobId),
    plannedPotions: plannedItems.potion || 0,
    plannedItems,
    prefSpeed: appState.prefSpeed,
    prefDisplayMode: appState.prefDisplayMode,
    isHost: isHostFlag,
    ready: Boolean(isHostFlag || appState.localGuestReady),
    proxyControlled: false,
    disconnected: false,
  };
}

function syncLocalProfileChange() {
  if (net.role === 'host') {
    const idx = appState.roomParticipants.findIndex((p) => p.clientId === clientId);
    if (idx >= 0) {
      appState.roomParticipants[idx] = {
        ...appState.roomParticipants[idx],
        ...buildMyParticipantProfile(true),
      };
      recomputeHostUnionPool();
      broadcastRoomState();
      if (appState.screen === 'battle' && appState.gameState) {
        appState.gameState.roomPreferences = resolveRoomBattlePreferences(
          appState.roomParticipants
        );
        broadcastGameState();
      }
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'PROFILE_UPDATE',
      payload: buildMyParticipantProfile(false),
    });
  }
  updateBattlePrefButtonsUI();
}

// ==================== マッチング・ルーム管理フロー ====================
async function createRoomFlow() {
  const btn = $('btn-create-room');
  btn.disabled = true;
  try {
    const res = await net.createRoom(clientId);
    appState.inWaitingRoom = true;
    appState.roomParticipants = [buildMyParticipantProfile(true)];
    recomputeHostUnionPool();

    const newUrl = buildInviteUrl(res.roomCode, false);
    window.history.replaceState({}, '', newUrl);

    appendFeedItem(
      `🏠 ルーム [${res.roomCode}] を作成しました！招待URLを友達に送るか、1人のままでも出撃できます。`,
      'system'
    );
    refreshAllLobbyUI();
  } catch (err) {
    showToast('ルーム作成エラー', err.message || '部屋の作成に失敗しました。');
  } finally {
    btn.disabled = false;
  }
}

async function startInviteUrlJoin(roomParam) {
  // 明示的に「接続開始」ボタンがクリックされるまで絶対に接続を開始しない
  if (!appState.inviteStartAuthorized) return false;
  appState.inviteJoinCancelled = false;

  const targetCode = $('input-room-code')?.value || roomParam;
  closeInviteJoinModal();

  // 手入力＋「合流する」ボタン押下時と完全に同等の合流ロジックを実行する
  return await joinRoomFlow(targetCode);
}

async function joinRoomFlow(rawCode) {
  const clean = normalizeRoomCode(rawCode);
  if (!clean) {
    showToast('入力確認', '合流するルームIDを入力してください。');
    return false;
  }
  if (net.role === 'guest' && net.roomCode === clean && appState.inWaitingRoom) {
    return true;
  }
  if (appState.isJoiningRoom) {
    return false;
  }
  appState.isJoiningRoom = true;
  const btn = $('btn-join-room');
  if (btn) btn.disabled = true;
  try {
    const myProfile = buildMyParticipantProfile(false);
    await net.joinRoom(clientId, clean, myProfile);
    appState.inWaitingRoom = true;
    appendFeedItem(`🤝 ルーム [${clean}] に合流しました！`, 'system');
    refreshAllLobbyUI();
    return true;
  } catch (err) {
    const errMsg = err?.message || 'ルームに接続できませんでした。';
    showToast('合流エラー', errMsg);
    appendFeedItem(`⚠️ ルーム [${clean}] への接続に失敗しました: ${errMsg}`, 'danger');
    return false;
  } finally {
    appState.isJoiningRoom = false;
    if (btn) btn.disabled = false;
  }
}

function handleRoomExitAction() {
  sound.play('click');
  if (net.role === 'host') {
    if (
      appState.screen === 'battle' &&
      !window.confirm('ルームを閉じて全員で拠点へ戻りますか？')
    ) {
      return;
    }
    clearEnemyTurnTimer();
    net.broadcastToGuests({ type: 'ROOM_CLOSED' });
    setTimeout(() => {
      leaveToTitleLobby();
    }, 60);
  } else if (net.role === 'guest') {
    if (
      appState.screen === 'battle' &&
      !window.confirm('ルームを抜けてソロプレイ画面へ戻りますか？')
    ) {
      return;
    }
    leaveToTitleLobby();
  }
}

function leaveToTitleLobby() {
  clearEnemyTurnTimer();
  clearSequencePlayback();
  net.cleanup();
  appState.screen = 'lobby';
  appState.inWaitingRoom = false;
  appState.selectedDifficulty = saveData.preferredDifficulty || 'normal';
  appState.roomParticipants = [];
  appState.roomPreferences = null;
  appState.gameState = null;
  appState.lastSnapshotUnits = null;
  appState.renderedLogIds.clear();

  const cleanUrl = window.location.pathname;
  window.history.replaceState({}, '', cleanUrl);

  updateConnectionBadge('ソロプレイ中');
  renderScreenVisibility();
  refreshAllLobbyUI();
  updateBattlePrefButtonsUI();
}

/** ホスト側：全員の解放済みIDの和集合（Union）と解放者マップを再計算 */
function recomputeHostUnionPool() {
  const unionSet = new Set();
  const ownersMap = {};

  for (const p of appState.roomParticipants) {
    for (const id of p.unlockedIds || []) {
      unionSet.add(id);
      if (!ownersMap[id]) ownersMap[id] = [];
      if (!ownersMap[id].includes(p.name)) {
        ownersMap[id].push(p.name);
      }
    }
  }

  appState.unionUnlockedIds = Array.from(unionSet);
  appState.unlockOwnersMap = ownersMap;

  if (appState.gameState) {
    appState.gameState.unionUnlockedIds = [...appState.unionUnlockedIds];
    appState.gameState.unlockOwnersMap = { ...appState.unlockOwnersMap };
  }
}

function broadcastRoomState() {
  if (net.role !== 'host') return;
  const prefs = resolveRoomBattlePreferences(appState.roomParticipants);
  appState.roomPreferences = prefs;
  net.broadcastToGuests({
    type: 'ROOM_STATE',
    payload: {
      roomCode: net.roomCode,
      screen: appState.screen,
      difficulty: appState.selectedDifficulty,
      participants: appState.roomParticipants,
      unionUnlockedIds: appState.unionUnlockedIds,
      unlockOwnersMap: appState.unlockOwnersMap,
      roomPreferences: prefs,
    },
  });
}

function broadcastGameState() {
  if (net.role !== 'host' || !appState.gameState) return;
  appState.gameState.roomPreferences = resolveRoomBattlePreferences(appState.roomParticipants);
  appState.roomPreferences = appState.gameState.roomPreferences;
  net.broadcastToGuests({
    type: 'GAME_STATE',
    payload: appState.gameState,
  });
}

// ==================== P2P受信データのサニタイズヘルパー ====================
const VALID_UNLOCK_ID_SET = new Set([
  ...Object.keys(JOBS),
  ...Object.keys(RELICS),
  ...Object.keys(SKILLS),
]);

function sanitizeGuestUnlockedIds(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const id of rawList.slice(0, 64)) {
    if (typeof id === 'string' && VALID_UNLOCK_ID_SET.has(id) && !out.includes(id)) {
      out.push(id);
    }
  }
  return out;
}

function sanitizeGuestUpgrades(rawUpgrades) {
  const clean = { hp: 0, atk: 0, spd: 0, luck: 0 };
  if (!rawUpgrades || typeof rawUpgrades !== 'object') return clean;
  for (const def of PERMANENT_UPGRADES) {
    const val = Math.floor(Number(rawUpgrades[def.id]) || 0);
    clean[def.id] = Math.max(0, Math.min(def.maxLevel, val));
  }
  return clean;
}

// ==================== P2Pメッセージ受信ハンドラ ====================
function handleHostReceiveMessage(senderClientId, msg) {
  if (!msg || typeof msg !== 'object' || !senderClientId) return;
  const { type, payload } = msg;

  switch (type) {
    case 'JOIN_REQUEST': {
      // ホスト自身のIDなりすまし防止＆コネクション紐づけID(senderClientId)を強制採用
      if (!payload || senderClientId === clientId) return;
      const existingIdx = appState.roomParticipants.findIndex(
        (p) => p.clientId === senderClientId
      );

      const isInDungeon = appState.screen === 'battle' && appState.gameState;
      const guestPlannedItems = sanitizePlannedItems(payload.plannedItems, payload.plannedPotions);
      const guestEntry = {
        clientId: senderClientId,
        name: String(payload.name || 'ゲスト').trim().slice(0, 14) || 'ゲスト',
        avatar: extractSingleEmoji(payload.avatar, '🗡️'),
        jobId: JOBS[payload.jobId] ? payload.jobId : 'swordmaster',
        unlockedIds: sanitizeGuestUnlockedIds(payload.unlockedIds),
        upgrades: sanitizeGuestUpgrades(payload.upgrades),
        plannedPotions: guestPlannedItems.potion || 0,
        plannedItems: guestPlannedItems,
        prefSpeed: payload.prefSpeed === 'fast' ? 'fast' : 'normal',
        prefDisplayMode: payload.prefDisplayMode === 'simultaneous' ? 'simultaneous' : 'sequential',
        isHost: false,
        ready: false,
        proxyControlled: false,
        disconnected: false,
      };

      let joinedAsNewLateJoiner = false;

      if (existingIdx >= 0) {
        if (isInDungeon) {
          appState.roomParticipants[existingIdx].disconnected = false;
          appState.roomParticipants[existingIdx].proxyControlled = false;
          appState.roomParticipants[existingIdx].unlockedIds = guestEntry.unlockedIds;
          appState.roomParticipants[existingIdx].prefSpeed = guestEntry.prefSpeed;
          appState.roomParticipants[existingIdx].prefDisplayMode = guestEntry.prefDisplayMode;
          syncProxyClientIdsOnState(appState.gameState);
        } else {
          appState.roomParticipants[existingIdx] = guestEntry;
        }
        const reName = appState.roomParticipants[existingIdx].name;
        appendFeedItem(`🔄 ${reName} さんがルームに再接続しました！`, 'system');
        net.broadcastToGuests({
          type: 'SYSTEM_FEED',
          payload: { text: `🔄 ${reName} さんがルームに再接続しました！` },
        });
      } else if (appState.roomParticipants.length < 4) {
        appState.roomParticipants.push(guestEntry);
        joinedAsNewLateJoiner = true;
        sound.play('chat');
        const joinText =
          isInDungeon && appState.gameState.phase !== 'result'
            ? `🚪 ${guestEntry.name} さんが探索中(Floor ${appState.gameState.floor})のパーティに途中参加しました！`
            : `🎉 ${guestEntry.name} さんがルームに参加しました！`;
        appendFeedItem(joinText, 'system');
        net.broadcastToGuests({
          type: 'SYSTEM_FEED',
          payload: { text: joinText },
        });
      } else {
        net.sendToGuest(senderClientId, {
          type: 'SYSTEM_FEED',
          payload: { text: '⚠️ パーティ定員（4名）に達しているため観戦モードになります。' },
        });
      }

      recomputeHostUnionPool();
      broadcastRoomState();

      if (isInDungeon) {
        if (joinedAsNewLateJoiner && appState.gameState.phase !== 'result') {
          const joinRes = addLateJoinerToRun(appState.gameState, guestEntry);
          if (joinRes.ok) {
            onHostGameStateUpdated();
          } else {
            net.sendToGuest(senderClientId, {
              type: 'GAME_STATE',
              payload: appState.gameState,
            });
          }
        } else {
          net.sendToGuest(senderClientId, {
            type: 'GAME_STATE',
            payload: appState.gameState,
          });
          renderBattleUI();
        }
      }
      refreshAllLobbyUI();
      break;
    }

    case 'PROFILE_UPDATE': {
      if (!payload || typeof payload !== 'object') return;
      const idx = appState.roomParticipants.findIndex((p) => p.clientId === senderClientId);
      if (idx >= 0) {
        const nextPrefSpeed = payload.prefSpeed === 'fast' ? 'fast' : 'normal';
        const nextPrefDisplay =
          payload.prefDisplayMode === 'simultaneous' ? 'simultaneous' : 'sequential';
        if (appState.screen === 'battle' && appState.gameState) {
          appState.roomParticipants[idx].prefSpeed = nextPrefSpeed;
          appState.roomParticipants[idx].prefDisplayMode = nextPrefDisplay;
          appState.gameState.roomPreferences = resolveRoomBattlePreferences(
            appState.roomParticipants
          );
          appState.roomPreferences = appState.gameState.roomPreferences;
          broadcastRoomState();
          broadcastGameState();
          updateBattlePrefButtonsUI();
          return;
        }
        const nextPlannedItems = sanitizePlannedItems(payload.plannedItems, payload.plannedPotions);
        appState.roomParticipants[idx] = {
          ...appState.roomParticipants[idx],
          name: String(payload.name || 'ゲスト').trim().slice(0, 14) || 'ゲスト',
          avatar: extractSingleEmoji(payload.avatar, '🗡️'),
          jobId: JOBS[payload.jobId] ? payload.jobId : 'swordmaster',
          unlockedIds: sanitizeGuestUnlockedIds(payload.unlockedIds),
          upgrades: sanitizeGuestUpgrades(payload.upgrades),
          plannedPotions: nextPlannedItems.potion || 0,
          plannedItems: nextPlannedItems,
          prefSpeed: nextPrefSpeed,
          prefDisplayMode: nextPrefDisplay,
          ready:
            typeof payload.ready === 'boolean'
              ? payload.ready
              : Boolean(appState.roomParticipants[idx].ready),
        };
        recomputeHostUnionPool();
        broadcastRoomState();
        refreshAllLobbyUI();
      }
      break;
    }

    case 'GUEST_READY_UPDATE': {
      if (!payload || typeof payload !== 'object') return;
      const idx = appState.roomParticipants.findIndex((p) => p.clientId === senderClientId);
      if (idx < 0 || appState.roomParticipants[idx].isHost) return;
      const nextReady = Boolean(payload.ready);
      appState.roomParticipants[idx].ready = nextReady;
      evaluateHostAllReadyNotification();
      broadcastRoomState();
      refreshAllLobbyUI();
      break;
    }

    case 'GUEST_RESUME_CONTROL': {
      const idx = appState.roomParticipants.findIndex((p) => p.clientId === senderClientId);
      if (idx < 0 || appState.roomParticipants[idx].isHost) return;
      const member = appState.roomParticipants[idx];
      if (!member.proxyControlled && !member.disconnected) return;
      member.proxyControlled = false;
      member.disconnected = false;

      const resumeMsg = `✋ ${member.name} さんが操作に復帰しました！`;
      appendFeedItem(resumeMsg, 'system');
      net.broadcastToGuests({ type: 'SYSTEM_FEED', payload: { text: resumeMsg } });
      showToast('操作復帰', `${member.name} さんが操作を再開しました。`);

      broadcastRoomState();
      if (appState.screen === 'battle' && appState.gameState) {
        syncProxyClientIdsOnState(appState.gameState);
        onHostGameStateUpdated();
      } else {
        refreshAllLobbyUI();
      }
      break;
    }

    case 'BATTLE_ACTION': {
      if (!appState.gameState || !payload) return;
      // 他プレイヤーのターンを勝手に操作できないよう必ず送信元 senderClientId を渡す
      const res = executePlayerAction(
        appState.gameState,
        senderClientId,
        typeof payload.skillId === 'string' ? payload.skillId : '',
        typeof payload.targetId === 'string' ? payload.targetId : ''
      );
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'USE_POTION':
    case 'USE_CONSUMABLE': {
      if (!appState.gameState || !payload) return;
      const itemId =
        type === 'USE_POTION'
          ? 'potion'
          : typeof payload.itemId === 'string'
          ? payload.itemId
          : '';
      const res = useBattleConsumable(
        appState.gameState,
        senderClientId,
        itemId,
        typeof payload.targetId === 'string' ? payload.targetId : ''
      );
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'REWARD_SELECT': {
      if (!appState.gameState || !payload) return;
      const res = selectPlayerReward(
        appState.gameState,
        senderClientId,
        Number(payload.optionIndex)
      );
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'CONTINUE_DECISION': {
      if (!appState.gameState || !payload) return;
      const decision = payload.decision === 'clear' ? 'clear' : payload.decision === 'continue' ? 'continue' : '';
      if (!decision) return;
      const res = chooseContinueOrClear(appState.gameState, senderClientId, decision, false);
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'PRE_BOSS_MERCHANT_BUY': {
      if (!appState.gameState || !payload) return;
      const res = buyPreBossMerchantItem(
        appState.gameState,
        senderClientId,
        Number(payload.offerIndex)
      );
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'PRE_BOSS_CHEST_OPEN': {
      if (!appState.gameState || !payload) return;
      const res = openPreBossChest(
        appState.gameState,
        senderClientId,
        Number(payload.chestIndex)
      );
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'PRE_BOSS_PROCEED': {
      if (!appState.gameState) return;
      const res = finishPreBossEvent(appState.gameState, senderClientId);
      if (res.ok) {
        const senderM = appState.roomParticipants.find((m) => m.clientId === senderClientId);
        if (senderM) senderM.proxyControlled = false;
        onHostGameStateUpdated();
      }
      break;
    }

    case 'CHAT_MESSAGE': {
      const senderEntry = appState.roomParticipants.find((p) => p.clientId === senderClientId);
      const chatObj = {
        clientId: senderClientId,
        name: senderEntry?.name || String(payload?.name || '仲間').trim().slice(0, 14) || '仲間',
        text: String(payload?.text || '').trim().slice(0, 80),
      };
      if (!chatObj.text) return;
      deliverChatLocally(chatObj);
      net.broadcastToGuests({
        type: 'CHAT_BROADCAST',
        payload: chatObj,
      });
      break;
    }

    case 'ACHIEVEMENT_UNLOCKED': {
      if (!payload || typeof payload !== 'object') return;
      const matchedAch = ACHIEVEMENTS.find(
        (a) =>
          (payload.achId && a.id === payload.achId) ||
          (payload.unlockId && a.unlockId === payload.unlockId)
      );
      if (!matchedAch) return; // 実在する実績・アンロックIDのみ受理

      const pEntry = appState.roomParticipants.find((p) => p.clientId === senderClientId);
      if (!pEntry) return;
      if (matchedAch.unlockId && !pEntry.unlockedIds.includes(matchedAch.unlockId)) {
        pEntry.unlockedIds.push(matchedAch.unlockId);
      }
      recomputeHostUnionPool();
      broadcastRoomState();

      const verifiedPayload = {
        clientId: senderClientId,
        name: pEntry.name,
        title: matchedAch.title,
        description: matchedAch.description,
        unlockId: matchedAch.unlockId,
        unlockName: matchedAch.unlockName,
        unlockEffectDesc: matchedAch.unlockEffectDesc || '',
        rewardGems: matchedAch.rewardGems,
      };

      appendUnlockAccordion({
        actorClientId: verifiedPayload.clientId,
        actorName: verifiedPayload.name,
        isSelf: false,
        title: verifiedPayload.title,
        reason: verifiedPayload.description,
        unlockName: verifiedPayload.unlockName,
        effectDesc: verifiedPayload.unlockEffectDesc,
        rewardGems: verifiedPayload.rewardGems,
      });

      net.broadcastToGuests({
        type: 'UNLOCK_ACCORDION_BROADCAST',
        payload: verifiedPayload,
      });
      break;
    }

    default:
      break;
  }
}

function handleGuestReceiveMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { type, payload } = msg;

  switch (type) {
    case 'ROOM_STATE': {
      appState.inWaitingRoom = true;
      if (payload.difficulty && DIFFICULTIES[payload.difficulty]) {
        appState.selectedDifficulty = payload.difficulty;
      }
      appState.roomParticipants = payload.participants || [];
      appState.unionUnlockedIds = payload.unionUnlockedIds || [];
      appState.unlockOwnersMap = payload.unlockOwnersMap || {};
      appState.roomPreferences =
        payload.roomPreferences || resolveRoomBattlePreferences(appState.roomParticipants);

      const meInRoom = appState.roomParticipants.find((p) => p.clientId === clientId);
      if (meInRoom && !meInRoom.isHost) {
        appState.localGuestReady = Boolean(meInRoom.ready);
      }

      if (payload.screen === 'lobby' && appState.screen !== 'lobby') {
        clearSequencePlayback();
        appState.screen = 'lobby';
        appState.gameState = null;
        appState.lastSnapshotUnits = null;
        appState.potionGlowAlert = false;
        appState.readyReminded = false;
        document.body.classList.remove('reward-chat-open');
        renderScreenVisibility();
      }
      refreshAllLobbyUI();
      updateBattlePrefButtonsUI();
      break;
    }

    case 'GAME_STATE': {
      const wasBattleScreen = appState.screen === 'battle';
      const isFreshEntry =
        !appState.gameState ||
        (payload.runId && appState.gameState?.runId && payload.runId !== appState.gameState.runId) ||
        (payload.floor === 1 && payload.turnCount <= 1 && appState.gameState?.phase === 'result');
      if (isFreshEntry) {
        resetPerRunTracking();
        insertNewRunLogSeparator(payload);
      }
      if (payload.roomPreferences) {
        appState.roomPreferences = payload.roomPreferences;
        updateBattlePrefButtonsUI();
      }
      if (!appState.localRunPotionsConsumed && payload.phase !== 'result') {
        const myUnitInRun = payload.players?.find((p) => !p.isSummon && p.clientId === clientId);
        if (myUnitInRun) {
          const carryOverride = myUnitInRun.items || {
            potion: Math.min(3, Math.max(0, Math.floor(Number(myUnitInRun.potions) || 0))),
          };
          const { save } = consumeRunEntryItems(carryOverride);
          saveData = save;
          appState.localRunPotionsConsumed = true;
        }
      }
      // 途中参加で初めてゲーム画面に入る際、過去ターンのSE・振動が一斉再生されないようスキップ
      if (!wasBattleScreen && (payload.actionSeq || 0) > appState.lastProcessedActionSeq) {
        appState.lastProcessedActionSeq = payload.actionSeq || 0;
      }
      appState.gameState = payload;
      if (!wasBattleScreen) {
        appState.screen = 'battle';
        renderScreenVisibility();
      }
      processIncomingGameState(payload);
      break;
    }

    case 'CHAT_BROADCAST': {
      deliverChatLocally(payload);
      break;
    }

    case 'UNLOCK_ACCORDION_BROADCAST': {
      // 自分自身の発火分はローカルで既にアコーディオン追加済みのためスキップ
      if (payload?.clientId === clientId) return;
      appendUnlockAccordion({
        actorClientId: payload.clientId,
        actorName: payload.name,
        isSelf: false,
        title: payload.title,
        reason: payload.description,
        unlockName: payload.unlockName,
        effectDesc: payload.unlockEffectDesc,
        rewardGems: payload.rewardGems,
      });
      break;
    }

    case 'SYSTEM_FEED': {
      appendFeedItem(payload.text, payload.style || 'system');
      break;
    }

    case 'HOST_REMIND_READY': {
      const unreadyIds = Array.isArray(payload?.unreadyIds) ? payload.unreadyIds : [];
      const hostName = String(payload?.hostName || 'ホスト');
      if (!appState.localGuestReady && (unreadyIds.length === 0 || unreadyIds.includes(clientId))) {
        appState.readyReminded = true;
        sound.play('turn');
        sound.haptic('remind');
        showToast('🔔 Ready（準備完了）のお願い', `${hostName} さんがあなたの準備完了を待っています！`);
        appendFeedItem(`🔔 ${hostName} さんが Ready（準備完了）を催促しています！`, 'system');
        const roomAcc = $('lobby-room-panel');
        if (roomAcc) roomAcc.open = true;
        const readyBtn = $('btn-guest-ready');
        if (readyBtn) {
          readyBtn.classList.remove('is-reminded');
          void readyBtn.offsetWidth;
          readyBtn.classList.add('is-reminded');
          if (appState.remindPulseTimer) clearTimeout(appState.remindPulseTimer);
          appState.remindPulseTimer = setTimeout(() => {
            readyBtn.classList.remove('is-reminded');
            appState.remindPulseTimer = null;
          }, 5600);
        }
      }
      break;
    }

    case 'KICKED_FROM_ROOM': {
      const reason = String(payload?.reason || 'ホストによりルームから退出されました。');
      showToast('退出通知', reason);
      appendFeedItem(`🚪 ${reason}`, 'system');
      leaveToTitleLobby();
      break;
    }

    case 'ROOM_CLOSED': {
      showToast('ルーム解散', 'ホストがルームを閉じました。');
      appendFeedItem('🏠 ホストがルームを閉じました。ソロプレイ画面へ戻ります。', 'system');
      leaveToTitleLobby();
      break;
    }

    default:
      break;
  }
}

function handleGuestDisconnect(guestClientId) {
  const idx = appState.roomParticipants.findIndex((p) => p.clientId === guestClientId);
  if (idx < 0) return;
  const leaver = appState.roomParticipants[idx];
  appendFeedItem(`👋 ${leaver.name} さんが退室・切断しました。`, 'system');
  net.broadcastToGuests({
    type: 'SYSTEM_FEED',
    payload: { text: `👋 ${leaver.name} さんが退室・切断しました。` },
  });

  if (appState.screen === 'lobby') {
    appState.roomParticipants.splice(idx, 1);
    evaluateHostAllReadyNotification();
  } else {
    leaver.disconnected = true;
    syncProxyClientIdsOnState(appState.gameState);
    if (
      appState.gameState?.phase === 'reward' &&
      !appState.gameState.rewardSelections[guestClientId]
    ) {
      selectPlayerReward(appState.gameState, guestClientId, 0);
      onHostGameStateUpdated();
    } else if (appState.gameState?.phase === 'continue_choice') {
      chooseContinueOrClear(appState.gameState, guestClientId, 'continue', false);
      onHostGameStateUpdated();
    } else if (appState.gameState) {
      onHostGameStateUpdated();
    }
  }

  recomputeHostUnionPool();
  broadcastRoomState();
  refreshAllLobbyUI();
}

// ==================== ダンジョン出撃＆戦闘進行 ====================
function resetPerRunTracking() {
  clearEnemyTurnTimer();
  clearSequencePlayback();
  appState.lastSnapshotUnits = null;
  appState.lastProcessedActionSeq = 0;
  appState.lastObservedFloor = 0;
  appState.lastObservedClearedFloor = 0;
  appState.lastFloorTransitionSeq = 0;
  appState.lastBossCutinFloor = 0;
  appState.lastVibratedTurnKey = '';
  appState.lastTurnFlashKey = '';
  appState.potionGlowAlert = false;
  appState.lastRewardOpenedKey = '';
  appState.lastPreBossOpenedKey = '';
  appState.resultProcessedForRun = false;
  appState.localRunPotionsConsumed = false;
  document.body.classList.remove('reward-chat-open');
  appState.runNewUnlocks = [];
  appState.selectedEnemyId = null;
  appState.selectedAllyId = clientId;
  appState.selectedAllyPref = {
    id: clientId,
    isSummon: false,
    ownerId: clientId,
    summonKey: null,
  };
  appState.hoveredSkillId = null;
  appState.hoveredItemId = null;
  appState.renderedLogIds.clear();
}

function startSoloRun() {
  net.startSolo(clientId);
  resetPerRunTracking();
  const { brought, save } = consumeRunEntryItems();
  saveData = save;
  appState.localRunPotionsConsumed = true;

  const soloParticipant = buildMyParticipantProfile(true);
  soloParticipant.plannedItems = brought;
  soloParticipant.plannedPotions = brought.potion || 0;
  soloParticipant.potions = brought.potion || 0;
  appState.roomParticipants = [soloParticipant];
  recomputeHostUnionPool();

  appState.gameState = createRunState(
    appState.roomParticipants,
    appState.unionUnlockedIds,
    appState.unlockOwnersMap,
    appState.selectedDifficulty
  );
  insertNewRunLogSeparator(appState.gameState);
  appState.screen = 'battle';
  renderScreenVisibility();
  onHostGameStateUpdated();
}

function launchDungeonFromHost() {
  if (net.role !== 'host') return;
  resetPerRunTracking();
  appState.allReadyNotifiedKey = '';
  const { brought, save } = consumeRunEntryItems();
  saveData = save;
  appState.localRunPotionsConsumed = true;

  const meIdx = appState.roomParticipants.findIndex((p) => p.clientId === clientId);
  if (meIdx >= 0) {
    const hostProf = buildMyParticipantProfile(true);
    hostProf.plannedItems = brought;
    hostProf.plannedPotions = brought.potion || 0;
    hostProf.potions = brought.potion || 0;
    appState.roomParticipants[meIdx] = hostProf;
  }
  const activeMembers = appState.roomParticipants.filter((p) => !p.disconnected);
  if (activeMembers.length === 0) return;

  recomputeHostUnionPool();

  appState.gameState = createRunState(
    activeMembers,
    appState.unionUnlockedIds,
    appState.unlockOwnersMap,
    appState.selectedDifficulty
  );
  insertNewRunLogSeparator(appState.gameState);
  appState.screen = 'battle';
  renderScreenVisibility();
  broadcastRoomState();
  onHostGameStateUpdated();
}

function returnPartyToWaitingRoom() {
  clearEnemyTurnTimer();
  clearSequencePlayback();
  appState.screen = 'lobby';
  appState.gameState = null;
  appState.lastSnapshotUnits = null;
  appState.potionGlowAlert = false;
  appState.localGuestReady = false;
  appState.readyReminded = false;
  appState.allReadyNotifiedKey = '';
  document.body.classList.remove('reward-chat-open');
  appState.roomParticipants = appState.roomParticipants
    .filter((p) => !p.disconnected)
    .map((p) => ({ ...p, ready: Boolean(p.isHost), proxyControlled: false }));
  const meIdx = appState.roomParticipants.findIndex((p) => p.clientId === clientId);
  if (meIdx >= 0) {
    appState.roomParticipants[meIdx] = buildMyParticipantProfile(true);
  }
  recomputeHostUnionPool();
  renderScreenVisibility();
  broadcastRoomState();
  refreshAllLobbyUI();
  updateBattlePrefButtonsUI();
}

function onHostGameStateUpdated() {
  if (!appState.gameState) return;
  syncProxyClientIdsOnState(appState.gameState);
  broadcastGameState();
  processIncomingGameState(appState.gameState);
  scheduleEnemyTurnIfNeeded();
}

function clearEnemyTurnTimer() {
  if (appState.enemyTurnTimer) {
    clearTimeout(appState.enemyTurnTimer);
    appState.enemyTurnTimer = null;
  }
}

function scheduleEnemyTurnIfNeeded() {
  clearEnemyTurnTimer();
  if (net.role !== 'host' && net.role !== 'solo') return;
  const st = appState.gameState;
  if (!st || st.phase !== 'battle' || !st.activeUnitId) return;

  const isEnemyTurn = st.enemies.some((e) => e.id === st.activeUnitId && e.alive);
  const isSummonTurn = st.players.some(
    (p) => p.id === st.activeUnitId && p.isSummon && p.alive
  );
  const isCastTurn = st.players.some(
    (p) => p.id === st.activeUnitId && !p.isSummon && p.alive && Boolean(p.pendingCast)
  );
  if (!isEnemyTurn && !isSummonTurn && !isCastTurn) return;

  const effPrefs = getEffectiveBattlePreferences();
  const speedCfg = BATTLE_SPEED_MODES[effPrefs.speed] || BATTLE_SPEED_MODES.normal;
  let delayMs = isEnemyTurn ? speedCfg.enemyTurnMs : speedCfg.allyAutoTurnMs;

  // 順番表示モードで前のアクション演出が再生中なら、再生完了＋αを待ってから次の行動を発火
  if (effPrefs.displayMode === 'sequential' && appState.isSequencePlaying && st.lastActionEvent) {
    const impCount = Math.max(1, (st.lastActionEvent.impacts || []).length);
    delayMs +=
      speedCfg.seqActionLeadMs + impCount * speedCfg.seqImpactStepMs + speedCfg.seqTailWaitMs;
  }

  appState.enemyTurnTimer = setTimeout(() => {
    if (!appState.gameState || appState.gameState.phase !== 'battle') return;
    if (isCastTurn) {
      executePendingCastTurn(appState.gameState);
    } else if (isSummonTurn) {
      executeSummonTurn(appState.gameState);
    } else {
      executeEnemyTurn(appState.gameState);
    }
    onHostGameStateUpdated();
  }, delayMs);
}

/**
 * 支援スキル等で選択した味方対象を、行動後・ターン経過・フロア移動後も可能な限り保持する
 */
function resolvePersistentAllySelection(state) {
  const players = state.players || [];
  const alivePlayers = players.filter((p) => p.alive && p.hp > 0);
  const pref = appState.selectedAllyPref;

  if (pref) {
    const exactAlive = alivePlayers.find((p) => p.id === pref.id);
    if (exactAlive) {
      appState.selectedAllyId = exactAlive.id;
      return;
    }
    if (pref.isSummon && pref.ownerId && pref.summonKey) {
      const rebuiltSummon = alivePlayers.find(
        (p) => p.isSummon && p.ownerId === pref.ownerId && p.summonKey === pref.summonKey
      );
      if (rebuiltSummon) {
        appState.selectedAllyId = rebuiltSummon.id;
        appState.selectedAllyPref = { ...pref, id: rebuiltSummon.id };
        return;
      }
    }
    // 報酬選択等の非戦闘時は人間キャラの蘇生前でも選択IDをそのまま保持
    if (state.phase !== 'battle' && !pref.isSummon && players.some((p) => p.id === pref.id)) {
      appState.selectedAllyId = pref.id;
      return;
    }
  }

  if (alivePlayers.some((p) => p.id === appState.selectedAllyId)) {
    return;
  }

  appState.selectedAllyId =
    alivePlayers.find((p) => !p.isSummon && p.clientId === clientId)?.id ||
    alivePlayers[0]?.id ||
    null;
}

function clearSequencePlayback() {
  for (const tid of appState.sequenceTimers || []) {
    clearTimeout(tid);
  }
  appState.sequenceTimers = [];
  appState.isSequencePlaying = false;
  appState.sequenceDisplayState = null;
  appState.sequenceFocus = null;
}

function flushPendingSequenceToLatest() {
  clearSequencePlayback();
  const state = appState.gameState;
  if (!state) return;
  for (const logItem of state.logs || []) {
    if (!appState.renderedLogIds.has(logItem.id)) {
      appState.renderedLogIds.add(logItem.id);
      appendFeedItem(logItem.text, logItem.logType);
    }
  }
  appState.lastSnapshotUnits = captureUnitSnapshot(state);
  renderScreenVisibility();
  renderBattleUI(state);
  finalizeBattleResultIfNeeded(state);
}

function captureUnitSnapshot(state) {
  const map = new Map();
  if (!state) return map;
  for (const u of [...(state.players || []), ...(state.enemies || [])]) {
    map.set(u.id, {
      hp: u.hp,
      maxHp: u.maxHp,
      gauge: u.gauge,
      alive: Boolean(u.alive),
      isCharging: Boolean(u.isCharging),
    });
  }
  return map;
}

function findUnitInState(state, unitId) {
  if (!state || !unitId) return null;
  return (
    state.players?.find((p) => p.id === unitId) ||
    state.enemies?.find((e) => e.id === unitId) ||
    null
  );
}

function applyImpactToSimUnit(simState, finalState, imp) {
  if (!simState || !imp) return;
  let u = findUnitInState(simState, imp.targetId);
  if (!u && finalState) {
    // 召喚などで新しく登場したユニットを最終ステートから登場させる
    const spawned = finalState.players?.find((p) => p.id === imp.targetId);
    if (spawned) {
      simState.players.push(JSON.parse(JSON.stringify(spawned)));
      return;
    }
  }
  if (!u) return;

  if (imp.damage > 0) {
    u.hp = Math.max(0, u.hp - imp.damage);
  }
  if (imp.defeated || u.hp <= 0) {
    u.hp = 0;
    u.alive = false;
    u.gauge = 0;
    u.isCharging = false;
  }
  if (imp.heal > 0) {
    const cap = imp.overhealCap || Math.max(u.maxHp, u.hp + imp.heal);
    u.hp = Math.min(cap, u.hp + imp.heal);
  }
  if (imp.delay > 0) {
    u.gauge = Math.max(0, u.gauge - imp.delay);
  }
  if (imp.haste > 0) {
    u.gauge = Math.min(150, u.gauge + imp.haste);
  }

  // 召喚主が倒れた場合は残存召喚獣も即時0にする（敗北時のHP・バー不一致対策）
  if (finalState && Array.isArray(simState.players)) {
    for (const su of simState.players) {
      if (su.isSummon && su.ownerId) {
        const ownerInSim = simState.players.find((op) => op.id === su.ownerId);
        const finalSummon = finalState.players?.find((fp) => fp.id === su.id);
        if ((ownerInSim && !ownerInSim.alive) || (finalSummon && !finalSummon.alive)) {
          su.hp = 0;
          su.alive = false;
          su.gauge = 0;
        }
      }
    }
  }

  // 敵撃破時は生存している別ターゲットへ即時自動遷移する
  ensureValidEnemyTarget(simState);
}

function finalizeBattleResultIfNeeded(state) {
  if (!state || state.phase !== 'result' || !state.resultSummary || appState.resultProcessedForRun) {
    return;
  }
  appState.resultProcessedForRun = true;
  const myUnit = state.players.find((p) => !p.isSummon && p.clientId === clientId);
  const earnedGems = computePlayerFinalGems(state, myUnit);

  if (appState.localRunPotionsConsumed && myUnit) {
    const returnableMap = getReturnableItemCounts(myUnit);
    const returnedLabels = [];
    for (const [itemId, itemDef] of Object.entries(CONSUMABLE_ITEMS)) {
      const cnt = Math.max(0, Math.floor(Number(returnableMap[itemId]) || 0));
      if (cnt > 0) returnedLabels.push(`${itemDef.icon} ${itemDef.name}×${cnt}`);
    }
    if (returnedLabels.length > 0) {
      saveData = returnUnusedItemsToStock(returnableMap);
      appendFeedItem(
        `🎒 未使用持込アイテム（${returnedLabels.join(' / ')}）を拠点ストックへ持ち帰りました。`,
        'system'
      );
    }
    appState.localRunPotionsConsumed = false;
  }

  const isVictory = Boolean(state.resultSummary.victory);
  const isRetreat = Boolean(state.resultSummary.retreated);
  sound.play(isVictory || isRetreat ? 'victory' : 'defeat');
  sound.haptic(isVictory ? 'unlock' : isRetreat ? 'tap' : 'hit_heavy');

  handleStatProgress(
    {
      runs: 1,
      clears: isVictory ? 1 : 0,
      floor: state.resultSummary.reachedFloor,
      clearedFloor: state.maxClearedFloor || (isVictory ? state.resultSummary.reachedFloor : 0),
      gems: earnedGems,
    },
    { suppressFeedAccordion: true } // リザルト時は直後にまとめてアコーディオン出力する
  );

  if (appState.runNewUnlocks.length > 0) {
    appendResultUnlocksLogAccordion(appState.runNewUnlocks);
  }

  renderScreenVisibility();
  renderResultOverlay(state, earnedGems);
  updateHeaderGems();
  syncLocalProfileChange();
}

function startSequentialActionPlayback(finalState, ev, pendingLogs, effPrefs) {
  clearSequencePlayback();

  const speedCfg = BATTLE_SPEED_MODES[effPrefs.speed] || BATTLE_SPEED_MODES.normal;
  const impacts = ev.impacts || [];
  const preSnap = appState.lastSnapshotUnits;

  // スナップショットが無い（フロア切り替わり初回等）やインパクトが空なら確定描画へ
  if (!preSnap || preSnap.size === 0 || impacts.length === 0) {
    for (const logItem of pendingLogs) {
      appendFeedItem(logItem.text, logItem.logType);
    }
    appState.lastSnapshotUnits = captureUnitSnapshot(finalState);
    renderScreenVisibility();
    renderBattleUI(finalState);
    playActionVisuals(ev);
    finalizeBattleResultIfNeeded(finalState);
    return;
  }

  // 段階演出用の表示状態クローンを作り、各ユニットを直前スナップショットの値へ戻す
  const simState = JSON.parse(JSON.stringify(finalState));
  simState.activeUnitId = ev.actorId || finalState.activeUnitId;

  // 新規召喚ユニットは該当インパクト発動まで一時的に隠す（同種再強化でなく新規のみ）
  const newSummonIds = new Set();
  if (ev.isSummonCall) {
    for (const imp of impacts) {
      if (!preSnap.has(imp.targetId)) {
        newSummonIds.add(imp.targetId);
      }
    }
  }
  if (newSummonIds.size > 0) {
    simState.players = simState.players.filter((p) => !newSummonIds.has(p.id));
  }

  for (const u of [...simState.players, ...simState.enemies]) {
    const prev = preSnap.get(u.id);
    if (prev) {
      u.hp = prev.hp;
      u.maxHp = prev.maxHp;
      u.gauge = prev.gauge;
      u.alive = prev.alive;
      u.isCharging = prev.isCharging;
    }
  }

  const remainingLogs = [...pendingLogs];
  const emitMatchingLogs = (targetName) => {
    if (!targetName || remainingLogs.length === 0) return;
    const idx = remainingLogs.findIndex((item) => item.text.includes(targetName));
    if (idx >= 0) {
      const [matched] = remainingLogs.splice(idx, 1);
      appendFeedItem(matched.text, matched.logType);
    }
  };
  const flushRemainingLogs = () => {
    while (remainingLogs.length > 0) {
      const item = remainingLogs.shift();
      appendFeedItem(item.text, item.logType);
    }
  };

  // Step 0: 行動者のスポットライト＋行動宣言
  appState.isSequencePlaying = true;
  const actionLabel = ev.isConsumableUse
    ? ev.skillName || '🎒 消費アイテム'
    : ev.isPotionUse
    ? '🧪 ポーション'
    : ev.isCastContinue
    ? `🕯 ${ev.skillName} (詠唱継続)`
    : ev.isCastStart
    ? `🕯 ${ev.skillName} (詠唱)`
    : ev.skillName || '行動';
  appState.sequenceDisplayState = simState;
  appState.sequenceFocus = {
    actingId: ev.actorId,
    impactFocusId: null,
    bannerText: `▶ ${ev.actorName} の『${actionLabel}』！`,
  };
  renderScreenVisibility();
  renderBattleUI(simState, { suppressOverlays: true });

  const actorEl = ev.actorId
    ? document.querySelector(`[data-unit-id="${escapeSelector(ev.actorId)}"]`)
    : null;
  if (actorEl) {
    spawnFloatingText(actorEl, `▶ ${actionLabel}`, 'pop-heal');
  }

  // Step 1..N: 影響対象を1つずつ順番に更新・描画・演出
  impacts.forEach((imp, idx) => {
    const stepAt = speedCfg.seqActionLeadMs + idx * speedCfg.seqImpactStepMs;
    const tid = setTimeout(() => {
      applyImpactToSimUnit(simState, finalState, imp);
      appState.sequenceFocus = {
        actingId: ev.actorId,
        impactFocusId: imp.targetId,
        bannerText: `▶ ${ev.actorName}『${actionLabel}』 → ${imp.targetName}`,
      };
      renderBattleUI(simState, { suppressOverlays: true });
      emitMatchingLogs(imp.targetName);
      playSingleImpactVisual(ev, imp, idx === 0);
    }, stepAt);
    appState.sequenceTimers.push(tid);
  });

  // Final Step: 残りログ出力・最新状態へ確定同期・次手番＆オーバーレイ解放
  const totalWait =
    speedCfg.seqActionLeadMs + impacts.length * speedCfg.seqImpactStepMs + speedCfg.seqTailWaitMs;
  const finalTid = setTimeout(() => {
    flushRemainingLogs();
    clearSequencePlayback();
    ensureValidEnemyTarget(finalState);
    appState.lastSnapshotUnits = captureUnitSnapshot(finalState);
    renderScreenVisibility();
    renderBattleUI(finalState);
    triggerFloorHealPopups(finalState);
    finalizeBattleResultIfNeeded(finalState);

    // 再生後に自分のターンへ移っていた場合は効果音・固有振動・画面点滅で通知
    announceOwnTurnIfNeeded(finalState);
  }, totalWait);
  appState.sequenceTimers.push(finalTid);
}

/**
 * ホスト・ゲスト共通：最新の gameState を受け取ってログ・エフェクト・実績・画面描画を更新
 */
function processIncomingGameState(state) {
  if (!state) return;

  if (state.floor !== appState.lastObservedFloor) {
    // 階層遷移時は前階層の順番再生が残っていればクリーンアップ
    clearSequencePlayback();
    appState.lastSnapshotUnits = null;
    appState.lastObservedFloor = state.floor;
    handleStatProgress({ floor: state.floor });
    const interval = state.bossInterval || 5;
    if (
      state.floor % interval === 0 &&
      state.phase !== 'result' &&
      appState.lastBossCutinFloor !== state.floor
    ) {
      appState.lastBossCutinFloor = state.floor;
      triggerBossCutin(state);
    }
  }

  if ((state.maxClearedFloor || 0) > (appState.lastObservedClearedFloor || 0)) {
    appState.lastObservedClearedFloor = state.maxClearedFloor;
    handleStatProgress({ clearedFloor: state.maxClearedFloor });
  }

  ensureValidEnemyTarget(state);
  resolvePersistentAllySelection(state);

  const pendingLogs = [];
  for (const logItem of state.logs || []) {
    if (!appState.renderedLogIds.has(logItem.id)) {
      appState.renderedLogIds.add(logItem.id);
      pendingLogs.push(logItem);
    }
  }

  const hasNewEvent =
    Boolean(state.lastActionEvent) &&
    state.lastActionEvent.seq > appState.lastProcessedActionSeq;

  const effPrefs = getEffectiveBattlePreferences();
  if (hasNewEvent) {
    const ev = state.lastActionEvent;
    appState.lastProcessedActionSeq = ev.seq;

    // 自分がダメージを受けたらポーション残数強調発光をONにする
    const myImpacts = (ev.impacts || []).filter(
      (imp) => imp.targetId === clientId && !imp.evaded && !imp.missed && (imp.damage || 0) > 0
    );
    if (myImpacts.length > 0) {
      appState.potionGlowAlert = true;
    } else if (
      ev.actorId === clientId &&
      (ev.consumableId === 'potion' ||
        ev.isPotionUse ||
        (ev.skillName && ev.skillName.includes('ポーション')))
    ) {
      appState.potionGlowAlert = false;
    }

    const delta = ev.statsDelta;
    if (delta) {
      const myStatUpdate = {};
      if (delta.partyKills > 0) myStatUpdate.kills = delta.partyKills;
      if (delta.actorClientId === clientId) {
        if (delta.damage > 0) myStatUpdate.damage = delta.damage;
        if (delta.maxDamage > 0) myStatUpdate.maxDamage = delta.maxDamage;
        if (delta.skillUsed > 0) myStatUpdate.skillsUsed = delta.skillUsed;
      }
      if (Object.keys(myStatUpdate).length > 0) {
        handleStatProgress(myStatUpdate);
      }
    }

    if (effPrefs.displayMode === 'sequential' && state.phase !== 'lobby') {
      startSequentialActionPlayback(state, ev, pendingLogs, effPrefs);
      return;
    }

    // 同時表示モード：すべて即座に表示
    clearSequencePlayback();
    for (const logItem of pendingLogs) {
      appendFeedItem(logItem.text, logItem.logType);
    }
    appState.lastSnapshotUnits = captureUnitSnapshot(state);
    renderScreenVisibility();
    renderBattleUI(state);
    triggerFloorHealPopups(state);
    playActionVisuals(ev);
  } else {
    // 行動イベントなしの状態同期（初期画面・報酬選択中・設定投票変更など）
    for (const logItem of pendingLogs) {
      appendFeedItem(logItem.text, logItem.logType);
    }
    if (!appState.isSequencePlaying) {
      appState.lastSnapshotUnits = captureUnitSnapshot(state);
      renderScreenVisibility();
      renderBattleUI(state);
      triggerFloorHealPopups(state);
    }
  }

  // 自分のターンに切り替わった瞬間、効果音＋画面点滅＋専用バイブで通知
  announceOwnTurnIfNeeded(state);

  if (!appState.isSequencePlaying) {
    finalizeBattleResultIfNeeded(state);
  }
}

/**
 * 統計値を保存し、新規アンロックがあれば「なぜ解放されたか」つきのトースト＆アコーディオンログを出す
 */
function handleStatProgress(statDeltas, options = {}) {
  const { save, newlyUnlocked } = recordStatsAndCheckUnlocks(statDeltas);
  saveData = save;
  updateHeaderGems();

  for (const ach of newlyUnlocked) {
    appState.runNewUnlocks.push(ach);
    sound.play('unlock');
    sound.haptic('unlock');

    // トースト通知にも「なぜ解放されたか（達成条件）」を明記
    showToast(
      `★ アンロック：${ach.unlockName}`,
      `解放理由：${ach.description}（実績「${ach.title}」達成 ／ +◆${ach.rewardGems}）`,
      true
    );

    if (!options.suppressFeedAccordion) {
      appendUnlockAccordion({
        actorClientId: clientId,
        actorName: sessionDisplayName,
        isSelf: true,
        title: ach.title,
        reason: ach.description,
        unlockName: ach.unlockName,
        effectDesc: ach.unlockEffectDesc || '',
        rewardGems: ach.rewardGems,
      });
    }

    const unlockPayload = {
      clientId,
      name: sessionDisplayName,
      achId: ach.id,
      title: ach.title,
      description: ach.description,
      unlockId: ach.unlockId,
      unlockName: ach.unlockName,
      unlockEffectDesc: ach.unlockEffectDesc || '',
      rewardGems: ach.rewardGems,
    };

    if (net.role === 'host') {
      const me = appState.roomParticipants.find((p) => p.clientId === clientId);
      if (me && ach.unlockId && !me.unlockedIds.includes(ach.unlockId)) {
        me.unlockedIds.push(ach.unlockId);
      }
      recomputeHostUnionPool();
      broadcastRoomState();
      net.broadcastToGuests({
        type: 'UNLOCK_ACCORDION_BROADCAST',
        payload: unlockPayload,
      });
    } else if (net.role === 'guest') {
      net.sendToHost({
        type: 'ACHIEVEMENT_UNLOCKED',
        payload: unlockPayload,
      });
    }

    if (appState.screen === 'lobby') {
      refreshAllLobbyUI();
    }
  }
}

// ==================== プレイヤー入力送信（スキル発動・報酬選択） ====================
function triggerSkillCommand(skillId) {
  const state = appState.gameState;
  if (!state || state.phase !== 'battle') return;

  const activePlayer = getControllableActivePlayer(state);
  if (!activePlayer) return;

  const skill = getEffectiveSkillForActor(activePlayer, skillId);
  if (!skill) return;

  let targetId = null;
  if (skill.targetType === 'enemy_single') {
    const validTarget = ensureValidEnemyTarget(state);
    targetId = validTarget?.id || null;
  } else if (skill.targetType === 'ally_single') {
    targetId = appState.selectedAllyId || activePlayer.id;
  } else {
    targetId = activePlayer.id;
  }

  appState.hoveredSkillId = null;
  appState.hoveredItemId = null;

  if (net.role === 'host' || net.role === 'solo') {
    const res = executePlayerAction(state, activePlayer.clientId, skillId, targetId);
    if (res.ok) {
      onHostGameStateUpdated();
    } else if (res.reason) {
      showToast('行動不可', res.reason);
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'BATTLE_ACTION',
      payload: {
        actorClientId: clientId,
        skillId,
        targetId,
      },
    });
  }
}

function triggerConsumableItem(itemId) {
  const state = appState.gameState;
  if (!state || state.phase !== 'battle') return;
  const itemDef = CONSUMABLE_ITEMS[itemId];
  if (!itemDef) return;

  const activePlayer = getControllableActivePlayer(state);
  if (!activePlayer) return;

  let targetId = activePlayer.id;
  if (itemDef.targetType === 'enemy_single') {
    const validTarget = ensureValidEnemyTarget(state);
    targetId = validTarget?.id || null;
  } else if (itemDef.targetType === 'ally_single') {
    targetId = appState.selectedAllyId || activePlayer.id;
  }

  appState.hoveredSkillId = null;
  appState.hoveredItemId = null;

  if (net.role === 'host' || net.role === 'solo') {
    const res = useBattleConsumable(state, activePlayer.clientId, itemId, targetId);
    if (res.ok) {
      onHostGameStateUpdated();
    } else if (res.reason) {
      showToast('使用不可', res.reason);
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'USE_CONSUMABLE',
      payload: {
        itemId,
        targetId,
      },
    });
  }
}

function triggerUsePotion() {
  triggerConsumableItem('potion');
}

function triggerRewardChoice(optionIndex) {
  const state = appState.gameState;
  if (!state || state.phase !== 'reward') return;
  sound.play('buff');
  sound.haptic('tap');

  if (net.role === 'host' || net.role === 'solo') {
    const res = selectPlayerReward(state, clientId, optionIndex);
    if (res.ok) {
      onHostGameStateUpdated();
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'REWARD_SELECT',
      payload: {
        clientId,
        optionIndex,
      },
    });
  }
}

function triggerContinueDecision(decision) {
  const state = appState.gameState;
  if (!state || state.phase !== 'continue_choice') return;

  if (net.role === 'host' || net.role === 'solo') {
    const res = chooseContinueOrClear(state, clientId, decision, true);
    if (res.ok) {
      onHostGameStateUpdated();
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'CONTINUE_DECISION',
      payload: {
        decision,
      },
    });
  }
}

function triggerPreBossMerchantBuy(offerIndex) {
  const state = appState.gameState;
  if (!state || state.phase !== 'pre_boss_event' || state.preBossEvent?.kind !== 'merchant') return;

  if (net.role === 'host' || net.role === 'solo') {
    const res = buyPreBossMerchantItem(state, clientId, offerIndex);
    if (res.ok) {
      sound.play('buff');
      sound.haptic('tap');
      onHostGameStateUpdated();
    } else if (res.reason) {
      sound.play('click');
      showToast('購入不可', res.reason);
    }
  } else if (net.role === 'guest') {
    sound.play('click');
    sound.haptic('tap');
    net.sendToHost({
      type: 'PRE_BOSS_MERCHANT_BUY',
      payload: { offerIndex },
    });
  }
}

function triggerPreBossChestOpen(chestIndex) {
  const state = appState.gameState;
  if (!state || state.phase !== 'pre_boss_event' || state.preBossEvent?.kind !== 'chest') return;

  if (net.role === 'host' || net.role === 'solo') {
    const res = openPreBossChest(state, clientId, chestIndex);
    if (res.ok) {
      sound.play(res.result?.isEmpty ? 'click' : 'buff');
      sound.haptic(res.result?.isEmpty ? 'tap' : 'unlock');
      onHostGameStateUpdated();
    } else if (res.reason) {
      sound.play('click');
      showToast('開封不可', res.reason);
    }
  } else if (net.role === 'guest') {
    sound.play('click');
    sound.haptic('tap');
    net.sendToHost({
      type: 'PRE_BOSS_CHEST_OPEN',
      payload: { chestIndex },
    });
  }
}

function triggerPreBossProceed() {
  const state = appState.gameState;
  if (!state || state.phase !== 'pre_boss_event' || !state.preBossEvent) return;

  if (net.role === 'host' || net.role === 'solo') {
    const res = finishPreBossEvent(state, clientId);
    if (res.ok) {
      onHostGameStateUpdated();
    }
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'PRE_BOSS_PROCEED',
      payload: {},
    });
  }
}

function triggerRetreatFromBattle() {
  const state = appState.gameState;
  if (!state || state.phase === 'result' || state.phase === 'continue_choice') return;
  if (net.role !== 'host' && net.role !== 'solo') return;

  sound.play('click');
  openRetreatConfirmModal();
}

function getControllableActivePlayer(state) {
  if (!state || state.phase !== 'battle' || !state.activeUnitId) return null;
  const activePlayer = state.players.find(
    (p) => !p.isSummon && p.id === state.activeUnitId && p.alive && !p.pendingCast
  );
  if (!activePlayer) return null;

  const isProxied = (cid) =>
    (Array.isArray(state.proxyClientIds) && state.proxyClientIds.includes(cid)) ||
    Boolean(appState.roomParticipants.find((m) => m.clientId === cid)?.proxyControlled);

  if (activePlayer.clientId === clientId) {
    // 自分がゲストでホストに代理操作されている間は本人入力を保留（復帰ボタンで再開）
    if (net.role === 'guest' && isProxied(clientId)) {
      return null;
    }
    return activePlayer;
  }

  if (net.role === 'host') {
    const memberInfo = appState.roomParticipants.find(
      (m) => m.clientId === activePlayer.clientId
    );
    if (!memberInfo || memberInfo.disconnected || memberInfo.proxyControlled || isProxied(activePlayer.clientId)) {
      return activePlayer;
    }
  }
  return null;
}

// ==================== コミュニケーション＆アコーディオンログ ====================
function renderQuickReactions() {
  const bar = $('quick-reactions-bar');
  bar.innerHTML = '';
  for (const r of QUICK_REACTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stamp-btn';
    btn.textContent = r.emoji;
    btn.title = r.aria;
    btn.setAttribute('aria-label', `${r.aria}リアクションを送信`);
    btn.addEventListener('click', () => {
      sendChatOrReaction(r.emoji);
    });
    bar.appendChild(btn);
  }
}

function sendChatOrReaction(text) {
  sound.haptic('tap');
  const chatObj = {
    clientId,
    name: sessionDisplayName,
    text,
  };

  if (net.role === 'host') {
    deliverChatLocally(chatObj);
    net.broadcastToGuests({
      type: 'CHAT_BROADCAST',
      payload: chatObj,
    });
  } else if (net.role === 'guest') {
    net.sendToHost({
      type: 'CHAT_MESSAGE',
      payload: chatObj,
    });
  } else {
    deliverChatLocally(chatObj);
  }
}

function updateCommSummaryText(rawText) {
  const sub = $('acc-comm-summary-sub');
  if (!sub) return;
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  sub.textContent = clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
}

function deliverChatLocally(chatObj) {
  sound.play('chat');
  const feed = $('comm-feed');
  const div = document.createElement('div');
  div.className = 'feed-item feed-chat';

  const authorSpan = document.createElement('span');
  authorSpan.className = 'feed-chat-author';
  authorSpan.textContent = `${chatObj.name}:`;

  const msgSpan = document.createElement('span');
  msgSpan.textContent = chatObj.text;

  div.append(authorSpan, msgSpan);
  feed.appendChild(div);
  trimAndScrollFeed(feed);
  updateCommSummaryText(`${chatObj.name}: ${chatObj.text}`);

  showUnitSpeechBubble(chatObj.clientId, chatObj.text);
  showChatPopup(chatObj);
}

/**
 * チャット・絵文字リアクション受信時に画面上部へポップアップ通知を表示（下固定チャットでも即気づける）
 */
function showChatPopup(chatObj) {
  const container = $('toast-container');
  if (!container) return;
  const popup = document.createElement('div');
  popup.className = 'toast toast-chat';
  popup.innerHTML = `
    <div class="toast-title">💬 ${escapeHtml(chatObj.name)}</div>
    <div class="toast-body">${escapeHtml(chatObj.text)}</div>
  `;
  container.appendChild(popup);
  setTimeout(() => {
    popup.remove();
  }, 3000);
}

function appendFeedItem(text, style = 'normal') {
  const feed = $('comm-feed');
  const div = document.createElement('div');
  const styleClass =
    style === 'system'
      ? 'feed-system'
      : style === 'crit' || style === 'kill'
      ? 'feed-kill'
      : style === 'danger' || style === 'enemy'
      ? 'feed-danger'
      : style === 'heal' || style === 'buff'
      ? 'feed-heal'
      : '';
  div.className = `feed-item ${styleClass}`;
  div.textContent = text;
  feed.appendChild(div);
  trimAndScrollFeed(feed);
  updateCommSummaryText(text);
}

/**
 * アンロック発生時に「なぜ解放されたか・どんな効果か」を開閉確認できるアコーディオンをログに追加
 */
function appendUnlockAccordion({
  actorName,
  isSelf,
  title,
  reason,
  unlockName,
  effectDesc,
  rewardGems,
}) {
  const feed = $('comm-feed');
  const details = document.createElement('details');
  details.className = 'feed-item feed-accordion';

  const prefix = isSelf ? '[新規アンロック]' : `[${actorName}が解放]`;
  details.innerHTML = `
    <summary class="accordion-summary">
      <span>🎊 ${escapeHtml(prefix)} ${escapeHtml(unlockName)}（理由・詳細）</span>
      <span class="accordion-chevron" aria-hidden="true">▶</span>
    </summary>
    <div class="accordion-body">
      <div class="accordion-reason-line">解放理由：${escapeHtml(reason)}（実績『${escapeHtml(title)}』）</div>
      ${
        effectDesc
          ? `<div class="accordion-effect-line">性能・効果：${escapeHtml(effectDesc)}</div>`
          : ''
      }
      ${
        isSelf && rewardGems
          ? `<div class="accordion-effect-line">達成ボーナス：+◆${rewardGems} 魔石を獲得</div>`
          : ''
      }
    </div>
  `;

  feed.appendChild(details);
  trimAndScrollFeed(feed);
}

/**
 * リザルト到達時、このランで達成した全アンロック実績の一覧をログ末尾にアコーディオンで出力する
 */
function appendResultUnlocksLogAccordion(unlocks) {
  if (!Array.isArray(unlocks) || unlocks.length === 0) return;
  const feed = $('comm-feed');
  const details = document.createElement('details');
  details.className = 'feed-item feed-accordion';

  const itemsHtml = unlocks
    .map(
      (ach) => `
        <div style="padding-top: 0.3rem; border-top: 1px dashed var(--border-muted);">
          <div class="accordion-reason-line">★ ${escapeHtml(ach.unlockName)}</div>
          <div class="accordion-effect-line">解放理由：${escapeHtml(
            ach.description
          )}（実績『${escapeHtml(ach.title)}』達成 ／ +◆${Number(ach.rewardGems) || 0}）</div>
          ${
            ach.unlockEffectDesc
              ? `<div class="accordion-effect-line">性能・効果：${escapeHtml(
                  ach.unlockEffectDesc
                )}</div>`
              : ''
          }
        </div>
      `
    )
    .join('');

  details.innerHTML = `
    <summary class="accordion-summary">
      <span>🏆 [リザルト] 今回の新規アンロック一覧（${unlocks.length}件・クリックで開閉）</span>
      <span class="accordion-chevron" aria-hidden="true">▶</span>
    </summary>
    <div class="accordion-body">
      ${itemsHtml}
    </div>
  `;

  feed.appendChild(details);
  trimAndScrollFeed(feed);
}

function trimAndScrollFeed(feed) {
  while (feed.children.length > 80) {
    feed.removeChild(feed.firstChild);
  }
  feed.scrollTop = feed.scrollHeight;
}

function showUnitSpeechBubble(targetClientId, text) {
  const safeId = escapeSelector(targetClientId);
  const card = document.querySelector(`[data-client-card="${safeId}"]`);
  if (!card) return;
  const old = card.querySelector('.speech-bubble');
  if (old) old.remove();

  const bubble = document.createElement('div');
  bubble.className = 'speech-bubble';
  bubble.textContent = text;
  card.appendChild(bubble);
  setTimeout(() => {
    bubble.remove();
  }, 2800);
}

// ==================== 画面レンダリング（ロビー・ジョブ選択・拠点） ====================
function updateExitRoomButtonAppearance(btn) {
  if (!btn) return;
  const isHost = net.role === 'host';
  btn.textContent = isHost ? 'ルームを閉じる' : 'ルームを抜ける';
  btn.classList.toggle('btn-danger', isHost);
  btn.classList.toggle('btn-secondary', !isHost);
}

function applyCardOrder() {
  appState.cardOrder.forEach((id, idx) => {
    const el = document.querySelector(`.sortable-card[data-card-id="${escapeSelector(id)}"]`);
    if (el) {
      el.style.order = String(idx + 1);
    }
  });
}

function swapCardOrderById(idA, idB) {
  const idxA = appState.cardOrder.indexOf(idA);
  const idxB = appState.cardOrder.indexOf(idB);
  if (idxA < 0 || idxB < 0 || idxA === idxB) return false;
  const next = [...appState.cardOrder];
  [next[idxA], next[idxB]] = [next[idxB], next[idxA]];
  appState.cardOrder = next;
  applyCardOrder();
  return true;
}

function getVisibleSortableCards() {
  return appState.cardOrder
    .map((id) => document.querySelector(`.sortable-card[data-card-id="${escapeSelector(id)}"]`))
    .filter((el) => el && !el.classList.contains('hidden') && el.getBoundingClientRect().height > 0);
}

function initCardSorting() {
  const handles = Array.from(document.querySelectorAll('.sortable-card .drag-handle'));
  let draggingCard = null;
  let activePointerId = null;
  let movedDuringDrag = false;
  let lastSwapAt = 0;

  handles.forEach((handle) => {
    const card = handle.closest('.sortable-card');
    if (!card) return;
    const cardId = card.dataset.cardId;

    // details > summary の開閉誤爆を防ぐ
    handle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    handle.addEventListener('keydown', (e) => {
      if (document.body.classList.contains('in-battle')) return;
      if (
        e.key !== 'ArrowUp' &&
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowLeft' &&
        e.key !== 'ArrowRight'
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const visible = getVisibleSortableCards();
      const curIdx = visible.indexOf(card);
      if (curIdx < 0) return;
      const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
      const targetEl = visible[curIdx + step];
      if (!targetEl) return;
      if (swapCardOrderById(cardId, targetEl.dataset.cardId)) {
        saveCardOrder(appState.cardOrder);
        sound.play('click');
        sound.haptic('tap');
        handle.focus();
      }
    });

    handle.addEventListener('pointerdown', (e) => {
      if (document.body.classList.contains('in-battle')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      draggingCard = card;
      activePointerId = e.pointerId;
      movedDuringDrag = false;
      lastSwapAt = 0;
      handle.setPointerCapture?.(e.pointerId);
      card.classList.add('is-dragging');
    });

    handle.addEventListener('pointermove', (e) => {
      if (!draggingCard || draggingCard !== card || e.pointerId !== activePointerId) return;
      const now = Date.now();
      if (now - lastSwapAt < 55) return;

      const visible = getVisibleSortableCards();
      const curIdx = visible.indexOf(card);
      if (curIdx < 0) return;

      if (curIdx > 0) {
        const prev = visible[curIdx - 1];
        const prevRect = prev.getBoundingClientRect();
        if (e.clientY < prevRect.top + prevRect.height * 0.55) {
          if (swapCardOrderById(cardId, prev.dataset.cardId)) {
            movedDuringDrag = true;
            lastSwapAt = now;
            return;
          }
        }
      }
      if (curIdx < visible.length - 1) {
        const next = visible[curIdx + 1];
        const nextRect = next.getBoundingClientRect();
        if (e.clientY > nextRect.bottom - nextRect.height * 0.55) {
          if (swapCardOrderById(cardId, next.dataset.cardId)) {
            movedDuringDrag = true;
            lastSwapAt = now;
          }
        }
      }
    });

    const finishDrag = (e) => {
      if (!draggingCard || draggingCard !== card) return;
      if (
        activePointerId !== null &&
        e.pointerId !== undefined &&
        e.pointerId !== activePointerId
      ) {
        return;
      }
      handle.releasePointerCapture?.(e.pointerId);
      card.classList.remove('is-dragging');
      if (movedDuringDrag) {
        saveCardOrder(appState.cardOrder);
        sound.play('click');
        sound.haptic('tap');
      }
      draggingCard = null;
      activePointerId = null;
      movedDuringDrag = false;
    };

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  });
}

function renderScreenVisibility() {
  const isBattle = appState.screen === 'battle';
  document.body.classList.toggle('in-battle', isBattle);
  $('screen-lobby').classList.toggle('active', !isBattle);
  $('screen-battle').classList.toggle('active', isBattle);

  const canRetreat =
    isBattle &&
    (net.role === 'solo' || net.role === 'host') &&
    Boolean(appState.gameState) &&
    appState.gameState.phase !== 'result' &&
    appState.gameState.phase !== 'continue_choice';
  const battleRetreatBtn = $('btn-battle-retreat');
  if (battleRetreatBtn) {
    battleRetreatBtn.classList.toggle('hidden', !canRetreat);
  }

  const isRoomInBattle =
    isBattle && (net.role === 'host' || net.role === 'guest') && Boolean(net.roomCode);
  const battleCopyBtn = $('btn-battle-copy-url');
  if (battleCopyBtn) {
    battleCopyBtn.classList.toggle('hidden', !isRoomInBattle);
  }
  const battleExitBtn = $('btn-battle-room-exit');
  if (battleExitBtn) {
    battleExitBtn.classList.toggle('hidden', !isRoomInBattle);
    if (isRoomInBattle) {
      updateExitRoomButtonAppearance(battleExitBtn);
    }
  }
}

function updateHeaderGems() {
  saveData = loadSaveData();
  $('header-gems').textContent = saveData.gems.toLocaleString();
}

function updateMuteButtonUI() {
  const muteBtn = $('btn-mute');
  muteBtn.textContent = sound.muted ? '🔇' : '🔊';
  muteBtn.setAttribute('aria-pressed', String(sound.muted));
}

function isMobileDevice() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  const touchSmall = (navigator.maxTouchPoints || 0) > 0 && window.innerWidth <= 1024;
  return Boolean(coarse || mobileUa || touchSmall);
}

function updateVibrateButtonUI() {
  const vibeBtn = $('btn-vibrate');
  if (!vibeBtn) return;
  const isMobile = isMobileDevice();
  vibeBtn.classList.toggle('hidden', !isMobile);
  if (!isMobile) return;
  vibeBtn.textContent = sound.vibrateEnabled ? '📳 振動ON' : '📴 振動OFF';
  vibeBtn.setAttribute('aria-pressed', String(sound.vibrateEnabled));
}

function updateConnectionBadge(text) {
  const badge = $('connection-badge');
  $('connection-text').textContent = text;
  badge.classList.remove('conn-idle', 'conn-online', 'conn-solo');
  if (net.role === 'host' || net.role === 'guest') {
    badge.classList.add('conn-online');
  } else if (net.role === 'solo') {
    badge.classList.add('conn-solo');
  } else {
    badge.classList.add('conn-idle');
  }
}

function refreshAllLobbyUI() {
  saveData = loadSaveData();
  updateHeaderGems();
  renderScreenVisibility();

  // アイコン・プレイヤー名
  $('btn-open-emoji-picker').textContent = sessionAvatar || '🗡️';
  if (document.activeElement !== $('input-player-name')) {
    $('input-player-name').value = sessionDisplayName;
  }

  // ジョブ補正＋ジョブ別育成込みの初期ステータス表示（回避率含む）
  const currentJob = JOBS[sessionJobId] || JOBS.swordmaster;
  const currentJobUpgrades = getJobUpgrades(saveData, currentJob.id);
  const baseStats = computePlayerBaseStats(currentJobUpgrades, currentJob.id);
  $('lobby-base-stats').innerHTML = `
    <span class="stat-pill">JOB<strong>${currentJob.icon} ${escapeHtml(currentJob.name)}</strong></span>
    <span class="stat-pill">HP<strong>${baseStats.maxHp}</strong></span>
    <span class="stat-pill">ATK<strong>${baseStats.atk}</strong></span>
    <span class="stat-pill">SPD<strong>${baseStats.spd}</strong></span>
    <span class="stat-pill">命中<strong>${Math.round((baseStats.accuracy ?? 1) * 100)}%</strong></span>
    <span class="stat-pill">会心<strong>${Math.round(baseStats.critRate * 100)}%</strong>/${Math.round(
    (baseStats.maxCritRate ?? 0.75) * 100
  )}%</span>
    <span class="stat-pill">会心威力<strong>${Math.round(baseStats.critDmg * 100)}%</strong></span>
    <span class="stat-pill">回避<strong>${Math.round((baseStats.evadeRate || 0) * 100)}%</strong></span>
  `;

  // アコーディオン閉じた時の最小限サマリー更新
  const profMain = $('acc-profile-summary-main');
  if (profMain) {
    profMain.textContent = `${sessionAvatar || '🗡️'} ${sessionDisplayName}`;
  }
  const jobMain = $('acc-job-summary-main');
  if (jobMain) {
    jobMain.textContent = `${currentJob.icon} ${currentJob.name} ・ 回避${Math.round(
      (baseStats.evadeRate || 0) * 100
    )}% / HP ${baseStats.maxHp} / ATK ${baseStats.atk} / SPD ${baseStats.spd}`;
  }
  const upgradesMain = $('acc-upgrades-summary-main');
  if (upgradesMain) {
    const targetJob = JOBS[appState.upgradeTargetJobId] || currentJob;
    const targetUpLv = getJobTotalUpgradeLevel(saveData, targetJob.id);
    upgradesMain.textContent = `魔石 ◆${saveData.gems.toLocaleString()} ・ ${targetJob.name}育成 +${targetUpLv}`;
  }
  const achMain = $('acc-ach-summary-main');
  if (achMain) {
    achMain.textContent = `達成 ${saveData.completedAchievements.length} / ${ACHIEVEMENTS.length}`;
  }
  applyCardOrder();

  renderJobSelector();
  renderDifficultySelector();

  // 入室前パネル vs ルーム待機室パネル切替
  $('lobby-entry-panel').classList.toggle('hidden', appState.inWaitingRoom);
  $('lobby-room-panel').classList.toggle('hidden', !appState.inWaitingRoom);
  $('lobby-room-launch-bar').classList.toggle('hidden', !appState.inWaitingRoom);

  if (appState.inWaitingRoom) {
    renderWaitingRoomPanel();
  }

  renderShopCard();
  renderUpgradesTab();
  renderAchievementsAndCodexTab();
  updateBattlePrefButtonsUI();
}

/** ロビーの拠点ショップカードを描画する */
function renderShopCard() {
  const stocks = saveData.itemStocks || {
    potion: Math.max(0, Math.floor(Number(saveData.potionStock) || 0)),
  };
  const summaryMain = $('acc-shop-summary-main');
  if (summaryMain) {
    summaryMain.textContent = `所持 🧪${stocks.potion || 0} / 🪶${stocks.hawk_feather || 0} / 🎴${
      stocks.curse_charm || 0
    } ・ 魔石 ◆${saveData.gems.toLocaleString()}`;
  }

  const grid = $('shop-items-grid');
  if (!grid) return;
  grid.innerHTML = '';

  for (const item of Object.values(SHOP_ITEMS)) {
    const itemDef = CONSUMABLE_ITEMS[item.itemId] || {};
    const curStock = Math.max(0, Math.floor(Number(stocks[item.itemId]) || 0));
    const canBuy = saveData.gems >= item.costGems;
    const btnId = `btn-buy-${item.id.replace(/_/g, '-')}`;

    const card = document.createElement('div');
    card.className = 'shop-card';
    card.innerHTML = `
      <div>
        <div class="upgrade-top">
          <span class="upgrade-icon" aria-hidden="true">${escapeHtml(item.icon)}</span>
          <div>
            <strong>${escapeHtml(item.name)}</strong>
            <div class="shop-stock-pill">現在の拠点ストック: ${curStock} 個（1探索の持込上限: ${
      item.maxCarryPerRun || 3
    }個）</div>
          </div>
        </div>
        <p class="upgrade-desc">${escapeHtml(item.description)}</p>
      </div>
      <button
        id="${escapeHtml(btnId)}"
        class="btn ${canBuy ? 'btn-primary' : 'btn-secondary'} btn-sm full-width"
        type="button"
        ${canBuy ? '' : 'disabled'}
      >
        ◆ ${item.costGems} 魔石で ${item.packQuantity}個 購入する
      </button>
    `;

    card.querySelector(`#${btnId}`).addEventListener('click', () => {
      const res = purchaseShopItem(item.id);
      if (res.ok) {
        saveData = res.save;
        sound.play('buff');
        sound.haptic('tap');
        syncLocalProfileChange();
        refreshAllLobbyUI();
        const nextStock = res.save.itemStocks?.[item.itemId] ?? 0;
        showToast(
          '購入完了',
          `${item.icon} ${itemDef.name || item.name}を ${res.added}個 購入しました（拠点ストック: ${nextStock}個）`
        );
      } else if (res.reason) {
        showToast('購入不可', res.reason);
      }
    });

    grid.appendChild(card);
  }
}

/** ロビーのジョブ（職業）選択グリッド＆詳細バーを描画 */
function renderJobSelector() {
  const grid = $('lobby-jobs-grid');
  const detailBar = $('selected-job-detail');
  grid.innerHTML = '';

  const unlockedSet = new Set(saveData.unlockedIds);

  for (const job of Object.values(JOBS)) {
    const isUnlocked = job.initialUnlocked || unlockedSet.has(job.id);
    const isSelected = job.id === sessionJobId;
    const totalLv = getJobTotalUpgradeLevel(saveData, job.id);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(isSelected));
    btn.className = [
      'job-card',
      isSelected ? 'is-selected' : '',
      !isUnlocked ? 'is-locked' : '',
    ]
      .filter(Boolean)
      .join(' ');
    btn.disabled = !isUnlocked;

    const evadePct = Math.round((job.statMods?.evadeRate ?? 0.08) * 100);
    btn.innerHTML = `
      <div>
        <div class="job-card-head">
          <span class="job-card-title">
            <span aria-hidden="true">${isUnlocked ? job.icon : '🔒'}</span>
            <span>${escapeHtml(job.name)}</span>
          </span>
          ${
            isSelected
              ? '<span class="role-tag">SELECTED</span>'
              : isUnlocked && totalLv > 0
              ? `<span class="you-tag">育成+${totalLv}</span>`
              : ''
          }
        </div>
        <div class="job-role-sub">${escapeHtml(job.roleLabel)} ・ 回避${evadePct}%</div>
      </div>
      ${
        isUnlocked
          ? `<div class="job-role-sub">特性: ${escapeHtml(job.passiveName)}</div>`
          : `<div class="job-unlock-cond">${escapeHtml(job.unlockHint || '実績達成で解放')}</div>`
      }
    `;

    if (isUnlocked) {
      btn.addEventListener('click', () => {
        selectMyJob(job.id);
      });
    }
    grid.appendChild(btn);
  }

  const selJob = JOBS[sessionJobId] || JOBS.swordmaster;
  const skillPillsHtml = selJob.starterSkills
    .map((skId) => {
      const sk = SKILLS[skId];
      if (!sk) return '';
      return `<span class="pool-chip" title="${escapeHtml(sk.description)}">${sk.icon} ${escapeHtml(
        sk.name
      )}</span>`;
    })
    .join('');

  const maxCritPct = Math.round((selJob.statMods?.maxCritRate ?? 0.75) * 100);
  const baseAccPct = Math.round((1 + (selJob.statMods?.accuracyAdd || 0)) * 100);
  const baseCritDmgPct = Math.round((1.5 + (selJob.statMods?.critDmgAdd || 0)) * 100);
  detailBar.innerHTML = `
    <div>
      <strong>${selJob.icon} ${escapeHtml(selJob.name)}</strong> — ${escapeHtml(selJob.description)}
    </div>
    <div>
      <span class="role-tag">固有パッシブ：${escapeHtml(selJob.passiveName)}</span>
      <span style="margin-left: 0.35rem;">${escapeHtml(selJob.passiveDesc)}</span>
    </div>
    <div>
      <span class="hint-text">基礎命中率: <strong>${baseAccPct}%</strong> ／ 基礎会心威力: <strong>${baseCritDmgPct}%</strong> ／ 最大会心率: <strong>${maxCritPct}%</strong>（超過分の50%を会心威力へ変換）</span>
    </div>
    <div class="job-detail-skills">
      <span class="hint-text" style="align-self: center;">初期スキル:</span>
      ${skillPillsHtml}
    </div>
  `;
}

/** ロビーのダンジョン難易度選択セクションを描画 */
function renderDifficultySelector() {
  const grid = $('difficulty-options-grid');
  const detailBar = $('difficulty-detail-bar');
  const hostHint = $('difficulty-host-hint');
  grid.innerHTML = '';

  const isGuest = net.role === 'guest';
  hostHint.textContent = isGuest
    ? 'マルチプレイの難易度はホストが決定します'
    : '5階層ごとにボス登場 ／ 倒すごとにクリア帰還か深層続行かを選択できます';

  for (const diff of Object.values(DIFFICULTIES)) {
    const isSelected = diff.id === appState.selectedDifficulty;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(isSelected));
    btn.className = `diff-card ${isSelected ? 'is-selected' : ''}`;
    btn.disabled = isGuest;

    btn.innerHTML = `
      <div class="diff-card-top">
        <span>${diff.label}</span>
        <span>敵×${diff.enemyHpMul.toFixed(1)}</span>
      </div>
      <div class="diff-card-sub">${escapeHtml(diff.nameJa)} ・ 魔石 ×${diff.gemMul.toFixed(1)}</div>
    `;

    if (!isGuest) {
      btn.addEventListener('click', () => {
        selectDifficulty(diff.id);
      });
    }
    grid.appendChild(btn);
  }

  const curDiff = DIFFICULTIES[appState.selectedDifficulty] || DIFFICULTIES.normal;
  detailBar.innerHTML = `<strong>[${curDiff.label}] ${escapeHtml(curDiff.nameJa)}</strong>：${escapeHtml(
    curDiff.description
  )}`;

  const diffMain = $('acc-difficulty-summary-main');
  if (diffMain) {
    diffMain.textContent = `${curDiff.label}（${curDiff.nameJa}） ・ 敵×${curDiff.enemyHpMul.toFixed(
      1
    )} / 魔石×${curDiff.gemMul.toFixed(1)}`;
  }

  const sortieSub = $('acc-sortie-summary-sub');
  if (sortieSub) {
    sortieSub.textContent = `難易度: ${curDiff.label}`;
  }

  const launchBtn = $('btn-launch-coop');
  if (launchBtn) {
    launchBtn.textContent = `このメンバーでダンジョンへ出撃！（${curDiff.label}・${curDiff.bossInterval}F毎ボス） →`;
  }
}

function renderWaitingRoomPanel() {
  $('display-room-code').textContent = net.roomCode || '------';
  updateExitRoomButtonAppearance($('btn-room-exit'));

  const activeList = appState.roomParticipants.filter((p) => !p.disconnected);
  $('member-count').textContent = String(activeList.length);

  const isHost = net.role === 'host';
  const memberGrid = $('room-member-list');
  memberGrid.innerHTML = '';
  for (const m of activeList) {
    const mJob = JOBS[m.jobId] || JOBS.swordmaster;
    const mStats = computePlayerBaseStats(m.upgrades, mJob.id);
    const card = document.createElement('div');
    card.className = `member-card ${m.clientId === clientId ? 'is-me' : ''}`;
    card.dataset.clientCard = m.clientId;
    const avatar = extractSingleEmoji(m.avatar, mJob.icon);
    card.innerHTML = `
      <div class="member-avatar" aria-hidden="true">${escapeHtml(avatar)}</div>
      <div class="member-info">
        <div class="member-name-row">
          <span>${escapeHtml(m.name)}</span>
          ${m.isHost ? '<span class="role-tag">HOST</span>' : ''}
          ${m.clientId === clientId ? '<span class="you-tag">YOU</span>' : ''}
          ${
            !m.isHost
              ? m.ready
                ? '<span class="ready-tag ready">✓ READY</span>'
                : '<span class="ready-tag wait">待機中</span>'
              : ''
          }
        </div>
        <div class="member-sub">
          [${escapeHtml(mJob.icon)}${escapeHtml(mJob.name)}] HP:${mStats.maxHp} / ATK:${mStats.atk} / SPD:${mStats.spd} / 命中:${Math.round(
      (mStats.accuracy ?? 1) * 100
    )}% / 回避:${Math.round((mStats.evadeRate || 0) * 100)}%
        </div>
      </div>
      ${
        isHost && !m.isHost
          ? `<div class="member-host-actions">
              <button
                type="button"
                class="btn-host-mini btn-kick-mini"
                data-kick-member="${escapeHtml(m.clientId)}"
                title="${escapeHtml(m.name)}さんをルームから退出させる"
              >🚪 退出</button>
            </div>`
          : ''
      }
    `;
    const kickBtn = card.querySelector('[data-kick-member]');
    if (kickBtn) {
      kickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        sound.play('click');
        kickMemberFromRoom(m.clientId);
      });
    }
    memberGrid.appendChild(card);
  }

  const roomMain = $('acc-room-summary-main');
  if (roomMain) {
    roomMain.textContent = `ルーム [${net.roomCode || '------'}]`;
  }
  const roomSub = $('acc-room-summary-sub');
  if (roomSub) {
    roomSub.textContent = `${activeList.length} / 4人`;
  }

  const guests = activeList.filter((m) => !m.isHost);
  const readyGuests = guests.filter((m) => Boolean(m.ready));
  const unreadyGuests = guests.filter((m) => !m.ready);
  const allGuestsReady = guests.length > 0 && unreadyGuests.length === 0;

  const readySummary = $('lobby-ready-summary');
  const readyActions = $('room-ready-actions');
  const guestReadyBtn = $('btn-guest-ready');
  const remindBtn = $('btn-remind-ready');
  const launchReadyStatus = $('launch-ready-status');

  if (readySummary) {
    if (guests.length === 0) {
      readySummary.classList.add('hidden');
      readySummary.classList.remove('all-ready');
    } else {
      readySummary.classList.remove('hidden');
      readySummary.classList.toggle('all-ready', allGuestsReady);
      readySummary.textContent = allGuestsReady
        ? `✅ ゲスト全員 Ready (${readyGuests.length}/${guests.length}人) — 出撃できます！`
        : `⏳ Ready状況: ${readyGuests.length}/${guests.length}人 完了（未Ready: ${unreadyGuests
            .map((g) => g.name)
            .join('・')}）`;
    }
  }

  if (readyActions) {
    readyActions.classList.toggle('hidden', isHost && unreadyGuests.length === 0);
  }

  if (guestReadyBtn) {
    const showGuestToggle = !isHost && net.role === 'guest';
    guestReadyBtn.classList.toggle('hidden', !showGuestToggle);
    if (showGuestToggle) {
      guestReadyBtn.classList.toggle('is-ready', appState.localGuestReady);
      guestReadyBtn.textContent = appState.localGuestReady
        ? '✓ 準備完了！(クリックで解除)'
        : '準備完了にする (Ready)';
    }
  }

  if (remindBtn) {
    const showRemind = isHost && unreadyGuests.length > 0;
    remindBtn.classList.toggle('hidden', !showRemind);
    if (showRemind) {
      remindBtn.textContent = `🔔 Readyを催促 (${unreadyGuests.length}人)`;
    }
  }

  if (launchReadyStatus) {
    if (guests.length === 0) {
      launchReadyStatus.classList.add('hidden');
    } else {
      launchReadyStatus.classList.remove('hidden');
      launchReadyStatus.textContent = allGuestsReady
        ? `✓ パーティ全員準備完了 (${readyGuests.length}/${guests.length})`
        : `未Readyのメンバー: ${unreadyGuests.map((g) => g.name).join('・')} (${readyGuests.length}/${guests.length} Ready)`;
    }
  }

  $('btn-launch-coop').classList.toggle('hidden', !isHost);
  $('guest-wait-msg').classList.toggle('hidden', isHost);
}

function renderUpgradesTab() {
  const tabsWrap = $('upgrade-job-tabs');
  const summaryBar = $('upgrade-job-summary');
  const grid = $('upgrades-grid');
  tabsWrap.innerHTML = '';
  grid.innerHTML = '';

  const unlockedSet = new Set(saveData.unlockedIds);

  // 育成対象ジョブが未解放なら選択中ジョブに戻す
  const targetJobCandidate = JOBS[appState.upgradeTargetJobId];
  if (
    !targetJobCandidate ||
    (!targetJobCandidate.initialUnlocked && !unlockedSet.has(targetJobCandidate.id))
  ) {
    appState.upgradeTargetJobId = sessionJobId;
  }

  for (const job of Object.values(JOBS)) {
    const isUnlocked = job.initialUnlocked || unlockedSet.has(job.id);
    const isCurrentTarget = job.id === appState.upgradeTargetJobId;
    const totalLv = getJobTotalUpgradeLevel(saveData, job.id);

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `upgrade-job-pill ${isCurrentTarget ? 'active' : ''}`;
    pill.disabled = !isUnlocked;
    pill.textContent = isUnlocked
      ? `${job.icon} ${job.name}${totalLv > 0 ? ` (+${totalLv})` : ''}`
      : `🔒 ${job.name}`;
    if (isUnlocked) {
      pill.addEventListener('click', () => {
        sound.play('click');
        appState.upgradeTargetJobId = job.id;
        renderUpgradesTab();
      });
    }
    tabsWrap.appendChild(pill);
  }

  const targetJob = JOBS[appState.upgradeTargetJobId] || JOBS.swordmaster;
  const targetUpgrades = getJobUpgrades(saveData, targetJob.id);
  const targetStats = computePlayerBaseStats(targetUpgrades, targetJob.id);

  summaryBar.innerHTML = `
    <div>
      <strong>${targetJob.icon} ${escapeHtml(targetJob.name)}</strong> の個別強化中
    </div>
    <div class="mini-stats-pills">
      <span class="stat-pill">HP<strong>${targetStats.maxHp}</strong></span>
      <span class="stat-pill">ATK<strong>${targetStats.atk}</strong></span>
      <span class="stat-pill">SPD<strong>${targetStats.spd}</strong></span>
      <span class="stat-pill">会心<strong>${Math.round(targetStats.critRate * 100)}%</strong>/${Math.round(
        (targetStats.maxCritRate ?? 0.75) * 100
      )}%</span>
      <span class="stat-pill">会心威力<strong>${Math.round(targetStats.critDmg * 100)}%</strong></span>
      <span class="stat-pill">回避<strong>${Math.round((targetStats.evadeRate || 0) * 100)}%</strong></span>
    </div>
  `;

  const applyUpgradePurchase = (upgradeId, cnt) => {
    const res = purchaseUpgrade(targetJob.id, upgradeId, cnt);
    if (res.ok) {
      saveData = res.save;
      sound.play('buff');
      syncLocalProfileChange();
      refreshAllLobbyUI();
    } else if (res.reason) {
      showToast('強化不可', res.reason);
    }
  };

  for (const def of PERMANENT_UPGRADES) {
    const lv = targetUpgrades[def.id] || 0;
    const isMax = lv >= def.maxLevel;
    const cost = getUpgradeCost(def, lv);
    const canBuy1 = !isMax && saveData.gems >= cost;
    const cost10 = getUpgradeBulkCost(def, lv, 10);
    const canShow10 = !isMax && lv + 10 <= def.maxLevel && saveData.gems >= cost10;
    const cost100 = getUpgradeBulkCost(def, lv, 100);
    const canShow100 = !isMax && lv + 100 <= def.maxLevel && saveData.gems >= cost100;

    const card = document.createElement('div');
    card.className = 'upgrade-card';
    card.innerHTML = `
      <button
        type="button"
        class="upgrade-reset-btn"
        title="${lv > 0 ? '強化をリセット（使用魔石の半分返還）' : 'Lv.0のためリセット不可'}"
        aria-label="${escapeHtml(def.name)}の強化をリセット"
        ${lv > 0 ? '' : 'disabled'}
      >🗑️</button>
      <div>
        <div class="upgrade-top">
          <span class="upgrade-icon" aria-hidden="true">${def.icon}</span>
          <div>
            <strong>${def.name}</strong>
            <div class="upgrade-lv">Lv. ${lv} / ${def.maxLevel} （現在 +${lv * def.perLevel} ${def.unitLabel}）</div>
          </div>
        </div>
        <p class="upgrade-desc">${def.description}</p>
      </div>
      <div class="upgrade-actions">
        <button
          type="button"
          class="btn ${canBuy1 ? 'btn-primary' : 'btn-secondary'} btn-sm upgrade-buy-btn"
          data-upgrade-cnt="1"
          ${canBuy1 ? '' : 'disabled'}
        >
          ${isMax ? 'MAX強化済み' : `◆ ${cost.toLocaleString()} で +1 強化`}
        </button>
        ${
          canShow10
            ? `<button type="button" class="btn btn-primary btn-sm upgrade-bulk-btn" data-upgrade-cnt="10">+10 (◆${cost10.toLocaleString()})</button>`
            : ''
        }
        ${
          canShow100
            ? `<button type="button" class="btn btn-primary btn-sm upgrade-bulk-btn" data-upgrade-cnt="100">+100 (◆${cost100.toLocaleString()})</button>`
            : ''
        }
      </div>
    `;

    card.querySelector('.upgrade-reset-btn')?.addEventListener('click', () => {
      if (lv <= 0) return;
      sound.play('click');
      openUpgradeResetConfirmModal(targetJob.id, def.id);
    });

    card.querySelectorAll('[data-upgrade-cnt]').forEach((buyBtn) => {
      buyBtn.addEventListener('click', () => {
        const cnt = Math.max(1, Math.floor(Number(buyBtn.dataset.upgradeCnt) || 1));
        applyUpgradePurchase(def.id, cnt);
      });
    });

    grid.appendChild(card);
  }
}

function renderAchievementsAndCodexTab() {
  const s = saveData.stats;
  $('lifetime-stats-bar').innerHTML = `
    <span class="stat-pill">出撃回数<strong>${s.totalRuns || 0}回</strong></span>
    <span class="stat-pill">累計撃破数<strong>${(s.totalKills || 0).toLocaleString()}体</strong></span>
    <span class="stat-pill">最高クリア階層<strong>Floor ${s.maxClearedFloor || 0}</strong></span>
    <span class="stat-pill">最高到達階層<strong>Floor ${s.maxFloor || 0}</strong></span>
    <span class="stat-pill">最大ダメージ<strong>${(s.maxSingleDamage || 0).toLocaleString()}</strong></span>
    <span class="stat-pill">特殊スキル使用<strong>${(s.totalSkillsUsed || 0).toLocaleString()}回</strong></span>
    <span class="stat-pill">累計与ダメージ<strong>${(s.totalDamage || 0).toLocaleString()}</strong></span>
    <span class="stat-pill">踏破クリア回数<strong>${s.totalClears || 0}回</strong></span>
  `;

  // 実績リスト
  const achList = $('achievements-list');
  achList.innerHTML = '';
  for (const ach of ACHIEVEMENTS) {
    const done = saveData.completedAchievements.includes(ach.id);
    const curVal = s[ach.statKey] || 0;
    const pct = Math.min(100, Math.round((curVal / ach.targetValue) * 100));

    const div = document.createElement('div');
    div.className = `ach-card ${done ? 'completed' : ''}`;
    div.innerHTML = `
      <div class="ach-header">
        <span>${done ? '✓' : '🔒'} ${ach.title}</span>
        <span class="ach-progress-text">
          ${Math.min(curVal, ach.targetValue)} / ${ach.targetValue}
        </span>
      </div>
      <div class="ach-desc">条件：${escapeHtml(ach.description)}</div>
      <div class="ach-unlock-reward">解放報酬: ${escapeHtml(ach.unlockName)} ＋ ◆${ach.rewardGems}</div>
      <div
        class="ach-progress-bar"
        role="progressbar"
        aria-label="${escapeHtml(ach.title)}の進捗"
        aria-valuenow="${Math.min(curVal, ach.targetValue)}"
        aria-valuemin="0"
        aria-valuemax="${ach.targetValue}"
      >
        <div class="ach-progress-fill" style="width: ${pct}%;"></div>
      </div>
    `;
    achList.appendChild(div);
  }

  // 図鑑リスト（ジョブ・レリック・報酬スキル ＋ 解放理由表示）
  const codexGrid = $('codex-grid');
  codexGrid.innerHTML = '';
  const unlockedSet = new Set(saveData.unlockedIds);

  const findUnlockReasonText = (targetId, initialFlag, fallbackHint) => {
    if (initialFlag) return '初期解放済み';
    const matchedAch = ACHIEVEMENTS.find((a) => a.unlockId === targetId);
    return matchedAch ? `解放条件：${matchedAch.description}` : fallbackHint || '実績で解放';
  };

  for (const job of Object.values(JOBS)) {
    const open = job.initialUnlocked || unlockedSet.has(job.id);
    const reasonLabel = findUnlockReasonText(job.id, job.initialUnlocked, job.unlockHint);
    const item = document.createElement('div');
    item.className = `codex-item ${open ? '' : 'locked'}`;
    item.innerHTML = `
      <div class="codex-title">
        ${open ? `${job.icon} [ジョブ] ${escapeHtml(job.name)}` : `🔒 未解放ジョブ`}
      </div>
      <div class="codex-desc">
        ${open ? `${escapeHtml(job.passiveName)}：${escapeHtml(job.passiveDesc)}` : ''}
      </div>
      <div class="ach-unlock-reward">${escapeHtml(reasonLabel)}</div>
    `;
    codexGrid.appendChild(item);
  }

  for (const relic of Object.values(RELICS)) {
    const open = relic.initialUnlocked || unlockedSet.has(relic.id);
    const rarity = relic.rarity || 'common';
    const rarityLabel = RARITY_LABELS[rarity] || 'COMMON';
    const reasonLabel = findUnlockReasonText(relic.id, relic.initialUnlocked, relic.unlockHint);
    const item = document.createElement('div');
    item.className = `codex-item rarity-${rarity} ${open ? '' : 'locked'}`;
    item.innerHTML = `
      <div class="codex-title">
        <span class="rarity-badge rarity-${rarity}">${rarityLabel}</span>
        ${open ? `${relic.icon} [レリック] ${escapeHtml(relic.name)}` : `🔒 未解放レリック`}
      </div>
      <div class="codex-desc">
        ${open ? escapeHtml(relic.description) : ''}
      </div>
      <div class="ach-unlock-reward">${escapeHtml(reasonLabel)}</div>
    `;
    codexGrid.appendChild(item);
  }

  for (const sk of Object.values(SKILLS)) {
    if (!sk.rewardPool) continue;
    const open = sk.initialUnlocked || unlockedSet.has(sk.id);
    const rarity = sk.rarity || (sk.initialUnlocked ? 'uncommon' : 'rare');
    const rarityLabel = RARITY_LABELS[rarity] || 'COMMON';
    const reasonLabel = findUnlockReasonText(
      sk.id,
      sk.initialUnlocked,
      '実績『累計与ダメージ 800 を達成する』'
    );
    const item = document.createElement('div');
    item.className = `codex-item rarity-${rarity} ${open ? '' : 'locked'}`;
    item.innerHTML = `
      <div class="codex-title">
        <span class="rarity-badge rarity-${rarity}">${rarityLabel}</span>
        ${open ? `${sk.icon} [報酬スキル] ${escapeHtml(sk.name)}` : `🔒 未解放スキル`}
      </div>
      <div class="codex-desc">
        ${open ? escapeHtml(sk.description) : ''}
      </div>
      <div class="ach-unlock-reward">${escapeHtml(reasonLabel)}</div>
    `;
    codexGrid.appendChild(item);
  }
}

// ==================== 画面レンダリング（ダンジョン戦闘・報酬・リザルト） ====================
function buildEnemyCardHeaderAndBars(card, enemy, eff, isSelected, state = null) {
  const safeMaxHp = Math.max(1, Math.floor(Number(enemy.maxHp) || 1));
  const rawHp = Math.max(0, Math.floor(Number(enemy.hp) || 0));
  const isDead = !enemy.alive || rawHp <= 0;
  const safeHp = isDead ? 0 : Math.min(safeMaxHp, rawHp);
  const hpPct = isDead ? 0 : Math.max(2, Math.min(100, Math.round((safeHp / safeMaxHp) * 100)));
  const ctPct = isDead ? 0 : Math.max(0, Math.min(100, Math.round(enemy.gauge)));

  const badgeItems = [];
  if (enemy.isCharging) {
    badgeItems.push({
      css: 'charge-warning-chip',
      label: '⚠ CHARGE: 次強撃',
      title: 'チャージ状態（遅延特効）',
      desc: '次の行動で強力な攻撃を発動します。遅延スキルを当てると大きく行動ゲージを押し戻せます。',
    });
  }

  const stacks = Number(enemy.delayStacks) || 0;
  const nextRes = computeDecayedDelay(100, stacks);
  if (nextRes.resisted) {
    badgeItems.push({
      css: 'enemy-badge-btn',
      label: '🚫 遅延無効',
      title: '連続遅延無効（耐性MAX）',
      desc: '同じ敵が行動する前に遅延を連続付与したため現在は無効化されています。敵の行動後にリセットされます。',
    });
  } else if (stacks > 0 && nextRes.decayPct < 100) {
    badgeItems.push({
      css: 'enemy-badge-btn',
      label: `⏳ 遅延耐性 ${nextRes.decayPct}%`,
      title: `遅延減衰中（次回効果 ${nextRes.decayPct}%）`,
      desc: `連続遅延による減衰中です（現在スタック ${stacks}：100% → 60% → 35% → 15% → 無効）。敵が1回行動すると元に戻ります。`,
    });
  }

  const adapt = state?.adaptiveScaling;
  if (adapt && adapt.powerRating > 1.05) {
    const hpX = (Number(adapt.hpMul) || 1).toFixed(2);
    const atkX = (Number(adapt.atkMul) || 1).toFixed(2);
    badgeItems.push({
      css: 'enemy-badge-btn',
      label: `⚖ 戦力補正 ×${hpX}`,
      title: `戦力適応補正（戦力評価 ${adapt.powerRating.toFixed(2)}）`,
      desc: `パーティの育成・レリック戦力に応じて敵ステータスが適応調整されています（HP ×${hpX} / ATK ×${atkX}）。`,
    });
  }

  const evaPct = Math.round((eff.evadeRate || 0) * 100);
  if (evaPct >= 15) {
    badgeItems.push({
      css: 'enemy-badge-btn',
      label: `💨 回避 ${evaPct}%`,
      title: `高回避エネミー（回避率 ${evaPct}%）`,
      desc: `素早い身のこなしで攻撃をかわします。最終命中率は clamp(攻撃側命中率 − ${evaPct}%, 15%, 100%) で判定されます。`,
    });
  }

  const eKey = enemy.enemyKey || enemy.templateId;
  const tmpl = eKey ? ENEMIES[eKey] : null;
  if (eKey === 'lifesprout' || tmpl?.roleTag === '回復行動') {
    badgeItems.push({
      css: 'enemy-badge-btn',
      label: '💚 回復行動',
      title: '仲間回復持ちエネミー',
      desc: 'HPが減った味方エネミーを回復する行動を持ちます。優先して撃破すると長期戦を防げます。',
    });
  }

  const enemyBuffsHtml = (enemy.buffs || [])
    .map((b) => {
      const isDebuff = (b.spdMulDelta || 0) < 0 || (typeof b.healTakenMul === 'number' && b.healTakenMul < 1);
      return `<span class="buff-chip${isDebuff ? ' debuff-chip' : ''}">${escapeHtml(b.name)}</span>`;
    })
    .join('');

  const badgesHtml =
    badgeItems
      .map(
        (b) => `<button
      type="button"
      class="${b.css}"
      title="${escapeHtml(b.title)}: ${escapeHtml(b.desc)}"
      data-badge-title="${escapeHtml(b.title)}"
      data-badge-desc="${escapeHtml(b.desc)}"
    >${escapeHtml(b.label)}</button>`
      )
      .join('') + enemyBuffsHtml;

  if (!card.querySelector('.unit-header')) {
    card.innerHTML = `
      <div class="unit-header">
        <div class="unit-avatar" aria-hidden="true">${escapeHtml(enemy.icon)}</div>
        <div class="unit-title-wrap">
          <div class="unit-name"></div>
          <div class="unit-spd-meta"></div>
        </div>
        <button
          type="button"
          class="unit-detail-btn"
          title="詳細ステータスを表示"
          aria-label="${escapeHtml(enemy.name)}の詳細ステータスを表示"
        >📊</button>
      </div>
      <div class="bar-group">
        <div class="bar-label-row">
          <span>HP</span>
          <span class="hp-val-label"></span>
        </div>
        <div class="bar-track hp-bar-track" role="progressbar" aria-label="${escapeHtml(enemy.name)}のHP" aria-valuemin="0">
          <div class="hp-fill"></div>
        </div>
      </div>
      <div class="bar-group">
        <div class="bar-label-row">
          <span>CTゲージ</span>
          <span class="ct-val-label"></span>
        </div>
        <div class="bar-track ct-track ct-bar-track" role="progressbar" aria-label="${escapeHtml(enemy.name)}の行動ゲージ" aria-valuemin="0" aria-valuemax="100">
          <div class="ct-fill"></div>
        </div>
      </div>
      <div class="unit-badges-row enemy-badges-strip"></div>
    `;
    card.querySelector('.unit-detail-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const curState = appState.sequenceDisplayState || appState.gameState;
      const liveUnit = curState?.enemies?.find((u) => u.id === card.dataset.unitId) || enemy;
      inspectUnitDetails(liveUnit, curState);
    });
  }

  card.querySelector('.unit-name').innerHTML = `
    <span>${escapeHtml(enemy.name)}</span>
    ${enemy.isBoss ? '<span class="role-tag">BOSS</span>' : ''}
    ${isSelected && !isDead ? '<span class="target-reticle">TARGET</span>' : ''}
  `;
  const accPct = Math.round((eff.accuracy ?? 1) * 100);
  card.querySelector('.unit-spd-meta').textContent =
    `ATK ${Number(eff.atk) || 0} / SPD ${Number(eff.spd) || 0} / 命中 ${accPct}%${
      evaPct > 0 ? ` / 回避 ${evaPct}%` : ''
    }`;
  card.querySelector('.hp-val-label').textContent = `${safeHp} / ${safeMaxHp}`;
  const hpTrack = card.querySelector('.hp-bar-track');
  hpTrack.setAttribute('aria-valuenow', String(safeHp));
  hpTrack.setAttribute('aria-valuemax', String(safeMaxHp));
  card.querySelector('.hp-fill').style.width = `${hpPct}%`;

  card.querySelector('.ct-val-label').textContent = `${ctPct}%`;
  card.querySelector('.ct-bar-track').setAttribute('aria-valuenow', String(ctPct));
  card.querySelector('.ct-fill').style.width = `${ctPct}%`;

  const badgesRow = card.querySelector('.unit-badges-row');
  badgesRow.className = 'unit-badges-row enemy-badges-strip';
  badgesRow.innerHTML = badgesHtml;
  badgesRow.querySelectorAll('button[data-badge-title]').forEach((bEl) => {
    bEl.addEventListener('click', (e) => {
      e.stopPropagation();
      sound.play('click');
      sound.haptic('tap');
      const bTitle = bEl.dataset.badgeTitle || '敵特性';
      const bDesc = bEl.dataset.badgeDesc || '';
      showToast(bTitle, bDesc, false, 4500);
      appendFeedItem(`ℹ️ [${enemy.name}] ${bTitle}: ${bDesc}`, 'system');
    });
  });
}

function buildPlayerCardHeaderAndBars(card, p, eff, isAllyTarget, isActive) {
  const safeMaxHp = Math.max(1, Math.floor(Number(eff.maxHp) || Number(p.maxHp) || 1));
  const rawHp = Math.max(0, Math.floor(Number(p.hp) || 0));
  const isDead = !p.alive || rawHp <= 0;
  const safeHp = isDead ? 0 : rawHp;
  const overhealAmt = isDead ? 0 : Math.max(0, safeHp - safeMaxHp);
  const isOverhealed = overhealAmt > 0;
  const hpPct = isDead ? 0 : Math.max(2, Math.min(100, Math.round((safeHp / safeMaxHp) * 100)));
  const maxOverhealBonus = Math.max(
    1,
    Math.round(safeMaxHp * ((GAME_CONFIG.PRIEST_OVERHEAL_CAP_RATIO || 1.5) - 1))
  );
  const overhealPct =
    isDead || !isOverhealed ? 0 : Math.max(4, Math.min(100, Math.round((overhealAmt / maxOverhealBonus) * 100)));
  const ctPct = isDead || p.noAction ? 0 : Math.max(0, Math.min(100, Math.round(p.gauge)));
  const isSummon = Boolean(p.isSummon);
  const isDoll = Boolean(p.isDoll || p.summonKey === 'substitute_doll');
  const isMe = !isSummon && p.clientId === clientId;
  const isMySummon = isSummon && p.ownerClientId === clientId;
  const jobLabel = isDoll
    ? `身代わり人形 (主: ${p.ownerName || '冒険者'})`
    : isSummon
    ? `召喚主: ${p.ownerName || 'サモナー'}`
    : p.jobName || JOBS[p.jobId]?.name || '冒険者';

  const relicEntries = Object.entries(p.relics || {}).filter(([, cnt]) => Number(cnt) > 0);
  const relicsSignature = relicEntries.map(([id, c]) => `${id}:${c}`).join(',');
  const relicsHtml = relicEntries
    .map(([rId, cnt]) => {
      const def = RELICS[rId];
      if (!def) return '';
      const safeCnt = Math.max(1, Math.floor(Number(cnt) || 1));
      const rarity = def.rarity || 'common';
      return `<button
        type="button"
        class="relic-mini-btn rarity-${rarity}"
        data-relic-id="${escapeHtml(rId)}"
        title="${escapeHtml(def.name)}: ${escapeHtml(def.description)}（クリックで詳細・影響ステータス表示）"
        aria-label="${escapeHtml(p.name)}の所持レリック ${escapeHtml(def.name)} ×${safeCnt} の詳細を表示"
      >${escapeHtml(def.icon)}${safeCnt > 1 ? `×${safeCnt}` : ''}</button>`;
    })
    .join('');

  const dollTraitsHtml = isDoll
    ? '<span class="buff-chip doll-trait-chip">🎯 ヘイト極大</span><span class="buff-chip doll-trait-chip">🚫 回復不可</span>'
    : '';
  const overhealChipHtml = isOverhealed
    ? `<span class="buff-chip overheal-chip">💚 超過+${overhealAmt}</span>`
    : '';
  const castChipHtml = p.pendingCast
    ? `<span class="cast-chip">🕯 詠唱中: ${escapeHtml(p.pendingCast.skillName)}${
        (p.pendingCast.remainingTurns || 1) > 1
          ? ` (残${p.pendingCast.remainingTurns}T)`
          : ''
      }</span>`
    : '';
  const buffsHtml =
    dollTraitsHtml +
    overhealChipHtml +
    castChipHtml +
    (p.buffs || []).map((b) => `<span class="buff-chip">${escapeHtml(b.name)}</span>`).join('');

  if (!card.querySelector('.unit-header')) {
    card.innerHTML = `
      <div class="unit-header">
        <div class="unit-avatar" aria-hidden="true">${escapeHtml(p.icon)}</div>
        <div class="unit-title-wrap">
          <div class="unit-name"></div>
          <div class="unit-spd-meta"></div>
        </div>
        <button
          type="button"
          class="unit-detail-btn"
          title="詳細ステータスを表示"
          aria-label="${escapeHtml(p.name)}の詳細ステータスを表示"
        >📊</button>
      </div>
      <div class="bar-group">
        <div class="bar-label-row">
          <span>HP</span>
          <span class="hp-val-label"></span>
        </div>
        <div class="bar-track hp-bar-track" role="progressbar" aria-label="${escapeHtml(p.name)}のHP" aria-valuemin="0">
          <div class="hp-fill"></div>
          <div class="hp-overheal-fill"></div>
        </div>
      </div>
      <div class="bar-group">
        <div class="bar-label-row">
          <span>CTゲージ</span>
          <span class="ct-val-label"></span>
        </div>
        <div class="bar-track ct-track ct-bar-track" role="progressbar" aria-label="${escapeHtml(p.name)}の行動ゲージ" aria-valuemin="0" aria-valuemax="100">
          <div class="ct-fill"></div>
        </div>
      </div>
      <div class="unit-badges-row"></div>
      <div class="unit-relics-strip hidden"></div>
      <div class="ally-host-actions hidden"></div>
    `;
    card.querySelector('.unit-detail-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const curState = appState.sequenceDisplayState || appState.gameState;
      const liveUnit = curState?.players?.find((u) => u.id === card.dataset.unitId) || p;
      inspectUnitDetails(liveUnit, curState);
    });
  }

  const curState = appState.sequenceDisplayState || appState.gameState;
  const memberInfo = !isSummon
    ? appState.roomParticipants.find((m) => m.clientId === p.clientId)
    : null;
  const isDisconnected = !isSummon && Boolean(memberInfo?.disconnected);
  const isProxyControlled =
    !isSummon &&
    (isDisconnected ||
      Boolean(memberInfo?.proxyControlled) ||
      (Array.isArray(curState?.proxyClientIds) && curState.proxyClientIds.includes(p.clientId)));

  card.querySelector('.unit-avatar').textContent = p.icon;
  card.querySelector('.unit-name').innerHTML = `
    <span>${escapeHtml(p.name)}</span>
    ${isMe ? '<span class="you-tag">YOU</span>' : ''}
    ${isSummon ? `<span class="summon-tag">${isMySummon ? 'MY SUMMON' : 'SUMMON'}</span>` : ''}
    ${isProxyControlled ? `<span class="proxy-tag">${isDisconnected ? '切断・代理中' : '🤖 代理操作中'}</span>` : ''}
    ${isActive ? '<span class="role-tag">TURN</span>' : ''}
    ${isAllyTarget ? '<span class="target-reticle">支援対象</span>' : ''}
  `;
  const itemTokens = [];
  if (!isSummon) {
    const potCnt = Math.max(0, Math.floor(Number(p.items?.potion ?? p.potions) || 0));
    itemTokens.push(`🧪${potCnt}`);
    for (const [itemId, itemDef] of Object.entries(CONSUMABLE_ITEMS)) {
      if (itemId === 'potion') continue;
      const cnt = Math.max(0, Math.floor(Number(p.items?.[itemId]) || 0));
      if (cnt > 0) itemTokens.push(`${itemDef.icon}${cnt}`);
    }
  }
  const itemMetaSuffix = itemTokens.length > 0 ? ` / ${itemTokens.join(' ')}` : '';
  card.querySelector('.unit-spd-meta').textContent = isDoll
    ? `${jobLabel} / 行動なし / 回避 ${Math.round((eff.evadeRate || 0) * 100)}% / ヘイト6倍`
    : `${jobLabel} / ATK ${Number(eff.atk) || 0} / SPD ${
        Number(eff.spd) || 0
      } / 命中 ${Math.round((eff.accuracy ?? 1) * 100)}% / 回避 ${Math.round(
        (eff.evadeRate || 0) * 100
      )}%${itemMetaSuffix}`;

  card.querySelector('.hp-val-label').textContent = `${safeHp} / ${safeMaxHp}${
    isOverhealed ? ` (+${overhealAmt})` : ''
  }`;
  const hpTrack = card.querySelector('.hp-bar-track');
  hpTrack.setAttribute('aria-valuenow', String(safeHp));
  hpTrack.setAttribute('aria-valuemax', String(isOverhealed ? Math.max(safeHp, safeMaxHp) : safeMaxHp));
  card.querySelector('.hp-fill').style.width = `${hpPct}%`;
  const overFill = card.querySelector('.hp-overheal-fill');
  if (overFill) {
    overFill.style.width = `${overhealPct}%`;
  }

  card.querySelector('.ct-val-label').textContent =
    isDoll || p.noAction
      ? '行動なし'
      : !isDead && p.gauge < 0
      ? `硬直 ${Math.round(p.gauge)}%`
      : `${ctPct}%`;
  card.querySelector('.ct-bar-track').setAttribute('aria-valuenow', String(ctPct));
  card.querySelector('.ct-fill').style.width = `${ctPct}%`;
  card.querySelector('.unit-badges-row').innerHTML = buffsHtml;

  const stripEl = card.querySelector('.unit-relics-strip');
  if (relicEntries.length > 0) {
    stripEl.classList.remove('hidden');
    if (stripEl.dataset.relicsSig !== relicsSignature) {
      stripEl.dataset.relicsSig = relicsSignature;
      stripEl.innerHTML = relicsHtml;
      stripEl.querySelectorAll('.relic-mini-btn').forEach((rBtn) => {
        rBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const curState = appState.sequenceDisplayState || appState.gameState;
          const liveUnit = curState?.players?.find((u) => u.id === p.id) || p;
          inspectUnitRelic(liveUnit, rBtn.dataset.relicId);
        });
      });
    }
  } else {
    stripEl.dataset.relicsSig = '';
    stripEl.classList.add('hidden');
    stripEl.innerHTML = '';
  }

  const hostActBar = card.querySelector('.ally-host-actions');
  if (hostActBar) {
    const showHostCtrl =
      net.role === 'host' &&
      !isSummon &&
      p.clientId !== clientId &&
      curState?.phase !== 'result';
    if (!showHostCtrl) {
      hostActBar.classList.add('hidden');
      hostActBar.dataset.hostActSig = '';
      hostActBar.innerHTML = '';
    } else {
      hostActBar.classList.remove('hidden');
      const sig = `${p.clientId}:${isDisconnected}:${Boolean(memberInfo?.proxyControlled)}`;
      if (hostActBar.dataset.hostActSig !== sig) {
        hostActBar.dataset.hostActSig = sig;
        hostActBar.innerHTML = `
          ${
            !isDisconnected
              ? `<button type="button" class="btn-host-mini ${
                  memberInfo?.proxyControlled ? 'is-proxy-active' : ''
                }" data-toggle-proxy="${escapeHtml(p.clientId)}">${
                  memberInfo?.proxyControlled ? '✋ 代理終了' : '🤖 代理操作'
                }</button>`
              : ''
          }
          <button type="button" class="btn-host-mini btn-kick-mini" data-kick-ally="${escapeHtml(
            p.clientId
          )}">🚪 退出</button>
        `;
        const proxyBtn = hostActBar.querySelector('[data-toggle-proxy]');
        if (proxyBtn) {
          proxyBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleMemberProxyControl(p.clientId);
          });
        }
        const kickBtn = hostActBar.querySelector('[data-kick-ally]');
        if (kickBtn) {
          kickBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            sound.play('click');
            openKickConfirmModal(p.clientId, p.name);
          });
        }
      }
    }
  }
}

function renderBattleUI(stateOverride = null, options = {}) {
  const state = stateOverride || appState.sequenceDisplayState || appState.gameState;
  if (!state) return;

  const focus = appState.sequenceFocus || {};
  const suppressOverlays = Boolean(options.suppressOverlays || appState.isSequencePlaying);

  // 1. 難易度・階層・ターン表示（一定階層ごとにボス出現）
  const diffBadge = $('battle-difficulty-badge');
  if (diffBadge) {
    const baseDiffLabel = state.difficultyLabel || 'NORMAL';
    const adapt = state.adaptiveScaling;
    diffBadge.textContent =
      adapt && adapt.powerRating > 1.05
        ? `${baseDiffLabel} (適応×${adapt.hpMul.toFixed(2)})`
        : baseDiffLabel;
  }
  const interval = state.bossInterval || 5;
  const isBossFloor = state.floor % interval === 0;
  const nextBossFloor = Math.ceil(state.floor / interval) * interval;
  const floorBadge = $('battle-floor-badge');
  floorBadge.textContent = isBossFloor
    ? `BOSS FLOOR ${state.floor}`
    : `FLOOR ${state.floor} (ボス ${nextBossFloor}F)`;
  floorBadge.classList.toggle('is-boss-floor', isBossFloor);
  $('battle-turn-badge').textContent = `Turn ${state.turnCount}`;

  // 2. 先読み行動順タイムライン描画（固定9枠）
  renderTimelineTrack(state);

  // 3. 敵ユニットカード描画（同一編成なら既存DOMを再利用しポップアップ演出を保持）
  ensureValidEnemyTarget(state);
  const enemiesGrid = $('battle-enemies-grid');
  const existingEnemyIds = Array.from(enemiesGrid.children).map((el) => el.dataset.unitId);
  const nextEnemyIds = state.enemies.map((e) => e.id);
  const canReuseEnemies =
    existingEnemyIds.length === nextEnemyIds.length &&
    existingEnemyIds.every((id, idx) => id === nextEnemyIds[idx]);

  if (!canReuseEnemies) {
    enemiesGrid.innerHTML = '';
  }

  state.enemies.forEach((enemy, idx) => {
    const eff = getEffectiveStats(enemy);
    const isAliveEnemy = Boolean(enemy.alive) && (Number(enemy.hp) || 0) > 0;
    const isSelected = isAliveEnemy && enemy.id === appState.selectedEnemyId;
    const isActive = isAliveEnemy && state.activeUnitId === enemy.id;
    const isActingSpot = focus.actingId === enemy.id;
    const isImpactSpot = focus.impactFocusId === enemy.id;

    let card = canReuseEnemies ? enemiesGrid.children[idx] : null;
    if (!card) {
      card = document.createElement('div');
      card.dataset.unitId = enemy.id;
      const selectThisEnemy = () => {
        if (card.dataset.unitAlive !== 'true') return;
        sound.play('click');
        sound.haptic('tap');
        appState.selectedEnemyId = enemy.id;
        renderBattleUI();
      };
      card.addEventListener('click', selectThisEnemy);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectThisEnemy();
        }
      });
      enemiesGrid.appendChild(card);
    }

    card.className = [
      'unit-card',
      'enemy-unit',
      enemy.isBoss ? 'boss-unit' : '',
      !isAliveEnemy ? 'dead' : '',
      isSelected ? 'selected-target' : '',
      isActive ? 'active-turn' : '',
      isActingSpot ? 'acting-spotlight' : '',
      isImpactSpot ? 'impact-spotlight' : '',
    ]
      .filter(Boolean)
      .join(' ');
    card.dataset.unitAlive = String(isAliveEnemy);

    if (isAliveEnemy) {
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-pressed', String(isSelected));
      card.setAttribute('aria-label', `${enemy.name} HP ${enemy.hp}/${enemy.maxHp} 攻撃対象として選択`);
    } else {
      card.removeAttribute('tabindex');
      card.removeAttribute('role');
      card.removeAttribute('aria-pressed');
    }

    buildEnemyCardHeaderAndBars(card, enemy, eff, isSelected, state);
  });

  // 4. 味方パーティカード描画（ID単位で既存DOMを再利用し、召喚増減時もポップアップ演出を保持）
  const playersGrid = $('battle-players-grid');
  const existingPlayerMap = new Map();
  for (const el of Array.from(playersGrid.children)) {
    if (el.dataset.unitId) {
      existingPlayerMap.set(el.dataset.unitId, el);
    }
  }
  const nextPlayerIdSet = new Set(state.players.map((p) => p.id));
  for (const [eid, el] of existingPlayerMap.entries()) {
    if (!nextPlayerIdSet.has(eid)) {
      el.remove();
      existingPlayerMap.delete(eid);
    }
  }

  state.players.forEach((p, idx) => {
    const eff = getEffectiveStats(p);
    const isActive = state.activeUnitId === p.id;
    const isSummon = Boolean(p.isSummon);
    const isAllyTarget = p.alive && p.id === appState.selectedAllyId;
    const isActingSpot = focus.actingId === p.id;
    const isImpactSpot = focus.impactFocusId === p.id;
    const jobLabel = isSummon
      ? `召喚主: ${p.ownerName || 'サモナー'}`
      : p.jobName || JOBS[p.jobId]?.name || '冒険者';

    let card = existingPlayerMap.get(p.id) || null;
    if (!card) {
      card = document.createElement('div');
      card.dataset.unitId = p.id;
      if (!isSummon && p.clientId) {
        card.dataset.clientCard = p.clientId;
      }
      const selectThisAlly = () => {
        if (card.dataset.unitAlive !== 'true') return;
        sound.play('click');
        sound.haptic('tap');
        appState.selectedAllyId = p.id;
        appState.selectedAllyPref = {
          id: p.id,
          isSummon: Boolean(p.isSummon),
          ownerId: p.ownerId || p.clientId || null,
          summonKey: p.summonKey || null,
        };
        renderBattleUI();
      };
      card.addEventListener('click', selectThisAlly);
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectThisAlly();
        }
      });
      playersGrid.appendChild(card);
    } else if (playersGrid.children[idx] !== card) {
      playersGrid.insertBefore(card, playersGrid.children[idx] || null);
    }

    const isUnitDead = !p.alive || (Number(p.hp) || 0) <= 0;
    const isInvincible =
      !isUnitDead &&
      (p.buffs || []).some((b) => b.invincible || b.type === 'invincible_taunt');
    const isOverhealed = !isUnitDead && (Number(p.hp) || 0) > (Number(eff.maxHp) || Number(p.maxHp) || 1);
    card.className = [
      'unit-card',
      'ally-unit',
      isSummon ? 'summon-unit' : '',
      isUnitDead ? 'dead' : '',
      isInvincible ? 'invincible-unit' : '',
      isOverhealed ? 'overhealed-unit' : '',
      isActive && !isUnitDead ? 'active-turn' : '',
      isAllyTarget && !isUnitDead ? 'selected-ally-target' : '',
      isActingSpot ? 'acting-spotlight' : '',
      isImpactSpot ? 'impact-spotlight' : '',
    ]
      .filter(Boolean)
      .join(' ');
    card.dataset.unitAlive = String(!isUnitDead);

    if (!isUnitDead) {
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-pressed', String(isAllyTarget));
      card.setAttribute(
        'aria-label',
        `${p.name} (${jobLabel}) HP ${p.hp}/${eff.maxHp} 支援対象として選択`
      );
    } else {
      card.removeAttribute('tabindex');
      card.removeAttribute('role');
      card.removeAttribute('aria-pressed');
    }

    buildPlayerCardHeaderAndBars(card, p, eff, isAllyTarget && !isUnitDead, isActive && !isUnitDead);
  });

  // 5. スキルコマンドパネル描画
  renderCommandPanel(state, { suppressOverlays });

  // 6. 報酬選択パネル ＆ ボス部屋前イベントパネル（インライン・チャット開放） ＆ 帰還/続行・リザルトモーダル制御
  const isRewardActive = !suppressOverlays && state.phase === 'reward';
  const isPreBossActive = !suppressOverlays && state.phase === 'pre_boss_event' && Boolean(state.preBossEvent);
  $('overlay-reward').classList.toggle('hidden', !isRewardActive);
  $('overlay-pre-boss-event').classList.toggle('hidden', !isPreBossActive);
  document.body.classList.toggle('reward-chat-open', isRewardActive || isPreBossActive);
  if (isRewardActive) {
    const rwKey = `${state.runId || 'run'}:${state.floor}`;
    if (appState.lastRewardOpenedKey !== rwKey) {
      appState.lastRewardOpenedKey = rwKey;
      const commAcc = $('acc-comm');
      if (commAcc) commAcc.open = true;
    }
    renderRewardOverlay(state);
  }
  if (isPreBossActive) {
    const preKey = `${state.runId || 'run'}:${state.floor}:${state.preBossEvent?.kind || 'event'}`;
    if (appState.lastPreBossOpenedKey !== preKey) {
      appState.lastPreBossOpenedKey = preKey;
      const commAcc = $('acc-comm');
      if (commAcc) commAcc.open = true;
    }
    renderPreBossEventOverlay(state);
  }

  $('overlay-continue').classList.toggle(
    'hidden',
    suppressOverlays || state.phase !== 'continue_choice'
  );
  if (!suppressOverlays && state.phase === 'continue_choice') {
    renderContinueOverlay(state);
  }

  $('overlay-result').classList.toggle('hidden', suppressOverlays || state.phase !== 'result');
  if (!suppressOverlays && state.phase === 'result' && appState.resultProcessedForRun) {
    const myUnit = state.players.find((p) => !p.isSummon && p.clientId === clientId);
    const earned = computePlayerFinalGems(state, myUnit);
    renderResultOverlay(state, earned);
  }
}

/** 所持レリックの影響ステータスを計算して分かりやすく要約する */
function buildRelicImpactSummary(unit, relicId, count) {
  const eff = getEffectiveStats(unit);
  const c = Math.max(1, Number(count) || 1);
  const pct = (v) => `${Math.round(v * 100)}%`;
  const critText = () =>
    eff.critOverflow > 0
      ? `${pct(eff.critRate)}/上限${pct(eff.maxCritRate)}・超過→威力+${Math.round(eff.critOverflow * 50)}%`
      : `${pct(eff.critRate)}/上限${pct(eff.maxCritRate)}`;
  const parts = [];
  const handlers = {
    relic_power_ring: () => parts.push(`攻撃力 +${c * 20}% (現在 ATK ${eff.atk})`),
    relic_swift_boots: () => parts.push(`素早さ +${c * 16}% (現在 SPD ${eff.spd})`),
    relic_vital_heart: () => parts.push(`最大HP +${c * 25}% (現在 最大HP ${eff.maxHp})`),
    relic_lucky_dice: () =>
      parts.push(`会心率 +${c * 4}% (現在 ${critText()}) ／ 会心威力 +${c * 15}% (現在 ${pct(eff.critDmg)})`),
    relic_iron_plate: () =>
      parts.push(`被ダメ軽減 +${c * 7}% (合計軽減 ${pct(eff.passiveDmgReduction)})`),
    relic_focus_charm: () =>
      parts.push(`会心率 +${c * 3}% (現在 ${critText()}) ／ 素早さ +${c * 6}% (現在 SPD ${eff.spd})`),
    relic_brass_buckler: () =>
      parts.push(`最大HP +${c * 12}% (現在 ${eff.maxHp}) ／ 被ダメ軽減 +${c * 4}% (合計 ${pct(eff.passiveDmgReduction)})`),
    relic_scout_cape: () =>
      parts.push(`回避率 +${c * 6}% (現在 ${pct(eff.evadeRate)}) ／ 攻撃力 +${c * 8}% (現在 ATK ${eff.atk})`),
    relic_vamp_fang: () => parts.push(`HP吸収 +${c * 15}% (合計吸収 ${pct(eff.lifesteal)})`),
    relic_opening_dash: () => parts.push(`開始時ゲージ +${c * 35}`),
    relic_skill_lens: () =>
      parts.push(`総与ダメ +${c * 12}% (現在 ${eff.damageBonusMul.toFixed(2)}x) ／ 開始ゲージ +${c * 10}`),
    relic_assassin_glove: () =>
      parts.push(`会心率 +${c * 4}% (現在 ${critText()}) ／ 素早さ +${c * 10}% (現在 SPD ${eff.spd})`),
    relic_guardian_emblem: () =>
      parts.push(`最大HP +${c * 16}% (現在 ${eff.maxHp}) ／ 被ダメ軽減 +${c * 8}% (合計 ${pct(eff.passiveDmgReduction)})`),
    relic_berserk_idol: () =>
      parts.push(`攻撃力 +${c * 15}% (現在 ATK ${eff.atk}) ／ 会心威力 +${c * 22}% (現在 ${pct(eff.critDmg)})`),
    relic_blood_chalice: () =>
      parts.push(`攻撃力 +${c * 12}% (現在 ATK ${eff.atk}) ／ HP吸収 +${c * 8}% (合計 ${pct(eff.lifesteal)})`),
    relic_gold_pouch: () =>
      parts.push(
        `HP/ATK/SPD +${c * 5}% (HP ${eff.maxHp}・ATK ${eff.atk}・SPD ${eff.spd}) ／ 獲得魔石 +${c * 15}% (個人倍率 ${Math.round((1 + computeUnitGemBonusRatio(unit)) * 100)}%)`
      ),
    relic_counter_thorn: () =>
      parts.push(
        `最大HP +${c * 14}% (現在 ${eff.maxHp}) ／ 被ダメ軽減 +${c * 6}% ／ 会心威力 +${c * 15}% (現在 ${pct(eff.critDmg)})`
      ),
    relic_quick_quiver: () =>
      parts.push(`素早さ +${c * 14}% (現在 SPD ${eff.spd}) ／ 総与ダメ +${c * 8}% (現在 ${eff.damageBonusMul.toFixed(2)}x)`),
    relic_phantom_cloak: () =>
      parts.push(`回避率 +${c * 12}% (現在 ${pct(eff.evadeRate)}) ／ 素早さ +${c * 8}% (現在 SPD ${eff.spd})`),
    relic_mirror_feather: () =>
      parts.push(`回避率 +${c * 10}% (現在 ${pct(eff.evadeRate)}) ／ 会心率 +${c * 5}% (現在 ${critText()})`),
    relic_regen_orb: () => parts.push(`毎ターンHP再生 +${c * 6}% (合計 ${pct(eff.turnRegenRatio)}/T)`),
    relic_echo_stone: () =>
      parts.push(`総与ダメ +${c * 18}% (現在 ${eff.damageBonusMul.toFixed(2)}x) ／ 開始ゲージ +${c * 20}`),
    relic_chrono_gear: () =>
      parts.push(
        `攻撃時遅延 +${c * 12} (合計 -${eff.bonusDelayOnHit}) ／ 遅延スキル強化 +${c * 15} (合計 +${eff.extraSkillDelay})`
      ),
    relic_twin_feather: () =>
      parts.push(`行動後ゲージ50維持確率 (合計 ${pct(eff.featherChance)})`),
    relic_crit_lens: () =>
      parts.push(`会心率 +${c * 10}% (現在 ${critText()}) ／ 会心威力 +${c * 40}% (現在 ${pct(eff.critDmg)})`),
    relic_dodge_sandal: () =>
      parts.push(`回避率 +${c * 14}% (現在 ${pct(eff.evadeRate)}) ／ 開始ゲージ +${c * 18}`),
    relic_mystic_tome: () =>
      parts.push(`総与ダメ +${c * 22}% (現在 ${eff.damageBonusMul.toFixed(2)}x) ／ 会心率 +${c * 4}% (現在 ${critText()})`),
    relic_moon_pendant: () =>
      parts.push(`毎ターン再生 +${c * 5}% (合計 ${pct(eff.turnRegenRatio)}/T) ／ 回避率 +${c * 8}% (現在 ${pct(eff.evadeRate)})`),
    relic_rage_gauntlet: () =>
      parts.push(`攻撃力 +${c * 24}% (現在 ATK ${eff.atk}) ／ 会心威力 +${c * 30}% (現在 ${pct(eff.critDmg)})`),
    relic_miracle_bell: () =>
      parts.push(
        `最大HP/SPD +${c * 10}% (HP ${eff.maxHp}・SPD ${eff.spd}) ／ ゲージ50維持確率 +${c * 12}% (合計 ${pct(eff.featherChance)})`
      ),
    relic_crimson_heart: () =>
      parts.push(
        `最大HP +${c * 30}% (現在 ${eff.maxHp}) ／ 攻撃力 +${c * 25}% (現在 ATK ${eff.atk}) ／ HP吸収 +${c * 10}% (合計 ${pct(eff.lifesteal)})`
      ),
    relic_tempest_core: () =>
      parts.push(
        `素早さ +${c * 25}% (現在 SPD ${eff.spd}) ／ 回避率 +${c * 15}% (現在 ${pct(eff.evadeRate)}) ／ 攻撃時遅延 -${c * 10} (合計 -${eff.bonusDelayOnHit})`
      ),
    relic_infinity_prism: () =>
      parts.push(
        `HP/ATK/SPD +${c * 12}% (HP ${eff.maxHp}・ATK ${eff.atk}・SPD ${eff.spd}) ／ 会心率 +${c * 7}% (現在 ${critText()}) ／ ゲージ50維持合計 ${pct(eff.featherChance)}`
      ),
    relic_abyss_crown: () =>
      parts.push(
        `HP/ATK/SPD +${c * 20}% (HP ${eff.maxHp}・ATK ${eff.atk}・SPD ${eff.spd}) ／ 毎ターン再生 +${c * 10}% (合計 ${pct(eff.turnRegenRatio)}/T)`
      ),
    relic_chronos_eye: () =>
      parts.push(
        `素早さ +${c * 22}% (現在 SPD ${eff.spd}) ／ 攻撃時遅延 -${c * 14} (合計 -${eff.bonusDelayOnHit}) ／ 遅延スキル +${c * 12}`
      ),
    relic_seraph_wing: () =>
      parts.push(
        `回避率 +${c * 16}% (現在 ${pct(eff.evadeRate)}) ／ 毎ターン再生 +${c * 8}% (合計 ${pct(eff.turnRegenRatio)}/T) ／ ゲージ50維持合計 ${pct(eff.featherChance)}`
      ),
    relic_overload_core: () =>
      parts.push(
        `総与ダメ +${c * 28}% (現在 ${eff.damageBonusMul.toFixed(2)}x) ／ 会心率 +${c * 8}% (現在 ${critText()}) ／ 会心威力 +${c * 45}% (現在 ${pct(eff.critDmg)})`
      ),
  };
  if (handlers[relicId]) {
    handlers[relicId]();
  }
  return parts.join(' ／ ');
}

/** ダンジョン中で所持アイテムをクリックした時にポップアップ＆ログへ説明・影響ステータスを出力 */
function inspectUnitRelic(unit, relicId) {
  const def = RELICS[relicId];
  if (!unit || !def) return;
  const count = Math.max(1, Math.floor(Number(unit.relics?.[relicId]) || 1));
  const rarityLabel = RARITY_LABELS[def.rarity || 'common'] || 'COMMON';
  const impactText = buildRelicImpactSummary(unit, relicId, count);

  sound.play('click');
  sound.haptic('tap');

  const bodyText = impactText
    ? `${def.description} ｜ 影響: ${impactText}`
    : def.description;
  showToast(`${def.icon} ${def.name}×${count} [${rarityLabel}]（${unit.name}）`, bodyText, false, 4500);
  appendFeedItem(
    `🎒 [${unit.name}] ${def.icon} ${def.name}×${count} (${rarityLabel}): ${bodyText}`,
    'system'
  );
}

/** ダンジョン内でユニット詳細ボタン／タイムラインノードをタップした時にポップアップ＆ログへ全ステータス詳細を出力 */
function inspectUnitDetails(unit, state = null, orderPrefix = '') {
  if (!unit) return;
  const eff = getEffectiveStats(unit);
  const safeHp = !unit.alive || (Number(unit.hp) || 0) <= 0 ? 0 : Math.max(0, Math.round(unit.hp));
  const safeMaxHp = Math.max(1, Math.round(eff.maxHp || unit.maxHp || 1));
  const overhealAmt = Math.max(0, safeHp - safeMaxHp);
  const hpText = `HP ${safeHp}/${safeMaxHp}${overhealAmt > 0 ? ` (+${overhealAmt})` : ''}`;
  const gaugePct = Math.round(Number(unit.gauge) || 0);
  const accPct = Math.round((eff.accuracy ?? 1) * 100);
  const evaPct = Math.round((eff.evadeRate || 0) * 100);

  const parts = [
    hpText,
    `ATK ${Number(eff.atk) || 0}`,
    `SPD ${Number(eff.spd) || 0}`,
    `ゲージ ${gaugePct}%`,
    `命中 ${accPct}%`,
    `回避 ${evaPct}%`,
  ];

  if (unit.side === 'player') {
    const critPct = Math.round((eff.critRate || 0) * 100);
    const critDmgPct = Math.round((eff.critDmg || 1.5) * 100);
    parts.push(`会心率 ${critPct}% (威力 ${critDmgPct}%)`);
    const isInvincible = (unit.buffs || []).some((b) => b.invincible || b.type === 'invincible_taunt');
    const passiveRedPct = Math.round((eff.passiveDmgReduction || 0) * 100);
    const guardRedPct = Math.round((eff.guardDmgReduction || 0) * 100);
    const totalRedPct = Math.round((eff.totalDmgReduction || 0) * 100);
    if (isInvincible) {
      parts.push('完全無敵 (被ダメ無効)');
    } else if (guardRedPct > 0 && passiveRedPct > 0) {
      parts.push(`被ダメ軽減 合計${totalRedPct}% (常時${passiveRedPct}%×ガード${guardRedPct}%)`);
    } else if (guardRedPct > 0) {
      parts.push(`ガード被ダメ軽減 ${guardRedPct}%`);
    } else if (passiveRedPct > 0) {
      parts.push(`被ダメ軽減 ${passiveRedPct}%`);
    }
    if (eff.lifesteal > 0) parts.push(`吸収 ${Math.round(eff.lifesteal * 100)}%`);
    if (eff.turnRegenRatio > 0) parts.push(`再生 ${Math.round(eff.turnRegenRatio * 100)}%/T`);
    if (unit.isDoll || unit.unhealable) {
      parts.push('特性: ヘイト6倍 / 行動なし / 回復不可 / 階層跨ぎ維持');
    }
    if (!unit.isSummon) {
      const invParts = [];
      for (const [itemId, itemDef] of Object.entries(CONSUMABLE_ITEMS)) {
        const cnt =
          itemId === 'potion'
            ? Math.max(0, Math.floor(Number(unit.items?.potion ?? unit.potions) || 0))
            : Math.max(0, Math.floor(Number(unit.items?.[itemId]) || 0));
        if (itemId === 'potion' || cnt > 0) {
          invParts.push(`${itemDef.icon}${itemDef.name}×${cnt}`);
        }
      }
      if (invParts.length > 0) {
        parts.push(`アイテム: ${invParts.join(' / ')}`);
      }
    }
  } else {
    const stacks = Number(unit.delayStacks) || 0;
    const nextRes = computeDecayedDelay(100, stacks);
    if (nextRes.resisted) {
      parts.push('遅延無効 (耐性MAX)');
    } else if (stacks > 0 && nextRes.decayPct < 100) {
      parts.push(`遅延耐性 ${nextRes.decayPct}%`);
    }
    if ((eff.healTakenMul ?? 1) < 1) {
      parts.push(`被回復量 ${Math.round(eff.healTakenMul * 100)}%`);
    }
    if (unit.isCharging) parts.push('⚠ 強撃チャージ中');
    const adapt = state?.adaptiveScaling;
    if (adapt && adapt.powerRating > 1.05) {
      parts.push(`戦力補正 HP×${(Number(adapt.hpMul) || 1).toFixed(2)}/ATK×${(Number(adapt.atkMul) || 1).toFixed(2)}`);
    }
  }

  if (unit.pendingCast?.skillName) {
    const remC = Number(unit.pendingCast.remainingTurns) || 1;
    parts.push(`🕯 詠唱中: ${unit.pendingCast.skillName}${remC > 1 ? ` (残${remC}T)` : ''}`);
  }
  if (Array.isArray(unit.buffs) && unit.buffs.length > 0) {
    parts.push(`効果: ${unit.buffs.map((b) => b.name).join('・')}`);
  }

  sound.play('click');
  sound.haptic('tap');

  const roleInfo =
    unit.side === 'enemy'
      ? unit.isBoss
        ? 'BOSS'
        : 'ENEMY'
      : unit.isSummon
      ? `召喚主: ${unit.ownerName || 'サモナー'}`
      : unit.jobName || JOBS[unit.jobId]?.name || '冒険者';
  const title = `${orderPrefix ? `[${orderPrefix}] ` : ''}${unit.icon || ''} ${unit.name}（${roleInfo}）`;
  const detailText = parts.join(' / ');

  showToast(title, detailText, false, 4800);
  appendFeedItem(`📊 ${title}: ${detailText}`, 'system');
}

/**
 * 先読み行動順タイムラインの描画（固定9スロット＆完全固定寸法でカクつきゼロ）
 */
function renderTimelineTrack(state) {
  const track = $('ctb-timeline-track');
  track.innerHTML = '';

  const controllable = getControllableActivePlayer(state);
  let timelineItems = state.timeline || [];

  if (controllable && appState.hoveredSkillId) {
    const sk = getEffectiveSkillForActor(controllable, appState.hoveredSkillId);
    if (sk) {
      const targetId =
        sk.targetType === 'enemy_single'
          ? appState.selectedEnemyId
          : sk.targetType === 'ally_single'
          ? appState.selectedAllyId
          : controllable.id;
      timelineItems = predictTimeline(
        state,
        {
          actorId: controllable.id,
          skillId: sk.id,
          targetId,
        },
        FIXED_TIMELINE_SLOTS
      );
    }
  } else if (controllable && appState.hoveredItemId) {
    const itemDef = CONSUMABLE_ITEMS[appState.hoveredItemId];
    if (itemDef) {
      const targetId =
        itemDef.targetType === 'enemy_single'
          ? appState.selectedEnemyId
          : itemDef.targetType === 'ally_single'
          ? appState.selectedAllyId
          : controllable.id;
      timelineItems = predictTimeline(
        state,
        {
          actorId: controllable.id,
          itemId: itemDef.id,
          targetId,
        },
        FIXED_TIMELINE_SLOTS
      );
    }
  }

  const frag = document.createDocumentFragment();
  for (let idx = 0; idx < FIXED_TIMELINE_SLOTS; idx++) {
    if (idx > 0) {
      const arrow = document.createElement('span');
      arrow.className = 'tl-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '›';
      frag.appendChild(arrow);
    }

    const item = timelineItems[idx];
    const node = document.createElement('div');

    if (!item) {
      node.className = 'tl-node tl-empty';
      node.setAttribute('aria-hidden', 'true');
      node.innerHTML = `
        <span class="tl-order">--</span>
        <span class="tl-icon">·</span>
        <span class="tl-name">-</span>
      `;
      frag.appendChild(node);
      continue;
    }

    node.className = [
      'tl-node',
      `side-${item.side}`,
      item.isCurrent ? 'is-current' : '',
      item.isBonusTurn ? 'is-bonus' : '',
    ]
      .filter(Boolean)
      .join(' ');
    node.title = `${idx + 1}番手: ${item.name}（タップで詳細表示＆ログ出力）`;
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', `${idx + 1}番手 ${item.name} の詳細を表示`);

    const orderLabel = item.isCurrent
      ? 'NOW'
      : item.isBonusTurn
      ? '連続!'
      : item.isCastRelease
      ? '🕯発動'
      : item.isCastContinue
      ? '🕯詠唱'
      : idx === 1
      ? 'NEXT'
      : `#${idx + 1}`;

    node.innerHTML = `
      ${
        item.isCharging
          ? '<span class="tl-charge-dot" title="強撃チャージ中">⚠</span>'
          : item.isCastContinue
          ? '<span class="tl-charge-dot" title="詠唱継続中">🕯</span>'
          : item.isCasting
          ? '<span class="tl-charge-dot" title="詠唱発動予定">🕯</span>'
          : ''
      }
      <span class="tl-order">${orderLabel}</span>
      <span class="tl-icon" aria-hidden="true">${escapeHtml(item.icon)}</span>
      <span class="tl-name">${escapeHtml(item.name)}</span>
    `;

    const openTimelineUnitDetail = () => {
      const curState = appState.sequenceDisplayState || appState.gameState || state;
      const liveUnit = [...(curState?.players || []), ...(curState?.enemies || [])].find(
        (u) => u.id === item.id
      );
      if (liveUnit) {
        inspectUnitDetails(liveUnit, curState, `${orderLabel} / ${idx + 1}番手`);
      } else {
        sound.play('click');
        sound.haptic('tap');
        const tlTitle = `${orderLabel} (${idx + 1}番手): ${item.icon || ''} ${item.name}`;
        const tlDesc = item.isCastRelease
          ? '詠唱魔法の発動ターンです。'
          : item.isCastContinue
          ? '詠唱継続中の手番です（次段階へ進みます）。'
          : item.isBonusTurn
          ? '連続行動による追加手番です。'
          : item.isCharging
          ? '強撃チャージ後の行動予定です。'
          : '行動順タイムラインの予定ユニットです。';
        showToast(tlTitle, tlDesc, false, 4000);
        appendFeedItem(`⏱ ${tlTitle}: ${tlDesc}`, 'system');
      }
    };
    node.addEventListener('click', openTimelineUnitDetail);
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTimelineUnitDetail();
      }
    });

    frag.appendChild(node);
  }
  track.appendChild(frag);
}

function renderCommandPanel(state, options = {}) {
  const banner = $('turn-status-banner');
  const grid = $('skills-command-grid');
  grid.innerHTML = '';

  const isPlayingSeq = Boolean(options.suppressOverlays || appState.isSequencePlaying);
  const controllable = isPlayingSeq ? null : getControllableActivePlayer(state);
  const myPlayer =
    state.players.find((p) => !p.isSummon && p.clientId === clientId) ||
    state.players.find((p) => !p.isSummon) ||
    state.players[0];
  const displayPlayer = controllable || myPlayer;

  const myIsProxiedByHost =
    net.role === 'guest' &&
    Array.isArray(state.proxyClientIds) &&
    state.proxyClientIds.includes(clientId);

  if (isPlayingSeq && appState.sequenceFocus?.bannerText) {
    banner.className = 'turn-banner';
    banner.innerHTML = `
      <span>${escapeHtml(appState.sequenceFocus.bannerText)}</span>
      <span class="turn-banner-sub">行動と結果を順番に表示中…（ヘッダーで同時表示へ切替可）</span>
    `;
  } else if (state.phase !== 'battle') {
    banner.className = 'turn-banner';
    banner.textContent = '次のフェーズを準備中...';
    return;
  } else if (myIsProxiedByHost) {
    banner.className = 'turn-banner';
    banner.innerHTML = `
      <span>🤖 現在ホストがあなたの操作を代理しています</span>
      <button id="btn-resume-control-inline" class="btn-resume-control" type="button">✋ 起きた！操作に復帰する</button>
    `;
    banner.querySelector('#btn-resume-control-inline')?.addEventListener('click', () => {
      resumeMyGuestControl();
    });
  } else if (controllable) {
    const enemyTarget = state.enemies.find((e) => e.id === appState.selectedEnemyId);
    const allyTarget = state.players.find((p) => p.id === appState.selectedAllyId);
    const isProxy = controllable.clientId !== clientId;

    banner.className = 'turn-banner my-turn';
    banner.innerHTML = `
      <span>▶ ${
        isProxy
          ? `${escapeHtml(controllable.name)}（代理操作中）のターン`
          : 'あなたのターン：コマンドを選択してください'
      }</span>
      <span class="turn-banner-sub">
        攻撃対象: <strong>${escapeHtml(enemyTarget?.name || '自動')}</strong> ／ 支援対象: <strong>${escapeHtml(
      allyTarget?.name || controllable.name
    )}</strong>
      </span>
    `;
  } else {
    const activeUnit =
      state.players.find((p) => p.id === state.activeUnitId) ||
      state.enemies.find((e) => e.id === state.activeUnitId);
    banner.className = 'turn-banner';
    if (activeUnit?.pendingCast) {
      const remCast = Math.max(1, Number(activeUnit.pendingCast.remainingTurns) || 1);
      banner.innerHTML =
        remCast > 1
          ? `
        <span>🕯 <strong>${escapeHtml(activeUnit.name)}</strong> が『${escapeHtml(
              activeUnit.pendingCast.skillName
            )}』を詠唱継続中…（発動まであと ${remCast - 1}T）</span>
        <span class="turn-banner-sub">大魔法の完成に向けて魔力を集中しています</span>
      `
          : `
        <span>🕯 <strong>${escapeHtml(activeUnit.name)}</strong> の『${escapeHtml(
              activeUnit.pendingCast.skillName
            )}』詠唱完了！ 発動中…</span>
        <span class="turn-banner-sub">大魔法／召喚が自動発動します</span>
      `;
    } else {
      banner.innerHTML = `
        <span>待機中：現在は <strong>${escapeHtml(activeUnit?.name || '...')}</strong> の手番です</span>
        <span class="turn-banner-sub">タイムラインを見ながらチャットで作戦相談しよう</span>
      `;
    }
  }

  if (!displayPlayer) return;

  const myEff = getEffectiveStats(displayPlayer);
  const remPotions = Math.max(
    0,
    Math.floor(Number(displayPlayer.items?.potion ?? displayPlayer.potions) || 0)
  );
  const isMyDamaged =
    displayPlayer.alive && (Number(displayPlayer.hp) || 0) < (Number(myEff.maxHp) || 1);
  if (!isMyDamaged || remPotions <= 0 || state.phase !== 'battle') {
    appState.potionGlowAlert = false;
  }

  for (const skId of displayPlayer.skills) {
    const sk = getEffectiveSkillForActor(displayPlayer, skId);
    if (!sk) continue;
    const cd = displayPlayer.cooldowns?.[skId] || 0;
    const maxCt = Math.max(0, Math.floor(Number(sk.cooldown) || 0));
    const isMimicWaiting =
      skId === 'arcana_mimic' &&
      !sk.isCopiedSkill &&
      (displayPlayer.buffs || []).some((b) => b.type === 'mimic_wait');
    const usable = Boolean(controllable) && cd <= 0 && !isMimicWaiting;
    const gaugeLabel =
      sk.castTurns > 0
        ? `⚡ ${sk.castTurns > 1 ? `${sk.castTurns}T詠唱` : '詠唱'}${sk.castGaugeCost || 90}→硬直${sk.gaugeCost}`
        : `⚡ ゲージ消費 ${sk.gaugeCost}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `skill-btn${sk.isCopiedSkill ? ' is-copied-skill' : ''}`;
    btn.disabled = !usable;
    const statusPillHtml = sk.isCopiedSkill
      ? `<span class="skill-meta-pill is-copied">🪞 コピー残${displayPlayer.copiedSkill?.remainingTurns || 1}T</span>`
      : isMimicWaiting
      ? '<span class="skill-meta-pill is-cooldown">🪞 コピー待機中</span>'
      : `<span class="skill-meta-pill ${cd > 0 ? 'is-cooldown' : 'is-ready'}">${
          cd > 0 ? `⏳ 残りCT ${cd}/${maxCt}T` : '✓ 使用可'
        }</span>`;
    btn.innerHTML = `
      <div class="skill-top-row">
        <span class="skill-title">${sk.icon} ${sk.name}</span>
        <span class="skill-cat-tag">${sk.category}</span>
      </div>
      <div class="skill-meta-row">
        ${statusPillHtml}
        <span class="skill-meta-pill is-ct">${maxCt > 0 ? `🔄 CT ${maxCt}T` : '🔄 CTなし'}</span>
        <span class="skill-meta-pill is-cost">${gaugeLabel}</span>
      </div>
      <div class="skill-desc">${sk.description}</div>
    `;

    const showPreview = () => {
      if (!usable) return;
      appState.hoveredItemId = null;
      appState.hoveredSkillId = skId;
      renderTimelineTrack(state);
    };
    const clearPreview = () => {
      if (appState.hoveredSkillId === skId) {
        appState.hoveredSkillId = null;
        renderTimelineTrack(state);
      }
    };

    btn.addEventListener('mouseenter', showPreview);
    btn.addEventListener('mouseleave', clearPreview);
    btn.addEventListener('focus', showPreview);
    btn.addEventListener('blur', clearPreview);

    btn.addEventListener('click', () => {
      triggerSkillCommand(skId);
    });

    grid.appendChild(btn);
  }

  // スキル欄の末尾に消費アイテム（残り回数表示・ターン消費なし）を表示する
  const allyTarget =
    state.players.find((p) => p.id === appState.selectedAllyId && p.alive) || displayPlayer;
  const enemyTarget =
    state.enemies.find((e) => e.id === appState.selectedEnemyId && e.alive) ||
    state.enemies.find((e) => e.alive) ||
    null;
  const playerItemsMap = displayPlayer.items || {};

  for (const itemDef of Object.values(CONSUMABLE_ITEMS)) {
    const hasEntry =
      itemDef.id === 'potion' || Object.prototype.hasOwnProperty.call(playerItemsMap, itemDef.id);
    if (!hasEntry) continue;

    const remCount =
      itemDef.id === 'potion'
        ? remPotions
        : Math.max(0, Math.floor(Number(playerItemsMap[itemDef.id]) || 0));

    let usable = Boolean(controllable) && remCount > 0;
    let statusText = remCount > 0 ? (controllable ? '✓ 使用可' : '⏳ 待機中') : '📦 残り0回';
    let descText = itemDef.description;

    if (itemDef.id === 'potion') {
      const targetEff = getEffectiveStats(allyTarget);
      const healPreview = Math.max(
        1,
        Math.round((allyTarget.baseMaxHp || allyTarget.maxHp || 100) * (itemDef.healBaseHpRatio ?? 0.2))
      );
      const isPriestUser = displayPlayer.jobId === 'saintpriest';
      const targetHpCap = isPriestUser
        ? Math.round(targetEff.maxHp * (GAME_CONFIG.PRIEST_OVERHEAL_CAP_RATIO || 1.5))
        : targetEff.maxHp;
      if (allyTarget.unhealable) {
        usable = false;
        statusText = remCount > 0 ? '🚫 回復不可' : '📦 残り0回';
        descText = `${allyTarget.name} は回復不可のためポーションを使用できません（他の味方を選択可）`;
      } else if (allyTarget.hp >= targetHpCap) {
        usable = false;
        if (remCount > 0) statusText = '💚 対象HP満タン';
        descText = isPriestUser
          ? `${allyTarget.name} のオーバーヒール上限(150%)に達しています`
          : `${allyTarget.name} のHPは満タンです（負傷した味方を選択可）`;
      } else if (remCount <= 0) {
        descText = '残数なし（拠点ショップで魔石◆3→3個補充可能）';
      } else if (isPriestUser && allyTarget.hp >= targetEff.maxHp) {
        descText = `ターン消費なし → ${allyTarget.name} をオーバーヒール +${healPreview}（最大150%まで）`;
      } else {
        descText = `ターン消費なし → ${allyTarget.name} のHPを +${healPreview} 回復（基礎HPの20%）`;
      }
    } else if (itemDef.id === 'hawk_feather') {
      const alreadyActive = (allyTarget.buffs || []).some(
        (b) => b.buffKey === 'item_hawk_feather'
      );
      if (alreadyActive) {
        usable = false;
        if (remCount > 0) statusText = '🎯 対象発動中';
        descText = `${allyTarget.name} にはすでに鷹の羽の効果が発動中です（他の味方や召喚獣を選択可）`;
      } else if (remCount > 0) {
        descText = `ターン消費なし → ${allyTarget.name} の会心率+40%＆命中率+40%(1T)`;
      }
    } else if (itemDef.id === 'curse_charm') {
      if (!enemyTarget) {
        usable = false;
        if (remCount > 0) statusText = '対象なし';
      } else if (remCount > 0) {
        descText = `ターン消費なし → ${enemyTarget.name} の速度-25%＆被回復量-60%(5T)`;
      }
    }

    const isPotionGlow =
      itemDef.id === 'potion' &&
      Boolean(appState.potionGlowAlert && remPotions > 0 && isMyDamaged && state.phase === 'battle');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.consumableId = itemDef.id;
    btn.className = `skill-btn is-consumable-item${isPotionGlow ? ' is-glow-alert' : ''}`;
    btn.disabled = !usable;
    btn.innerHTML = `
      <div class="skill-top-row">
        <span class="skill-title">${escapeHtml(itemDef.icon)} ${escapeHtml(itemDef.name)}</span>
        <span class="skill-cat-tag">${escapeHtml(itemDef.category || '消費アイテム')}</span>
      </div>
      <div class="skill-meta-row">
        <span class="skill-meta-pill ${usable ? 'is-ready' : 'is-cooldown'}">${escapeHtml(statusText)}</span>
        <span class="skill-meta-pill is-stock">🎒 残り ${remCount}回</span>
        <span class="skill-meta-pill is-instant">⚡ ターン消費なし</span>
      </div>
      <div class="skill-desc">${escapeHtml(descText)}</div>
    `;

    const showItemPreview = () => {
      if (!usable || itemDef.id !== 'curse_charm') return;
      appState.hoveredSkillId = null;
      appState.hoveredItemId = itemDef.id;
      renderTimelineTrack(state);
    };
    const clearItemPreview = () => {
      if (appState.hoveredItemId === itemDef.id) {
        appState.hoveredItemId = null;
        renderTimelineTrack(state);
      }
    };

    btn.addEventListener('mouseenter', showItemPreview);
    btn.addEventListener('mouseleave', clearItemPreview);
    btn.addEventListener('focus', showItemPreview);
    btn.addEventListener('blur', clearItemPreview);
    btn.addEventListener('click', () => {
      triggerConsumableItem(itemDef.id);
    });

    grid.appendChild(btn);
  }
}

/** 未完了ゲスト用の代理進行・退出ボタン（報酬画面＆ボス部屋前イベント共用） */
function appendOverlayMemberHostActions(wrap, member) {
  if (net.role !== 'host' || !member || member.clientId === clientId) return;
  const proxyBtn = document.createElement('button');
  proxyBtn.type = 'button';
  proxyBtn.className = 'btn-host-mini';
  proxyBtn.textContent = '🤖 代理進行';
  proxyBtn.title = `${member.name}さんを代理モードにして自動進行します`;
  proxyBtn.addEventListener('click', () => {
    sound.play('click');
    setMemberProxyControl(member.clientId, true);
  });
  wrap.appendChild(proxyBtn);

  const kickBtn = document.createElement('button');
  kickBtn.type = 'button';
  kickBtn.className = 'btn-host-mini btn-kick-mini';
  kickBtn.textContent = '🚪 退出';
  kickBtn.addEventListener('click', () => {
    sound.play('click');
    openKickConfirmModal(member.clientId, member.name);
  });
  wrap.appendChild(kickBtn);
}

/** 報酬選択オーバーレイ描画 */
function renderRewardOverlay(state) {
  const isBossDrop = Boolean(state.lastBossReward);
  $('reward-kicker').textContent = isBossDrop ? 'BOSS RARE DROP!' : 'BATTLE CLEAR';
  $('reward-title').textContent = isBossDrop
    ? `Floor ${state.floor} ボス討伐レアドロップ！ 1つ選んで獲得しよう`
    : `Floor ${state.floor} 突破報酬：1つ選んで取得してください`;
  $('reward-sub').textContent = isBossDrop
    ? '獲得後、「クリアして帰還する」か「さらに深層へ潜る」か選択できます（下のチャットで相談・共有が可能です）'
    : '全員が選択を完了すると次の階層へ進みます（下のチャット欄で相談やリアクションが可能です）';

  const myOptions = state.rewardChoices?.[clientId] || [];
  const myPicked = state.rewardSelections?.[clientId] || null;

  const cardsGrid = $('reward-cards-grid');
  cardsGrid.innerHTML = '';

  myOptions.forEach((opt, idx) => {
    const isChosen = myPicked && myPicked.id === opt.id;
    const rarity = opt.rarity || 'common';
    const rarityLabel = RARITY_LABELS[rarity] || 'COMMON';

    const card = document.createElement('button');
    card.type = 'button';
    card.className = [
      'reward-card',
      `rarity-${rarity}`,
      isChosen ? 'chosen' : '',
    ]
      .filter(Boolean)
      .join(' ');
    card.disabled = Boolean(myPicked);

    const curStacks = Math.max(0, Math.floor(Number(opt.currentStacks) || 0));
    card.innerHTML = `
      <div>
        <div class="reward-card-head">
          <span class="reward-icon-big" aria-hidden="true">${escapeHtml(opt.icon)}</span>
          <div class="acc-right-group">
            <span class="rarity-badge rarity-${rarity}">${rarityLabel}</span>
            ${opt.isBossDrop ? '<span class="reward-shared-tag">👑 BOSS DROP</span>' : ''}
          </div>
        </div>
        <h3 class="reward-card-title">${escapeHtml(opt.name)}</h3>
        <p class="reward-card-desc">${escapeHtml(opt.description)}</p>
      </div>
      <div class="reward-card-foot">
        ${
          isChosen
            ? '✓ 選択完了'
            : opt.kind === 'relic'
            ? `所持スタック: ${curStacks} → ${curStacks + 1}`
            : opt.kind === 'consumable'
            ? `探索中スタック: ${curStacks} → ${
                curStacks + (opt.quantity || 1)
              }（+${opt.quantity || 1}個 / 持ち帰り不可）`
            : '+ 新スキルをコマンドに追加'
        }
      </div>
    `;

    card.addEventListener('click', () => {
      triggerRewardChoice(idx);
    });
    cardsGrid.appendChild(card);
  });

  const statusRow = $('reward-party-status');
  statusRow.innerHTML = '';
  for (const p of state.players.filter((u) => !u.isSummon)) {
    const picked = state.rewardSelections?.[p.clientId];
    const wrap = document.createElement('span');
    wrap.className = 'overlay-pill-wrap';
    const pill = document.createElement('span');
    pill.className = 'stat-pill';
    pill.innerHTML = picked
      ? `✓ ${escapeHtml(p.name)}: <strong>${escapeHtml(picked.icon)} ${escapeHtml(picked.name)}</strong>`
      : `… ${escapeHtml(p.name)}: 選択中`;
    wrap.appendChild(pill);

    if (net.role === 'host' && !picked && p.clientId !== clientId) {
      appendOverlayMemberHostActions(wrap, p);
    }
    statusRow.appendChild(wrap);
  }
}

/** ボス部屋前イベント（旅の商人 または 宝箱部屋）オーバーレイ描画 */
function renderPreBossEventOverlay(state) {
  const ev = state.preBossEvent;
  if (!ev) return;

  const humanPlayers = state.players.filter((u) => !u.isSummon);
  const myUnit = humanPlayers.find((p) => p.clientId === clientId);
  const isMerchant = ev.kind === 'merchant';
  const availGems = getAvailableRunGems(state, clientId);
  const spentGems = Math.max(0, Math.floor(Number(state.playerRunGemsSpent?.[clientId]) || 0));
  const isDone = Boolean(ev.completedPlayers?.[clientId]);
  const nextFloor = Math.max(1, Number(ev.nextFloor) || Number(state.floor) + 1);

  $('pre-boss-kicker').textContent = isMerchant
    ? 'PRE-BOSS MERCHANT'
    : 'PRE-BOSS TREASURE ROOM';
  $('pre-boss-title').textContent = `Floor ${nextFloor} ボス部屋前：${ev.title}`;
  $('pre-boss-sub').textContent = ev.description || '';
  $('pre-boss-gems-pill').textContent =
    spentGems > 0
      ? `探索利用可能魔石 ◆${availGems}（消費 -◆${spentGems}）`
      : `探索利用可能魔石 ◆${availGems}`;

  const grid = $('pre-boss-cards-grid');
  grid.innerHTML = '';
  const banner = $('pre-boss-result-banner');
  banner.classList.add('hidden');
  banner.classList.remove('is-empty');
  banner.innerHTML = '';

  if (isMerchant) {
    (ev.offers || []).forEach((offer, idx) => {
      const stock = Math.max(0, Math.floor(Number(offer.stockByPlayer?.[clientId]) || 0));
      const owned = Math.max(
        0,
        Math.floor(
          Number(
            myUnit?.items?.[offer.itemId] ??
              (offer.itemId === 'potion' ? myUnit?.potions : 0)
          ) || 0
        )
      );
      const curPrice = getMerchantOfferCurrentPrice(offer, clientId);
      const step = Math.max(0, Math.floor(Number(offer.priceStep) || 0));
      const canAfford = availGems >= curPrice;
      const rarity = offer.rarity || 'common';
      const rarityLabel = RARITY_LABELS[rarity] || 'COMMON';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = [
        'reward-card',
        'pre-boss-card',
        `rarity-${rarity}`,
      ].join(' ');
      card.disabled = isDone || stock <= 0;

      card.innerHTML = `
        <div>
          <div class="reward-card-head">
            <span class="reward-icon-big" aria-hidden="true">${escapeHtml(offer.icon)}</span>
            <div class="acc-right-group">
              <span class="rarity-badge rarity-${rarity}">${rarityLabel}</span>
              <span class="pre-boss-price-tag ${canAfford ? '' : 'is-short'}">◆${curPrice}</span>
            </div>
          </div>
          <h3 class="reward-card-title">${escapeHtml(offer.name)}</h3>
          <p class="reward-card-desc">${escapeHtml(offer.description)}（※探索中のみスタック可・持帰不可${
            step > 0 && stock > 1 ? `／購入ごとに+◆${step}` : ''
          }）</p>
        </div>
        <div class="reward-card-foot">
          <span class="pre-boss-stock-pill">${
            stock > 0 ? `在庫 ${stock}/${offer.initialStock}個` : '売り切れ'
          }</span>
          <span>所持: ${owned}個${!canAfford && stock > 0 ? ' ・ 魔石不足' : ''}</span>
        </div>
      `;
      card.addEventListener('click', () => {
        triggerPreBossMerchantBuy(idx);
      });
      grid.appendChild(card);
    });

    const purchases = ev.purchasesByPlayer?.[clientId] || [];
    if (purchases.length > 0) {
      banner.classList.remove('hidden');
      const totalCost = purchases.reduce((s, x) => s + (Number(x.price) || 0), 0);
      const summaryMap = new Map();
      for (const p of purchases) {
        const key = p.itemId;
        const prev = summaryMap.get(key) || { icon: p.icon, name: p.name, count: 0 };
        prev.count += 1;
        summaryMap.set(key, prev);
      }
      const boughtText = Array.from(summaryMap.values())
        .map((x) => `${escapeHtml(x.icon)} ${escapeHtml(x.name)}×${x.count}`)
        .join(' / ');
      banner.innerHTML = `
        <h4>🛒 購入済みアイテム（消費探索魔石 -◆${totalCost}）</h4>
        <p>${boughtText}</p>
      `;
    }

    const proceedBtn = $('btn-pre-boss-proceed');
    proceedBtn.disabled = isDone;
    proceedBtn.classList.toggle('is-done', isDone);
    proceedBtn.textContent = isDone
      ? '✓ 準備完了・仲間の完了を待機中...'
      : `⚔️ Floor ${nextFloor} ボス部屋へ進む（買い物完了）`;
  } else {
    const myResult = ev.resultsByPlayer?.[clientId] || null;
    (ev.chests || []).forEach((chest, idx) => {
      const cost = Math.max(0, Math.floor(Number(chest.cost) || 0));
      const canAfford = availGems >= cost;
      const isOpenedMine = myResult && Number(myResult.chestIndex) === idx;
      const rarity = chest.rarity || 'common';
      const rarityLabel = RARITY_LABELS[rarity] || 'COMMON';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = [
        'reward-card',
        'pre-boss-card',
        `rarity-${rarity}`,
        isOpenedMine ? 'chosen' : '',
      ]
        .filter(Boolean)
        .join(' ');
      card.disabled = isDone || Boolean(myResult);

      const priceBadgeClass = cost === 0 ? 'is-free' : canAfford ? '' : 'is-short';
      const priceLabel = cost === 0 ? '無料 ◆0' : `◆${cost} 消費`;

      card.innerHTML = `
        <div>
          <div class="reward-card-head">
            <span class="reward-icon-big" aria-hidden="true">${escapeHtml(chest.icon)}</span>
            <div class="acc-right-group">
              <span class="rarity-badge rarity-${rarity}">${rarityLabel}</span>
              <span class="pre-boss-price-tag ${priceBadgeClass}">${priceLabel}</span>
            </div>
          </div>
          <h3 class="reward-card-title">${escapeHtml(chest.name)}</h3>
          <p class="reward-card-desc">${escapeHtml(chest.description)}</p>
        </div>
        <div class="reward-card-foot">
          ${
            isOpenedMine
              ? '✓ 開封済み'
              : myResult
              ? '選択不可（他を開封済み）'
              : cost > 0 && !canAfford
              ? `探索魔石が不足しています（必要 ◆${cost}）`
              : 'クリックしてこの宝箱を開ける'
          }
        </div>
      `;
      card.addEventListener('click', () => {
        triggerPreBossChestOpen(idx);
      });
      grid.appendChild(card);
    });

    if (myResult) {
      banner.classList.remove('hidden');
      if (myResult.isEmpty) {
        banner.classList.add('is-empty');
        banner.innerHTML = `
          <h4>📦 『${escapeHtml(myResult.chestIcon)} ${escapeHtml(myResult.chestName)}』を開けた…しかし空っぽだった！</h4>
          <p>中身は見当たらなかった。気を取り直してボス戦へ進みましょう！</p>
        `;
      } else {
        const dropLines = (myResult.drops || [])
          .map(
            (d) =>
              `<strong>${escapeHtml(d.icon)} ${escapeHtml(d.name)}</strong>（${escapeHtml(
                d.description || ''
              )}）`
          )
          .join('<br />');
        const costTxt = myResult.costPaid > 0 ? `（探索魔石 -◆${myResult.costPaid}）` : '';
        banner.innerHTML = `
          <h4>✨ 『${escapeHtml(myResult.chestIcon)} ${escapeHtml(myResult.chestName)}』を開封した！${costTxt}</h4>
          <p>${dropLines}</p>
        `;
      }
    }

    const proceedBtn = $('btn-pre-boss-proceed');
    proceedBtn.disabled = isDone;
    proceedBtn.classList.toggle('is-done', isDone);
    proceedBtn.textContent = isDone
      ? '✓ 準備完了・仲間の完了を待機中...'
      : myResult
      ? `⚔️ Floor ${nextFloor} ボス部屋へ進む（準備完了）`
      : `⚔️ 開けずに Floor ${nextFloor} ボス部屋へ進む`;
  }

  const statusRow = $('pre-boss-party-status');
  statusRow.innerHTML = '';
  for (const p of humanPlayers) {
    const pDone = Boolean(ev.completedPlayers?.[p.clientId]);
    const pChestRes = ev.resultsByPlayer?.[p.clientId];
    const pBoughtCount = (ev.purchasesByPlayer?.[p.clientId] || []).length;
    const wrap = document.createElement('span');
    wrap.className = 'overlay-pill-wrap';
    const pill = document.createElement('span');
    pill.className = 'stat-pill';

    let statusTxt = '準備中...';
    if (pDone) {
      statusTxt = '✓ 準備完了';
    } else if (isMerchant && pBoughtCount > 0) {
      statusTxt = `🛒 購入中 (${pBoughtCount}点)`;
    } else if (!isMerchant && pChestRes) {
      statusTxt = pChestRes.isEmpty ? '📦 空箱確認中' : '✨ 開封済み';
    }
    pill.innerHTML = `${escapeHtml(p.name)}: <strong>${statusTxt}</strong>`;
    wrap.appendChild(pill);

    if (net.role === 'host' && !pDone && p.clientId !== clientId) {
      appendOverlayMemberHostActions(wrap, p);
    }
    statusRow.appendChild(wrap);
  }
}

/** ボス討伐後の「帰還クリア or さらに潜る」選択オーバーレイ描画 */
function renderContinueOverlay(state) {
  const interval = state.bossInterval || 5;
  const nextBossFloor = state.floor + interval;
  const myUnit = state.players.find((p) => !p.isSummon && p.clientId === clientId);
  const estClearGems = computePlayerFinalGems(state, myUnit, 'boss_clear');

  $('continue-title').textContent = `Floor ${state.floor} ボス討伐完了！どうしますか？`;
  $('continue-deep-desc').textContent = `Floor ${state.floor + 1}〜（次のボスは ${nextBossFloor}F）へ進みます。敵は階層ごとにさらに強くなりますが、より多くの魔石とビルド強化を狙えます（途中自主帰還なら75%、全滅しても50%を持ち帰れます）。`;

  $('continue-summary-grid').innerHTML = `
    <div class="result-stat-box">
      <span>現在到達階層</span>
      <strong>Floor ${Number(state.floor) || 1}</strong>
    </div>
    <div class="result-stat-box">
      <span>討伐ボス数</span>
      <strong>${Number(state.bossesDefeated) || 0} 体</strong>
    </div>
    <div class="result-stat-box">
      <span>クリア帰還 (100%)</span>
      <strong>+◆${estClearGems}</strong>
    </div>
  `;

  const myVote = state.continueVotes?.[clientId] || null;
  $('btn-choose-clear').classList.toggle('is-voted', myVote === 'clear');
  $('btn-choose-continue').classList.toggle('is-voted', myVote === 'continue');

  const statusRow = $('continue-party-status');
  statusRow.innerHTML = '';
  for (const p of state.players.filter((u) => !u.isSummon)) {
    const v = state.continueVotes?.[p.clientId];
    const wrap = document.createElement('span');
    wrap.className = 'overlay-pill-wrap';
    const pill = document.createElement('span');
    pill.className = 'stat-pill';
    const voteLabel =
      v === 'clear' ? '🏆 帰還クリア希望' : v === 'continue' ? '🔥 深層続行希望' : '🤔 相談中...';
    pill.innerHTML = `${escapeHtml(p.name)}: <strong>${voteLabel}</strong>`;
    wrap.appendChild(pill);

    if (net.role === 'host' && !v && p.clientId !== clientId) {
      const kickBtn = document.createElement('button');
      kickBtn.type = 'button';
      kickBtn.className = 'btn-host-mini btn-kick-mini';
      kickBtn.textContent = '🚪 退出';
      kickBtn.addEventListener('click', () => {
        sound.play('click');
        openKickConfirmModal(p.clientId, p.name);
      });
      wrap.appendChild(kickBtn);
    }
    statusRow.appendChild(wrap);
  }
}

/** リザルト画面オーバーレイ描画（新規アンロックは達成理由つきのアコーディオンで表示） */
function renderResultOverlay(state, earnedGems) {
  const sum = state.resultSummary;
  if (!sum) return;

  const ratePct = sum.returnRatePct || (sum.victory ? 100 : sum.retreated ? 75 : 50);

  $('result-header').innerHTML = sum.victory
    ? `<h2>DUNGEON CLEARED</h2>
       <p>ボスを討伐し、獲得魔石 ${ratePct}% を持ち帰って拠点へ帰還しました！</p>`
    : sum.retreated
    ? `<h2>STRATEGIC RETREAT</h2>
       <p>安全なうちに自主帰還し、獲得魔石の ${ratePct}% を持ち帰りました！</p>`
    : `<h2>PARTY DEFEATED</h2>
       <p>深層で力尽きましたが、獲得魔石の ${ratePct}% を持ち帰りました。恒久育成して再挑戦できます。</p>`;

  $('result-stats-grid').innerHTML = `
    <div class="result-stat-box">
      <span>難易度</span>
      <strong>${escapeHtml(sum.difficultyLabel || 'NORMAL')}</strong>
    </div>
    <div class="result-stat-box">
      <span>到達階層 / ボス討伐</span>
      <strong>${Number(sum.reachedFloor) || 1}F / ${Number(sum.bossesDefeated) || 0}体</strong>
    </div>
    <div class="result-stat-box">
      <span>撃破エネミー数</span>
      <strong>${Number(sum.totalKills) || 0} 体</strong>
    </div>
    <div class="result-stat-box">
      <span>獲得魔石 (${ratePct}%・×${(sum.gemMul || 1).toFixed(1)}${
        Number(state.playerRunGemsSpent?.[clientId] ?? sum.playerSpentGems?.[clientId] ?? 0) > 0
          ? ` / 探索消費 -◆${Number(
              state.playerRunGemsSpent?.[clientId] ?? sum.playerSpentGems?.[clientId] ?? 0
            )}`
          : ''
      })</span>
      <strong>+◆${earnedGems}</strong>
    </div>
  `;

  const unlockBox = $('result-unlocks-box');
  const unlockList = $('result-unlocks-list');
  if (appState.runNewUnlocks.length > 0) {
    unlockBox.classList.remove('hidden');
    unlockList.innerHTML = appState.runNewUnlocks
      .map(
        (ach) => `
          <details class="result-unlock-accordion">
            <summary class="accordion-summary">
              <span>✓ ${escapeHtml(ach.unlockName)} をアンロック！</span>
              <span class="accordion-chevron" aria-hidden="true">▶</span>
            </summary>
            <div class="accordion-body">
              <div class="accordion-reason-line">解放理由：${escapeHtml(
                ach.description
              )}（実績『${escapeHtml(ach.title)}』達成）</div>
              ${
                ach.unlockEffectDesc
                  ? `<div class="accordion-effect-line">性能・効果：${escapeHtml(
                      ach.unlockEffectDesc
                    )}</div>`
                  : ''
              }
              <div class="accordion-effect-line">達成ボーナス：+◆${Number(ach.rewardGems) || 0} 魔石</div>
            </div>
          </details>
        `
      )
      .join('');
  } else {
    unlockBox.classList.add('hidden');
  }
}

// ==================== アクション演出エフェクト ＆ 触覚振動再生 ====================
function playActorActionFeedback(ev) {
  if (!ev) return;
  if (ev.sfx) {
    sound.play(ev.sfx);
  }

  // 自分の攻撃・スキル発動時のスマホ振動フィードバック（召喚・遅延・会心・通常攻撃でパターン分け）
  if (ev.side === 'player') {
    const isMyAction = !ev.actorClientId || ev.actorClientId === clientId;
    if (isMyAction) {
      if (ev.isSummonCall) {
        sound.haptic('summon');
      } else if (ev.sfx === 'crit') {
        sound.haptic('crit');
      } else if (ev.sfx === 'heavy') {
        sound.haptic('heavy');
      } else if (ev.sfx === 'delay') {
        sound.haptic('delay');
      } else if (
        ev.sfx === 'heal' ||
        ev.sfx === 'buff' ||
        ev.sfx === 'guard' ||
        ev.sfx === 'evade'
      ) {
        sound.haptic('heal');
      } else {
        sound.haptic('attack');
      }
    }
  }
}

function playSingleImpactVisual(ev, imp, playLeadAudio = false) {
  if (!ev || !imp) return;
  if (playLeadAudio) {
    playActorActionFeedback(ev);
  } else {
    if (imp.evaded || imp.missed) sound.play('evade');
    else if (imp.invincible) sound.play('guard');
    else if (imp.isCrit) sound.play('crit');
    else if (imp.heal > 0) sound.play('heal');
    else if (imp.damage > 0) sound.play(ev.sfx === 'heavy' ? 'heavy' : 'attack');
  }

  const safeId = escapeSelector(imp.targetId);
  const unitEl = document.querySelector(`[data-unit-id="${safeId}"]`);

  // 自分が敵から狙われた時の被弾・回避・無敵ブロック振動
  if (ev.side === 'enemy' && imp.targetId === clientId) {
    if (imp.evaded) {
      sound.haptic('evade');
    } else if (imp.invincible) {
      sound.haptic('hit_guard');
    } else if (imp.damage > 0) {
      if (imp.guarded) {
        sound.haptic('hit_guard');
      } else if (ev.sfx === 'heavy') {
        sound.haptic('hit_heavy');
      } else {
        sound.haptic('hit');
      }
    }
  }

  if (!unitEl) return;

  if (imp.missed) {
    spawnFloatingText(unitEl, 'MISS!', 'pop-miss');
    return;
  }

  if (imp.evaded) {
    spawnFloatingText(unitEl, 'MISS! 回避', 'pop-evade');
    return;
  }

  if (imp.invincible) {
    spawnFloatingText(unitEl, '🛡️ 無敵! 0', 'pop-invincible');
    return;
  }

  if (imp.damage > 0) {
    unitEl.classList.remove('unit-hit-shake');
    void unitEl.offsetWidth;
    unitEl.classList.add('unit-hit-shake');

    const txt =
      imp.hitCount > 1
        ? `${imp.hitCount}連射! -${imp.damage}${imp.critCount > 0 ? ` (CRIT×${imp.critCount})` : ''}`
        : imp.isCrit
        ? `CRIT! -${imp.damage}`
        : imp.guarded
        ? `軽減 -${imp.damage}`
        : `-${imp.damage}`;
    spawnFloatingText(unitEl, txt, imp.isCrit ? 'pop-crit' : 'pop-dmg');
  }

  if (imp.heal > 0) {
    spawnFloatingText(unitEl, `+${imp.heal} HP${imp.overhealed ? ' (超過!)' : ''}`, 'pop-heal');
  }

  if (imp.delay > 0) {
    const decaySuffix =
      imp.delayDecayPct && imp.delayDecayPct < 100 ? ` (${imp.delayDecayPct}%)` : '';
    spawnFloatingText(unitEl, `-${imp.delay} CT${decaySuffix}`, 'pop-delay');
  } else if (imp.delayResisted) {
    spawnFloatingText(unitEl, '遅延無効', 'pop-delay');
  } else if (imp.haste > 0) {
    spawnFloatingText(unitEl, `+${imp.haste} CT`, 'pop-delay');
  } else if (imp.buffName && !imp.damage && !imp.heal) {
    spawnFloatingText(unitEl, imp.buffName, 'pop-heal');
  }
}

function playActionVisuals(ev) {
  if (!ev) return;
  playActorActionFeedback(ev);
  for (const imp of ev.impacts || []) {
    playSingleImpactVisual(ev, imp, false);
  }
}

function spawnFloatingText(containerEl, text, className) {
  const pop = document.createElement('div');
  pop.className = `floating-pop ${className}`;
  pop.textContent = text;
  containerEl.appendChild(pop);
  setTimeout(() => {
    pop.remove();
  }, 1900);
}

// ==================== ユーティリティ ====================
function buildInviteUrl(roomCode) {
  const url = new URL(window.location.href);
  url.searchParams.set('room', roomCode);
  url.searchParams.delete('guest_test');
  return url.toString();
}

async function copyTextToClipboard(text, successMsg) {
  sound.play('click');
  try {
    await navigator.clipboard.writeText(text);
    showToast('コピー完了', successMsg);
  } catch (_) {
    showToast('コピー案内', `手動でコピーしてください: ${text.slice(0, 32)}...`);
  }
}

function showToast(title, body, isUnlock = false, durationMs = null) {
  const container = $('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${isUnlock ? 'toast-unlock' : ''}`;
  toast.innerHTML = `
    <div class="toast-title">${escapeHtml(title)}</div>
    <div class="toast-body">${escapeHtml(body)}</div>
  `;
  container.appendChild(toast);
  const ttl = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : isUnlock ? 6000 : 3200;
  setTimeout(() => {
    toast.remove();
  }, ttl);
}

function escapeSelector(str) {
  const s = String(str ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(s);
  }
  return s.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
