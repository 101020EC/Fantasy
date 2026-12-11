#!/usr/bin/env node
/**
 * npm run brief [-- --team <id>] — writes docs/gw/gw<N>-brief.md for /fpl-gw.
 *
 * Engine numbers come from production /api/brief (BRIEF_TOKEN in .env.local,
 * docs/plan-ai-strategy-2026-12.md D4). Everything else is the public FPL API:
 * rank, the rank-100k line, chips left, fixtures, double/blank weeks.
 *
 * Without a token (or if /api/brief fails) it falls back to a ROUGH public-data
 * projection and says so at the top of the brief — never silently.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { freeTransfersFor } from '../lib/free-transfers.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FPL = 'https://fantasy.premierleague.com/api';
const TARGET_RANK = 100_000;
const HORIZON = 5;

function env() {
  const out = { ...process.env };
  const file = join(ROOT, '.env.local');
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && out[m[1]] === undefined) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function get(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fanta-brief', ...headers } });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${res.status} ${url.replace(/\?.*/, '')} ${body.slice(0, 200)}`);
  }
  return res.json();
}

// ── Rough fallback: the GW15 hand projection (D2), kept only for when the engine is unreachable.
const FDR_FACTOR = { 1: 1.25, 2: 1.18, 3: 1.0, 4: 0.85, 5: 0.72 };
function roughBrief(bs, fixtures, picks, gws, teamId, next) {
  const teamShort = new Map(bs.teams.map((t) => [t.id, t.short_name]));
  const played = bs.events.filter((e) => e.finished).length || 1;
  const proj = (e) => {
    if (['i', 's', 'u', 'n'].includes(e.status)) return gws.map(() => 0);
    const chance = e.chance_of_playing_next_round == null ? 1 : e.chance_of_playing_next_round / 100;
    const mins = Math.min(1, e.minutes / (played * 85));
    const rate = 0.5 * Number(e.form) + 0.5 * Number(e.points_per_game);
    return gws.map((gw, i) => {
      const fs = fixtures.filter((f) => f.event === gw && (f.team_h === e.team || f.team_a === e.team));
      const s = fs.reduce((sum, f) => {
        const home = f.team_h === e.team;
        return sum + rate * FDR_FACTOR[home ? f.team_h_difficulty : f.team_a_difficulty] * (home ? 1.05 : 0.95);
      }, 0);
      return Math.round(s * mins * (i === 0 ? chance : Math.max(chance, 0.9)) * 10) / 10;
    });
  };
  const POS = ['', 'GK', 'DEF', 'MID', 'FWD'];
  const player = (e) => {
    const xPts = proj(e);
    return {
      id: e.id, name: e.web_name, team: teamShort.get(e.team), pos: POS[e.element_type],
      price: e.now_cost / 10, xPts, total: Math.round(xPts.reduce((a, b) => a + b, 0) * 10) / 10,
      floor: null, ceiling: null, minutesProb: null, ownership: Number(e.selected_by_percent),
      eliteOwn: null, eliteCaptain: null, status: e.status, chance: e.chance_of_playing_next_round, news: e.news,
    };
  };
  const byId = new Map(bs.elements.map((e) => [e.id, e]));
  const ids = new Set(picks.picks.map((p) => p.element));
  const candidates = {};
  for (let t = 1; t <= 4; t++) {
    candidates[POS[t]] = bs.elements
      .filter((e) => e.element_type === t && !ids.has(e.id))
      .map(player).sort((a, b) => b.total - a.total).slice(0, 10);
  }
  return {
    teamId, nextGameweek: next, horizon: gws, source: 'ROUGH',
    bank: picks.entry_history.bank / 10, freeTransfers: null, freeTransfersSource: 'unknown',
    squad: picks.picks.map((p) => ({
      slot: p.position, captain: p.is_captain, vice: p.is_vice_captain,
      ...player(byId.get(p.element)), price: byId.get(p.element).now_cost / 10,
    })),
    candidates, suggestions: [], note: null, elite: null, qualityFlags: [],
  };
}

const fmt = (n, d = 1) => (n == null ? '–' : Number(n).toFixed(d));

async function main() {
  const e = env();
  const base = (e.BRIEF_URL || 'https://fantasy-tau-drab.vercel.app').replace(/\/$/, '');
  let teamId = arg('team') || e.FPL_TEAM_ID;

  const [bs, fixtures] = await Promise.all([get(`${FPL}/bootstrap-static/`), get(`${FPL}/fixtures/`)]);
  const nextEv = bs.events.find((x) => x.is_next) ?? bs.events.find((x) => x.is_current);
  const next = nextEv.id;
  const gws = [];
  for (let g = next; g < next + HORIZON && g <= 38; g++) gws.push(g);

  let brief = null;
  let engineError = null;
  if (e.BRIEF_TOKEN) {
    try {
      const q = new URLSearchParams({ horizon: String(HORIZON), ...(teamId ? { teamId } : {}) });
      brief = await get(`${base}/api/brief?${q}`, { Authorization: `Bearer ${e.BRIEF_TOKEN}` });
      teamId = brief.teamId;
    } catch (err) {
      engineError = err.message;
      if (/^401 /.test(err.message)) {
        const local = e.BRIEF_TOKEN.trim();
        const tag = createHash('sha256').update(local).digest('hex').slice(0, 6);
        engineError += ` — local token: length ${local.length}, tag ${tag}. The server values above must match; if not, re-paste BRIEF_TOKEN in Vercel and redeploy.`;
      }
    }
  } else {
    engineError = 'BRIEF_TOKEN is not set in .env.local';
  }
  if (!teamId) {
    throw new Error(
      `No team id: pass --team <id> or set FPL_TEAM_ID in .env.local` +
        (engineError ? `\n(the engine was not used either: ${engineError})` : '')
    );
  }

  const [history, entry] = await Promise.all([
    get(`${FPL}/entry/${teamId}/history/`),
    get(`${FPL}/entry/${teamId}/`),
  ]);
  const lastGw = history.current.at(-1)?.event ?? next - 1;
  if (!brief) {
    const picks = await get(`${FPL}/entry/${teamId}/event/${lastGw}/picks/`);
    const transfers = await get(`${FPL}/entry/${teamId}/transfers/`);
    brief = roughBrief(bs, fixtures, picks, gws, teamId, next);
    brief.freeTransfers = freeTransfersFor({
      history: history.current,
      chips: history.chips,
      nextGameweek: next,
      pendingTransfers: transfers.filter((t) => t.event === next).length,
    });
    brief.freeTransfersSource = 'history';
  }

  // The rank-100k line: overall league page holding that rank.
  let line = null;
  try {
    const page = Math.ceil(TARGET_RANK / 50);
    const st = await get(`${FPL}/leagues-classic/314/standings/?page_standings=${page}`);
    const r = st.standings.results;
    line = r.reduce((best, x) => (Math.abs(x.rank - TARGET_RANK) < Math.abs(best.rank - TARGET_RANK) ? x : best), r[0]);
  } catch { /* reported as unknown */ }

  // Chips still playable, with the gameweek each expires after.
  const chipsLeft = bs.chips
    .filter((c) => c.stop_event >= next)
    .filter((c) => !history.chips.some((u) => u.name === c.name && u.event >= c.start_event && u.event <= c.stop_event))
    .map((c) => `${c.name} (GW ${Math.max(c.start_event, next)}–${c.stop_event})`);

  // Fixtures per team over the horizon; doubles and blanks.
  const teamShort = new Map(bs.teams.map((t) => [t.id, t.short_name]));
  const shortToId = new Map(bs.teams.map((t) => [t.short_name, t.id]));
  const fixStr = (teamId_, gw) => {
    const fs = fixtures.filter((f) => f.event === gw && (f.team_h === teamId_ || f.team_a === teamId_));
    if (!fs.length) return 'BLANK';
    return fs.map((f) => (f.team_h === teamId_
      ? `${teamShort.get(f.team_a)}(H)${f.team_h_difficulty}`
      : `${teamShort.get(f.team_h).toLowerCase()}(a)${f.team_a_difficulty}`)).join('+');
  };
  const specials = gws.map((gw) => {
    const count = new Map();
    fixtures.filter((f) => f.event === gw).forEach((f) => [f.team_h, f.team_a].forEach((t) => count.set(t, (count.get(t) ?? 0) + 1)));
    const dgw = [...count].filter(([, n]) => n > 1).map(([t]) => teamShort.get(t));
    const blank = bs.teams.filter((t) => !count.has(t.id)).map((t) => t.short_name);
    return `GW ${gw}: double ${dgw.join(', ') || '–'}; blank ${blank.join(', ') || '–'}`;
  });

  const cur = history.current.at(-1);
  const recent = history.current.slice(-6);
  const avg = new Map(bs.events.map((x) => [x.id, x.average_entry_score]));
  const deadline = new Date(nextEv.deadline_time);
  const bkk = deadline.toLocaleString('en-GB', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short' });

  const row = (p, extra = '') =>
    `| ${extra}${p.name} | ${p.team} ${p.pos} | ${fmt(p.price)} | ${p.xPts.map((x) => fmt(x)).join(' / ')} | **${fmt(p.total)}** | ${p.floor == null ? '–' : `${fmt(p.floor)}–${fmt(p.ceiling)}`} | ${p.minutesProb == null ? '–' : Math.round(p.minutesProb * 100) + '%'} | ${fmt(p.ownership)}% | ${p.eliteOwn == null ? '–' : p.eliteOwn + '%'} | ${gws.map((g) => fixStr(shortToId.get(p.team), g)).join(' ')} | ${p.status !== 'a' || p.news ? `${p.status} ${p.chance ?? ''} ${p.news}`.trim() : ''} |`;
  const head = `| Player | Team | £ | xPts ${gws.map((g) => 'GW' + g).join(' / ')} | Σ | floor–ceil (next) | mins | own | elite own | fixtures | flags |\n|---|---|---|---|---|---|---|---|---|---|---|`;

  const out = [];
  out.push(`# GW ${next} brief — ${entry.name} (${teamId})`, '');
  out.push(`Generated ${new Date().toISOString()} by \`npm run brief\`. Deadline **${bkk} Bangkok** (${nextEv.deadline_time}).`, '');
  if (brief.source === 'ROUGH') {
    out.push(`> ⚠️ **ROUGH PROJECTION — not the forecast-engine.** ${engineError}. Numbers are ½ form + ½ PPG × fixture factor; treat as a hint only.`, '');
  } else {
    out.push(`Source: forecast-engine via ${base}/api/brief (quality flags: ${brief.qualityFlags.join(', ') || 'none'}).`, '');
  }

  out.push('## Standing', '');
  out.push(`- After GW ${cur.event}: **${cur.total_points} pts**, overall rank **${cur.overall_rank?.toLocaleString()}**.`);
  if (line) out.push(`- Rank ${line.rank.toLocaleString()} has **${line.total} pts** → gap **${line.total - cur.total_points}** with ${38 - cur.event} GWs left (${((line.total - cur.total_points) / Math.max(1, 38 - cur.event)).toFixed(1)} pts/GW).`);
  else out.push('- Rank-100k line: could not be read.');
  out.push(`- Last ${recent.length} GWs (you / average): ${recent.map((r) => `GW${r.event} ${r.points}/${avg.get(r.event)}${r.event_transfers_cost ? ` (−${r.event_transfers_cost})` : ''}`).join(', ')}.`);
  out.push(`- Bench points last ${recent.length}: ${recent.map((r) => r.points_on_bench).join(', ')}.`);
  out.push(`- Bank £${fmt(brief.bank)}m · free transfers **${brief.freeTransfers ?? '?'}** (${brief.freeTransfersSource}).`);
  out.push(`- Chips left: ${chipsLeft.join(', ') || 'none'}. Used: ${history.chips.map((c) => `${c.name} GW${c.event}`).join(', ') || 'none'}.`);
  out.push('');
  out.push('## Double / blank gameweeks in the horizon', '', ...specials.map((s) => `- ${s}`), '');

  out.push(`## Squad (as of GW ${brief.squadFromGameweek ?? lastGw}; C = captain, V = vice, slots 12–15 bench)`, '', head);
  for (const p of brief.squad) out.push(row(p, `${p.slot}${p.captain ? ' C' : p.vice ? ' V' : ''} `));
  out.push('');

  if (brief.suggestions?.length) {
    out.push('## Optimiser single swaps (engine, over the horizon)', '');
    for (const s of brief.suggestions) out.push(`- ${s.out} → **${s.in}**: +${fmt(s.gain)} (${s.costsHit ? `net ${fmt(s.netGain)} after −4` : 'free'}), bank after £${fmt(s.bankAfter)}m. ${s.reason}`);
    out.push('');
  }
  if (brief.note) out.push(`Optimiser note: ${brief.note}`, '');

  out.push('## Top candidates by position (not in squad)', '');
  for (const [pos, list] of Object.entries(brief.candidates)) {
    out.push(`### ${pos}`, '', head, ...list.map((p) => row(p)), '');
  }
  if (brief.elite) {
    out.push(`Elite Cohort: ${brief.elite.managers} managers captured at GW ${brief.elite.fromGameweek}; chips played: ${Object.entries(brief.elite.chips).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`, '');
  }

  const dir = join(ROOT, 'docs', 'gw');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `gw${next}-brief.md`);
  writeFileSync(file, out.join('\n') + '\n');
  console.log(`${brief.source === 'ROUGH' ? 'ROUGH ' : ''}brief → ${file}`);
  if (engineError) console.warn(`engine not used: ${engineError}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
