import { NextRequest, NextResponse } from 'next/server';
import { isAdminConfigured, ADMIN_NOT_CONFIGURED } from '@/lib/firebase-admin';
import { requireSession } from '@/lib/auth-server';
import { ANALYST_ENABLED, ANALYST_DISABLED_MESSAGE } from '@/lib/analyst';
import { AdviceError, buildTransferAdvice } from '@/lib/transfer-advice';
import { getTelegramConfig } from '@/lib/telegram';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Ranked transfer suggestions for the tracked team.
 *
 * Multi-gameweek by default: a swap that wins this week and loses the next two
 * is not an improvement, and fixture swings are the main reason to act early.
 * Price movement affects only the timing note, never whether a swap is
 * recommended — buying a player because he is about to rise is how you end up
 * with a squad chosen by the crowd.
 */
/**
 * Each step's duration, sent as a `Server-Timing` header so the browser's
 * network panel shows where the time goes. Parallel steps are timed on their
 * own, so they can add up to more than `total`.
 */
function stepTimer() {
  const started = performance.now();
  const steps: string[] = [];
  return {
    async time<T>(name: string, run: () => Promise<T> | T): Promise<T> {
      const s = performance.now();
      try {
        return await run();
      } finally {
        steps.push(`${name};dur=${(performance.now() - s).toFixed(1)}`);
      }
    },
    header: () => [...steps, `total;dur=${(performance.now() - started).toFixed(1)}`].join(', '),
  };
}

export async function GET(req: NextRequest) {
  const timer = stepTimer();
  if (!(await timer.time('auth', () => requireSession()))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!ANALYST_ENABLED) {
    return NextResponse.json({ error: ANALYST_DISABLED_MESSAGE }, { status: 503 });
  }
  if (!isAdminConfigured) {
    return NextResponse.json({ error: ADMIN_NOT_CONFIGURED }, { status: 503 });
  }

  const params = req.nextUrl.searchParams;
  const horizon = Math.min(Math.max(Number(params.get('horizon')) || 3, 1), 6);

  try {
    const teamId = params.get('teamId') || (await getTelegramConfig()).teamId;

    if (!teamId) {
      return NextResponse.json(
        { error: 'No team to advise on. Pass ?teamId= or set the tracked team in alert settings.' },
        { status: 400 }
      );
    }

    const advice = await buildTransferAdvice({
      teamId,
      horizon,
      freeTransfers: params.get('freeTransfers'),
      time: timer.time,
    });
    const { season, result, forecasts, bank, freeTransfers, freeTransfersSource } = advice;
    const next = advice.nextGameweek;

    const res = NextResponse.json({
      season,
      teamId,
      fromGameweek: next,
      horizon: result.horizon,
      bank: bank / 10,
      freeTransfers,
      assumedFreeTransfers: freeTransfersSource === 'assumed',
      freeTransfersSource,
      qualityFlags: forecasts[0]?.qualityFlags ?? [],
      note: result.note,
      unassessed: result.unassessed.map((p) => ({ elementId: p.elementId, name: p.name, teamShort: p.teamShort })),
      suggestions: result.suggestions,
    });
    res.headers.set('Server-Timing', timer.header());
    return res;
  } catch (err: any) {
    if (err instanceof AdviceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err.message || 'Could not build suggestions' }, { status: 500 });
  }
}
