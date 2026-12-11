import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefAuthorised, shapeBrief } from '../lib/brief.ts';

const TOKEN = 'a'.repeat(32);

test('brief token: exact bearer only', () => {
  assert.equal(briefAuthorised(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(briefAuthorised(`Bearer ${TOKEN}x`, TOKEN), false);
  assert.equal(briefAuthorised(TOKEN, TOKEN), false);
  assert.equal(briefAuthorised(null, TOKEN), false);
});

test('brief token: unset or short token refuses everyone', () => {
  assert.equal(briefAuthorised('Bearer ', undefined), false);
  assert.equal(briefAuthorised('Bearer ', ''), false);
  assert.equal(briefAuthorised('Bearer short', 'short'), false);
});

const el = (id, element_type, team, now_cost, own = '10.0') => ({
  id, web_name: `P${id}`, team, element_type, now_cost, selected_by_percent: own,
  status: 'a', chance_of_playing_next_round: null, news: '',
});
const pred = (xPts) => ({ xPts, floor: 1, ceiling: 9, minutesProb: 0.9, confidence: 0.8 });

const base = {
  teamId: '1', season: '2026-27', nextGameweek: 15, picksGameweek: 14,
  elements: [el(1, 4, 1, 71), el(2, 4, 2, 56, '3.3'), el(3, 4, 2, 60), el(4, 3, 1, 80)],
  teams: [{ id: 1, short_name: 'AVL' }, { id: 2, short_name: 'HUL' }],
  forecasts: [
    { gameweek: 15, qualityFlags: ['f'], predictions: { 1: pred(2), 2: pred(6.6), 3: pred(0), 4: pred(5) } },
    { gameweek: 16, qualityFlags: [], predictions: { 1: pred(2.2), 2: pred(4.34) } },
  ],
  picks: [
    { element: 4, position: 2, is_captain: true, is_vice_captain: false },
    { element: 1, position: 1, is_captain: false, is_vice_captain: true },
  ],
  selling: new Map([[1, 69]]),
  bank: 17, freeTransfers: 1, freeTransfersSource: 'history',
  suggestions: [{ out: { elementId: 1, name: 'P1' }, in: { elementId: 2, name: 'P2' }, gain: 6.73, netGain: 6.73, costsHit: false, bankAfter: 3, reason: 'r' }],
};

test('squad keeps slot order, selling price, per-GW xPts and a total', () => {
  const b = shapeBrief({ ...base, elite: null });
  assert.deepEqual(b.squad.map((p) => p.id), [1, 4]);
  assert.equal(b.squad[0].price, 6.9);
  assert.deepEqual(b.squad[0].xPts, [2, 2.2]);
  assert.equal(b.squad[0].total, 4.2);
  assert.equal(b.squad[1].captain, true);
  assert.deepEqual(b.horizon, [15, 16]);
  assert.equal(b.bank, 1.7);
  assert.equal(b.suggestions[0].gain, 6.7);
});

test('candidates exclude the squad and anyone projected at zero', () => {
  const b = shapeBrief({ ...base, elite: null });
  assert.deepEqual(b.candidates.FWD.map((p) => p.id), [2]);
  assert.equal(b.candidates.FWD[0].price, 5.6);
  assert.equal(b.candidates.FWD[0].ownership, 3.3);
});

test('elite ownership is a share of captured managers; no capture means null, not 0', () => {
  const elite = {
    sourceGameweek: 14, availableManagerCount: 20, fields: ['owned', 'captained'],
    players: { 2: [5, 1] }, chips: { bboost: 2 },
  };
  const b = shapeBrief({ ...base, elite });
  assert.equal(b.candidates.FWD[0].eliteOwn, 25);
  assert.equal(b.candidates.FWD[0].eliteCaptain, 5);
  assert.equal(b.squad[0].eliteOwn, 0);
  assert.equal(shapeBrief({ ...base, elite: null }).squad[0].eliteOwn, null);
});

test('brief token: a pasted newline, quotes or KEY= prefix on the server side still match', async () => {
  const { cleanToken, tokenTag } = await import('../lib/brief.ts');
  assert.equal(briefAuthorised(`Bearer ${TOKEN}`, `${TOKEN}\n`), true);
  assert.equal(briefAuthorised(`Bearer ${TOKEN}`, ` "${TOKEN}" `), true);
  assert.equal(briefAuthorised(`Bearer ${TOKEN}`, `BRIEF_TOKEN=${TOKEN}`), true);
  assert.equal(cleanToken(`${TOKEN}\r\n`), TOKEN);
  const { createHash } = await import('node:crypto');
  assert.equal(await tokenTag(TOKEN), createHash('sha256').update(TOKEN).digest('hex').slice(0, 6));
});
