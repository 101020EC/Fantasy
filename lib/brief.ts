/**
 * Shapes the forecast + optimiser output into the compact JSON that
 * `npm run brief` turns into docs/gw/gw<N>-brief.md for Claude Code to read
 * (docs/plan-ai-strategy-2026-12.md, D4).
 *
 * Pure and Firebase-free so it can be tested. Every number in here comes from
 * the engine; nothing is invented for the reader.
 */

export const BRIEF_CANDIDATES_PER_POSITION = 10;
const POS = ['', 'GK', 'DEF', 'MID', 'FWD'];
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The configured token, with the stray whitespace a dashboard paste tends to add
 * (a trailing newline made production refuse the right token on 2026-12-11).
 */
export function cleanToken(token: string | undefined): string {
  return (token ?? '').trim().replace(/^BRIEF_TOKEN=/, '').replace(/^["']|["']$/g, '');
}

/**
 * A short, non-reversible tag of a token, so the script and the server can be
 * compared in a 401 without either side printing the token itself.
 */
export async function tokenTag(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest).slice(0, 3), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Bearer check for /api/brief. No configured token → always refused. */
export function briefAuthorised(header: string | null, rawToken: string | undefined): boolean {
  const token = cleanToken(rawToken);
  if (!token || token.length < 16 || !header) return false;
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (given.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= given.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

interface Element {
  id: number;
  web_name: string;
  team: number;
  element_type: number;
  now_cost: number;
  selected_by_percent: string;
  status: string;
  chance_of_playing_next_round: number | null;
  news: string;
}

interface Prediction {
  xPts: number;
  floor: number;
  ceiling: number;
  minutesProb: number;
  confidence: number;
}

export interface BriefInput {
  teamId: string;
  season: string;
  nextGameweek: number;
  picksGameweek: number;
  elements: Element[];
  teams: { id: number; short_name: string }[];
  forecasts: { gameweek: number; qualityFlags: string[]; predictions: Record<string, Prediction> }[];
  picks: { element: number; position: number; is_captain: boolean; is_vice_captain: boolean }[];
  selling: Map<number, number>;
  bank: number;
  freeTransfers: number;
  freeTransfersSource: string;
  suggestions: {
    out: { elementId: number; name: string };
    in: { elementId: number; name: string };
    gain: number;
    netGain: number;
    costsHit: boolean;
    bankAfter: number;
    reason: string;
  }[];
  note?: string;
  elite: {
    sourceGameweek: number;
    availableManagerCount: number;
    fields: string[];
    players: Record<string, number[]>;
    chips: Record<string, number>;
  } | null;
}

export interface BriefPlayer {
  id: number;
  name: string;
  team: string;
  pos: string;
  /** £m; for squad players the selling price, for candidates the buying price. */
  price: number;
  /** One per horizon gameweek, nearest first. */
  xPts: number[];
  total: number;
  floor: number;
  ceiling: number;
  minutesProb: number;
  confidence: number;
  ownership: number;
  /** % of the Elite Cohort owning / captaining; null when not captured. */
  eliteOwn: number | null;
  eliteCaptain: number | null;
  status: string;
  chance: number | null;
  news: string;
}

export function shapeBrief(input: BriefInput) {
  const teamShort = new Map(input.teams.map((t) => [t.id, t.short_name]));
  const elite = input.elite;
  const ownIdx = elite ? elite.fields.indexOf('owned') : -1;
  const capIdx = elite ? elite.fields.indexOf('captained') : -1;
  const denom = elite?.availableManagerCount ?? 0;
  const pct = (id: number, idx: number) => {
    if (!elite || idx < 0 || denom <= 0) return null;
    const row = elite.players[String(id)];
    return round1(((row?.[idx] ?? 0) / denom) * 100);
  };

  const player = (el: Element, price: number): BriefPlayer => {
    const preds = input.forecasts.map((f) => f.predictions[String(el.id)]);
    const xPts = preds.map((p) => round1(p?.xPts ?? 0));
    const first = preds[0];
    return {
      id: el.id,
      name: el.web_name,
      team: teamShort.get(el.team) ?? '?',
      pos: POS[el.element_type] ?? '?',
      price: price / 10,
      xPts,
      total: round1(xPts.reduce((a, b) => a + b, 0)),
      floor: round1(first?.floor ?? 0),
      ceiling: round1(first?.ceiling ?? 0),
      minutesProb: round1((first?.minutesProb ?? 0) * 100) / 100,
      confidence: round1((first?.confidence ?? 0) * 100) / 100,
      ownership: Number(el.selected_by_percent) || 0,
      eliteOwn: pct(el.id, ownIdx),
      eliteCaptain: pct(el.id, capIdx),
      status: el.status,
      chance: el.chance_of_playing_next_round,
      news: el.news || '',
    };
  };

  const byId = new Map(input.elements.map((e) => [e.id, e]));
  const squadIds = new Set(input.picks.map((p) => p.element));
  const squad = input.picks
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((p) => {
      const el = byId.get(p.element);
      if (!el) return null;
      return {
        slot: p.position,
        captain: p.is_captain,
        vice: p.is_vice_captain,
        ...player(el, input.selling.get(el.id) ?? el.now_cost),
      };
    })
    .filter(Boolean);

  const candidates: Record<string, BriefPlayer[]> = {};
  for (let t = 1; t <= 4; t++) {
    candidates[POS[t]] = input.elements
      .filter((e) => e.element_type === t && !squadIds.has(e.id))
      .map((e) => player(e, e.now_cost))
      .filter((p) => p.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, BRIEF_CANDIDATES_PER_POSITION);
  }

  return {
    teamId: input.teamId,
    season: input.season,
    nextGameweek: input.nextGameweek,
    squadFromGameweek: input.picksGameweek,
    horizon: input.forecasts.map((f) => f.gameweek),
    source: 'forecast-engine' as const,
    qualityFlags: input.forecasts[0]?.qualityFlags ?? [],
    bank: input.bank / 10,
    freeTransfers: input.freeTransfers,
    freeTransfersSource: input.freeTransfersSource,
    squad,
    candidates,
    suggestions: input.suggestions.map((s) => ({
      out: s.out.name,
      in: s.in.name,
      gain: round1(s.gain),
      netGain: round1(s.netGain),
      costsHit: s.costsHit,
      bankAfter: s.bankAfter,
      reason: s.reason,
    })),
    note: input.note ?? null,
    elite: elite
      ? { fromGameweek: elite.sourceGameweek, managers: elite.availableManagerCount, chips: elite.chips }
      : null,
  };
}

export type Brief = ReturnType<typeof shapeBrief>;
