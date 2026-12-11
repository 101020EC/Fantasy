import { NextRequest, NextResponse } from 'next/server';
import { isAdminConfigured, ADMIN_NOT_CONFIGURED } from '@/lib/firebase-admin';
import { ANALYST_ENABLED, ANALYST_DISABLED_MESSAGE } from '@/lib/analyst';
import { AdviceError, buildTransferAdvice } from '@/lib/transfer-advice';
import { readEliteDerived } from '@/lib/analyst-store';
import { getTelegramConfig } from '@/lib/telegram';
import { briefAuthorised, cleanToken, shapeBrief, tokenTag } from '@/lib/brief';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * The weekly brief for Claude Code (`npm run brief`, `/fpl-gw`).
 *
 * Read-only: no writes, no LLM call. Guarded by its own BRIEF_TOKEN rather than
 * the session cookie (a script has none) or CRON_SECRET (which can trigger
 * writes). middleware.ts lets /api/brief through to this check.
 */
export async function GET(req: NextRequest) {
  const configured = cleanToken(process.env.BRIEF_TOKEN);
  if (!configured) {
    return NextResponse.json({ error: 'BRIEF_TOKEN is not configured' }, { status: 503 });
  }
  if (!briefAuthorised(req.headers.get('authorization'), process.env.BRIEF_TOKEN)) {
    // Length and a 6-hex SHA-256 tag only: enough to tell which side is wrong,
    // nothing that helps guess a 48-hex token.
    return NextResponse.json(
      { error: 'Unauthorized', server: { length: configured.length, tag: await tokenTag(configured) } },
      { status: 401 }
    );
  }
  if (!ANALYST_ENABLED) {
    return NextResponse.json({ error: ANALYST_DISABLED_MESSAGE }, { status: 503 });
  }
  if (!isAdminConfigured) {
    return NextResponse.json({ error: ADMIN_NOT_CONFIGURED }, { status: 503 });
  }

  const params = req.nextUrl.searchParams;
  const horizon = Math.min(Math.max(Number(params.get('horizon')) || 5, 1), 6);

  try {
    const teamId = params.get('teamId') || (await getTelegramConfig()).teamId;
    if (!teamId || isNaN(Number(teamId))) {
      return NextResponse.json({ error: 'No team: pass ?teamId= or set it in alert settings.' }, { status: 400 });
    }

    const advice = await buildTransferAdvice({
      teamId,
      horizon,
      freeTransfers: params.get('freeTransfers'),
      limit: 10,
    });

    // The latest captured cohort week; a gap is reported as null, never 0%.
    const elite = await readEliteDerived(advice.season, advice.nextGameweek - 1).catch(() => null);

    const brief = shapeBrief({
      teamId,
      season: advice.season,
      nextGameweek: advice.nextGameweek,
      picksGameweek: advice.picksGameweek,
      elements: advice.bootstrap.elements as any,
      teams: advice.bootstrap.teams,
      forecasts: advice.forecasts,
      picks: advice.picks,
      selling: advice.selling,
      bank: advice.bank,
      freeTransfers: advice.freeTransfers,
      freeTransfersSource: advice.freeTransfersSource,
      suggestions: advice.result.suggestions,
      note: advice.result.note,
      elite,
    });
    return NextResponse.json(brief, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err: any) {
    if (err instanceof AdviceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err.message || 'Could not build the brief' }, { status: 500 });
  }
}
