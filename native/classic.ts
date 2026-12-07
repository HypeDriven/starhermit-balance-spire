// The browser build's pure game scripts, unchanged and shared with the Node
// tests: rng, rules, content and session (js/*.js, UMD), evaluated as classic scripts so their globals
// (BSRNG, BSRules, BSContent, BSSession), and the browser build's
// account data as it migrates (js/migrate.js, BSMigrate), are this module's
// exports.
//
// js/session.js keeps its documents in `localStorage` (settings, progress,
// the crash-safe round snapshot): the engine's, over the device's
// starhermit:storage, installed before the script runs. Progress is also the
// game's save (platform.ts), which is the authority; the device copy is its
// cache, as in the browser build.
import { installLocalStorage } from "starhermit:storage";
import { loadClassic } from "starhermit:script";

installLocalStorage();

for (const f of ["js/rng.js", "js/rules.js", "js/content.js", "js/session.js", "js/migrate.js"]) loadClassic(f);

// -- The shapes this client reads -------------------------------------------------
export interface Slab { x: number; z: number; w: number; d: number; perfect?: boolean }
export interface Pending { axis: "x" | "z" | "orbit"; phase: number; spawnTick: number; keystone?: boolean }
export interface Score {
  heightPoints: number; perfectPoints: number; streakPoints: number;
  goalBonus: number; dropBonus: number; timeBonus: number; total: number;
}
export interface Cfg {
  id: string; kind: string; name: string; seed: number; date?: string;
  base: { w: number; d: number }; speed: number; speedRamp: number;
  goalHeight: number; eps: number; dropLimit: number; timeLimitSec: number;
  par: { drops: number; timeSec: number } | null; lives: number;
  mechanics: { undo: boolean; hint: boolean }; endless: boolean;
  theme?: string; intro?: string; mastery?: boolean; index?: number;
  motion?: "orbit"; district?: number; keystoneEvery?: number;
  foundationMu?: { w: number; d: number };
}
export interface State {
  cfg: Cfg; tick: number; slabs: Slab[]; pending: Pending; streak: number; bestStreak: number;
  perfects: number; placed: number; drops: number; misses: number; livesLeft: number;
  score: Score; terminal: { reason: string; won: boolean } | null;
  completedSpires?: Slab[][];
}
export interface RulesEvent {
  type: string; perfect?: boolean; streak?: number; livesLeft?: number;
  axis?: "x" | "z" | "orbit"; side?: number; size?: number; center?: number; level?: number;
  pos?: number; offset?: number; keystone?: boolean; count?: number;
}
export interface Lesson { id: string; title: string; text: string; goal: { event: string; count: number }; cfg: Cfg }
export interface Round {
  cfg: Cfg; mode: string; lesson: Lesson | null; state: State;
  phase: "countdown" | "active" | "paused" | "ended";
  countdownLeft: number; lessonDone: boolean; log: unknown[]; undoStack: unknown[];
}
export interface Results { state: State; stars: number; won: boolean; achievements: string[]; replay: Envelope; eventReward?: boolean }
export interface Envelope {
  cfgId: string; date: string | null; seed: number; contentVersion: number; commands: unknown[];
  result: { score: Score; drops: number; durationSec: number; won: boolean; reason: string };
}
export interface Progress {
  v: 1; stars: number; journeyStars: Record<string, number>; tutorialDone: boolean;
  dailies: Record<string, number>; bestScore: number; bestHeight: number; perfectsTotal: number;
  achievements: Record<string, number>; themeUnlocksSeen: string[];
  cityRecord: TowerRecord | null; chaseRecord: TowerRecord | null;
  cityFootprint: Footprint | null;
  dailyErrands: Record<string, Partial<Record<ErrandId, number>>>;
  weekendStone: boolean; material: { id: string; at: number };
}
export interface Footprint { w: number; d: number; at: number }
export interface TowerRecord { height: number; score: number; slabs: Slab[] }
export interface Material { id: string; color: number | null; glow: number | null; perfects?: number; event?: boolean }
export type ErrandId = "height" | "streak" | "finish";
export interface GameSettings {
  captions: boolean; leftHanded: boolean; holdToDrop: boolean; timingAssist: boolean; haptics: boolean;
  [key: string]: unknown;
}
export interface Theme { id: string; name: string; palette: Record<string, number> }
export interface RngStream { next(): number; int(n: number): number }

interface RulesApi {
  TICKS_PER_SEC: number; MU: number; ORBIT_RADIUS: number;
  height(s: State): number;
  topSlab(s: State): Slab;
  hint(s: State): { window: { startTick: number; endTick: number }; axis: string } | null;
  positionAt(cfg: Cfg, pending: Pending, level: number, tick: number, top: Slab): { x: number; z: number };
  perfectWindow(cfg: Cfg, pending: Pending, level: number, fromTick: number, top?: Slab): { startTick: number; endTick: number } | null;
}
interface ContentApi {
  THEMES: Theme[]; JOURNEY: Cfg[]; CHALLENGES: Cfg[]; PRACTICE: Cfg[]; SCORE_CHASE: Cfg;
  CITY: Cfg; DISTRICT: Cfg; MATERIALS: Material[]; ERRANDS: { id: ErrandId; target: number }[];
  ACHIEVEMENTS: { key: string; name: string; desc: string }[];
  dailyConfig(date: string): Cfg;
  cityConfig(footprint: Footprint | null): Cfg;
  weekendInfo(date: string): { open: boolean; saturday: string; cfg: Cfg };
  utcDateString(nowMs?: number): string;
  tutorialLessons(): Lesson[];
}
type Listener = (a?: unknown, b?: unknown) => void;
interface SessionApi {
  on(evt: string, cb: Listener): void;
  readonly settings: GameSettings;
  saveSettings(): void;
  readonly progress: Progress;
  saveProgress(): void;
  mergeProgress(a: unknown, b: unknown): Progress;
  adoptProgress(p: unknown): boolean;
  DEFAULT_SETTINGS: GameSettings;
  materialUnlocked(item: Material): boolean;
  chooseMaterial(id: string): boolean;
  setClock(fn: () => number): void;
  readonly round: Round | null;
  startRound(cfg: Cfg, opts: { mode: string; lesson?: Lesson | null }): Round;
  startCountdown(fast?: boolean): void;
  skipCountdown(): boolean;
  tickNow(): number;
  update(): void;
  drop(): unknown;
  undo(): boolean;
  hint(): { window: { startTick: number; endTick: number } } | null;
  pause(): void;
  resume(): void;
  resign(): void;
  restart(): Round | null;
  isRanked(): boolean;
  saveSnapshot(): void;
  loadSnapshot(): Round | null;
}
interface RngApi { derive(seed: number, stream: number): RngStream; STREAM_DECOR: number; STREAM_AV: number }

interface MigrateApi {
  GAME_SETTING_KEYS: string[];
  BROWSER_SETTING_KEYS: string[];
  progressFromSave(doc: unknown): Progress | null;
  progressFromBrowserSave(text: string | null): Progress | null;
  saveDoc(progress: Progress): { v: 1; progress: Progress };
  migrateSetting(key: string, value: unknown): boolean | undefined;
}

const g = globalThis as unknown as { BSRules: RulesApi; BSContent: ContentApi; BSSession: SessionApi; BSRNG: RngApi; BSMigrate: MigrateApi };
export const Rules = g.BSRules;
export const Content = g.BSContent;
export const Session = g.BSSession;
export const RNG = g.BSRNG;
export const Migrate = g.BSMigrate;
