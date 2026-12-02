import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowToTemplate, isReadOnlyCommand, parseFlowTemplate, templateToFlowData, type FlowTestReport } from '@ts6/common';
import { EXCLUSIVE_GROUPS_MAX_PER_RUN, FlowRunner } from './flow-runner.js';
import { normalizeFlowData } from './normalize-flow.js';

// The built-in templates live in the frontend; their flows are run here through the engine's
// test mode with sample events, so a template that builds a wrong flow fails here.
// Non-literal path: the backend's typecheck must not pull in the frontend's React types.
const templatesUrl = new URL('../../../frontend/src/data/bot-templates.ts', import.meta.url).href;
const { getBotTemplates } = await import(templatesUrl);
const t = (k: string, o?: any) => (o?.returnObjects ? [] : k);
const template = (id: string) => getBotTemplates(t).find((x: any) => x.id === id);

/** A command's answer: rows, or a function of the command's parameters (e.g. servergroupclientlist per sgid). */
type Answers = Record<string, any[] | ((params: any) => any[])>;

function rig(answers: Answers = {}, vars: Record<string, string> = {}) {
  const sent: { command: string; params: any }[] = [];
  const answer = (command: string, params: any) => {
    const a = answers[command];
    return typeof a === 'function' ? a(params) : a ?? (command === 'whoami' ? [{ client_id: '1', client_channel_id: '1' }] : []);
  };
  const client = {
    execute: async (_sid: number, command: string, params?: any) => { sent.push({ command, params }); return answer(command, params); },
    executePost: async (_sid: number, command: string, params?: any) => { sent.push({ command, params }); return answer(command, params); },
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
async function run(id: string, cfg: Record<string, string>, triggerLabel: string, event: Record<string, string>, answers?: Answers, vars?: Record<string, string>) {
  const raw = template(id).flowDataFactory(cfg);
  const flowData = normalizeFlowData(raw);
  const trigger = raw.nodes.find((n: any) => n.label === triggerLabel);
  assert.ok(trigger, `trigger ${triggerLabel} exists`);
  const r = rig(answers, vars);
  const report = await r.runner.test({ id: 1, name: id, serverConfigId: 1, virtualServerId: 1, flowData } as any, trigger.id, 'event', event) as FlowTestReport;
  assert.equal(report.status, 'completed', report.error);
  const writes = report.steps.flatMap((s) => s.effects).filter((e) => e.kind === 'write') as any[];
  // The test promise: what a test run would change is only described, never sent.
  assert.deepEqual(r.sent.filter((c) => !isReadOnlyCommand(c.command.toLowerCase())), [], `${id}: a test run sent a write`);
  return { writes: writes.map((w) => ({ command: w.command, params: w.params })), report, sent: r.sent };
}

/** The same flow run for real (positive control for the test run): the commands actually sent. */
async function runReal(id: string, cfg: Record<string, string>, triggerLabel: string, event: Record<string, string>, answers?: Answers) {
  const raw = template(id).flowDataFactory(cfg);
  const trigger = raw.nodes.find((n: any) => n.label === triggerLabel);
  const r = rig(answers);
  await r.runner.execute({ id: 1, name: id, serverConfigId: 1, virtualServerId: 1, flowData: normalizeFlowData(raw) } as any, trigger.id, 'event', event);
  return r.sent;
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
    'mute-mover': { afkChannelId: '10', mutedOnly: 'input', idleThresholdSeconds: '600', exemptGroupIds: '6', exemptChannelIds: '12' },
    'exclusive-groups': { groupIds: '20,21,22', schedule: '*/5 * * * *', checkOnJoin: 'yes' },
    'staff-online': { groupIds: '6,9', channelId: '42', skipAway: 'yes', excludeChannelIds: '12', countInName: 'yes', nameTemplate: 'Staff: {{temp.staffOnline}}', title: 'T', emptyText: 'E' },
    'dynamic-server-name': { nameTemplate: 'S {{temp.onlineCount}}', schedule: '*/5 * * * *', timezone: 'UTC' },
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

// --- Stage 2: Mute Mover, Exclusive Groups, Staff Online, Dynamic Server Name ---

const voiceClients = [
  { clid: '11', cid: '1', client_type: '0', client_nickname: 'MicOff', client_input_muted: '1', client_output_muted: '0', client_idle_time: '700000', client_servergroups: '56' },
  { clid: '12', cid: '1', client_type: '0', client_nickname: 'Talker', client_input_muted: '0', client_output_muted: '0', client_idle_time: '700000', client_servergroups: '56' },
  { clid: '13', cid: '1', client_type: '0', client_nickname: 'Deaf', client_input_muted: '0', client_output_muted: '1', client_idle_time: '700000', client_servergroups: '56' },
  { clid: '14', cid: '1', client_type: '0', client_nickname: 'JustMuted', client_input_muted: '1', client_output_muted: '0', client_idle_time: '100000', client_servergroups: '56' },
  { clid: '15', cid: '1', client_type: '1', client_nickname: 'query', client_input_muted: '1', client_output_muted: '1', client_idle_time: '9999999', client_servergroups: '2' },
  { clid: '16', cid: '12', client_type: '0', client_nickname: 'InExempt', client_input_muted: '1', client_output_muted: '1', client_idle_time: '700000', client_servergroups: '56' },
];
const moved = (w: any[]) => w.filter((x) => x.command === 'clientmove').map((x) => x.params.clid).sort();

test('Mute Mover: only clients muted the chosen way for long enough are moved; the AFK Mover without the option is unchanged', async () => {
  const cfg = { afkChannelId: '10', idleThresholdSeconds: '600', exemptChannelIds: '12' };
  const asks = { clientlist: voiceClients };
  const any = await run('mute-mover', { ...cfg, mutedOnly: 'any' }, 'Mute Check', {}, asks);
  assert.deepEqual(moved(any.writes), ['11', '13']);
  assert.ok(any.sent.some((c) => c.command === 'clientlist' && '-voice' in c.params), 'mute flags are read');
  assert.deepEqual(moved((await run('mute-mover', { ...cfg, mutedOnly: 'input' }, 'Mute Check', {}, asks)).writes), ['11']);
  assert.deepEqual(moved((await run('mute-mover', { ...cfg, mutedOnly: 'output' }, 'Mute Check', {}, asks)).writes), ['13']);
  const afk = await run('afk-mover', { afkChannelId: '10', idleThresholdSeconds: '600', exemptChannelIds: '12' }, 'AFK Check', {}, asks);
  assert.deepEqual(moved(afk.writes), ['11', '12', '13'], 'AFK Mover: everyone idle, muted or not');
  assert.ok(!afk.sent.some((c) => c.command === 'clientlist' && '-voice' in c.params));
  // An AFK Mover flow saved before the option keeps exactly its normalized shape (approval key unchanged).
  const old = normalizeFlowData(template('afk-mover').flowDataFactory({ afkChannelId: '10', idleThresholdSeconds: '600' }));
  assert.ok(!('mutedOnly' in old.nodes[1].data));
  assert.deepEqual(moved(await runReal('mute-mover', { ...cfg, mutedOnly: 'any' }, 'Mute Check', {}, asks).then((s) => s.map((c) => ({ command: c.command, params: c.params })))), ['11', '13'], 'real run moves the same clients');
});

test('Exclusive Groups: members of several keep the first listed (offline ones too); a joiner is handled from the event alone; at most 100 per run', async () => {
  const members: Record<string, string[]> = { 20: ['1', '2'], 21: ['2', '3'], 22: ['1', '3', '4'] };
  const asks = { servergroupclientlist: (p: any) => (members[p.sgid] ?? []).map((cldbid) => ({ cldbid })) };
  const cfg = { groupIds: '20, 21, 22', schedule: '*/5 * * * *', checkOnJoin: 'yes' };
  const removals = (w: any[]) => w.filter((x) => x.command === 'servergroupdelclient').map((x) => `${x.params.cldbid}-${x.params.sgid}`).sort();
  const all = await run('exclusive-groups', cfg, 'Group Check', {}, asks);
  assert.deepEqual(removals(all.writes), ['1-22', '2-21', '3-22']);
  assert.ok(all.report.steps.some((s) => s.logs.some((l) => l.message.includes('removed group 22 from client 1 (keeps 20)'))));
  // Positive control: run for real, the removals are sent.
  assert.deepEqual(removals((await runReal('exclusive-groups', cfg, 'Group Check', {}, asks))), ['1-22', '2-21', '3-22']);

  const joiner = { client_type: '0', client_database_id: '9', client_servergroups: '56,22,21' };
  const join = await run('exclusive-groups', cfg, 'Client Enter', joiner, asks);
  assert.deepEqual(removals(join.writes), ['9-22']);
  assert.ok(!join.sent.some((c) => c.command === 'servergroupclientlist'), 'no member lists read for a joiner');
  assert.deepEqual((await run('exclusive-groups', cfg, 'Client Enter', { ...joiner, client_servergroups: '56,22' })).writes, [], 'one group only: nothing to do');
  assert.deepEqual((await run('exclusive-groups', cfg, 'Client Enter', { ...joiner, client_servergroups: '20,210' })).writes, [], '210 is not 21');
  assert.equal(template('exclusive-groups').flowDataFactory({ ...cfg, checkOnJoin: 'no' }).nodes.length, 2);

  const many = Array.from({ length: 150 }, (_, i) => String(1000 + i));
  const capped = await run('exclusive-groups', cfg, 'Group Check', {}, { servergroupclientlist: (p: any) => (p.sgid === '22' ? [] : many.map((cldbid) => ({ cldbid }))) });
  assert.equal(capped.writes.length, EXCLUSIVE_GROUPS_MAX_PER_RUN);
  assert.ok(capped.report.steps.some((s) => s.logs.some((l) => l.level === 'warn' && l.message.includes('stopped after 100'))));
  // A single group is a configuration mistake, reported instead of doing nothing silently.
  const one = await rig().runner.test({ id: 1, name: 'x', serverConfigId: 1, virtualServerId: 1, flowData: normalizeFlowData(template('exclusive-groups').flowDataFactory({ groupIds: '20', checkOnJoin: 'no' })) } as any, 'tpl_1', 'event', {});
  assert.match(String(one.error ?? one.steps.map((s) => s.error).join(' ')), /at least two/);
});

test('Staff Online: names of the online team in the description, away and excluded channels left out; empty text when nobody; count in the name on request', async () => {
  const clients = [
    { clid: '1', cid: '1', client_type: '0', client_nickname: 'Zed', client_servergroups: '6', client_away: '0' },
    { clid: '2', cid: '1', client_type: '0', client_nickname: 'anna', client_servergroups: '56,9', client_away: '0' },
    { clid: '3', cid: '1', client_type: '0', client_nickname: 'Sleepy', client_servergroups: '6', client_away: '1' },
    { clid: '4', cid: '12', client_type: '0', client_nickname: 'Parked', client_servergroups: '9', client_away: '0' },
    { clid: '5', cid: '1', client_type: '0', client_nickname: 'Guest', client_servergroups: '56', client_away: '0' },
    { clid: '6', cid: '1', client_type: '1', client_nickname: 'query', client_servergroups: '6', client_away: '0' },
  ];
  const cfg = { groupIds: '6,9', channelId: '42', skipAway: 'yes', excludeChannelIds: '12', title: 'Team', emptyText: 'Nobody here.' };
  const desc = (w: any[]) => w.filter((x) => x.command === 'channeledit' && 'channel_description' in x.params).map((x) => x.params.channel_description);
  const on = await run('staff-online', cfg, 'Every Minute', {}, { clientlist: clients });
  assert.deepEqual(desc(on.writes), ['[b]Team (2)[/b]\nanna\nZed']);
  assert.ok(on.sent.some((c) => c.command === 'clientlist' && '-away' in c.params));
  assert.deepEqual(desc((await run('staff-online', { ...cfg, skipAway: 'no' }, 'Every Minute', {}, { clientlist: clients })).writes), ['[b]Team (3)[/b]\nanna\nSleepy\nZed']);
  assert.deepEqual(desc((await run('staff-online', cfg, 'Every Minute', {}, { clientlist: clients.slice(4) })).writes), ['[b]Team[/b]\nNobody here.']);
  const named = await run('staff-online', { ...cfg, countInName: 'yes', nameTemplate: '[cspacer]Team: {{temp.staffOnline}}' }, 'Every Minute', {}, { clientlist: clients });
  assert.ok(named.writes.some((x) => x.command === 'channeledit' && x.params.channel_name === '[cspacer]Team: 2' && x.params.cid === '42'));
});

test('Dynamic Server Name: only the name, only when it differs, cut to 64 characters', async () => {
  const humans = [{ clid: '1', client_type: '0' }, { clid: '2', client_type: '0' }, { clid: '3', client_type: '1' }];
  const named = (current: string, nameTemplate = 'My Server | {{temp.onlineCount}} online') =>
    run('dynamic-server-name', { nameTemplate, schedule: '*/5 * * * *' }, 'Name Timer', {}, { clientlist: humans, serverinfo: [{ virtualserver_name: current }] });
  const changed = await named('Old name');
  assert.deepEqual(changed.writes, [{ command: 'serveredit', params: { virtualserver_name: 'My Server | 2 online' } }]);
  assert.deepEqual((await named('My Server | 2 online')).writes, [], 'unchanged: nothing written, so a flow on "server edited" cannot loop');
  const long = await named('Old', `${'Ä'.repeat(62)}🎉🎉🎉`);
  const written = long.writes[0].params.virtualserver_name;
  assert.equal([...written].length, 64);
  assert.ok(written.endsWith('🎉🎉'), 'an emoji is not cut in half');
  assert.deepEqual((await named('Old', '   ')).writes, [], 'empty name: nothing changed');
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
