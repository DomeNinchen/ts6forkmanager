import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RANK_DEFAULTS, cleanRankSettings, normalizePortalSettings, portalDefaults, portalRankOptions, portalSettingsProblem,
  rankAdjustProblem, rankAdjustedSeconds, rankProgress, rankSettingsProblem, rankTierIndex, type RankSettings,
} from '@ts6/common';
import { correctionChanges, creditSeconds, decayDue, decayStep, factorFor, importMax, mergeSeen, rankCheckModes, rowActive, tierChanges } from './rank-logic.js';

test('correctionChanges: exactly the target group, higher and lower tier groups go, temporary and refused ones stay', () => {
  const tiers = [{ hours: 1, groupId: 10 }, { hours: 5, groupId: 11 }, { hours: 20, groupId: 12 }];
  assert.deepEqual(correctionChanges([8, 12], tiers, 0), { add: [10], remove: [12] }); // corrected down
  assert.deepEqual(correctionChanges([8, 10], tiers, 2), { add: [12], remove: [10] }); // corrected up
  assert.deepEqual(correctionChanges([8, 10, 11], tiers, -1), { add: [], remove: [10, 11] }); // below every tier
  assert.deepEqual(correctionChanges([11], tiers, 1), { add: [], remove: [] });
  assert.deepEqual(correctionChanges([12], tiers, 0, new Set([12])), { add: [10], remove: [] });
  assert.deepEqual(correctionChanges([12], tiers, 0, new Set(), new Set([10, 12])), { add: [], remove: [] });
});

test('rankAdjustProblem / rankAdjustedSeconds: reason required, never below 0', () => {
  assert.equal(rankAdjustProblem({ mode: 'add', hours: 2, reason: 'event bonus' }), null);
  assert.match(rankAdjustProblem({ mode: 'add', hours: 2, reason: '  ' })!, /reason/);
  assert.match(rankAdjustProblem({ mode: 'add', hours: 0, reason: 'nothing' })!, /not be 0/);
  assert.match(rankAdjustProblem({ mode: 'set', hours: -1, reason: 'negative' })!, /0 or more/);
  assert.match(rankAdjustProblem({ mode: 'add', hours: Number.NaN, reason: 'nan here' })!, /number/);
  assert.match(rankAdjustProblem({ mode: 'x' as any, hours: 1, reason: 'bad mode' })!, /mode/);
  assert.equal(rankAdjustedSeconds(3600, { mode: 'add', hours: 2 }), 3 * 3600);
  assert.equal(rankAdjustedSeconds(3600, { mode: 'add', hours: -5 }), 0);
  assert.equal(rankAdjustedSeconds(3600, { mode: 'set', hours: 10 }), 36000);
});

test('portal function rank: leaderboard off by default, a boolean, kept by normalize', () => {
  const s = { ...portalDefaults(), features: { rank: { enabled: true, groups: [] } } };
  assert.equal(portalSettingsProblem(s), null);
  assert.equal(portalRankOptions(normalizePortalSettings(s)).leaderboard, false);
  const on = { ...s, features: { rank: { enabled: true, groups: [], leaderboard: true } } };
  assert.equal(portalRankOptions(normalizePortalSettings(on)).leaderboard, true);
  assert.match(portalSettingsProblem({ ...s, features: { rank: { enabled: true, groups: [], leaderboard: 'yes' as any } } })!, /leaderboard/);
  // a leaderboard flag on another function is dropped, not kept
  const other = normalizePortalSettings({ ...s, features: { groups: { enabled: true, groups: [], leaderboard: true } } });
  assert.equal((other.features.groups as any)?.leaderboard, undefined);
});

const S: RankSettings = { ...RANK_DEFAULTS, tiers: [{ hours: 1, groupId: 10 }, { hours: 5, groupId: 11 }, { hours: 20, groupId: 12 }] };
const row = (extra: Record<string, unknown> = {}) => ({
  client_type: '0', client_database_id: '7', client_unique_identifier: 'u7', client_nickname: 'Anna', client_servergroups: '8',
  client_idle_time: '1000', client_input_muted: '0', client_output_muted: '0', client_away: '0', ...extra,
});

test('rowActive: positive control - a talking, unmuted, present client is active', () => {
  assert.equal(rowActive(row(), S), true);
});

test('rowActive: idle limit, muted (mic or speakers), away - each switchable', () => {
  assert.equal(rowActive(row({ client_idle_time: String(30 * 60_000) }), S), false);
  assert.equal(rowActive(row({ client_idle_time: String(30 * 60_000 - 1) }), S), true);
  assert.equal(rowActive(row({ client_idle_time: String(99 * 60_000) }), { ...S, idleLimitMin: 0 }), true);
  assert.equal(rowActive(row({ client_input_muted: '1' }), S), false);
  assert.equal(rowActive(row({ client_output_muted: '1' }), S), false);
  assert.equal(rowActive(row({ client_input_muted: '1' }), { ...S, countMuted: true }), true);
  assert.equal(rowActive(row({ client_away: '1' }), S), false);
  assert.equal(rowActive(row({ client_away: '1' }), { ...S, countAway: true }), true);
});

test('mergeSeen: query clients never, one identity twice = once and active if any connection is', () => {
  const seen = mergeSeen([
    row({ client_type: '1', client_database_id: '1' }),
    row({ client_away: '1' }),
    row({ client_servergroups: '9' }),
    row({ client_database_id: '8', client_unique_identifier: 'u8', client_idle_time: String(31 * 60_000) }),
  ], S);
  assert.equal(seen.length, 2);
  const anna = seen.find((c) => c.cldbid === 7)!;
  assert.equal(anna.active, true);
  assert.deepEqual(anna.groups.sort(), [8, 9]);
  assert.equal(seen.find((c) => c.cldbid === 8)!.active, false);
});

test('mergeSeen: a member of an excluded group is marked excluded', () => {
  const [c] = mergeSeen([row({ client_servergroups: '8,6' })], { ...S, excludeGroupIds: [6] });
  assert.equal(c.excluded, true);
});

test('factorFor: highest factor among the groups that have one, else 1 (so 0.5 works)', () => {
  const m = [{ groupId: 20, factor: 2 }, { groupId: 21, factor: 0.5 }, { groupId: 22, factor: 1.5 }];
  assert.equal(factorFor([8], m), 1);
  assert.equal(factorFor([21], m), 0.5);
  assert.equal(factorFor([21, 22], m), 1.5);
  assert.equal(factorFor([20, 22, 8], m), 2);
});

test('creditSeconds: the time since the previous tick, nothing for a new client or after a gap', () => {
  const now = 1_800_000_000_000;
  assert.equal(creditSeconds(now, null, 60), 0);
  assert.equal(creditSeconds(now, now - 60_000, 60), 60);
  assert.equal(creditSeconds(now, now - 120_000, 60), 120);
  assert.equal(creditSeconds(now, now - 121_000, 60), 0); // manager or connection was down
  assert.equal(creditSeconds(now, now + 5, 60), 0);
});

test('tiers: index, progress', () => {
  assert.equal(rankTierIndex(0, S.tiers), -1);
  assert.equal(rankTierIndex(3600, S.tiers), 0);
  assert.equal(rankTierIndex(5 * 3600, S.tiers), 1);
  assert.equal(rankTierIndex(100 * 3600, S.tiers), 2);
  assert.deepEqual(rankProgress(3 * 3600, S.tiers), { tier: 0, next: 1, share: 0.5 });
  assert.deepEqual(rankProgress(30 * 3600, S.tiers), { tier: 2, next: null, share: 1 });
  assert.deepEqual(rankProgress(1800, S.tiers), { tier: -1, next: 0, share: 0.5 });
});

test('tierChanges: promotion with and without removing the lower tier groups', () => {
  assert.deepEqual(tierChanges([8, 10], S.tiers, 1, true), { add: [11], remove: [10] });
  assert.deepEqual(tierChanges([8, 10], S.tiers, 1, false), { add: [11], remove: [] });
  // already there: nothing to add, the lower one still goes
  assert.deepEqual(tierChanges([10, 11], S.tiers, 1, true), { add: [], remove: [10] });
  // a higher tier given by hand stays
  assert.deepEqual(tierChanges([12], S.tiers, 0, true), { add: [10], remove: [] });
  // below every tier: nothing
  assert.deepEqual(tierChanges([10], S.tiers, -1, true), { add: [], remove: [] });
  // a running temporary membership is kept, a refused group is not tried
  assert.deepEqual(tierChanges([10], S.tiers, 1, true, new Set([10])), { add: [11], remove: [] });
  assert.deepEqual(tierChanges([10], S.tiers, 1, true, new Set(), new Set([11, 10])), { add: [], remove: [] });
});

test('decay: one tier down to the threshold of the tier below; due after decayDays', () => {
  assert.deepEqual(decayStep(6 * 3600, S.tiers), { seconds: 3600, from: 1, to: 0 });
  assert.deepEqual(decayStep(2 * 3600, S.tiers), { seconds: 0, from: 0, to: -1 });
  assert.equal(decayStep(100, S.tiers), null);
  const day = 86_400_000;
  const now = 1_800_000_000_000;
  const created = new Date(now - 100 * day);
  assert.equal(decayDue(now, 0, new Date(now - 99 * day), null, created), false);
  assert.equal(decayDue(now, 7, new Date(now - 6 * day), null, created), false);
  assert.equal(decayDue(now, 7, new Date(now - 7 * day), null, created), true);
  // after a drop the next one needs another decayDays
  assert.equal(decayDue(now, 7, new Date(now - 30 * day), new Date(now - 3 * day), created), false);
  assert.equal(decayDue(now, 7, null, null, created), true);
});

test('importMax: the highest time per client across flows, never the sum; _lastsession and junk ignored', () => {
  const m = importMax([
    { flowId: 1, name: 'onlinetime_7', value: '3600' },
    { flowId: 2, name: 'onlinetime_7', value: '7200' },
    { flowId: 1, name: 'onlinetime_7_lastsession', value: '999999' },
    { flowId: 1, name: 'onlinetime_8', value: 'abc' },
    { flowId: 1, name: 'onlinetime_9', value: '60' },
    { flowId: 1, name: 'xonlinetime_10', value: '60' },
  ]);
  assert.deepEqual([...m.entries()], [[7, { seconds: 7200, flows: 2 }], [9, { seconds: 60, flows: 1 }]]);
});

test('rankCheckModes: editor and engine format', () => {
  assert.deepEqual(rankCheckModes(JSON.stringify({ nodes: [{ type: 'trigger_cron', config: {} }, { type: 'action_rankCheck', config: { mode: 'firstConnectionAge' } }] })), ['firstConnectionAge']);
  assert.deepEqual(rankCheckModes(JSON.stringify({ nodes: [{ type: 'action', data: { actionType: 'rankCheck', mode: 'accumulatedTime' } }] })), ['accumulatedTime']);
  assert.deepEqual(rankCheckModes('not json'), []);
  assert.deepEqual(rankCheckModes(JSON.stringify({ nodes: [{ type: 'action_kick', config: {} }] })), []);
});

test('rankSettingsProblem: defaults fine, the traps refused', () => {
  assert.equal(rankSettingsProblem(S), null);
  assert.match(rankSettingsProblem({ ...S, tiers: [{ hours: 1, groupId: 10 }, { hours: 1, groupId: 11 }] })!, /same hours/);
  assert.match(rankSettingsProblem({ ...S, tiers: [{ hours: 1, groupId: 10 }, { hours: 2, groupId: 10 }] })!, /two tiers/);
  assert.match(rankSettingsProblem({ ...S, excludeGroupIds: [10] })!, /excluded/);
  assert.match(rankSettingsProblem({ ...S, multipliers: [{ groupId: 10, factor: 2 }] })!, /tier group/);
  assert.match(rankSettingsProblem({ ...S, multipliers: [{ groupId: 30, factor: 0 }] })!, /factor/);
  assert.match(rankSettingsProblem({ ...S, intervalSec: 5 })!, /intervalSec/);
  assert.match(rankSettingsProblem({ ...S, tiers: [{ hours: Number.NaN, groupId: 10 }] })!, /tiers/);
  assert.deepEqual(cleanRankSettings({ ...S, tiers: [...S.tiers].reverse() }).tiers, S.tiers);
});
