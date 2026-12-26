// The CC Desk route A pieces that run without a CC Desk install: the asar writer, the bridge hooks and the
// control hook. The end-to-end checks against a CC Desk service are in integrations/cc-desk/test (local only).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodeAsar, packedFiles, readAsar, readEntry, withChanges } from "../integrations/cc-desk/asar.mjs";
import { attachControl, createConnectionControl, recordTask, RELAYED, socketPathFor, taskWanted } from "../integrations/cc-desk/control.mjs";
import { createOpenings } from "../integrations/cc-desk/mobicodex-opening.mjs";
import { HOOKS, IMPORT_LINE, patchBridge } from "../integrations/cc-desk/patch.mjs";

const scratch = mkdtempSync(join(tmpdir(), "mc-ccdesk-"));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

function archiveFile(name, header, data) {
  const path = join(scratch, name);
  writeFileSync(path, encodeAsar(header, data));
  return path;
}

test("asar: reads files and writes changes without moving the others", () => {
  const a = Buffer.from("first file");
  const b = Buffer.from("second, in a directory");
  const header = { files: { "a.txt": { size: a.length, offset: "0" }, dir: { files: { "b.txt": { size: b.length, offset: String(a.length) } } }, "u.node": { size: 3, unpacked: true } } };
  const archive = readAsar(archiveFile("plain.asar", header, [a, b]));
  assert.deepEqual(packedFiles(archive), ["a.txt", "dir/b.txt"]);
  assert.equal(readEntry(archive, "dir/b.txt").toString(), b.toString());
  assert.equal(Buffer.compare(withChanges(archive, {}), archive.bytes), 0, "an archive without changes is written back byte for byte");
  const path = join(scratch, "changed.asar");
  writeFileSync(path, withChanges(archive, { "a.txt": Buffer.from("replaced"), "dir/c.txt": Buffer.from("added") }));
  const changed = readAsar(path);
  assert.equal(readEntry(changed, "a.txt").toString(), "replaced");
  assert.equal(readEntry(changed, "dir/c.txt").toString(), "added");
  assert.equal(readEntry(changed, "dir/b.txt").toString(), b.toString());
  assert.equal(changed.header.files.dir.files["b.txt"].offset, String(a.length));
  assert.equal(changed.header.files["a.txt"].integrity.algorithm, "SHA256");
  assert.throws(() => withChanges(archive, { "u.node": Buffer.from("x") }), /cannot be replaced/);
  assert.throws(() => readEntry(archive, "u.node"), /not a file packed/);
});

const anchors = HOOKS.map((hook) => hook.after ?? hook.before ?? hook.replace);
const bridge = ['import { createRequire } from "node:module";', ...anchors.map((anchor, index) => `\t\t// part ${index}\n\t\t${anchor}`), ""].join("\n");

test("bridge hooks: each anchor is used once and nothing else changes", () => {
  const patched = patchBridge(bridge);
  assert.ok(patched.startsWith(IMPORT_LINE));
  assert.match(patched, /const mobicodex = mobicodexAttachControl\(\{/);
  assert.match(patched, /let offerReceived = false;\n\t\tconst mobicodex/);
  assert.match(patched, /if \(mobicodex\.fromWindow\(message\) === false\) return;/);
  assert.match(patched, /mobicodex\.observe\(message\);\n\t\t\tif \(message\.type === "connection\.error"/);
  assert.match(patched, /\} else if \(mobicodex\.consume\(message\)\) \{\} else if \(local\.readyState/);
  const stripped = patched.slice(IMPORT_LINE.length)
    .replace(/\n\t\tconst mobicodex = mobicodexAttachControl\(\{[\s\S]*?\n\t\t\}\);/, "")
    .replace("\n\t\t\t\tif (mobicodex.fromWindow(message) === false) return;", "")
    .replace("mobicodex.observe(message);\n\t\t\t", "")
    .replace("} else if (mobicodex.consume(message)) {} else if", "} else if");
  assert.equal(stripped, bridge);
  assert.throws(() => patchBridge(patched), /patched already/);
  assert.throws(() => patchBridge(bridge.replace(anchors[1], "")), /exactly once/);
  assert.throws(() => patchBridge(`${bridge}\n${anchors[2]}`), /exactly once/);
});

function fakeConnection(options = {}) {
  const sent = [];
  const control = createConnectionControl({ send: (text) => sent.push(JSON.parse(text)), timeoutMs: options.timeoutMs ?? 2000, ...options });
  return { control, sent };
}
const event = (sessionId, type = "text.delta") => ({ type: "session.event", event: { sessionId, runId: randomUUID(), sequence: 1, createdAt: "", payload: { type } } });

test("control: writes wait for the execution channel", async () => {
  const { control } = fakeConnection();
  await assert.rejects(control.relay({ type: "run.cancel", requestId: randomUUID(), sessionId: randomUUID(), runId: randomUUID() }), { code: "not_ready" });
  control.observe({ type: "ready", adapter: "claude-code", connectionId: randomUUID(), version: "0.3.2", protocolVersion: 17 });
  assert.equal(control.writable, false);
  control.observe({ type: "tunnel.ready" });
  assert.equal(control.writable, true);
  control.observe({ type: "connection.error" });
  assert.equal(control.writable, false);
  const simulation = fakeConnection().control;
  simulation.observe({ type: "ready", adapter: "simulation" });
  assert.equal(simulation.writable, true);
});

test("control: replies go to the relay, never to the window, even when late", async () => {
  const { control, sent } = fakeConnection({ timeoutMs: 50 });
  control.observe({ type: "ready", adapter: "simulation" });
  const requestId = randomUUID();
  const reply = control.relay({ type: "message.send", requestId, sessionId: randomUUID(), text: "hi" });
  assert.equal(sent[0].requestId, requestId);
  assert.equal(control.consume({ type: "response", requestId, ok: false, code: "other_device", message: "elsewhere" }), true);
  assert.deepEqual(await reply, { ok: false, sessionId: undefined, code: "other_device", message: "elsewhere" });
  const slow = randomUUID();
  await assert.rejects(control.relay({ type: "run.continue", requestId: slow, sessionId: randomUUID() }), { code: "timeout" });
  assert.equal(control.consume({ type: "response", requestId: slow, ok: true }), true, "a reply after the timeout stays off the window");
  assert.equal(control.consume({ type: "response", requestId: randomUUID(), ok: true }), false, "the window's own replies pass");
});

test("control: live events of a session only the phone drives stay off the window", async () => {
  const { control } = fakeConnection();
  control.observe({ type: "ready", adapter: "simulation" });
  const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()];
  control.fromWindow({ type: "session.subscribe", sessionId: A });
  const sending = control.relay({ type: "message.send", requestId: randomUUID(), sessionId: B, text: "from the phone" });
  assert.equal(control.consume(event(B)), true);
  assert.equal(control.consume({ type: "session.fragment", sessionId: B, runId: randomUUID(), payload: { type: "text.delta" } }), true);
  assert.equal(control.consume(event(A)), false);
  assert.equal(control.consume({ type: "session.updated", session: { id: B } }), false, "the session list still updates");
  control.relay({ type: "message.send", requestId: randomUUID(), sessionId: A, text: "to the session on screen" }).catch(() => {});
  assert.equal(control.consume(event(A)), false);
  control.fromWindow({ type: "session.subscribe", sessionId: B });
  assert.equal(control.consume(event(B)), false, "once the window follows it the events are the window's");
  control.relay({ type: "message.send", requestId: randomUUID(), sessionId: C, text: "another" }).catch(() => {});
  assert.deepEqual(control.phoneOnlySessions(), [C]);
  control.fromWindow({ type: "message.send", requestId: randomUUID(), sessionId: C, text: "typed in the window" });
  assert.deepEqual(control.phoneOnlySessions(), []);
  const createId = randomUUID();
  control.relay({ type: "message.send", requestId: randomUUID(), sessionId: A, text: "x" }).catch(() => {});
  control.fromWindow({ type: "session.create", requestId: createId, title: "new", projectPath: "/tmp/new" });
  const created = randomUUID();
  control.observe({ type: "response", requestId: createId, ok: true, sessionId: created });
  control.relay({ type: "message.send", requestId: randomUUID(), sessionId: B, text: "y" }).catch(() => {});
  assert.deepEqual(control.phoneOnlySessions(), [B], "creating a session follows it alone, as the service does");
  control.observe({ type: "session.deleted", sessionId: B });
  assert.deepEqual(control.phoneOnlySessions(), []);
  control.close();
  await assert.rejects(sending, { code: "connection_closed" });
  await assert.rejects(control.relay({ type: "run.continue", requestId: randomUUID(), sessionId: A }), { code: "not_connected" });
});

test("control: a scheduled task goes before the read of its session, and again when refused for now", async () => {
  const shown = [];
  const logs = [];
  const pace = { again: 5, slowest: 10, patience: 400, idle: 60, settle: 20 };
  const carried = [];
  const became = [];
  const onTask = (task) => became.push([task.name, task.state, task.code ?? ""]);
  const { control, sent } = fakeConnection({ toWindow: (text) => shown.push(JSON.parse(text)), log: (line) => logs.push(line), carried, pace, onTask });
  // As the bridge does: what the hooks let through goes on.
  const window = (message) => { if (control.fromWindow(message) !== false) sent.push(message); };
  const service = (message) => { control.observe(message); if (!control.consume(message)) shown.push(message); };
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const made = (title) => {
    const [requestId, sessionId] = [randomUUID(), randomUUID()];
    window({ type: "session.create", requestId, title, projectPath: "/tmp/x" });
    service({ type: "response", requestId, ok: true, sessionId });
    window({ type: "session.status", requestId: randomUUID(), sessionId });
    return sessionId;
  };
  service({ type: "ready", adapter: "claude-code" });
  const refused = (requestId, code = "native_busy") => service({ type: "response", requestId, ok: false, code, message: "later" });

  const task = made("每周审核");
  assert.equal(sent.at(-1).type, "session.create", "the read waits");
  const requestId = randomUUID();
  window({ type: "message.send", requestId, sessionId: task, text: "[定时任务「每周审核」· 计划时间 …]\n\n做事" });
  shown.length = 0;
  refused(requestId);
  await pause(30);
  const second = sent.at(-1);
  assert.deepEqual([second.type, second.text.endsWith("做事"), second.requestId === requestId], ["message.send", true, false]);
  const told = { type: "response", requestId, ok: true, sessionId: task };
  assert.deepEqual(shown, [told], "the window waits ten seconds only, so it is told at once");
  refused(second.requestId, "capacity");
  await pause(30);
  const third = sent.at(-1);
  service({ type: "response", requestId: third.requestId, ok: true, sessionId: task });
  assert.deepEqual(shown, [told], "and once");
  assert.deepEqual(became, [["每周审核", "waiting", "native_busy"], ["每周审核", "sent", ""]]);
  assert.equal(sent.at(-1), third, "the read still waits for the run to settle");
  await pause(40);
  assert.equal(sent.at(-1).type, "session.status");
  assert.deepEqual(logs, ["MobiCodex control: scheduled task refused (native_busy); trying again.", "MobiCodex control: scheduled task sent after 3 attempts."]);

  // Not for good reasons, not for ever.
  const other = randomUUID();
  window({ type: "message.send", requestId: other, sessionId: task, text: "[定时任务「每周审核」]" });
  refused(other, "other_device");
  assert.equal(shown.at(-1).code, "other_device");
  const late = randomUUID();
  window({ type: "message.send", requestId: late, sessionId: task, text: "[定时任务「没完没了」· 计划时间 …]\n\n做事" });
  for (let count = sent.length, id = late; became.at(-1)[1] !== "failed"; count = sent.length) {
    refused(id);
    for (let i = 0; i < 50 && sent.length === count && became.at(-1)[1] !== "failed"; i++) await pause(2);
    id = sent.at(-1).requestId;
  }
  assert.deepEqual(became.at(-1), ["没完没了", "failed", "native_busy"]);
  assert.equal(shown.filter((message) => message.requestId === late).length, 1);

  // What the user does is left alone, and a read is not held for a message that does not come.
  made("新会话");
  assert.equal(sent.at(-1).type, "session.status");
  const typed = randomUUID();
  window({ type: "message.send", requestId: typed, sessionId: task, text: "你好" });
  refused(typed);
  assert.equal(shown.at(-1).requestId, typed);
  const before = sent.length;
  made("没有发话的任务");
  assert.equal(sent.length, before + 1);
  await pause(90);
  assert.equal(sent.at(-1).type, "session.status");

  // The connection ends while one is waiting: nothing more on this one, and on with it over the next.
  const closing = randomUUID();
  window({ type: "message.send", requestId: closing, sessionId: task, text: "[定时任务「每周审核」] 断线" });
  refused(closing);
  assert.equal(shown.at(-1).requestId, closing);
  const [count, seen] = [sent.length, shown.length];
  control.close();
  await pause(30);
  assert.equal(sent.length, count, "nothing is sent on a closed connection");
  const next = fakeConnection({ toWindow: (text) => shown.push(JSON.parse(text)), carried, pace });
  await pause(80);
  assert.equal(next.sent.length, 0, "not before the new connection can run commands");
  next.control.observe({ type: "tunnel.ready" });
  await pause(90);
  assert.deepEqual([next.sent.length, next.sent[0].text, next.sent[0].sessionId], [1, "[定时任务「每周审核」] 断线", task]);
  const taken = { type: "response", requestId: next.sent[0].requestId, ok: true, sessionId: task };
  next.control.observe(taken);
  assert.equal(next.control.consume(taken), true);
  assert.deepEqual([shown.length, carried.length], [seen, 0], "the new window did not ask for it");
  next.control.close();
});

test("control: a waiting task that is switched off is dropped, and one run again by hand goes out once", async () => {
  const shown = [];
  const became = [];
  let on = true;
  const { control, sent } = fakeConnection({ toWindow: (text) => shown.push(JSON.parse(text)), wanted: () => on, onTask: (task) => became.push(task.state), pace: { again: 5, slowest: 1000, patience: 5000, idle: 5000, settle: 5 } });
  control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  const run = (text) => {
    const message = { type: "message.send", requestId: randomUUID(), sessionId, text };
    if (control.fromWindow(message) !== false) sent.push(message);
    return message.requestId;
  };
  const refuse = () => control.observe({ type: "response", requestId: sent.at(-1).requestId, ok: false, code: "capacity" });
  run("[定时任务「甲」· 计划时间 1]\n\n做事");
  refuse(); // the next attempt is half a second away
  const again = run("[定时任务「甲」· 计划时间 2]\n\n做事");
  assert.deepEqual([sent.length, sent[1].text.includes("计划时间 1"), shown.at(-1).requestId, shown.at(-1).ok], [2, true, again, true]);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(sent.length, 2, "the attempt that was planned is not made as well");
  refuse();
  run("[定时任务「乙」· 计划时间 2]\n\n别的事");
  assert.equal(sent.length, 3, "another task is another message");
  on = false;
  refuse();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(sent.length, 3);
  assert.deepEqual(became, ["waiting", "waiting", "stopped", "stopped"]);
  control.close();
});

test("control: a task's message lost with the connection goes again only if it never arrived", async () => {
  const pace = { again: 5, slowest: 10, patience: 5000, idle: 5, settle: 5 };
  for (const [what, change, times, state] of [
    ["as it was", {}, 1, null],
    ["changed since", { updatedAt: "2026-01-02T00:00:00Z" }, 0, "sent"],
    ["running", { activeRun: { id: randomUUID(), status: "running" } }, 0, "sent"],
    ["gone", null, 0, "unknown"],
  ]) {
    const carried = [];
    const became = [];
    const session = { id: randomUUID(), projectPath: "/x", updatedAt: "2026-01-01T00:00:00Z", activeRun: null };
    const first = fakeConnection({ carried, pace });
    first.control.observe({ type: "ready", adapter: "claude-code", sessions: [session] });
    first.control.fromWindow({ type: "message.send", requestId: randomUUID(), sessionId: session.id, text: "[定时任务「甲」· 计划时间 1]\n\n做事" });
    first.control.close();
    const next = fakeConnection({ carried, pace, onTask: (task) => became.push(task.state) });
    next.control.observe({ type: "ready", adapter: "claude-code", sessions: change ? [{ ...session, ...change }] : [] });
    next.control.observe({ type: "tunnel.ready" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual([next.sent.length, became[0] ?? null], [times, state], what);
    next.control.close();
  }
  // Away for longer than a task is tried for: said, not silent.
  const became = [];
  const late = fakeConnection({ carried: [{ name: "甲", until: Date.now() - 1, message: { sessionId: randomUUID() } }], pace, onTask: (task) => became.push([task.state, task.code]) });
  late.control.observe({ type: "tunnel.ready" });
  assert.deepEqual([late.sent.length, became], [0, [["failed", "not_connected"]]]);
});

test("control: whether a task is still wanted, and the record of tasks", () => {
  const file = join(scratch, "schedules.json");
  const task = { name: "每周审核", prompt: "做事" };
  const write = (tasks) => writeFileSync(file, `\uFEFF${JSON.stringify({ tasks })}`);
  const weekly = { type: "weekly", days: [7], time: "20:40" };
  assert.equal(taskWanted(join(scratch, "nothing.json"), task), true);
  for (const [tasks, wanted] of [
    [[{ ...task, enabled: true, schedule: weekly }], true],
    [[{ ...task, enabled: false, schedule: weekly }], false],
    [[], false],
    [[{ ...task, prompt: "改过的事", schedule: weekly }], true],
    [[{ ...task, prompt: "另一件", schedule: { type: "once", at: "2026-01-01T09:00" } }], false],
    [[{ ...task, prompt: " 做事\n", schedule: { type: "once", at: "2026-01-01T09:00" } }], true],
    ["broken", true],
  ]) {
    write(tasks);
    assert.equal(taskWanted(file, task), wanted, JSON.stringify(tasks));
  }
  const record = join(scratch, "one.tasks.json");
  recordTask(record, { name: "a", since: 1, state: "waiting", tries: 1 }, 5);
  recordTask(record, { name: "a", since: 1, state: "sent", tries: 3 }, 6);
  for (let i = 0; i < 40; i++) recordTask(record, { name: "b", since: i, state: "failed", tries: 9 }, 7);
  const { tasks } = JSON.parse(readFileSync(record, "utf8"));
  assert.deepEqual([tasks.length, tasks.at(-1).since], [30, 39]);
});

test("control: a scheduled task sent again keeps its opening line", async () => {
  const { open, saved } = openingSetup("task");
  const site = session("/work/site");
  const { control, sent } = fakeConnection({ openings: open(), pace: { again: 1, slowest: 2, patience: 1000, idle: 50, settle: 5 } });
  control.observe({ type: "ready", adapter: "claude-code", sessions: [site] });
  const requestId = randomUUID();
  const message = { type: "message.send", requestId, sessionId: site.id, text: "[定时任务「x」]\n\n做事" };
  control.fromWindow(message);
  control.observe({ type: "response", requestId, ok: false, code: "native_busy" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sent[0].text, "[定时任务「x」]\n\n做事\n\nRead the rules and site.");
  control.observe({ type: "response", requestId: sent[0].requestId, ok: true, sessionId: site.id });
  assert.equal(saved().sessions[site.id].id, "site");
  const next = { type: "message.send", requestId: randomUUID(), sessionId: site.id, text: "再来" };
  control.fromWindow(next);
  assert.equal(next.text, "再来");
  control.close();
});

test("control: hooks never throw into the bridge", () => {
  const { control } = fakeConnection();
  assert.equal(control.consume(null), false);
  assert.doesNotThrow(() => control.observe(undefined));
  assert.doesNotThrow(() => control.fromWindow("not an object"));
});

// A computer with rules for everything and notes for one project.
function openingSetup(name) {
  const directory = join(scratch, name);
  mkdirSync(directory, { recursive: true });
  const at = (file) => join(directory, file);
  writeFileSync(at("RULES.md"), "rules 1");
  writeFileSync(at("site.md"), "site 1");
  const write = (openings) => writeFileSync(at("openings.json"), JSON.stringify({ openings }));
  write([
    { id: "other", paths: ["/"], line: "Read the rules.", now: [at("RULES.md")] },
    { id: "site", paths: ["/work/site"], line: "Read the rules and site.", again: "Site changed; read again.", now: [at("RULES.md")], later: [at("site.md")] },
    { id: "quiet", paths: ["/work/site/jobs"], line: null },
  ]);
  let clock = 1_000_000;
  const open = () => createOpenings({ config: at("openings.json"), state: at("state.json"), now: () => clock });
  return { at, write, open, pass: (ms) => { clock += ms; }, saved: () => JSON.parse(readFileSync(at("state.json"), "utf8")) };
}
const session = (projectPath) => ({ id: randomUUID(), projectPath });
function sendTo(openings, { id }, text = "hello", { ok = true, requestId = randomUUID() } = {}) {
  const left = openings.text({ type: "message.send", requestId, sessionId: id, text });
  if (ok !== null) openings.observe({ type: "response", requestId, ok, sessionId: id });
  return left;
}

test("opening: the first message of a session ends with its project's line, later ones do not", () => {
  const { open, saved } = openingSetup("first");
  const openings = open();
  const [site, inside, sibling, quiet, home] = ["/work/site", "/work/site/app", "/work/site-old", "/work/site/jobs/1", "/home"].map(session);
  openings.observe({ type: "ready", sessions: [site, inside, sibling, quiet] });
  openings.observe({ type: "session.updated", session: home });
  assert.equal(sendTo(openings, site, "hello  "), "hello\n\nRead the rules and site.");
  assert.equal(sendTo(openings, site), "hello");
  assert.equal(sendTo(openings, inside), "hello\n\nRead the rules and site.");
  assert.equal(sendTo(openings, sibling), "hello\n\nRead the rules.", "a name that only begins alike is another directory");
  assert.equal(sendTo(openings, home), "hello\n\nRead the rules.");
  assert.equal(sendTo(openings, quiet), "hello");
  const restarted = open();
  assert.equal(sendTo(restarted, session("/work/site")), "hello", "nothing for a session it knows nothing of");
  restarted.observe({ type: "ready", sessions: [site] });
  assert.equal(sendTo(restarted, site), "hello", "remembered over a restart");
  assert.ok(!JSON.stringify(saved()).includes("hello"), "what the user writes is not kept");
});

test("opening: a session created here is known by the directory it was created in", () => {
  const openings = openingSetup("created").open();
  const requestId = randomUUID();
  const id = randomUUID();
  openings.fromWindow({ type: "session.create", requestId, title: "new", projectPath: "/work/site" });
  openings.observe({ type: "response", requestId, ok: true, sessionId: id });
  assert.match(sendTo(openings, { id }), /site\.$/);
});

test("opening: told again when the rules change, when the project moved on for a while, and after a compaction", () => {
  const { at, open, pass } = openingSetup("again");
  const openings = open();
  const site = session("/work/site");
  openings.observe({ type: "ready", sessions: [site] });
  sendTo(openings, site);
  writeFileSync(at("RULES.md"), "rules 1");
  assert.equal(sendTo(openings, site), "hello", "written again with the same content");
  writeFileSync(at("RULES.md"), "rules 2");
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.");
  writeFileSync(at("site.md"), "site 2");
  assert.equal(sendTo(openings, site), "hello", "most likely this session's own note");
  pass(6 * 3600_000);
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.");
  assert.equal(sendTo(openings, site), "hello");
  openings.observe({ type: "session.event", event: { sessionId: site.id, payload: { type: "native.compact" } } });
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.");
  openings.observe({ type: "session.updated", session: { ...site, projectPath: "/elsewhere" } });
  assert.equal(sendTo(openings, site), "hello\n\nRead the rules.", "moved to another project");
});

test("opening: a compaction out of sight shows in the session's record", () => {
  const { open, saved } = openingSetup("away");
  let openings = open();
  const site = session("/work/site");
  const record = (compacted) => ({ type: "session.updated", session: { ...site, ...(compacted === undefined ? {} : { prompt: { projectPath: site.projectPath, compacted } }) } });
  openings.observe({ type: "ready", sessions: [site] });
  sendTo(openings, site);
  openings.observe(record(undefined));
  assert.equal(sendTo(openings, site), "hello");
  openings.observe(record(true));
  openings.observe(record(true));
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.");
  openings.observe(record(true));
  openings = open(); // a restart in between, with the flag still up
  openings.observe({ ...record(true), type: "ready", session: undefined, sessions: [record(true).session] });
  assert.equal(sendTo(openings, site), "hello", "once for each compaction");
  openings.observe(record(undefined));
  assert.equal(saved().sessions[site.id].compacted, undefined);
  openings.observe(record(true));
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.");
});

test("opening: a message sent again is the same message", () => {
  const { at, open } = openingSetup("resend");
  const site = session("/work/site");
  let openings = open();
  openings.observe({ type: "ready", sessions: [site] });
  const requestId = randomUUID();
  const left = sendTo(openings, site, "hello", { requestId, ok: null });
  assert.equal(sendTo(openings, site, "and more", { ok: null }), "and more", "not twice while the first is on its way");
  openings.close();
  openings = open();
  openings.observe({ type: "ready", sessions: [site] });
  writeFileSync(at("RULES.md"), "rules 2");
  assert.equal(sendTo(openings, site, "hello", { requestId }), left);
  assert.equal(sendTo(openings, site), "hello", "told by the message that was sent again");
  const plain = randomUUID();
  sendTo(openings, site, "plain", { requestId: plain, ok: null });
  writeFileSync(at("RULES.md"), "rules 3");
  assert.equal(sendTo(openings, site, "plain", { requestId: plain }), "plain");
});

test("opening: refused messages, commands, long messages and lines already there", () => {
  const { open } = openingSetup("edges");
  const openings = open();
  const [a, b, c] = [session("/home"), session("/home"), session("/home")];
  openings.observe({ type: "ready", sessions: [a, b, c] });
  assert.match(sendTo(openings, a, "hello", { ok: false }), /rules\.$/);
  assert.match(sendTo(openings, a), /rules\.$/, "the service did not take the first one");
  assert.equal(sendTo(openings, b, "/compact"), "/compact");
  assert.equal(sendTo(openings, b, "/review src/a.ts"), "/review src/a.ts");
  const d = session("/home");
  openings.observe({ type: "session.updated", session: d });
  assert.match(sendTo(openings, d, "/Users/me/shot.png 看看这张图"), /rules\.$/, "a path is not a command");
  const long = "x".repeat(15_990);
  assert.equal(sendTo(openings, b, long), long);
  assert.match(sendTo(openings, b), /rules\.$/, "the next one with room gets it");
  assert.equal(sendTo(openings, c, "hello\n\nRead the rules."), "hello\n\nRead the rules.");
  assert.equal(sendTo(openings, c), "hello");
});

test("opening: whether the session opened the rules is noted", () => {
  const { at, open, saved } = openingSetup("read");
  const openings = open();
  const site = session("/work/site");
  openings.observe({ type: "ready", sessions: [site] });
  sendTo(openings, site);
  const tool = (input) => openings.observe({ type: "session.event", event: { sessionId: site.id, payload: { type: "tool.requested", toolId: "1", name: "Bash", input } } });
  assert.equal(saved().sessions[site.id].tools, undefined);
  tool("ls /work/site");
  assert.deepEqual([saved().sessions[site.id].tools, saved().sessions[site.id].read], [1_000_000, undefined]);
  tool(`cat ${at("RULES.md")}`);
  assert.equal(saved().sessions[site.id].read, 1_000_000);
  openings.observe({ type: "session.deleted", sessionId: site.id });
  assert.deepEqual(saved().sessions, {});
});

test("opening: without a file, or with a broken one, messages leave as written", async () => {
  const { at, open, write } = openingSetup("broken");
  const site = session("/work/site");
  const { control, sent } = fakeConnection({ openings: open() });
  control.observe({ type: "ready", adapter: "simulation", sessions: [site] });
  const relay = (text) => { void control.relay({ type: "message.send", requestId: randomUUID(), sessionId: site.id, text }).catch(() => {}); return sent.at(-1).text; };
  const type = (text) => { const message = { type: "message.send", requestId: randomUUID(), sessionId: site.id, text }; control.fromWindow(message); return message.text; };
  rmSync(at("openings.json"));
  assert.deepEqual([relay("a"), type("b")], ["a", "b"]);
  for (const broken of ["{", "null", '{"openings":3}', '{"openings":[null,{"id":"x","paths":"/","line":"y"}]}']) {
    writeFileSync(at("openings.json"), broken);
    assert.deepEqual([relay("a"), type("b")], ["a", "b"], broken);
  }
  write([{ id: "other", paths: ["/"], line: "Read this." }]);
  assert.equal(relay("from the phone"), "from the phone\n\nRead this.");
  control.observe({ type: "response", requestId: sent.at(-1).requestId, ok: true });
  assert.equal(type("typed"), "typed");
  control.close();
});

test("control socket: state, the five commands only, and replies", async (t) => {
  const env = { MOBICODEX_CCDESK_DIR: join(scratch, "control") };
  const abort = new AbortController();
  const sent = [];
  const logs = [];
  const control = attachControl({ send: (text) => sent.push(JSON.parse(text)), isOpen: () => true, signal: abort.signal, log: (line) => logs.push(line), profile: "/profiles/one/schedules.json", service: "wss://service.example/ws", env });
  const path = socketPathFor("/profiles/one/schedules.json", env);
  assert.ok(path.length < 100, "short enough for a Unix socket on macOS");
  const socket = await new Promise((resolve, reject) => {
    const attempt = (left) => {
      const probe = connect(path);
      probe.once("connect", () => resolve(probe));
      probe.once("error", (error) => (left ? setTimeout(() => attempt(left - 1), 50) : reject(error)));
    };
    attempt(40);
  });
  t.after(() => { socket.destroy(); abort.abort(); });
  const lines = [];
  let text = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    text += chunk;
    let end;
    while ((end = text.indexOf("\n")) >= 0) { lines.push(JSON.parse(text.slice(0, end))); text = text.slice(end + 1); }
  });
  const until = async (test) => { for (let i = 0; i < 100; i++) { const found = lines.find(test); if (found) return found; await new Promise((r) => setTimeout(r, 20)); } throw new Error("no such line"); };
  const ask = (request) => { const id = randomUUID(); socket.write(`${JSON.stringify({ id, ...request })}\n`); return until((m) => m.id === id); };

  assert.deepEqual((await until((m) => m.event === "state")).state, { connected: true, writable: false, adapter: null, connectionId: null, serviceVersion: null, protocolVersion: null, device: null, controlVersion: 1 });
  // The window's computer, as it signs in: its name and id are passed on, nothing else of the sign-in.
  const deviceId = randomUUID();
  control.fromWindow({ type: "auth", protocolVersion: 17, token: "SECRET-SIGN-IN-TOKEN", deviceName: "Work Mac.local", tunnel: true });
  control.fromWindow({ type: "device", id: deviceId });
  assert.deepEqual((await until((m) => m.event === "state" && m.state.device)).state.device, { id: deviceId, name: "Work Mac.local" });
  assert.ok(!lines.some((line) => JSON.stringify(line).includes("SECRET")), "the sign-in token never reaches the socket");
  assert.equal((await ask({ op: "command", command: { type: "message.send", requestId: randomUUID(), sessionId: randomUUID(), text: "x" } })).error.code, "not_ready");
  control.observe({ type: "ready", adapter: "simulation", connectionId: randomUUID(), version: "0.3.2", protocolVersion: 17 });
  await until((m) => m.event === "state" && m.state.writable);
  for (const type of ["session.delete", "settings.update", "session.subscribe", "terminal.open", "account.logout"])
    assert.equal((await ask({ op: "command", command: { type, requestId: randomUUID(), sessionId: randomUUID() } })).error.code, "not_allowed");
  assert.equal((await ask({ op: "command", command: { type: "run.cancel", requestId: "1", sessionId: randomUUID() } })).error.code, "bad_request");
  assert.equal((await ask({ op: "nope" })).error.code, "unknown_op");
  assert.deepEqual(RELAYED, ["message.send", "approval.reply", "run.cancel", "run.continue", "run.task.stop"]);

  const requestId = randomUUID();
  const sessionId = randomUUID();
  const id = randomUUID();
  socket.write(`${JSON.stringify({ id, op: "command", command: { type: "approval.reply", requestId, sessionId, runId: randomUUID(), approvalId: randomUUID(), allowed: true } })}\n`);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent[0].requestId, requestId);
  assert.equal(control.consume({ type: "response", requestId, ok: true, sessionId }), true);
  assert.deepEqual((await until((m) => m.id === id)).response, { ok: true, sessionId });

  const info = JSON.parse(readFileSync(path.replace(/\.sock$/, ".json"), "utf8"));
  assert.equal(info.service, "wss://service.example/ws");
  assert.equal(info.socket, path);
  assert.equal(info.openingVersion, 2);
  assert.ok(logs.includes("MobiCodex control: relayed approval.reply."));

  abort.abort();
  await until((m) => m.event === "state" && m.state.connected === false);
  assert.equal((await ask({ op: "status" })).state.connected, false);
  socket.destroy();
});
