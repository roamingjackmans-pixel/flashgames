// The weekly planner's tool: fills, checks and uploads FlashGames day plans. Plans are secret until their day, so
// plan files live outside git (C:\Users\<you>\.flashgames\plans\) and go straight to the server.
//
//   node tools/plans.mjs list                     what the server has planned (and how many played each day)
//   node tools/plans.mjs check  <plans.json>      fill each plan from the games' live flash.json and check it
//   node tools/plans.mjs upload <plans.json>      check, then upload
//   node tools/plans.mjs mods   [game]            the modifiers each game publishes right now
//
// Options: --local (the dev server on :3031 with key "dev-admin", flash.json from the dev mirror on :5177),
//          --server <url>, --site <url> (where flash.json is read, default https://josephjackman.com).
// The admin key comes from FG_ADMIN_TOKEN or %USERPROFILE%\.flashgames\admin-token.
//
// A plan file is a JSON array (or { "plans": [...] }) of short plans, one per day, each with the day's two runs:
//   { "date": "2026-11-30",
//     "long":  { "game": "dungeonjoe", "mods": ["glass", "turbo"], "title": "…", "blurb": "…",
//                "params": { … optional … }, "seed": 123 (optional, random if left out) },
//     "short": { "game": "nixies", "mods": ["…", "…"], "title": "…", "blurb": "…" } }
// "long" is the 15-minute run, "short" the 5-minute run; they must be different games. (The old one-game shape,
// { "date", "game", "mods", "title", ... }, is a day with only a 15-minute run.)
// `check` turns each into the full plan the server stores (game name, tagline, goal, scoring, path, maxScore,
// and every modifier's name and text, all taken from the game's flash.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = args[i + 1];
  args.splice(i, v && !v.startsWith('--') ? 2 : 1);
  return v && !v.startsWith('--') ? v : true;
};
const local = !!flag('local');
const SERVER = String(flag('server') || (local ? 'http://localhost:3031' : 'https://shoallhell.fly.dev')).replace(/\/$/, '');
const SITE = String(flag('site') || (local ? 'http://localhost:5177' : 'https://josephjackman.com')).replace(/\/$/, '');
const [command, file] = args;

function adminKey() {
  if (local) return process.env.FG_ADMIN_TOKEN || 'dev-admin';
  if (process.env.FG_ADMIN_TOKEN) return process.env.FG_ADMIN_TOKEN;
  const f = path.join(os.homedir(), '.flashgames', 'admin-token');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  throw new Error(`No admin key: set FG_ADMIN_TOKEN or put it in ${f}`);
}

async function admin(method, p, body) {
  const r = await fetch(`${SERVER}/games/shoallhell/api${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Flash-Admin': adminKey() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${data.error || ''}`);
  return data;
}

const rotation = JSON.parse(fs.readFileSync(path.join(here, '..', 'rotation.json'), 'utf8'));
const inRotation = (id) => rotation.games.find((g) => g.id === id);

const flashCache = new Map();
async function flashJson(id) {
  if (flashCache.has(id)) return flashCache.get(id);
  const g = inRotation(id);
  const p = g?.path || `/games/${id}/`;
  const url = `${SITE}${p}flash.json?t=${Date.now()}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${id}: no flash.json at ${url} (${r.status}). Is the game's FlashGames mode deployed?`);
  const j = await r.json();
  flashCache.set(id, { ...j, path: p });
  return flashCache.get(id);
}

function readPlans(f) {
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  return Array.isArray(raw) ? raw : raw.plans;
}

const RUNS = ['long', 'short'];
const RUN_TAG = { long: '15 min', short: '5 min' };
const RUN_LIMIT = { long: 900, short: 300 };
const gameId = (r) => (typeof r?.game === 'string' ? r.game : r?.game?.id);
/** a short plan's runs as [id, run] pairs; the old one-game shape is a 15-minute run only */
const runsOf = (p) => (p.long || p.short ? RUNS.filter((k) => p[k]).map((k) => [k, p[k]]) : [['long', p]]);
const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** one run of a day -> the run the server stores, with its problems */
async function fillRun(where, ev, run, problems, warnings) {
  const id = gameId(run);
  if (!inRotation(id)) problems.push(`${where}: "${id}" is not in rotation.json`);
  let fj;
  try {
    fj = await flashJson(id);
  } catch (e) {
    problems.push(`${where}: ${e.message}`);
    return null;
  }
  // a game whose runs can't fit in 5 minutes lists the lengths it can do ("limits": [900])
  if (Array.isArray(fj.limits) && !fj.limits.includes(RUN_LIMIT[ev])) problems.push(`${where}: ${id} doesn't do ${RUN_TAG[ev]} runs (its flash.json limits: ${fj.limits.join(', ')})`);
  const mods = (run.mods || []).map((m) => (typeof m === 'string' ? m : m.id));
  const [min, max] = fj.pick || [2, 3];
  if (!mods.length) problems.push(`${where}: no modifiers`);
  else if (mods.length < min || mods.length > max) warnings.push(`${where}: ${mods.length} modifiers (${id} suggests ${min}-${max})`);
  const byId = new Map(fj.modifiers.map((m) => [m.id, m]));
  for (const m of mods) if (!byId.has(m)) problems.push(`${where}: ${id} has no modifier "${m}" live`);
  for (const a of mods)
    for (const b of mods) {
      if (a >= b) continue;
      if (byId.get(a)?.excludes?.includes(b) || byId.get(b)?.excludes?.includes(a)) problems.push(`${where}: "${a}" and "${b}" exclude each other`);
    }
  if (new Set(mods).size !== mods.length) problems.push(`${where}: a modifier twice`);
  if (!run.title) problems.push(`${where}: no title`);
  return {
    id: ev,
    title: run.title,
    blurb: run.blurb || '',
    game: { id, name: fj.name, tagline: fj.tagline || '', goal: fj.goal || '', scoring: fj.scoring || '', path: fj.path, maxScore: fj.maxScore || 1e9 },
    mods: mods.map((m) => ({ id: m, name: byId.get(m)?.name || m, text: byId.get(m)?.text || '' })),
    ...(run.params ? { params: run.params } : {}),
    ...(run.seed != null ? { seed: run.seed } : {}),
  };
}

/** short plans -> full plans, with every problem found */
async function fill(short) {
  const problems = [];
  const warnings = [];
  const full = [];
  const sorted = [...short].sort((a, b) => (a.date < b.date ? -1 : 1));
  const gamesOn = new Map(sorted.map((p) => [p.date, runsOf(p).map(([, r]) => gameId(r))]));
  for (const [i, p] of sorted.entries()) {
    const day = p.date || `plan ${i + 1}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date || '')) problems.push(`${day}: bad date`);
    const runs = runsOf(p);
    if (!runs.some(([k]) => k === 'short')) warnings.push(`${day}: no 5-minute run (a day should have both)`);
    if (!runs.some(([k]) => k === 'long')) warnings.push(`${day}: no 15-minute run (a day should have both)`);
    const ids = runs.map(([, r]) => gameId(r));
    if (new Set(ids).size !== ids.length) problems.push(`${day}: the 15- and 5-minute runs are the same game (${ids[0]})`);
    // the day before, if this file plans it (the file can skip days, or hold days a week apart)
    for (const id of new Set(ids)) if ((gamesOn.get(dayBefore(p.date)) || []).includes(id)) warnings.push(`${day}: ${id} two days running`);
    const events = [];
    for (const [ev, run] of runs) {
      const e = await fillRun(`${day} ${RUN_TAG[ev]}`, ev, run, problems, warnings);
      if (e) events.push(e);
    }
    full.push({ date: p.date, events });
  }
  return { full, problems, warnings };
}

async function main() {
  if (command === 'list') {
    const r = await admin('GET', '/fg/admin/plans');
    console.log(`Today (US Central): ${r.today}`);
    for (const p of r.plans) {
      // (a server from before two runs a day lists one game per day)
      const events = p.events || [{ id: 'long', game: p.game, mods: p.mods, title: p.title, players: p.players, runs: p.runs, top: p.top }];
      events.forEach((e, i) =>
        console.log(`${i ? ' '.repeat(10) : p.date}  ${RUN_TAG[e.id].padEnd(6)} ${String(e.game).padEnd(15)} ${(e.mods || []).join(', ').padEnd(34)} ${p.encore ? `(encore of ${p.encore}) ` : ''}${e.title}  · ${e.players} played, ${e.runs} runs${e.top != null ? `, top ${e.top}` : ''}`),
      );
    }
    return;
  }
  if (command === 'mods') {
    const ids = file ? [file] : rotation.games.map((g) => g.id);
    for (const id of ids) {
      try {
        const j = await flashJson(id);
        console.log(`\n${id} (${j.name}): pick ${JSON.stringify(j.pick)}, ${j.modifiers.length} modifiers`);
        for (const m of j.modifiers) console.log(`  ${m.id.padEnd(16)} ${m.name}: ${m.text}${m.excludes?.length ? `  [excludes ${m.excludes.join(', ')}]` : ''}`);
      } catch (e) {
        console.log(`\n${id}: ${e.message}`);
      }
    }
    return;
  }
  if (command === 'check' || command === 'upload') {
    if (!file) throw new Error(`usage: node tools/plans.mjs ${command} <plans.json>`);
    const { full, problems, warnings } = await fill(readPlans(file));
    for (const w of warnings) console.log(`warning: ${w}`);
    for (const p of problems) console.log(`PROBLEM: ${p}`);
    if (problems.length) process.exit(1);
    for (const p of full) for (const e of p.events) console.log(`ok ${p.date}  ${RUN_TAG[e.id].padEnd(6)} ${e.game.id.padEnd(15)} ${e.mods.map((m) => m.name).join(' + ')}  "${e.title}"`);
    if (command === 'check') return;
    const r = await admin('PUT', '/fg/admin/plans', { plans: full });
    console.log(`uploaded: ${r.stored.join(', ') || 'nothing'}`);
    for (const x of r.refused) console.log(`REFUSED ${x.date}: ${x.error}`);
    if (r.refused.length) process.exit(1);
    return;
  }
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(0, 22).join('\n'));
  process.exit(command ? 1 : 0);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
