# AI season strategy — grill 2026-12-11

Goal (user): use AI to plan strategy and finish the season inside the **top 100,000**.
Constraint (user): no new paid API key — use Claude (Claude Code / claude.ai) reading the data
on demand, one session at a time.

## Facts at the start (public FPL API, entry 2792350, after GW 14)

- 807 pts, overall rank **1,731,255**. Rank 100,000 ≈ **895 pts** → gap **88 pts**, 24 GWs left
  (≈ +3.7 pts/GW above the 100k pace, every week).
- Season so far: strong start (GW5 278k), slide from GW7 (avg GW7–13 ≈ 45, below the field in
  GW10–13). 0 hits taken all season. Bench points 5–17 per week (GW14: 16 left on the bench).
- Chips used: **Wildcard 1 only (GW3)**. Unused first-half chips: **Free Hit, Bench Boost,
  Triple Captain** — these expire at the half-season cut-off (check `chips[].stop_event`); not
  using them is points thrown away. Second-half set (WC, FH, BB, TC) still to come.
- Bank £1.7m, team value £103.6m.
- Next deadline: **GW15, 2026-12-12 13:30Z (20:30 Bangkok)**; GW16 2026-12-19 11:00Z.
- History: 2023/24 finished 77,508 — top-100k has been done before.

## What exists in the app already

- `lib/forecast-engine.ts` — numeric xPts per player (backtested); `lib/transfer-optimizer.ts`
  — single-swap suggestions; `lib/free-transfers.ts` — banked FTs; Elite Cohort (~20 ex-top-1k
  managers tracked); `lib/analysis.ts` — LLM prose layer, built but OFF (no key) — Q11 parked.
- Design rule kept from Q11: **numbers come from code, the LLM explains and plans** — never asks
  the model what a player will score.

## Decisions

**D1 · Channel = Claude Code (user, 2026-12-11).** A repo script (`npm run brief`) pulls the
public FPL data and runs the app's own engines (forecast, optimiser, free transfers, Elite
Cohort), writes one compact brief file; a `/fpl-gw` skill makes Claude read it plus last week's
plan file and produce this week's plan. No API key; subscription only. A copy-for-claude.ai
button (option B) may come later on the same script.

Verified: first-half chips **stop at GW 19** (`chips[].stop_event`), so FH + BB + TC must all be
played in GW 15–19 — 5 gameweeks for 3 chips.

**D2 · GW 15 first, tooling after (user: "วิเคราะห์ GW15 และต่อจนถึง GW19").** Production
`/analyst` needs the app password, which Claude does not type, so this round uses a rough
public-data projection (now the ROUGH fallback inside `scripts/brief.mjs`): per-match rate = ½ form + ½ points-per-
game, × fixture factor (FDR 2/3/4/5 → 1.18/1.00/0.85/0.72, home +5%), × minutes share, × chance
of playing. Heuristic, **not** the backtested forecast-engine — the brief script must replace it.

No double or blank gameweeks in GW 15–19 (checked fixtures), so the chips are played for
fixtures and form only. **1** free transfer for GW 15 — confirmed in the FPL app by the user.
`freeTransfersFor` had said 2: it added one in the Wildcard week; fixed 2026-12-11 (a chip
week neither spends nor adds).

### Draft plan GW 15–19 (5-GW projection in brackets)

| GW | Transfer (1 FT) | Captain | Chip |
|---|---|---|---|
| 15 | N.Jackson (12.9) → **McBurnie** HUL £5.6 (29.1) + Rogers (19.2) → **Barnes** NEW £6.4 (32.0) | Wirtz (LEE home) | — |
| 16 | bench fix (Egan / Calafiori) | Haaland (HUL home) | **Triple Captain** |
| 17 | Egan → Ajer BRE £4.6 or Calafiori → Hill BOU (bench for BB) | best of week | — |
| 18 | per week | per week | **Free Hit** |
| 19 | per week | Wirtz (COV home) | **Bench Boost** |

Weak spots in the squad: N.Jackson, Rogers (£8.0 on the bench), Calafiori, Egan. Raya
(18.7) vs Kinsky (20.4) is level — the model alone does not justify dropping Raya.

**D3 · Risk = medium (user, 2026-12-11).** About half of captaincy / chip points should come
from players under ~35% ownership (GW 15 captain Wirtz 34%, McBurnie 3%, Barnes 22%). A −4 hit
only when the projection gains ≥ +6 over the next 3 GWs. The brief must show ownership (overall
and Elite Cohort) next to every projection so this rule can be applied.

**D4 · Engine numbers via a read-only `/api/brief` on production (user, 2026-12-11).** Guarded by
its own `BRIEF_TOKEN` (Bearer), not `CRON_SECRET` and not the app password; returns the stored
forecast (xPts/floor/ceiling/minutes prob, next 5 GWs), the optimiser's suggestions with banked
free transfers, and Elite Cohort ownership for the entry. Read-only: no writes, no LLM call.
The local `npm run brief` fetches it, adds public FPL data (squad, selling prices, chips left,
fixtures, ownership, news) and writes `docs/gw/gw<N>-brief.md`. The user sets `BRIEF_TOKEN` in
Vercel and `.env.local`. Option B (prod service account on the Mac) rejected — reopens F-8.

**D5 · Weekly loop = manual `/fpl-gw` with a review first (user, 2026-12-11).** The T−24h
Telegram summary gains a line "run /fpl-gw". `/fpl-gw` runs `npm run brief`, reads this week's
brief, last week's `docs/gw/gw<N-1>-plan.md` and the actual result, writes a **review**
(projected vs actual, captain right/wrong, gap to rank 100k) and then this week's plan
(transfers, captain, XI/bench order, chip) to `docs/gw/gw<N>-plan.md`. The user makes the moves in
the FPL app; Claude never edits the team. No scheduled/unattended run.

## Build order — LIVE 2026-12-11 (1187d52, 133fe53, cdbf001)

1. B1 `/api/brief` + `BRIEF_TOKEN` (tests; read-only) → deploy; user sets the token.
2. B2 `npm run brief` → `docs/gw/gw<N>-brief.md`; the hand script is retired; its model lives on as the ROUGH fallback.
3. B3 `/fpl-gw` skill (project `.claude/skills/fpl-gw/`), using D3 risk rules.
4. B4 one line in the T−24h Telegram message.
Target: ready before the GW 16 deadline (2026-12-19 11:00Z = 18:00 Bangkok).

Status 2026-12-11: B1–B4 written; tsc, 51 tests (5 new in `tests/brief.test.mjs`), build clean.
- B1: `lib/transfer-advice.ts` now holds the forecast + optimiser pipeline used by both
  `/api/analyst/transfers` and `/api/brief` (one copy, same numbers). `/api/brief` is in
  middleware `PUBLIC_PATHS` and checks `BRIEF_TOKEN` itself (≥16 chars, constant-time).
  Local check on `fanta-verify`: no/wrong bearer → 401, right one → 200 in <1 s. Local numbers
  are dev-Firestore (flags `no_player_history`, `uncalibrated`) and mean nothing.
- B2: `npm run brief [-- --team <id>]`; falls back to the ROUGH model with a banner when the
  engine is unreachable (verified: production 401 before deploy → ROUGH). Free transfers in the
  fallback come from `lib/free-transfers.ts` (imported as .ts).
- B3: skill at `~/.claude/skills/fpl-gw/SKILL.md` (user level — sessions start in
  `~/Documents/Developer/Claude`, not this repo).
- B4: `🤖 Run /fpl-gw…` line at the end of the T−24h summary.
- To go live: push main (= deploy), the user sets `BRIEF_TOKEN` in Vercel (Production) to the
  value already in `.env.local`, then `npm run brief` must print no "ROUGH".

**Live check 2026-12-11.** `BRIEF_TOKEN` set in Vercel (a first paste was 97 chars — the 401 tag
showed it; deleting the row and adding it again fixed it). `npm run brief` → "Source:
forecast-engine", quality flags none. The engine differs from the rough model a lot (Wirtz
25.9 vs 35.7 over 5 GWs; Egan 3.0); GW 15 plan revised on its numbers (`docs/gw/gw15-plan.md`).

**Free-transfer fix 2026-12-11.** The user's FPL app shows 1 FT for GW 15; `freeTransfersFor`
said 2. Cause: it added +1 in a Wildcard/Free Hit week. Now a chip week keeps the bank and adds
nothing; tests updated (the F10 "2 for GW 6" was the same error — it was 1). GW 15 plan cut to
one move (N.Jackson → McBurnie); Egan → Mukiele moves to GW 16, Rogers → Gibbs-White to GW 17.
Also noted: the optimiser ranks swaps by 5-GW xPts including bench players, so a bench-for-bench
swap can top the list (Egan → Mukiele +17.7) while gaining little in the XI — `/fpl-gw` must
judge XI gain, not the raw number.

**D6 · GW 15 order swapped (user, 2026-12-11).** Keep N.Jackson for Coventry away; GW 15 = Egan →
Mukiele, GW 16 = sell Jackson. Lesson for `/fpl-gw`: when the order of two planned moves is
worth ≤ ~1 pt, take the user's read of the fixture and look at underlying numbers (xGI/90,
minutes) before arguing from the projection.
