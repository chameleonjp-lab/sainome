import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rootUrl = new URL('../', import.meta.url);
const html = readFileSync(new URL('index.html', rootUrl), 'utf8');
const css = readFileSync(new URL('css/style.css', rootUrl), 'utf8');
const main = readFileSync(new URL('js/main.js', rootUrl), 'utf8');

test('結果画面に押しやすい共有ボタンと状態表示がある', () => {
  assert.match(html, /id="result-share-button"[^>]*type="button"/);
  assert.match(
    html,
    /id="result-share-status"[^>]*role="status"[^>]*aria-live="polite"/
  );
  assert.match(css, /\.share-button\s*\{[^}]*min-height:\s*52px/s);
});

test('表示中の結果とゲームURLから画像共有し、従来のX共有へフォールバックできる', () => {
  const buildContent = main.match(/function getImageShareContent\(result\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(buildContent);
  assert.match(buildContent, /createResultShareContent\(\{\s*result,/);
  assert.match(buildContent, /pageUrl: SAINOME_GAME_URL/);

  const handler = main.match(/async function handleResultShare\(\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(handler);
  assert.match(handler, /snapshot\.screen !== SCREEN_PHASES\.RESULT\s*\|\| !snapshot\.result/);
  assert.match(handler, /const content = getImageShareContent\(snapshot\.result\);\s*const status = await shareResultImage\(content, shareOnX\);/);
  assert.match(handler, /flow\.getSnapshot\(\)\.result === snapshot\.result/);

  assert.match(main, /const content = getImageShareContent\(snapshot\.result\);\s*prepareResultImage\(\{[\s\S]*?\}, content\);/);
});

test('共有中の連打を止め、すべての結果を画面へ通知する', () => {
  assert.match(main, /resultSharePending/);
  assert.match(main, /resultShareButton\.disabled = pending/);
  assert.match(main, /Xの投稿画面を開きました/);
  assert.match(main, /シェア文をコピーしました/);
  assert.match(main, /共有をキャンセルしました/);
  assert.match(main, /コピーできませんでした/);
});
