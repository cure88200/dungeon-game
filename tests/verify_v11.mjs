import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

// 1. ログ内アコーディオン潰れ（横線のみになるバグ）防止＆十分スクロール高さ保証CSSチェック
const commFeedBlock = css.slice(css.indexOf('.comm-feed {'), css.indexOf('/* 線種・太さ'));
assert.ok(commFeedBlock.includes('display: block;'), '.comm-feed が display: block で子要素縮小を防いでいること');
assert.ok(commFeedBlock.includes('min-height: 190px;') && commFeedBlock.includes('height: 210px;'), '.comm-feed 自体に十分な高さが保証されていること');
assert.ok(css.includes('height: 190px;') && css.includes('min-height: 180px;'), 'モバイルでも .comm-feed のスクロール領域高さが確保されていること');

const feedAccordionBlock = css.slice(css.indexOf('.feed-accordion,'), css.indexOf('.accordion-summary {'));
assert.ok(feedAccordionBlock.includes('flex-shrink: 0;'), '.feed-accordion / .result-unlock-accordion に flex-shrink: 0 があること');
assert.ok(css.includes('.result-unlocks-list'), '.result-unlocks-list のスクロール領域スタイルがあること');

// 2. リザルト見出し短縮＆実績アコーディオンデフォルト閉じチェック
assert.ok(html.includes('<h3>達成した実績</h3>'), 'リザルト見出しが「達成した実績」に短縮されていること');
assert.equal(
  html.includes('このランで達成した実績＆新規アンロック（下のログにもアコーディオン記録されます）'),
  false,
  '長い旧見出しが削除されていること'
);

assert.equal(
  appJs.includes('<details class="result-unlock-accordion" open>'),
  false,
  'リザルト実績アコーディオンがデフォルト open でないこと'
);
assert.ok(
  appJs.includes('<details class="result-unlock-accordion">'),
  'リザルト実績アコーディオンがデフォルト閉じになっていること'
);

const logResAccStart = appJs.indexOf('function appendResultUnlocksLogAccordion');
const logResAccEnd = appJs.indexOf('function trimAndScrollFeed');
const logResAccFn = appJs.slice(logResAccStart, logResAccEnd);
assert.equal(logResAccFn.includes('details.open = true'), false, 'ログのリザルト実績アコーディオンもデフォルト閉じであること');

// 3. スマホ画面向けバトル省スペース・2列グリッドCSS検証
assert.ok(css.includes('.unit-badges-row:empty'), '空のバッジ行を非表示にするCSSがあること');
assert.ok(css.includes('body.in-battle .app-header'), '戦闘中スマホでヘッダー固定を解除するCSSがあること');
assert.ok(css.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'), 'スマホでユニット＆スキルを2列表示するCSSがあること');
assert.equal(css.includes('-webkit-line-clamp: 2'), false, 'スキル説明文を省略せず全文表示するためクランプが解除されていること');

console.log('✅ ログアコーディオン潰れ防止・見出し短縮・デフォルト閉じ・スマホ高密度UI検証合格');
