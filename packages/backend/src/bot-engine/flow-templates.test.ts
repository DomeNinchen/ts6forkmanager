import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowToTemplate, parseFlowTemplate, templateToFlowData, type FlowTestReport } from '@ts6/common';
import { FlowRunner } from './flow-runner.js';
import { normalizeFlowData } from './normalize-flow.js';

// The built-in templates live in the frontend; their flows are run here through the engine's
// test mode with sample events, so a template that builds a wrong flow fails here.
// Non-literal path: the backend's typecheck must not pull in the frontend's React types.
const templatesUrl = new URL('../../../frontend/src/data/bot-templates.ts', import.meta.url).href;
const { getBotTemplates } = await import(templatesUrl);
const t = (k: string, o?: any) => (o?.returnObjects ? [] : k);
const template = (id: string) => getBotTemplates(t).find((x: any) => x.id === id);

function rig(answers: Record<string, any[]> = {}, vars: Record<string, string> = {}) {
  const sent: { command: string; params: any }[] = [];
  const answer = (command: string) => answers[command] ?? (command === 'whoami' ? [{ client_id: '1', client_channel_id: '1' }] : []);
  const client = {
    execute: async (_sid: number, command: string, params?: any) => { sent.push({ command, params }); return answer(command); },
    executePost: async (_sid: number, command: string, params?: any) => { sent.push({ command, params }); return answer(command); },
  };
  const variables = Object.entries(vars).map(([name, value], i) => ({ id: i + 1, flowId: 1, name, value, scope: 'flow' }));
  const write = async ({ data }: any = {}) => ({ id: 1, startedAt: new Date(), ...data });
  const prisma = {
    botExecution: { create: write, update: write, updateMany: write },
    botExecutionLog: { create: write },
    botVariable: { findFirst: async ({ where }: any) => variables.find((v) => v.name === where.name) ?? null, findMany: async () => variables, create: write, update: write },
  };
  const runner = new FlowRunner(prisma as any, { getBotClient: () => client } as any, { clients: new Set() } as any, () => undefined);
  return { runner, sent };
}

/** Builds the template with `cfg`, runs its trigger `triggerLabel` in test mode, returns the writes it would make. */
async function run(id: string, cfg: Record<string, string>, triggerLabel: string, event: Record<string, string>, answers?: Record<string, any[]>, vars?: Record<string, string>) {
  const raw = template(id).flowDataFactory(cfg);
  const flowData = normalizeFlowData(raw);
  const trigger = raw.nodes.find((n: any) => n.label === triggerLabel);
  assert.ok(trigger, `trigger ${triggerLabel} exists`);
  const r = rig(answers, vars);
  const report = await r.runner.test({ id: 1, name: id, serverConfigId: 1, virtualServerId: 1, flowData } as any, trigger.id, 'event', event) as FlowTestReport;
  assert.equal(report.status, 'completed', report.error);
  const writes = report.steps.flatMap((s) => s.effects).filter((e) => e.kind === 'write') as any[];
  return { writes: writes.map((w) => ({ command: w.command, params: w.params })), report };
}
const moves = (w: any[]) => w.filter((x) => x.command === 'clientmove').map((x) => x.params.cid);

test('Auto Move on Connect: first matching rule wins; other groups, query clients and other arrival channels are left alone', async () => {
  const cfg = { groupIds1: '9', channelId1: '20', groupIds2: '11, 12', channelId2: '21', message: 'Moved.' };
  const join = (groups: string, extra: Record<string, string> = {}) => ({ clid: '3', client_type: '0', client_servergroups: groups, ctid: '1', ...extra });
  const second = await run('auto-move-on-connect', cfg, 'Client Enter', join('56,12'));
  assert.deepEqual(moves(second.writes), ['21']);
  assert.ok(second.writes.some((w) => w.command === 'sendtextmessage' && w.params.msg === 'Moved.' && w.params.target === '3'));
  assert.deepEqual(moves((await run('auto-move-on-connect', cfg, 'Client Enter', join('11,9'))).writes), ['20']);
  assert.deepEqual((await run('auto-move-on-connect', cfg, 'Client Enter', join('56'))).writes, []);
  assert.deepEqual((await run('auto-move-on-connect', cfg, 'Client Enter', join('9', { client_type: '1' }))).writes, []);
  // "1" must not match group 11 (hasGroup is exact).
  assert.deepEqual((await run('auto-move-on-connect', { groupIds1: '1', channelId1: '20' }, 'Client Enter', join('11'))).writes, []);
  const only = { ...cfg, onlyFromChannelId: '1' };
  assert.deepEqual(moves((await run('auto-move-on-connect', only, 'Client Enter', join('9'))).writes), ['20']);
  assert.deepEqual((await run('auto-move-on-connect', only, 'Client Enter', join('9', { ctid: '5' }))).writes, []);
});

test('Group Notify: a watched group pokes the online members of the notify groups, others do nothing', async () => {
  const answers = { servergroupclientlist: [{ cldbid: '70' }], clientlist: [{ clid: '8', client_type: '0', client_database_id: '70', client_nickname: 'Admin' }] };
  const cfg = { watchGroupIds: '9', notifyGroupIds: '6,7', message: '{{event.client_nickname}} is here' };
  const hit = await run('group-notify', cfg, 'Client Enter', { clid: '3', client_type: '0', client_servergroups: '9', client_nickname: 'Vip' }, answers);
  const pokes = hit.writes.filter((w) => w.command === 'clientpoke');
  assert.equal(pokes.length, 2, 'one poke per notify group');
  assert.deepEqual(pokes[0].params, { clid: '8', msg: 'Vip is here' });
  assert.ok(hit.report.steps.some((s) => s.logs.some((l) => l.message.includes('Vip is here'))));
  assert.deepEqual((await run('group-notify', cfg, 'Client Enter', { clid: '3', client_type: '0', client_servergroups: '56' }, answers)).writes, []);
});

test('Scheduled Announcements: rotation sends one message per run in order, "all" sends every line, channel target uses the channel chat', async () => {
  const cfg = { messages: 'One\nTwo\n\nThree', mode: 'rotate', target: 'server', schedule: '0 * * * *' };
  const sentMsgs = async (c: Record<string, string>, vars?: Record<string, string>) =>
    (await run('scheduled-announcements', c, 'Announcement Timer', {}, undefined, vars)).writes.filter((w) => w.command === 'sendtextmessage').map((w) => [w.params.targetmode, w.params.msg]);
  assert.deepEqual(await sentMsgs(cfg), [[3, 'One']], 'first run, no counter yet');
  assert.deepEqual(await sentMsgs(cfg, { announcementIndex: '1' }), [[3, 'Two']]);
  assert.deepEqual(await sentMsgs(cfg, { announcementIndex: '2' }), [[3, 'Three']]);
  assert.deepEqual(await sentMsgs(cfg, { announcementIndex: '3' }), [[3, 'One']], 'wraps around');
  assert.deepEqual(await sentMsgs({ ...cfg, mode: 'all' }), [[3, 'One'], [3, 'Two'], [3, 'Three']]);
  const channel = await run('scheduled-announcements', { ...cfg, mode: 'all', messages: 'Hi', target: 'channel', channelId: '42' }, 'Announcement Timer', {});
  assert.ok(channel.writes.some((w) => w.command === 'clientmove' && w.params.cid === '42'), 'query client goes to the channel');
  assert.ok(channel.writes.some((w) => w.command === 'sendtextmessage' && w.params.targetmode === 2 && w.params.msg === 'Hi'));
  const lines = Array.from({ length: 12 }, (_, i) => `L${i}`).join('\n');
  assert.equal(template('scheduled-announcements').flowDataFactory({ ...cfg, messages: lines }).nodes.filter((n: any) => n.type === 'action_message').length, 10, 'capped at 10');
});

test('Sticky Channel: a sticky member who leaves or joins elsewhere is moved back; others, and arriving in the channel, are not', async () => {
  const cfg = { groupIds: '15', channelId: '30', message: 'Stay here.' };
  const sticky = { clientinfo: [{ client_servergroups: '56,15', client_type: '0' }] };
  const left = await run('sticky-channel', cfg, 'Client Moved', { clid: '3', ctid: '7', cfid: '30', reasonid: '0' }, sticky);
  assert.deepEqual(moves(left.writes), ['30']);
  assert.ok(left.writes.some((w) => w.command === 'sendtextmessage' && w.params.msg === 'Stay here.'));
  // The flow's own move back arrives as another move event - into the channel - and stops there.
  assert.deepEqual((await run('sticky-channel', cfg, 'Client Moved', { clid: '3', ctid: '30', reasonid: '1' }, sticky)).writes, []);
  assert.deepEqual((await run('sticky-channel', cfg, 'Client Moved', { clid: '3', ctid: '7' }, { clientinfo: [{ client_servergroups: '56,150' }] })).writes, []);
  const joined = await run('sticky-channel', cfg, 'Client Enter', { clid: '3', client_type: '0', ctid: '1', client_servergroups: '15' });
  assert.deepEqual(moves(joined.writes), ['30']);
  assert.deepEqual((await run('sticky-channel', cfg, 'Client Enter', { clid: '3', client_type: '0', ctid: '30', client_servergroups: '15' })).writes, []);
});

test('Bad Channel Name: report-only by default; rename and delete only when chosen; edits without a new name are skipped', async () => {
  const ev = { cid: '12', channel_name: 'The NAZI room', invokerid: '4', invokername: 'Bob' };
  const base = { badWords: 'nazi, x\'y', warnMessage: 'Not allowed.' };
  const report = await run('bad-channel-name', base, 'Channel Created', ev);
  assert.deepEqual(report.writes.filter((w) => w.command !== 'sendtextmessage'), [], 'report only: nothing changed');
  assert.ok(report.writes.some((w) => w.command === 'sendtextmessage' && w.params.target === '4' && w.params.msg === 'Not allowed.'));
  assert.ok(report.report.steps.some((s) => s.logs.some((l) => l.message.includes('The NAZI room'))));
  const renamed = await run('bad-channel-name', { ...base, action: 'rename', renameTo: 'Channel {{event.cid}}' }, 'Channel Edited', ev);
  assert.ok(renamed.writes.some((w) => w.command === 'channeledit' && w.params.cid === '12' && w.params.channel_name === 'Channel 12'));
  const deleted = await run('bad-channel-name', { ...base, action: 'delete' }, 'Channel Created', ev);
  assert.ok(deleted.writes.some((w) => w.command === 'channeldelete' && w.params.cid === '12' && w.params.force === 1));
  // A description edit carries no channel_name: no match even for a word inside "undefined".
  assert.deepEqual((await run('bad-channel-name', { badWords: 'fin', action: 'delete' }, 'Channel Edited', { cid: '12', invokerid: '4' })).writes, []);
  assert.deepEqual((await run('bad-channel-name', { ...base, action: 'delete' }, 'Channel Created', { ...ev, channel_name: 'Lounge' })).writes, []);
  // The warning goes last: a query login that named the channel cannot get a private message, and
  // that failure must not stop the log, the action or the pokes (measured live: "invalid client type").
  const order = renamed.report.steps.map((s) => s.label);
  assert.ok(order.indexOf('Rename Channel') < order.indexOf('Warn Creator') && order.indexOf('Log Name') < order.indexOf('Rename Channel'), order.join(' > '));
});

test('the new templates survive export to a template file and import again (every node type is known to the file format)', () => {
  const full: Record<string, Record<string, string>> = {
    'auto-move-on-connect': { groupIds1: '9', channelId1: '20', groupIds2: '11', channelId2: '21', groupIds3: '12', channelId3: '22', onlyFromChannelId: '1', message: 'm' },
    'group-notify': { watchGroupIds: '9', notifyGroupIds: '6,7', message: 'm' },
    'scheduled-announcements': { messages: 'a\nb', mode: 'rotate', target: 'channel', channelId: '42', schedule: '0 * * * *' },
    'sticky-channel': { groupIds: '15', channelId: '30', message: 'm' },
    'bad-channel-name': { badWords: 'x', action: 'rename', renameTo: 'C {{event.cid}}', warnMessage: 'w', notifyGroupIds: '6', notifyMessage: 'n' },
  };
  for (const [id, cfg] of Object.entries(full)) {
    const raw = template(id).flowDataFactory(cfg);
    const { template: file } = flowToTemplate(raw, { name: id });
    const check = parseFlowTemplate(JSON.stringify(file));
    assert.ok(check.ok, `${id}: ${!check.ok && check.errors.join('; ')}`);
    const values = Object.fromEntries(file.inputs.map((i) => [i.key, i.default ?? '5']));
    const back = templateToFlowData(check.ok ? check.template : file, values);
    assert.deepEqual([back.missing, back.invalid], [[], []], id);
    assert.equal(normalizeFlowData(back.flowData).nodes.length, raw.nodes.length, id);
    assert.equal(back.flowData.edges.length, raw.edges.length, id);
  }
});

test('Webhook -> Server Message reaches the server chat, also as a flow saved with the old targetMode "3"', async () => {
  const raw = template('webhook-server-message').flowDataFactory({ path: 'p', secret: 's' });
  const mode = (r: any) => (normalizeFlowData(r).nodes[1].data as any).targetMode;
  assert.equal(mode(raw), 3);
  raw.nodes[1].config.targetMode = '3';
  assert.equal(mode(raw), 3);
  for (const [written, n] of [['client', 1], ['channel', 2], ['server', 3], ['1', 1], ['2', 2], [undefined, 1], ['bogus', 1]] as const) {
    raw.nodes[1].config.targetMode = written;
    assert.equal(mode(raw), n, String(written));
  }
});
