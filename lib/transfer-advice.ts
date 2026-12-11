import {
  fetchFPLBootstrap,
  fetchFPLEntry,
  fetchFPLHistory,
  fetchFPLPicks,
  fetchFPLTransfers,
} from './fpl-api';
import { freeTransfersFor, MAX_BANKED_FREE_TRANSFERS } from './free-transfers';
import { squadSellingPrices } from './squad-value';
import { seasonKey } from './analyst';
import { loadFeatureInputs, ReadMemo } from './forecast-inputs';
import { buildFeatures } from './feature-builder';
import { forecast } from './forecast-engine';
import { optimiseTransfers, SquadPlayer } from './transfer-optimizer';
import { getAllMarketPriceAnalyses } from './price-calculator';
import { FPLBootstrap, GameweekForecast, PriceAnalysis } from './types';

/**
 * The forecast + optimiser pipeline for one team, shared by /api/analyst/transfers
 * (the page, behind the session) and /api/brief (the Claude Code brief, behind
 * BRIEF_TOKEN). Both must show the same numbers, so there is one copy of it.
 */

export type Timer = <T>(name: string, run: () => Promise<T> | T) => Promise<T>;
const untimed: Timer = async (_name, run) => run();

export class AdviceError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export interface TransferAdvice {
  bootstrap: FPLBootstrap;
  season: string;
  nextGameweek: number;
  /** The gameweek whose picks are the squad (the latest confirmed one). */
  picksGameweek: number;
  picks: { element: number; position: number; is_captain: boolean; is_vice_captain: boolean; multiplier: number }[];
  /** Tenths of £m. */
  bank: number;
  selling: Map<number, number>;
  freeTransfers: number;
  freeTransfersSource: 'given' | 'history' | 'assumed';
  forecasts: GameweekForecast[];
  history: any;
  result: ReturnType<typeof optimiseTransfers>;
}

export async function buildTransferAdvice(opts: {
  teamId: string;
  horizon: number;
  /** `?freeTransfers=` — wins over the counted bank when given. */
  freeTransfers?: string | null;
  time?: Timer;
  limit?: number;
}): Promise<TransferAdvice> {
  const time = opts.time ?? untimed;
  const { teamId } = opts;
  const bootstrap = await time('bootstrap', () => fetchFPLBootstrap());
  const season = seasonKey(bootstrap);

  const next =
    bootstrap.events.find((e) => e.is_next)?.id ??
    bootstrap.events.find((e) => e.is_current)?.id ??
    1;

  // The most recent confirmed squad. Picks for an upcoming gameweek stay
  // private until its deadline passes.
  const latestPicks = async () => {
    for (let gw = next - 1; gw >= Math.max(1, next - 3); gw--) {
      const p = await fetchFPLPicks(teamId, gw).catch(() => null);
      if (p) return { p, gw };
    }
    return null;
  };

  // One memo for this request: the horizon gameweeks share most of their reads.
  const reads: ReadMemo = new Map();
  const horizonGws: number[] = [];
  for (let gw = next; gw < next + opts.horizon && gw <= 38; gw++) horizonGws.push(gw);

  // None of these depend on each other: the squad, the bank and each
  // gameweek's inputs are fetched together rather than one after another.
  const [latest, entry, transfers, history, inputsByGw] = await Promise.all([
    time('picks', latestPicks),
    time('entry', () => fetchFPLEntry(teamId).catch(() => null)),
    time('transfers', () => fetchFPLTransfers(teamId)),
    time('history', () => fetchFPLHistory(teamId)),
    time('inputs', () =>
      Promise.all(
        horizonGws.map((gw) =>
          loadFeatureInputs(bootstrap, season, gw, { includeElite: false, memo: reads })
        )
      )
    ),
  ]);

  const picks = latest?.p;
  if (!picks?.picks?.length) {
    throw new AdviceError(`No confirmed squad found for team ${teamId} in the last three gameweeks.`, 404);
  }

  const bank = Number((picks as any).entry_history?.bank ?? entry?.last_deadline_bank ?? 0);

  // FPL does not publish banked free transfers; they are counted from the
  // public history (lib/free-transfers.ts). `?freeTransfers=` still overrides,
  // and if the history cannot be read one is assumed — and said so.
  const given = opts.freeTransfers ?? null;
  const counted = Array.isArray(history?.current)
    ? freeTransfersFor({
        history: history.current,
        chips: history.chips ?? [],
        nextGameweek: next,
        pendingTransfers: transfers.filter((t: any) => t.event === next).length,
      })
    : null;
  const freeTransfersSource: 'given' | 'history' | 'assumed' =
    given !== null ? 'given' : counted !== null ? 'history' : 'assumed';
  const freeTransfers = Math.max(
    0,
    Math.min(given !== null ? Number(given) || 0 : counted ?? 1, MAX_BANKED_FREE_TRANSFERS)
  );

  const forecasts: GameweekForecast[] = await time('forecast', () =>
    inputsByGw.map((inputs) =>
      forecast(buildFeatures(inputs, { includeElite: false }), {
        fixtures: inputs.fixtures,
        teams: bootstrap.teams,
        scoring: bootstrap.scoring,
        calibration: inputs.calibration,
      })
    )
  );

  // What a sale actually frees: FPL returns only half of a rise, rounded down.
  // `now_cost` would overstate the budget and suggest swaps that cannot be made.
  const selling = squadSellingPrices(picks.picks, bootstrap.elements, transfers);
  const squad: SquadPlayer[] = picks.picks.map((p) => ({
    elementId: p.element,
    sellingPrice: selling.get(p.element) ?? 0,
  }));

  const priceAnalyses = new Map<number, PriceAnalysis>();
  const analyses = await time('prices', () => getAllMarketPriceAnalyses(bootstrap));
  for (const a of analyses) priceAnalyses.set(a.elementId, a);

  const result = await time('optimise', () =>
    optimiseTransfers(
      { bootstrap, forecasts, squad, bank, freeTransfers, priceAnalyses },
      opts.limit ? { limit: opts.limit } : {}
    )
  );

  return {
    bootstrap,
    season,
    nextGameweek: next,
    picksGameweek: latest!.gw,
    picks: picks.picks as TransferAdvice['picks'],
    bank,
    selling,
    freeTransfers,
    freeTransfersSource,
    forecasts,
    history,
    result,
  };
}
