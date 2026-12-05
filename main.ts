// Undervisited Radar — offline forecaster for Roblox breakout snapshots.
//
// For every *.in snapshot in MAKEFUN_INPUT_DIR (default /input) this
// program writes a ranked shortlist of at most ten game ids to
// MAKEFUN_OUTPUT_DIR/<id>.out (default /output).
//
// Scoring: a logistic model fitted on the kit's twelve practice weeks.
// Every eligible game (fewer than 25,000 visits) is scored from its
// 14-day visit history — robust trend, recent level, spike resistance,
// fan loyalty, session length, age and headroom to the breakout line —
// plus two platform signals measured on the snapshot's established
// games, which reveal whether the week is quiet, normal, viral or dead.
// The acceptance bar moves with the platform: a falling platform means
// almost nothing breaks out, so the bar is high (0.60); a flat one uses
// the quiet bar (0.18); a rising one uses the viral bar (0.05).
//
// False-alarm defences (the failure mode on quiet weeks, where the old
// 0.10 bar let five weak games through for a score of zero):
//   1. the quiet-week bar is raised from 0.10 to 0.18;
//   2. trajectory-clearance guard: a pick's robust 30-day projection
//      must at least double its current visits, and its last three
//      days must be fairly consistent (min/max >= 0.4), so one-day
//      spikes and fading games never get picked. (An absolute 100,000
//      line was tried first and thrown out: it rejected genuine small
//      breakouts whose takeoff comes after the snapshot, and a 0.5
//      consistency bar rejected fast accelerators like the example's
//      g114, whose last three days run 610, 900, 1300.)
//
// Deterministic throughout: no clock, no randomness, no network.
// Two runs on the same input produce byte-identical output.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const VISIT_CAP = 25000;
const BREAKOUT_LINE = 100000;
const HORIZON_DAYS = 30;
const MAX_PICKS = 10;

const BAR_DEAD = 0.6;
const BAR_QUIET = 0.18;
const BAR_VIRAL = 0.05;

const GUARD_GROWTH = 2;
const GUARD_SUSTAIN = 0.4;

// Standardisation (MU, SD) and weights (BETA; index 0 is the intercept)
// for the 17 features, in order:
//   logMed3, logLast1, trend7, trendNz, sustain, logSpike, favShare,
//   sessionMin, logVisits, logAge, nzDays, gap, platGrowth, platLevel,
//   logProjection, logMed3*trend7, favShare*trend7.
const MU = [4.568441, 4.727516, 0.090136, 0.007059, 0.650468, 1.049143, 0.052467, 13.89871, 8.060291, 3.651685, 11.931613, 3.477665, -0.003159, 6.005031, 9.553745, 0.566856, 0.004738];
const SD = [1.663157, 1.571009, 0.326351, 0.077374, 0.238177, 1.729048, 0.029847, 7.748136, 1.31499, 1.480906, 4.02776, 1.695271, 0.131969, 0.182412, 1.904458, 2.020686, 0.01903];
const BETA = [-6.12317, -0.657581, 1.795645, -0.406548, 0.717853, 0.54948, -0.041683, 0.378996, 0.397422, 0.337646, -0.915795, 0.127468, 0.748386, 0.81253, -0.180182, 1.106555, 0.009447, 0.090981];

type GameRow = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function mid(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[h] : (s[h - 1] + s[h]) / 2;
}

function avg(xs: number[]): number {
  if (xs.length === 0) return 0;
  let t = 0;
  for (const v of xs) t += v;
  return t / xs.length;
}

function clampNum(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

// Theil-Sen slope: median of all pairwise slopes, so one wild day
// cannot drag the trend.
function robustSlope(ys: number[]): number {
  const slopes: number[] = [];
  for (let i = 0; i < ys.length; i++) {
    for (let j = i + 1; j < ys.length; j++) {
      slopes.push((ys[j] - ys[i]) / (j - i));
    }
  }
  return mid(slopes);
}

// Platform signals from the established games (25k+ visits): their
// median week-over-week log growth and their median recent level.
// A viral week lifts the whole platform; a dead week drags it down.
function platformSignals(games: GameRow[]): { growth: number; level: number } {
  const growths: number[] = [];
  const levels: number[] = [];
  for (const g of games) {
    if (g.visits < VISIT_CAP) continue;
    const d = g.daily_visits ?? [];
    if (d.length === 0) continue;
    growths.push(Math.log((avg(d.slice(-7)) + 1) / (avg(d.slice(0, 7)) + 1)));
    levels.push(Math.log1p(avg(d.slice(-3))));
  }
  if (growths.length === 0) return { growth: 0, level: 0 };
  return { growth: mid(growths), level: mid(levels) };
}

type ScoredGame = {
  id: string;
  p: number;
  clearsLine: boolean;
  steady: boolean;
};

function scoreGame(g: GameRow, plat: { growth: number; level: number }): ScoredGame {
  const d = g.daily_visits ?? [];
  const tail7 = d.slice(-7);
  const tail3 = d.slice(-3);
  const logTail7 = tail7.map((x) => Math.log(x + 1));
  const trend7 = robustSlope(logTail7);
  const live = d.filter((x) => x > 0);
  const trendNz = live.length >= 3 ? robustSlope(live.map((x) => Math.log(x + 1))) : 0;
  const med3 = mid(tail3);
  const lo3 = tail3.length === 0 ? 0 : Math.min(...tail3);
  const hi3 = tail3.length === 0 ? 0 : Math.max(...tail3);
  const sustain = hi3 > 0 ? lo3 / hi3 : 0;
  const spike = Math.max(...tail7, 0) / Math.max(1, mid(tail7));
  const favShare = g.favorites / Math.max(1, g.visits);
  const need = (BREAKOUT_LINE - g.visits) / HORIZON_DAYS;
  // Robust 30-day projection: recent level carried forward at the
  // robust trend, with daily growth clipped so a noisy week cannot
  // explode the forecast.
  const dailyFactor = Math.exp(clampNum(trend7, -0.05, 0.15));
  let projected = g.visits;
  let step = med3;
  for (let k = 0; k < HORIZON_DAYS; k++) {
    step *= dailyFactor;
    projected += step;
  }
  const logMed3 = Math.log1p(med3);
  const feats = [
    logMed3,
    Math.log1p(d.length === 0 ? 0 : d[d.length - 1]),
    trend7,
    trendNz,
    sustain,
    Math.log(spike),
    favShare,
    g.avg_session_min,
    Math.log1p(g.visits),
    Math.log1p(g.days_since_release),
    live.length,
    Math.log((need + 1) / (med3 + 1)),
    plat.growth,
    plat.level,
    Math.log1p(projected),
    logMed3 * trend7,
    favShare * trend7,
  ];
  let z = BETA[0];
  for (let i = 0; i < feats.length; i++) {
    z += BETA[i + 1] * ((feats[i] - MU[i]) / SD[i]);
  }
  return {
    id: g.id,
    p: 1 / (1 + Math.exp(-z)),
    clearsLine: projected >= GUARD_GROWTH * g.visits,
    steady: sustain >= GUARD_SUSTAIN,
  };
}

function rankGames(snapshot: { games?: GameRow[] }): string[] {
  const games = snapshot.games ?? [];
  const plat = platformSignals(games);
  const bar = plat.growth < -0.12 ? BAR_DEAD : plat.growth < 0.05 ? BAR_QUIET : BAR_VIRAL;
  const scored: ScoredGame[] = [];
  for (const g of games) {
    if (typeof g.id !== "string") continue;
    if (g.visits >= VISIT_CAP) continue;
    if (!Array.isArray(g.daily_visits)) continue;
    scored.push(scoreGame(g, plat));
  }
  scored.sort((a, b) => (b.p - a.p) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const picks: string[] = [];
  for (const s of scored) {
    if (picks.length >= MAX_PICKS) break;
    if (s.p < bar) break;
    // Trajectory-clearance guard: the pick must at least double on its
    // own trajectory, and its recent days must be fairly consistent
    // rather than one spike.
    if (!s.clearsLine || !s.steady) continue;
    picks.push(s.id);
  }
  return picks;
}

// Clear the output directory by deleting its children only. The
// directory itself is never removed: on the grader it is a mount point.
function clearOutDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

function main(): void {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  clearOutDir(outDir);
  let files: string[] = [];
  try {
    files = readdirSync(inDir).filter((f) => f.endsWith(".in")).sort();
  } catch {
    return;
  }
  for (const file of files) {
    const id = basename(file, ".in");
    let ranked: string[] = [];
    try {
      const snap = JSON.parse(readFileSync(join(inDir, file), "utf8"));
      ranked = rankGames(snap);
    } catch {
      ranked = [];
    }
    writeFileSync(join(outDir, `${id}.out`), `${JSON.stringify({ ranked })}\n`);
  }
}

main();
