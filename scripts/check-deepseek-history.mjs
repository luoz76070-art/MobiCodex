import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { createDeepSeekBridge, harnessSupport } from '../plugins/mobile-deepseek/bridge.mjs';
import { registerFixtureAgent } from './deepseek-check-fixtures.mjs';

// Explicit official-algorithm check. Only detached synthetic storage and handles, no model.
const runtime = process.argv[2];
if (!runtime || !path.isAbsolute(runtime) || process.argv.length !== 3) throw new Error('Usage: node scripts/check-deepseek-history.mjs <absolute-isolated-runtime-directory>');
const packages = path.join(runtime, 'node_modules/@deepseek-ai');
async function packageVersion(name) { return JSON.parse(await fs.readFile(path.join(packages, name, 'package.json'), 'utf8')).version; }
const version = await packageVersion('dsh-llm');
assert.ok(harnessSupport(version), 'Unsupported isolated runtime');
const load = name => import(pathToFileURL(path.join(packages, name, 'lib/index.js')).href);
// 0.3 moved ctx.sessions (SessionStore, Session) out of dsh-session into dsh-session-store.
const sessionStorePackage = await fs.access(path.join(packages, 'dsh-session-store', 'package.json')).then(() => 'dsh-session-store', () => 'dsh-session');
const usesSessionData = sessionStorePackage === 'dsh-session-store';
const official = path.join(packages, 'dsh-api-session-controller/lib/index.js');
for (const name of ['dsh-api-session-controller',
  ...(usesSessionData ? [sessionStorePackage, 'dsh-agent-loop-testkit', 'dsh-session-data-persisted'] : [])]) {
  assert.equal(await packageVersion(name), version);
}
const officialSource = await fs.readFile(official, 'utf8');
const splitHistory = /\b(?:var|let|const|class) HistoryController\b/u.test(officialSource);
const copy = path.join(path.dirname(official), `mobile-history-check-${randomUUID()}.mjs`);
// Export the actual bundled algorithms; since 0.2.2 passive history is separate from Web activation.
await fs.writeFile(copy, officialSource + `\nexport { ApiSessionList, ${splitHistory ? 'HistoryController' : 'SessionHistoryController'} as OfficialHistoryController, SessionCommandController };\n`);
let ctx, bridge, reader, stream, restoredData, detachSession;
const checks = {};
try {
  const [{ Context }, { Session, SessionStore }, { AgentRegistry }, { default: Query }, { default: Projections }, { titleProjectionDefinition }, { SessionPersistence }, { createUserMessage }, { SessionController, ApiSessionList, OfficialHistoryController, SessionCommandController }] = await Promise.all([
    load('cordis'), load(sessionStorePackage), load('dsh-agent'), load('dsh-session-query'), load('dsh-session-projection'), load('dsh-session-title'), load('dsh-session-persistence'), load('dsh-llm'), import(pathToFileURL(copy).href),
  ]);
  ctx = new Context();
  const testkit = usesSessionData ? await load('dsh-agent-loop-testkit') : undefined;
  if (testkit) {
    const { default: PersistedSessionDataService } = await load('dsh-session-data-persisted');
    await ctx.plugin(PersistedSessionDataService).await();
  }
  await Promise.all([SessionStore, AgentRegistry, Query, Projections].map(plugin => ctx.plugin(plugin).await()));
  await ctx.sessionProjections.register(titleProjectionDefinition);
  const directory = path.join(runtime, 'synthetic-workspace'), persisted = new Map();
  let reads = 0, readHandles = 0, resumes = 0, admissions = 0;
  class MemoryPersistence extends SessionPersistence {
    async list() { return [...persisted.values()].map(value => ({ header: value.header, revision: 'one', formatStatus: 'current' })); }
    async stat(id) { const value = persisted.get(id); return value && { header: value.header, revision: 'one', formatStatus: 'current' }; }
    async open(id, mode) {
      const value = persisted.get(id); assert.ok(value);
      const handle = { header: value.header, inheritedEventCount: 0,
        async read() { return { events: structuredClone(value.events), eventState: 'detached' }; },
      };
      if (testkit && mode === 'write') {
        assert.equal(resumes, 1, 'Only an explicit prompt may open a write handle');
        return { ...handle,
          async append(events) { value.events = [...value.events, ...structuredClone(events)]; },
          async close() {},
        };
      }
      assert.equal(mode, 'read'); reads++; readHandles++;
      return { ...handle, async close() { readHandles--; } };
    }
  }
  for (let n = 0; n < 72; n++) {
    const id = `official-cold-${n}`, meta = { cwd: n % 2 ? directory : path.join(runtime, 'other-workspace') };
    // Build detached synthetic logs before mounting the in-memory persistence backend.
    const session = testkit
      ? await testkit.createDetachedSession(ctx, { id, meta })
      : Session.create(id, undefined, ctx.sessions.prepare(id, { meta }).header);
    for (let i = 0; i < (n === 0 ? 95 : 0); i++) session.append('user/message', createUserMessage({ content: [{ type: 'text', text: `官方分页消息 ${i}` }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    persisted.set(session.id, { header: session.header, events: session.snapshotEvents() });
  }
  await ctx.plugin(MemoryPersistence).await();
  const list = new ApiSessionList(ctx, 8), history = new OfficialHistoryController(ctx, () => assert.fail('viewing must never promote'));
  if (splitHistory) await list.initialize();
  const resolver = { async resolveAgent(id) {
    resumes++;
    let session;
    if (testkit) {
      restoredData = await ctx.sessionData.open(id, { mode: 'write' });
      session = testkit.prepareStoredSession(ctx, restoredData, { mode: 'restore' });
      await restoredData.flush();
      detachSession = ctx.sessions.enter(session);
      ctx.sessions.announce(session);
    } else {
      const seed = persisted.get(id);
      session = ctx.sessions.create(id, { meta: seed.header, seed: structuredClone(seed.events) });
    }
    const agent = { id, session, ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, followup(message) {
      admissions++; session.append('user/message', message, { surfaceOp: 'append' });
    }, steer() { assert.fail('cold send uses queue'); }, cancel() { assert.fail('no interruption'); } };
    await registerFixtureAgent(ctx, agent, testkit); return { agent };
  } };
  const commandContext = ctx.extend({
    attachments: { admitPromptContent: async content => content },
    fileUploads: { bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }) },
  });
  const commands = new SessionCommandController(commandContext, resolver, directory);
  const service = Object.create(SessionController.prototype);
  service.ctx = { invocation: undefined, remoteAccess: { allows: () => true } }; service.listState = list; service.commands = commands;
  service[splitHistory ? 'historyController' : 'history'] = history;
  // Use public official list/page/prompt methods with their actual inner algorithms.
  ctx.reflect.provide('sessionController', service);
  const token = randomBytes(32).toString('base64url');
  const facade = { agents: ctx.agents, sessionQuery: ctx.sessionQuery, on: (...args) => ctx.on(...args), get: name => ctx.get(name) };
  bridge = createDeepSeekBridge(facade, { port: 0, token, directory, scope: 'all' }, createUserMessage, version);
  const base = `http://127.0.0.1:${(await bridge.ready).port}`;
  const json = async (route, body) => {
    const result = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(4000) });
    const data = await result.json(); assert.equal(result.status, 200, JSON.stringify(data)); return data;
  };
  const first = await json('/sessions?range=all'); assert.equal(first.sessions.length, 50); assert.ok(first.cursor);
  const second = await json('/sessions?range=all&cursor=' + first.cursor); assert.equal(second.sessions.length, 22);
  assert.equal(reads, 0); assert.equal(ctx.agents.list().length, 0); checks.officialMetadataNoLogRead = true;
  const found = await json('/sessions?range=all&search=official-cold-0'); assert.equal(found.sessions.length, 1); const id = found.sessions[0].id;
  const observation = await ctx.sessionQuery.observeSession('official-cold-0', { projectionMode: 'none' });
  try { assert.equal(observation.source, 'prepared'); } finally { observation[Symbol.dispose](); }
  stream = new AbortController();
  const response = await fetch(`${base}/sessions/${id}/events`, { headers: { authorization: `Bearer ${token}` }, signal: stream.signal });
  assert.equal(response.status, 200); reader = response.body.getReader(); let buffer = ''; const decoder = new TextDecoder();
  async function next(predicate) {
    const timer = setTimeout(() => stream.abort(), 4000);
    try { for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary < 0) { const item = await reader.read(); assert.equal(item.done, false); buffer += decoder.decode(item.value, { stream: true }); continue; }
      const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
      if (frame.startsWith('data: ')) { const value = JSON.parse(frame.slice(6)); if (predicate(value)) return value; }
    } } finally { clearTimeout(timer); }
  }
  const snapshot = await next(() => true), ids = new Set(snapshot.messages.map(message => message.id)); let cursor = snapshot.historyCursor;
  assert.equal(snapshot.messages.length, 40);
  while (cursor) { const page = await json(`/sessions/${id}/history?cursor=${cursor}`); for (const message of page.messages) { assert.ok(!ids.has(message.id)); ids.add(message.id); } cursor = page.cursor; }
  assert.equal(ids.size, 95); assert.equal(ctx.agents.list().length, 0); assert.equal(resumes, 0); assert.equal(readHandles, 0); checks.officialPreparedPagesNoActivation = true;
  const requestId = randomUUID();
  const receipt = await json(`/sessions/${id}/messages`, { controlToken: snapshot.control.token, clientMessageId: requestId, text: '隔离原线程继续', delivery: 'queue' });
  assert.notEqual(receipt.delivery, 'uncertain', 'The fixture prompt must reach the official command controller');
  const confirmed = await next(value => value.submission?.delivery === 'confirmed');
  assert.equal(confirmed.session.id, id); assert.equal(resumes, 1); assert.equal(admissions, 1);
  assert.equal(ctx.agents.get('official-cold-0').session.snapshotEvents().at(-1).data.source.rpcId, requestId); checks.officialPromptRpcConfirmation = true;
  // Actual official public command deduplicates its requestId too; it cannot admit twice.
  resolver.resolveAgent = async id => ({ agent: ctx.agents.get(id) });
  await service.prompt({ sessionId: 'official-cold-0', requestId, mode: 'queue', content: [{ type: 'text', text: '隔离原线程继续' }] }, new AbortController().signal);
  assert.equal(admissions, 1); checks.officialRequestDeduplication = true;
  console.log(JSON.stringify({ version, checks, externalModelRequests: 0, userProfilesChanged: false, originalUserSessionsRead: false }, null, 2));
} catch (error) {
  throw new Error(`History check failed after: ${Object.keys(checks).join(', ') || 'setup'}`, { cause: error });
} finally {
  try {
    stream?.abort(); await reader?.cancel().catch(() => {}); await bridge?.stop();
    await restoredData?.close(); detachSession?.();
    await ctx?.fiber.dispose();
  } finally { await fs.rm(copy, { force: true }); }
}
