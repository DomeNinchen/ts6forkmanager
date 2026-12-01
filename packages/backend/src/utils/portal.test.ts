import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { PORTAL_CODE_LENGTH, PORTAL_CODE_TTL_MS, PORTAL_DEFAULTS, portalSettingsProblem } from '@ts6/common';
import { config } from '../config.js';
import { PORTAL_CODE_TRIES, PORTAL_CODES_PER_UID, PORTAL_UID_WINDOW_MS, PortalCodes, newPortalCode } from './portal-codes.js';
import { signPortalAccess, verifyPortalAccess } from './portal-auth.js';
import { findPortalIdentity, portalAllows, portalCodeMessage } from './portal.js';
import type { ListedClient } from './support-queue.js';

const ME = { uid: 'uidA=', cldbid: 7, nickname: 'Anna' };
const T0 = 1_000_000;

test('a correct code signs in once (positive control), then never again', () => {
  const codes = new PortalCodes();
  const { requestId, code } = codes.open(1, 1, T0);
  assert.equal(codes.attach(requestId, ME, T0), true);
  assert.deepEqual(codes.verify(requestId, code, T0 + 1000), { configId: 1, sid: 1, identity: ME });
  assert.equal(codes.verify(requestId, code, T0 + 2000), null, 'used twice');
});

test('the code is typed loosely: lower case, spaces and dashes are fine', () => {
  const codes = new PortalCodes();
  const { requestId, code } = codes.open(1, 1, T0);
  codes.attach(requestId, ME, T0);
  const typed = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `;
  assert.ok(codes.verify(requestId, typed, T0));
});

test('a wrong code fails, and the request ends after the allowed tries', () => {
  const codes = new PortalCodes();
  const { requestId, code } = codes.open(1, 1, T0);
  codes.attach(requestId, ME, T0);
  for (let i = 0; i < PORTAL_CODE_TRIES - 1; i++) assert.equal(codes.verify(requestId, 'WRONG123', T0), null);
  assert.ok(codes.verify(requestId, code, T0), 'still open before the last try');
  const second = codes.open(1, 1, T0);
  codes.attach(second.requestId, { ...ME, uid: 'other=' }, T0);
  for (let i = 0; i < PORTAL_CODE_TRIES; i++) codes.verify(second.requestId, 'WRONG123', T0);
  assert.equal(codes.verify(second.requestId, second.code, T0), null, 'closed after the tries');
});

test('an expired code fails', () => {
  const codes = new PortalCodes();
  const { requestId, code } = codes.open(1, 1, T0);
  codes.attach(requestId, ME, T0);
  assert.equal(codes.verify(requestId, code, T0 + PORTAL_CODE_TTL_MS), null);
});

test('a request nobody was found for looks the same and can never be verified', () => {
  const codes = new PortalCodes();
  const known = codes.open(1, 1, T0);
  codes.attach(known.requestId, ME, T0);
  const unknown = codes.open(1, 1, T0);
  assert.equal(unknown.requestId.length, known.requestId.length);
  assert.equal(codes.verify(unknown.requestId, unknown.code, T0), null, 'even with the right code');
  assert.equal(codes.verify('made-up', known.code, T0), null);
});

test('one identity gets only a few codes per window; others are not affected', () => {
  const codes = new PortalCodes();
  for (let i = 0; i < PORTAL_CODES_PER_UID; i++) assert.equal(codes.attach(codes.open(1, 1, T0).requestId, ME, T0 + i), true);
  const over = codes.open(1, 1, T0);
  assert.equal(codes.attach(over.requestId, ME, T0 + 10), false);
  assert.equal(codes.verify(over.requestId, over.code, T0 + 10), null, 'a refused request stays unverifiable');
  assert.equal(codes.attach(codes.open(1, 1, T0).requestId, { ...ME, uid: 'other=' }, T0 + 10), true);
  assert.equal(codes.attach(codes.open(1, 2, T0).requestId, ME, T0 + 10), true, 'counted per virtual server');
  assert.equal(codes.attach(codes.open(1, 1, T0 + PORTAL_UID_WINDOW_MS).requestId, ME, T0 + PORTAL_UID_WINDOW_MS), true, 'window passed');
});

test('codes use the agreed length and no look-alike characters', () => {
  for (let i = 0; i < 200; i++) {
    const c = newPortalCode();
    assert.equal(c.length, PORTAL_CODE_LENGTH);
    assert.match(c, /^[A-HJKMNP-Z2-9]+$/);
  }
});

const client = (clid: number, uid: string, nickname: string, groups: number[] = [8]): ListedClient =>
  ({ clid, uid, cldbid: clid + 100, nickname, cid: 1, groups, away: false });

test('the identity is found by exact UID or exact nickname, with every connection of that UID', () => {
  const online = [client(1, 'uidA=', 'Anna'), client(2, 'uidB=', 'Ben'), client(3, 'uidA=', 'Anna1')];
  assert.deepEqual(findPortalIdentity(online, 'uidA=').map((c) => c.clid), [1, 3]);
  assert.deepEqual(findPortalIdentity(online, ' Ben ').map((c) => c.clid), [2]);
  assert.deepEqual(findPortalIdentity(online, 'Anna1').map((c) => c.clid), [1, 3]);
  assert.deepEqual(findPortalIdentity(online, 'anna'), [], 'exact only');
  assert.deepEqual(findPortalIdentity(online, 'Ann'), []);
  assert.deepEqual(findPortalIdentity(online, '  '), []);
});

test('the allowed groups: empty lets everyone in, otherwise one listed group is needed', () => {
  assert.equal(portalAllows({ ...PORTAL_DEFAULTS, allowedGroups: [] }, []), true);
  assert.equal(portalAllows({ ...PORTAL_DEFAULTS, allowedGroups: [9] }, [8]), false);
  assert.equal(portalAllows({ ...PORTAL_DEFAULTS, allowedGroups: [9] }, [8, 9]), true);
});

test('settings: the message must carry the code, the defaults are off and valid', () => {
  assert.equal(PORTAL_DEFAULTS.enabled, false);
  assert.equal(portalSettingsProblem(PORTAL_DEFAULTS), null);
  assert.ok(portalSettingsProblem({ ...PORTAL_DEFAULTS, codeMessage: 'no code here' }));
  assert.ok(portalSettingsProblem({ ...PORTAL_DEFAULTS, allowedGroups: [0] }));
  assert.equal(portalCodeMessage({ ...PORTAL_DEFAULTS, codeMessage: '{code} and {code}' }, 'AB'), 'AB and AB');
});

test('portal and admin tokens do not pass for each other', () => {
  const portal = signPortalAccess({ id: 1, serverConfigId: 1, sid: 1 });
  assert.deepEqual({ ...verifyPortalAccess(portal), iat: 0, exp: 0, aud: '' }, { pid: 1, configId: 1, sid: 1, iat: 0, exp: 0, aud: '' });
  assert.throws(() => jwt.verify(portal, config.jwtSecret, { algorithms: ['HS256'] }), 'the admin check refuses a portal token');
  const admin = jwt.sign({ id: 1, username: 'admin', role: 'admin' }, config.jwtSecret, { algorithm: 'HS256' });
  assert.throws(() => verifyPortalAccess(admin));
  // Even a token with the portal's fields and audience, but signed with JWT_SECRET
  const forged = jwt.sign({ pid: 1, configId: 1, sid: 1 }, config.jwtSecret, { algorithm: 'HS256', audience: 'ts6-portal' });
  assert.throws(() => verifyPortalAccess(forged));
});
