import { showCursor } from "./cursor.ts";
import { withLanguageRender as __l10nRender } from "./l10n/menu.ts";
// Balance Spire on the StarHermit engine: the entry module (starhermit.txt
// engine.entry), played natively by the StarHermit client and in browsers by
// the engine's web runtime. The rules, content and round runner are the
// browser build's unchanged js/*.js (classic.ts); this module is what
// js/ui.js and js/bootstrap.js did around them — the screen flow (title →
// mode select → setup → countdown → play ↔ paused → results, with settings,
// help and the board), input routing (actions, playfield taps), the HUD
// state, announcements and captions, results and progression, lifecycle —
// with the screens drawn by screens.ts (starhermit:ui) and the spire by
// render.ts (starhermit:scene).
//
// The round clock is the runtime's fixed steps (60 a second, the rules' tick
// rate): ticks advance only while the round is active and the game runs, so
// pausing, a hidden window and a slow frame never move the slab.
import { frame, levelSettings, onFixedUpdate, onQuit, onRender, onResume, onStart, onSuspend, onUpdate, onPreferencesChange, preferences, setFixedRate, setTargetFps } from "starhermit:engine";
import { bindingLabel, onAction, onGesture, primaryPointer, vibrate } from "starhermit:input";
import * as ui from "starhermit:ui";
import { onPlayerChange, onSessionEnded } from "starhermit:platform";
import { Content, RNG, Rules, Session, type Cfg, type Footprint, type Lesson, type Results, type Round, type RulesEvent, type State } from "./classic.ts";
import * as audio from "./audio.ts";
import { t } from "./i18n.ts";
import * as platform from "./platform.ts";
import { lookFor } from "./quality.ts";
import * as render from "./render.ts";
import { drawScreens, loadBackdrop } from "./screens.ts";
import { initStyles } from "./style.ts";

export type ScreenName = "title" | "mode-select" | "setup" | "materials" | "paused" | "results" | "settings" | "help" | "board";
export interface SetupItem { cfg: Cfg; lesson?: Lesson | null; unlocked: boolean; label: string; right: string; current?: boolean }
export interface LbLine { pending?: boolean; posted?: boolean; rank?: number | null }

export const app = {
  /** The open screen; null while playing (the HUD and tray show). */
  screen: "title" as ScreenName | null,
  stack: [] as ScreenName[],
  /** Frame the screen opened on (the action that opened it must not also close it). */
  openedFrame: 0,
  setupMode: "" as string,
  setupItems: [] as SetupItem[],
  setupPage: 0,
  setupPageSize: 8,
  pendingSetup: null as { mode: string; cfg: Cfg } | null,
  results: null as (Results & { localRank: { rank: number; total: number } | null; lb: LbLine | null }) | null,
  boardDate: "",
  caption: null as { text: string; until: number; perfect?: boolean } | null,
  callout: null as { text: string; until: number; kind: "perfect" | "trim" | "miss" } | null,
  resultsRevealAt: 0,
  countdown: "" as string,
  hintLatched: false,
  signedOut: false,
  focusNext: null as string | null,
};
/** Stages a setup page lists: 8, fewer on a short window (screens.ts sets it) so nothing scrolls. */
export const SETUP_PAGE_MAX = 8;

// ------------------------------------------------------------------ the clock
let steps = 0;
let interp = 0;
Session.setClock(() => (steps * 1000) / 60);
/** The round's tick as a float (the fixed steps plus the frame's interpolation), for drawing. */
function tickFloat(round: Round): number {
  const wallBase = (round as unknown as { wallBase: number }).wallBase;
  return Math.max(round.state.tick, (((steps + interp) * 1000) / 60 - wallBase) * 60 / 1000);
}
const now = (): number => frame().time * 1000;

// ------------------------------------------------------------------ helpers
export function stageName(cfg: Cfg | null | undefined): string {
  if (!cfg) return "";
  if (cfg.kind === "journey") return t("j." + cfg.id, null, cfg.name);
  if (cfg.kind === "challenge") return t("ch." + cfg.id, null, cfg.name);
  if (cfg.kind === "practice") return t("pr." + cfg.id, null, cfg.name);
  if (cfg.kind === "score") return t("score.name", null, cfg.name);
  if (cfg.kind === "daily") return t("daily.name", { date: cfg.date ?? "" }, cfg.name);
  if (cfg.kind === "city" || cfg.kind === "event") return t(`spire.name.${cfg.kind === "event" ? "weekend" : cfg.id}`, null, cfg.name);
  return cfg.name || "";
}
function stageIntro(cfg: Cfg): string {
  if (!cfg.intro) return "";
  if (cfg.kind === "journey") return t("ji." + cfg.id, null, cfg.intro);
  if (cfg.kind === "challenge") return t("chi." + cfg.id, null, cfg.intro);
  if (cfg.kind === "score") return t("score.intro", null, cfg.intro);
  if (cfg.kind === "daily") return t("daily.intro", null, cfg.intro);
  if (cfg.kind === "city" || cfg.kind === "event") return t(`spire.intro.${cfg.kind === "event" ? "weekend" : cfg.id}`, null, cfg.intro);
  return cfg.intro;
}
export const lessonTitle = (l: Lesson | null | undefined): string => (l ? t("lt." + l.id, null, l.title) : "");
export const lessonText = (l: Lesson | null | undefined): string => (l ? t("lx." + l.id, null, l.text) : "");
export function achievementName(key: string): string {
  const def = Content.ACHIEVEMENTS.find((a) => a.key === key);
  return def ? t("ach." + key, null, def.name) : key;
}
export const terminalText = (reason: string): string => t("why." + reason, null, reason);
export const today = (): string => Content.utcDateString(Date.now());
export const journeyDone = (): number => Object.keys(Session.progress.journeyStars).filter((k) => (Session.progress.journeyStars[k] ?? 0) > 0).length;
export const footprintText = (size: Pick<Footprint, "w" | "d">): string => `${size.w / 1000} × ${size.d / 1000}`;

/** A key name as the browser build's tray hints and Keyboard card showed it. */
export function keyName(action: string): string {
  const raw = bindingLabel(action, "keyboard");
  if (!raw) return "";
  const named: Record<string, string> = { Space: t("key.Space"), " ": t("key.Space"), Escape: "Esc", NumpadEnter: "Num Enter", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" };
  // Natively the label is the code ("KeyD"), in browsers the key ("d"): one form.
  const first = raw.split(/\s*[,/]\s*|\s+or\s+/)[0]!;
  const n = named[first] ?? first.replace(/^Key/, "").replace(/^Digit/, "");
  return n.length === 1 ? n.toUpperCase() : n;
}

export function announce(msg: string, assertive = false): void {
  if (msg) ui.announce(msg, { politeness: assertive ? "assertive" : "polite" });
}
let shownToast: ui.Toast | null = null;
/** One toast at a time, for 2.6 s, under the HUD in a round: a press still reaches the playfield. Callers announce. */
export function toast(text: string): void {
  shownToast?.dismiss();
  const r = Session.round, inRound = !!r && r.phase !== "ended" && !app.screen, v = ui.viewport!();
  const narrow = v.widthClass === "compact" && !(v.orientation === "landscape" && v.heightClass === "compact");
  shownToast = ui.toast!(text, { duration: 2.6, style: "toast", dismissible: false, announce: false, position: "top", offset: inRound ? (narrow ? 132 : 72) : 0 });
}
function showCaption(text: string): void {
  if (!Session.settings.captions || !text) return;
  const m = /^achievement: (.*)$/.exec(text);
  app.caption = { text: m ? t("cap.achievement", { name: m[1]! }) : t("cap." + text, null, text), until: now() + 1800 };
}
function haptic(ms: number): void { if (Session.settings.haptics) vibrate(ms); }

// ------------------------------------------------------------------ screens
export function showScreen(name: ScreenName | null, push = true): void {
  if (push && app.screen && app.screen !== name) app.stack.push(app.screen);
  app.screen = name;
  app.openedFrame = frame().frame;
  app.focusNext = name ? "first" : null;
  if (!name) ui.setFocus(null);
}
export function back(): void {
  const prev = app.stack.pop() ?? "title";
  app.screen = prev;
  app.openedFrame = frame().frame;
  app.focusNext = "first";
}

export function openModes(): void { audio.unlock(); showScreen("mode-select"); }
export function openHelp(): void { showScreen("help"); }
export function openSettings(): void { showScreen("settings"); }
export function openBoards(): void { app.boardDate = today(); showScreen("board"); }
export function openMaterials(): void {
  render.setTheme(themeFor(Content.JOURNEY[0]!).palette, null);
  showScreen("materials");
}
export function refreshMaterialTheme(): void {
  render.setTheme(themeFor(Content.JOURNEY[0]!).palette, null);
}

export function openSetup(mode: string): void {
  audio.unlock();
  app.setupMode = mode;
  fillSetup(mode, true);
  const previewCfg = app.pendingSetup?.cfg ?? app.setupItems[0]?.cfg;
  if (previewCfg) render.setTheme(themeFor(previewCfg).palette, null);
  showScreen("setup");
}
/** The setup screen's items for a mode; `fresh` also picks the starting page. */
export function fillSetup(mode: string, fresh = false): void {
  app.pendingSetup = null;
  let list: SetupItem[] = [];
  const p = Session.progress;
  if (mode === "journey") {
    list = Content.JOURNEY.map((cfg, i) => {
      const unlocked = i === 0 || (p.journeyStars[Content.JOURNEY[i - 1]!.id] ?? 0) > 0;
      const stars = p.journeyStars[cfg.id] ?? 0;
      return { cfg, unlocked, label: `${i + 1}. ${stageName(cfg)}`, right: "★".repeat(stars) + "☆".repeat(3 - stars), current: unlocked && !stars };
    });
  } else if (mode === "daily") {
    app.pendingSetup = { mode: "daily", cfg: Content.dailyConfig(today()) };
  } else if (mode === "practice") {
    list = Content.PRACTICE.map((cfg) => ({ cfg, unlocked: true, label: stageName(cfg), right: cfg.endless ? t("setup.endless") : t("setup.goal", { n: cfg.goalHeight }) }));
  } else if (mode === "challenge") {
    list = Content.CHALLENGES.map((cfg) => ({
      cfg, unlocked: true, label: stageName(cfg),
      right: [
        cfg.goalHeight ? t("setup.goal", { n: cfg.goalHeight }) : "",
        cfg.dropLimit ? t("setup.drops", { n: cfg.dropLimit }) : "",
        cfg.timeLimitSec ? t("setup.secs", { n: cfg.timeLimitSec }) : "",
      ].filter(Boolean).join(" · "),
    }));
  } else if (mode === "score") {
    app.pendingSetup = { mode: "score", cfg: Content.SCORE_CHASE };
  } else if (mode === "city") {
    list = [
      { cfg: Content.CITY, unlocked: true, label: t("spire.fresh"), right: footprintText({ w: 2000, d: 2000 }) },
      { cfg: Content.cityConfig(p.cityFootprint), unlocked: !!p.cityFootprint, label: t("spire.continue"), right: p.cityFootprint ? footprintText(p.cityFootprint) : "" },
      { cfg: Content.DISTRICT, unlocked: true, label: stageName(Content.DISTRICT), right: t("setup.goal", { n: Content.DISTRICT.goalHeight }) },
    ];
  } else if (mode === "event") {
    const weekend = Content.weekendInfo(today());
    if (weekend.open) app.pendingSetup = { mode, cfg: weekend.cfg };
  } else if (mode === "learn") {
    list = Content.tutorialLessons().map((lesson) => ({ cfg: lesson.cfg, lesson, unlocked: true, label: lessonTitle(lesson), right: "" }));
  }
  app.setupItems = list;
  if (fresh) {
    const cur = list.findIndex((item) => item.current);
    app.setupPage = cur > 0 ? Math.floor(cur / app.setupPageSize) : 0;
  }
}
export function setupHeading(mode: string): string {
  return ({ journey: t("journey"), daily: t("daily"), practice: t("mode.practice"), challenge: t("mode.challenge"), score: t("mode.score"), learn: t("learn"), city: t("spire.name.city"), event: t("spire.name.weekend") } as Record<string, string>)[mode] ?? t("setup.title");
}
export function setupInfo(mode: string): string {
  if (mode === "daily") {
    const cfg = app.pendingSetup?.cfg ?? Content.dailyConfig(today());
    return t("setup.daily", {
      seed: cfg.seed, goal: cfg.goalHeight, date: cfg.date ?? today(),
      drops: cfg.dropLimit ? t("setup.dailyDrops", { n: cfg.dropLimit }) : "",
      clock: cfg.timeLimitSec ? t("setup.dailyClock", { n: cfg.timeLimitSec }) : "",
    });
  }
  if (mode === "city") return stageIntro(Content.CITY);
  if (mode === "event") {
    const weekend = Content.weekendInfo(today());
    return weekend.open ? stageIntro(weekend.cfg) : t("spire.weekend.closed", { date: weekend.saturday });
  }
  return t("setup." + mode);
}

function themeFor(cfg: Cfg): { palette: Record<string, number> } {
  const theme = Content.THEMES.find((th) => th.id === (cfg.theme || "dawn")) ?? Content.THEMES[0]!;
  const stone = Content.MATERIALS.find((item) => item.id === Session.progress.material.id && Session.materialUnlocked(item));
  return stone?.color == null || stone.glow == null ? theme : { palette: { ...theme.palette, stone: stone.color, glow: stone.glow } };
}

function setupScene(cfg: Cfg): void {
  const p = Session.progress;
  const ghost = cfg.kind === "score" ? p.chaseRecord : cfg.id === Content.CITY.id ? p.cityRecord : null;
  render.setComparison(ghost);
  render.setTheme(themeFor(cfg).palette, RNG.derive(cfg.seed, RNG.STREAM_DECOR));
}

export function commitStart(setup: { mode: string; cfg: Cfg; lesson?: Lesson | null }): void {
  audio.unlock();
  Session.startRound(setup.cfg, { mode: setup.mode, lesson: setup.lesson ?? null });
  setupScene(setup.cfg);
  Session.startCountdown();
  app.stack = [];
  showScreen(null, false);
  app.results = null;
  app.resultsRevealAt = 0;
  app.callout = null;
  app.hintLatched = false;
  app.countdown = "";
  if (setup.lesson || setup.cfg.intro) announce(setup.lesson ? lessonText(setup.lesson) : stageIntro(setup.cfg), true);
  if (setup.lesson) toast(lessonTitle(setup.lesson) + " — " + lessonText(setup.lesson));
  else if (setup.cfg.intro) toast(stageIntro(setup.cfg));
}

export function nextJourneyLevel(): Cfg | null {
  const r = Session.round;
  if (!r || r.mode !== "journey") return null;
  const idx = Content.JOURNEY.findIndex((c) => c.id === r.cfg.id);
  return idx >= 0 && idx < Content.JOURNEY.length - 1 ? Content.JOURNEY[idx + 1]! : null;
}

export function restartRound(): void {
  const r = Session.round;
  if (!r) return;
  Session.restart();
  setupScene(r.cfg);
  Session.startCountdown(true);
  app.stack = [];
  app.results = null;
  app.resultsRevealAt = 0;
  app.callout = null;
  app.hintLatched = false;
  app.countdown = "";
  showScreen(null, false);
}
export function leaveRound(): void { Session.resign(); /* the results screen opens via onResults */ }
export function replayTutorial(): void {
  Session.progress.tutorialDone = false;
  Session.saveProgress();
  openSetup("learn");
}

// ------------------------------------------------------------------ play
let holdTimer: ReturnType<typeof setTimeout> | null = null;
export function doDrop(): void {
  const r = Session.round;
  if (!r || r.phase !== "active") return;
  audio.unlock();
  if (Session.settings.holdToDrop) {
    if (holdTimer) return;
    holdTimer = setTimeout(() => { holdTimer = null; Session.drop(); audio.event("ack"); }, 180);
    return;
  }
  Session.drop();
  audio.event("ack");
}
export function doHint(): void {
  const h = Session.hint();
  if (!h) return;
  app.hintLatched = !app.hintLatched;
  if (app.hintLatched) {
    audio.event("hint");
    announce(t("an.hint"));
  }
}
export function doUndo(): void { if (Session.undo()) audio.event("undo"); }
export function roundHasHint(): boolean { return !!Session.round?.cfg.mechanics.hint; }
export function roundHasUndo(): boolean { return !!Session.round?.cfg.mechanics.undo && !Session.isRanked(); }
export function canHint(): boolean { return roundHasHint(); }
export function canUndo(): boolean { return roundHasUndo() && (Session.round?.undoStack?.length ?? 0) > 0; }

export function pauseGame(): void {
  const r = Session.round;
  if (!r || r.phase !== "active") return;
  Session.pause();
  audio.event("pause");
  showScreen("paused", false);
  app.stack = [];
}
export function resumeGame(): void {
  Session.resume();
  app.stack = [];
  showScreen(null, false);
}
function refocusCamera(): void {
  const r = Session.round;
  if (!r) return;
  render.syncState(r.state, 0);
  announce(t("an.camera"));
}

/** Perfect-window band: the timing-assist setting shows it where the ruleset allows hints; a hint flashes it. */
function updateAssist(): void {
  const r = Session.round;
  const active = !!(r && r.phase === "active" && !r.state.terminal && r.cfg.mechanics.hint);
  const pulsing = active && app.hintLatched;
  render.setHintVisible(active && (Session.settings.timingAssist || pulsing), pulsing);
}

/** The concise board model the browser build's screen-reader mirror held. */
function mirror(state: State): string {
  const top = Rules.topSlab(state);
  return t("mirror", {
    h: Rules.height(state), goal: state.cfg.goalHeight || t("mirror.unlimited"),
    axis: state.pending.axis === "orbit" ? t("spire.orbit") : state.pending.axis.toUpperCase(),
    w: footprintText(top), score: state.score.total,
  });
}

// ------------------------------------------------------------------ session events
Session.on("phase", (phase) => {
  if (phase === "active") {
    app.countdown = "";
    audio.event("go");
    announce(t("an.go"));
  }
});
Session.on("countdown", (left) => {
  const n = left as number;
  app.countdown = n > 0 ? String(n) : t("count.go");
  audio.event("count", n);
});
Session.on("state", (s, evs) => {
  const state = s as State;
  const events = evs as RulesEvent[];
  app.hintLatched = false;
  render.syncState(state, 0);
  render.playEvents(events);
  audio.setMusicIntensity(state.streak);
  let polite = "";
  for (const e of events) {
    if (e.type === "place") {
      if (e.perfect) {
        audio.event("perfect");
        app.caption = null; // unified in the eye-level golden callout above the spire
        const pts = 35 + 5 * Math.max(0, state.streak - 1);
        app.callout = { text: `${t("an.perfect", { n: state.streak })} · +${pts}`, until: now() + 1200, kind: "perfect" };
      } else if (!events.some((event) => event.type === "trim")) {
        audio.event("place");
      }
      haptic(e.perfect ? 30 : 12);
      polite = e.perfect ? t("an.perfect", { n: state.streak }) : t("an.placed", { n: Rules.height(state) });
    } else if (e.type === "trim") {
      if (events.find((event) => event.type === "trim") === e) {
        audio.event("trim");
        app.caption = null; // avoid duplicate top callout + bottom caption on trims
        const top = Rules.topSlab(state);
        const kept = e.axis === "z" ? top.d : top.w;
        const orig = kept + (e.size ?? 0);
        const pct = orig > 0 ? Math.max(1, Math.min(99, Math.round((kept / orig) * 100))) : 0;
        const label = t("cap.overhang trimmed");
        const cap = label ? label[0]!.toUpperCase() + label.slice(1) : "";
        app.callout = { text: pct > 0 ? `${cap} · ${pct}%` : cap, until: now() + 900, kind: "trim" };
      }
    } else if (e.type === "miss") {
      audio.event("miss");
      app.caption = null;
      const message = e.keystone && (e.livesLeft ?? 0) > 0 ? t("spire.keystone.miss") : t("an.missed");
      app.callout = { text: message, until: now() + 1200, kind: "miss" };
      announce(message + ((e.livesLeft ?? 0) > 0 ? t("an.spare", { n: e.livesLeft! }) : ""), true);
      haptic(60);
    } else if (e.type === "district") {
      polite = t("spire.district.handoff", { n: e.count!, size: footprintText(Rules.topSlab(state)) });
      toast(polite);
    } else if (e.type === "undo") {
      app.callout = null;
      polite = t("an.undone");
    }
  }
  if (!state.terminal) announce([polite, mirror(state)].filter(Boolean).join(" "));
});
Session.on("invalid", (reason) => {
  announce(t("invalid", { reason: t("reason." + String(reason), null, String(reason)) }));
  audio.event("ack");
});
Session.on("lesson-done", (lesson) => {
  const l = lesson as Lesson;
  toast(t("toast.lesson", { name: lessonTitle(l) }));
  announce(t("an.lesson", { name: lessonTitle(l) }));
  audio.event("lesson");
  Session.progress.tutorialDone = true;
  Session.saveProgress();
});
Session.on("achievement", (key) => {
  const k = String(key);
  if (!Content.ACHIEVEMENTS.some((a) => a.key === k)) return;
  toast(t("toast.achievement", { name: achievementName(k) }));
  audio.event("achievement", achievementName(k));
});
Session.on("results", (res) => {
  const r = res as Results;
  const s = r.state;
  app.results = { ...r, localRank: null, lb: null };
  shownToast?.dismiss();
  shownToast = null;
  audio.event(r.won ? "win" : "lose");
  app.caption = null; // end-of-round callout + results screen carry the message cleanly
  app.hintLatched = false;
  render.setHintVisible(false);
  const headline = resultsHeadline();
  announce(headline + t("an.total", { n: s.score.total }), true);
  app.stack = [];
  if (s.terminal?.reason === "resigned") {
    app.resultsRevealAt = 0;
    showScreen("results", false);
  } else {
    // Brief settle beat so the player watches the missed slab fall or the win shockwave expand.
    if (r.won) app.callout = { text: t("res.stands").trim(), until: now() + 700, kind: "perfect" };
    app.resultsRevealAt = now() + 550;
  }
  if (Session.isRanked()) {
    app.results.localRank = platform.recordRanked(Session.round!.mode, r.replay);
    // Signed in, the total also goes to the StarHermit high-score board.
    if (platform.signedIn()) {
      const mine = app.results;
      mine.lb = { pending: true };
      void platform.postLeaderboard(s.score.total).then((lb) => { mine.lb = lb; });
    }
  }
});
export function resultsHeadline(): string {
  const r = app.results;
  if (!r) return "";
  const s = r.state;
  return (r.won ? t("res.stands") : t("res.fell", { why: terminalText(s.terminal?.reason ?? "") })) +
    t("res.height", { h: Rules.height(s) + (s.cfg.goalHeight ? " / " + s.cfg.goalHeight : "") }) +
    (r.stars ? " · " + "★".repeat(r.stars) : "");
}
audio.setOnCaption(showCaption);

// ------------------------------------------------------------------ input
onAction((e) => {
  if (!e.pressed || ui.capturingKeys()) return;
  const r = Session.round;
  const active = !!r && r.phase === "active";
  const paused = !!r && r.phase === "paused";
  switch (e.action) {
    case "drop":
      // Only while playing with no screen open, so it never fires from a focused menu button.
      if (active && !app.screen) { if (ui.focused()) ui.setFocus(null); doDrop(); }
      else if (r?.phase === "countdown" && !app.screen) Session.skipCountdown();
      break;
    case "pause":
      if (active) pauseGame();
      else if (paused && frame().frame !== app.openedFrame) resumeGame();
      break;
    case "back":
      if (frame().frame === app.openedFrame) break;
      if (active) pauseGame();
      else if (paused && app.screen === "paused") resumeGame();
      else if (app.screen === "results") { app.stack = ["title"]; showScreen("mode-select", false); }
      else if (app.screen === "settings" || app.screen === "help" || app.screen === "board" || app.screen === "setup" || app.screen === "mode-select" || app.screen === "materials") back();
      break;
    case "undo":
      if (active) doUndo();
      break;
    case "hint":
      if (active) doHint();
      break;
    case "camera":
      refocusCamera();
      break;
    case "restart":
      if (r && (active || paused || app.screen === "results")) restartRound();
      break;
  }
});

// Playfield taps drop the slab (under 500 ms and 24 px of travel). The engine
// leaves out presses the UI takes and the pointer platforms move with a finger.
onGesture!((e) => {
  if (app.screen || ui.pointerOver()) return;
  if (e.type === "tap") {
    if (Session.round?.phase === "countdown") Session.skipCountdown();
    else doDrop();
  }
}, { slop: 24 });

// ------------------------------------------------------------------ boot and lifecycle
let lookKey = "";
function applyLook(): void {
  const f = frame();
  const key = f.level;
  if (key === lookKey) return;
  lookKey = key;
  render.applyLook(lookFor(levelSettings(f.level)));
}

/** The game's frame cap (host API 1.49 setTargetFps, set only on a change): 30 on the title (its
 * backdrop covers the spire) and on phone levels (quantum to cellular) under a finger, where even
 * 33 ms frames beat 33/50 ms jitter; none otherwise. The engine sets it aside while its menus are
 * open, and the player's frame-rate limit still applies. */
let frameCap = -1;
function capFrames(): void {
  const cap = app.screen === "title" || (frame().levelIndex <= 3 && primaryPointer() === "coarse") ? 30 : 0;
  if (cap === frameCap) return;
  frameCap = cap;
  setTargetFps(cap || null);
}

onStart(() => {
  showCursor();
  setFixedRate(60);
  initStyles();
  platform.initPlatform();
  audio.loadSfx();
  audio.setCaptions(Session.settings.captions);
  render.setReducedMotion(preferences().reducedMotion);
  applyLook();
  render.setTheme(Content.THEMES[0]!.palette, null);
  loadBackdrop();
  // Resume an interrupted round (the last safe snapshot), paused.
  const resumed = Session.loadSnapshot();
  if (resumed) {
    setupScene(resumed.cfg);
    render.syncState(resumed.state, 0);
    toast(t("toast.restored"));
    showScreen("paused", false);
  } else showScreen("title", false);
});
onPreferencesChange((p) => render.setReducedMotion(p.reducedMotion));
platform.onSettingsChange(() => audio.setCaptions(Session.settings.captions));
platform.onProgressMerged(() => { if (app.screen === "setup") fillSetup(app.setupMode); });
onSessionEnded(() => { app.signedOut = true; toast(t("starhermit.signedOut")); });
onPlayerChange((p) => { if (p) app.signedOut = false; });
onSuspend(() => {
  // Backgrounding pauses the round and keeps a snapshot.
  if (Session.round?.phase === "active") pauseGame();
  Session.saveSnapshot();
  platform.flush();
});
onResume(() => { /* stays paused; Resume continues */ });
onQuit(() => { Session.saveSnapshot(); });

onFixedUpdate(() => {
  steps++;
  Session.update(); // countdown + time-limit watchdog
});
let frameDt = 0;
onUpdate((dt) => {
  frameDt = dt;
  applyLook();
  capFrames();
  audio.update();
  const t0 = now();
  if (app.caption && t0 > app.caption.until) app.caption = null;
  if (app.callout && t0 > app.callout.until) app.callout = null;
  if (app.resultsRevealAt && t0 >= app.resultsRevealAt) {
    app.resultsRevealAt = 0;
    if (app.results && !app.screen) showScreen("results", false);
  }
});
onRender(__l10nRender((alpha) => {
  interp = alpha;
  const r = Session.round;
  const showSpire = !!r && !!r.state && (
    !app.screen || app.screen === "paused" || app.screen === "results" ||
    (r.phase === "paused" && (app.screen === "settings" || app.screen === "help"))
  );
  if (showSpire) {
    const a = r.phase === "active" ? Math.max(0, tickFloat(r) - r.state.tick) : 0;
    render.syncState(r.state, a);
  } else if (app.screen === "materials") {
    render.showMaterialPreview();
  } else render.clearRound();
  updateAssist();
  render.frame(frameDt);
  drawScreens();
}));

// localization-runtime:menu
import { installLanguageMenu as __installLanguageMenu } from "./l10n/menu.ts";
__installLanguageMenu(false);
