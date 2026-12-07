// progress.test.js — the progress merge (BSSession.mergeProgress, run on a
// cloud-save conflict and when the browser build's save is taken over) and
// js/migrate.js: the browser build's cloud save ({ v: 1, progress } as its
// save.json text) and per-player settings keys as the engine client takes them.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Migrate = require('../js/migrate.js');

const ROOT = path.join(__dirname, '..');
const plain = (o) => JSON.parse(JSON.stringify(o));
function session(store = new Map()) {
  const ctx = { console, performance, localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } };
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ['js/rng.js', 'js/rules.js', 'js/content.js', 'js/session.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return { S: ctx.BSSession, store };
}

test('mergeProgress keeps the better value of every record', () => {
  const { S } = session();
  const m = plain(S.mergeProgress(
    { stars: 4, journeyStars: { j01: 1, j02: 3 }, dailies: { '2026-10-01': 50 }, bestScore: 900, perfectsTotal: 10, achievements: { a: 5 }, tutorialDone: true },
    { stars: 3, journeyStars: { j01: 3 }, dailies: { '2026-10-01': 70, '2026-10-02': 10 }, bestScore: 400, perfectsTotal: 40, achievements: { a: 9, b: 1 } }));
  assert.deepEqual(m.journeyStars, { j01: 3, j02: 3 });
  assert.equal(m.stars, 6);
  assert.deepEqual(m.dailies, { '2026-10-01': 70, '2026-10-02': 10 });
  assert.equal(m.bestScore, 900);
  assert.equal(m.perfectsTotal, 40);
  assert.deepEqual(m.achievements, { a: 5, b: 1 });
  assert.equal(m.tutorialDone, true);
});

test('daily goals sync independently and a new date starts empty', () => {
  const { S } = session();
  const m = S.mergeProgress({
    dailyErrands: { '2026-12-02': { height: 6, streak: 1, finish: 0 } }
  }, {
    dailyErrands: { '2026-12-02': { height: 4, streak: 4, finish: 1 }, '2026-12-03': { height: 2 } }
  });
  assert.deepEqual(plain(m.dailyErrands), {
    '2026-12-02': { height: 6, streak: 4, finish: 1 }, '2026-12-03': { height: 2 }
  });
  assert.equal(m.dailyErrands['2026-12-04'], undefined);
});

test('city footprint follows the latest run while silhouettes follow greatest height', () => {
  const { S } = session();
  const tall = { height: 8, score: 300, slabs: [{ w: 901, d: 1220 }] };
  const short = { height: 7, score: 510, slabs: [{ w: 2000, d: 2000 }] };
  const first = { cityRecord: tall, chaseRecord: short, cityFootprint: { w: 901, d: 1220, at: 10 } };
  const second = { cityRecord: short, chaseRecord: tall, cityFootprint: { w: 590, d: 977, at: 11 } };
  const result = plain(S.mergeProgress(first, second));
  assert.deepEqual(result.cityRecord, tall);
  assert.deepEqual(result.chaseRecord, tall);
  assert.deepEqual(result.cityFootprint, second.cityFootprint);
});

test('eligible weekend win unlocks Moonstone and material selection survives reopening', () => {
  const { S, store } = session();
  const C = require('../js/content.js');
  const R = require('../js/rules.js');
  const weekend = C.weekendInfo('2026-12-05').cfg;
  const moonstone = C.MATERIALS.find((item) => item.id === 'moonstone');
  let ms = 0;
  S.setClock(() => ms);
  function finish(spendSpare) {
    S.startRound(weekend, { mode: 'event' });
    S.startCountdown();
    ms += 2251;
    const start = ms;
    S.update();
    assert.equal(S.round.phase, 'active');
    if (spendSpare) {
      const s = S.round.state;
      let missTick = 1;
      while (Math.abs(R.slabPosAt(s.cfg, s.pending, 1, missTick)) < 2050) missTick++;
      ms = start + (missTick + 0.125) * 1000 / 60;
      S.drop();
      assert.equal(S.round.state.misses, 1);
    }
    for (let i = 0; i < weekend.goalHeight && !S.round.state.terminal; i++) {
      const target = R.hint(S.round.state).window.startTick;
      ms = start + (target + 0.125) * 1000 / 60;
      S.drop();
    }
    assert.equal(S.round.state.terminal?.won, true);
  }
  assert.equal(S.chooseMaterial('copper'), false);
  finish(true);
  assert.equal(S.materialUnlocked(moonstone), false);
  assert.equal(S.chooseMaterial('copper'), false);
  finish(false);
  assert.equal(S.chooseMaterial('copper'), true);
  assert.equal(S.materialUnlocked(moonstone), true);
  assert.equal(S.chooseMaterial('moonstone'), true);
  const reopened = session(store).S;
  assert.equal(reopened.progress.material.id, 'moonstone');
  assert.equal(reopened.materialUnlocked(moonstone), true);
});

test('a browser-build cloud save converts; damaged or other documents do not', () => {
  const progress = { v: 1, stars: 5, journeyStars: { j01: 3, j02: 2 }, tutorialDone: true, dailies: {}, bestScore: 610, bestHeight: 9, perfectsTotal: 12, achievements: { 'first-place': 1 }, themeUnlocksSeen: [] };
  assert.deepEqual(Migrate.progressFromBrowserSave(JSON.stringify({ v: 1, progress })), progress);
  assert.equal(Migrate.progressFromBrowserSave(JSON.stringify({ v: 2, progress })), null);
  assert.equal(Migrate.progressFromBrowserSave(JSON.stringify({ v: 1, progress: { stars: 1 } })), null);
  assert.equal(Migrate.progressFromBrowserSave('{not json'), null);
  assert.equal(Migrate.progressFromBrowserSave(null), null);
  // The engine save keeps the same document.
  assert.deepEqual(Migrate.progressFromSave(Migrate.saveDoc(progress)), progress);
  assert.equal(Migrate.progressFromSave(null), null);
});

test('taking over the browser save merges it with the device progress', () => {
  const { S } = session();
  S.progress.journeyStars.j03 = 2; S.progress.stars = 2; S.progress.bestScore = 100;
  const old = Migrate.progressFromBrowserSave(JSON.stringify({ v: 1, progress: { journeyStars: { j01: 3 }, bestScore: 610, achievements: { 'first-perfect': 7 } } }));
  assert.ok(S.adoptProgress(S.mergeProgress(old, S.progress)));
  assert.deepEqual(plain(S.progress.journeyStars), { j01: 3, j03: 2 });
  assert.equal(S.progress.stars, 5);
  assert.equal(S.progress.bestScore, 610);
  assert.deepEqual(plain(S.progress.achievements), { 'first-perfect': 7 });
});

test('browser settings: the game\'s toggles carry over, the runtime-owned ones are dropped', () => {
  for (const k of Migrate.GAME_SETTING_KEYS) {
    assert.equal(Migrate.migrateSetting(k, true), true, k);
    assert.equal(Migrate.migrateSetting(k, false), false, k);
    assert.equal(Migrate.migrateSetting(k, 'yes'), undefined, k);
    assert.ok(Migrate.BROWSER_SETTING_KEYS.includes(k), k);
  }
  for (const k of ['volMusic', 'volEffects', 'volAmbience', 'volVoice', 'graphics', 'reducedMotion', 'highContrast', 'largeText', 'ui.language']) {
    assert.equal(Migrate.migrateSetting(k, true), undefined, k);
    assert.ok(Migrate.BROWSER_SETTING_KEYS.includes(k), k);
  }
  const { S } = session();
  for (const k of Object.keys(S.DEFAULT_SETTINGS)) assert.ok(Migrate.BROWSER_SETTING_KEYS.includes(k), k);
});

test('the session runs on an injected clock', () => {
  const { S } = session();
  let ms = 0;
  S.setClock(() => ms);
  S.startRound(require('../js/content.js').JOURNEY[0], { mode: 'journey' });
  S.startCountdown();
  ms = 2249; S.update();
  assert.equal(S.round.phase, 'countdown');
  ms = 2250; S.update();
  assert.equal(S.round.phase, 'active');
  ms += 1000;
  assert.equal(S.tickNow(), 60);
});
