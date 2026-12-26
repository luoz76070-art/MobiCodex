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
import { attachControl, createConnectionControl, endTasks, recordTask, RELAYED, socketPathFor, taskListed } from "../integrations/cc-desk/control.mjs";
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
    .replace("\n\t\t\tmobicodex.ending();", "")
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

// As the client writes a task's message.
const due = (name, prompt = "做事", at = "2026-01-01 09:00") => `[定时任务「${name}」· 计划时间 ${at}]\n\n${prompt}`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  window({ type: "message.send", requestId, sessionId: task, text: due("每周审核") });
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
  await pause(40);
  assert.equal(sent.at(-1), third);
  assert.deepEqual(logs, ["MobiCodex control: scheduled task refused (native_busy); trying again.", "MobiCodex control: scheduled task sent after 3 attempts."]);

  // Taken at once, the read waits for the run to settle.
  const prompt = made("每周审核");
  const taken = randomUUID();
  window({ type: "message.send", requestId: taken, sessionId: prompt, text: due("每周审核") });
  service({ type: "response", requestId: taken, ok: true, sessionId: prompt });
  assert.equal(sent.at(-1).requestId, taken);
  await pause(40);
  assert.equal(sent.at(-1).type, "session.status");

  // Not for good reasons, not for ever.
  const other = randomUUID();
  window({ type: "message.send", requestId: other, sessionId: task, text: due("每周审核", "别的事") });
  refused(other, "other_device");
  assert.equal(shown.at(-1).code, "other_device");
  const late = randomUUID();
  window({ type: "message.send", requestId: late, sessionId: task, text: due("没完没了") });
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
  window({ type: "message.send", requestId: closing, sessionId: task, text: due("每周审核", "断线") });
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
  assert.deepEqual([next.sent.length, next.sent[0].text, next.sent[0].sessionId], [1, due("每周审核", "断线"), task]);
  const accepted = { type: "response", requestId: next.sent[0].requestId, ok: true, sessionId: task };
  next.control.observe(accepted);
  assert.equal(next.control.consume(accepted), true);
  assert.deepEqual([shown.length, carried.length], [seen, 0], "the new window did not ask for it");
  next.control.close();
});

// A connection of the window's, with the tasks it sends and what becomes of them.
function taskSetup(options = {}) {
  const [shown, became] = [[], []];
  const { control, sent } = fakeConnection({
    toWindow: (text) => shown.push(JSON.parse(text)),
    onTask: ({ name, state, code }) => became.push([name, state, ...(code ? [code] : [])]),
    ...options,
    pace: { again: 5, slowest: 1000, patience: 5000, idle: 5, settle: 5, silent: 5000, ...options.pace },
  });
  const window = (message) => { if (control.fromWindow(message) !== false) sent.push(message); return message.requestId; };
  const service = (message) => { control.observe(message); if (!control.consume(message)) shown.push(message); };
  return {
    control, sent, shown, became, window, service,
    run: (sessionId, text) => window({ type: "message.send", requestId: randomUUID(), sessionId, text }),
    made: (projectPath, title = "任务") => {
      const [requestId, sessionId] = [randomUUID(), randomUUID()];
      window({ type: "session.create", requestId, title, projectPath });
      service({ type: "response", requestId, ok: true, sessionId });
      return sessionId;
    },
    refuse: (code = "capacity", requestId = sent.at(-1).requestId) => service({ type: "response", requestId, ok: false, code }),
    accept: (requestId = sent.at(-1).requestId) => service({ type: "response", requestId, ok: true }),
    messages: () => sent.filter((message) => message.type === "message.send"),
  };
}

test("control: a waiting task that is switched off is dropped, and one run again by hand goes out once", async () => {
  let state = "on";
  const { control, sent, shown, became, run, refuse } = taskSetup({ listed: ({ name }) => ({ state, id: name }) });
  control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  run(sessionId, due("甲", "做事", "2026-01-01 09:00"));
  refuse(); // the next attempt is half a second away
  const again = run(sessionId, due("甲", "做事", "2026-01-01 09:01"));
  assert.deepEqual([sent.length, sent[1].text.includes("09:00"), shown.at(-1).requestId, shown.at(-1).ok], [2, true, again, true]);
  await pause(600);
  assert.equal(sent.length, 2, "the attempt that was planned is not made as well");
  const third = run(sessionId, due("甲", "做事", "2026-01-01 09:02"));
  assert.deepEqual([sent.length, shown.at(-1).requestId], [2, third], "nor is it sent twice while an attempt is on its way");
  refuse();
  run(sessionId, due("乙", "别的事"));
  assert.equal(sent.length, 3, "another task is another message");
  state = "off";
  refuse();
  await pause(1100);
  assert.equal(sent.length, 3);
  assert.deepEqual(became, [["甲", "waiting", "capacity"], ["乙", "waiting", "capacity"], ["乙", "stopped"], ["甲", "stopped"]]);
  // Run by hand although it is switched off: it was off when it was sent, so nothing changed.
  run(sessionId, due("丙"));
  refuse();
  await pause(600);
  assert.deepEqual([sent.length, sent.at(-1).text], [5, due("丙")]);
  state = "gone";
  refuse();
  await pause(1100);
  assert.deepEqual([sent.length, became.at(-1)], [5, ["丙", "stopped"]], "deleted meanwhile");
  // Switched off while it waits and then run by hand: the user wants this one.
  state = "on";
  run(sessionId, due("丁"));
  refuse();
  state = "off";
  const wanted = run(sessionId, due("丁"));
  assert.equal(shown.at(-1).requestId, wanted);
  assert.deepEqual([sent.length, sent.at(-1).text], [7, due("丁")]);
  control.close();
});

test("control: a task whose text was changed and that is run again goes out with the new text only", async () => {
  let list = { 旧: "1" };
  const listed = ({ id, prompt }) => (id === undefined ? { state: list[prompt] ? "on" : "gone", id: list[prompt] } : { state: Object.values(list).includes(id) ? "on" : "gone", id });
  const { control, sent, shown, became, run, refuse, accept } = taskSetup({ listed });
  control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  run(sessionId, due("甲", "旧"));
  refuse();
  list = { 新: "1" };
  run(sessionId, due("改了名字", "新"));
  assert.deepEqual([sent.length, sent.at(-1).text, became.at(-1)], [2, due("改了名字", "新"), ["甲", "stopped"]]);
  // The one with the old text is on its way when the new one goes out: it is not tried again.
  list = { 更新: "1" };
  const old = sent.at(-1).requestId;
  const latest = run(sessionId, due("甲", "更新"));
  refuse("capacity", old);
  assert.deepEqual([shown.at(-1).requestId, shown.at(-1).ok], [old, false]);
  await pause(600);
  assert.equal(sent.length, 3);
  accept(latest);
  // Two tasks can share a name.
  list = { 一: "2", 二: "3" };
  run(sessionId, due("同名", "一"));
  refuse();
  run(sessionId, due("同名", "二"));
  refuse();
  await pause(1100);
  assert.deepEqual(sent.slice(-2).map((message) => message.text), [due("同名", "一"), due("同名", "二")]);
  // A task's message the user edited is the user's.
  const typed = run(sessionId, due("同名", "一，再加一句"));
  refuse();
  assert.deepEqual([shown.at(-1).requestId, shown.at(-1).ok], [typed, false]);
  control.close();
});

test("control: the same task for two projects is two tasks, and for one project one", async () => {
  const carried = [];
  const first = taskSetup({ carried });
  first.control.observe({ type: "ready", adapter: "claude-code" });
  const [a, b, again] = ["/a", "/b", "/a"].map((path) => first.made(path));
  first.run(a, due("巡检"));
  first.refuse();
  first.run(b, due("巡检"));
  first.refuse();
  assert.equal(first.messages().length, 2);
  first.run(again, due("巡检")); // a new session each time it is run
  assert.deepEqual([first.messages().length, first.messages().at(-1).sessionId], [3, a]);
  first.control.close();
  // Also over a reconnection, while the task has not gone out yet.
  assert.equal(carried.length, 2);
  const next = taskSetup({ carried, pace: { idle: 60 } });
  next.control.observe({ type: "ready", adapter: "claude-code" });
  next.run(next.made("/a"), due("巡检"));
  assert.deepEqual([next.messages().length, next.shown.at(-1).ok, carried.length], [0, true, 2]);
  next.control.observe({ type: "tunnel.ready" });
  next.run(next.made("/b"), due("巡检"));
  assert.deepEqual(next.messages().map((message) => message.sessionId), [b], "tried at once");
  await pause(90);
  assert.deepEqual(next.messages().map((message) => message.sessionId), [b, a]);
  next.control.close();
});

test("control: only the client's own message is a task's", () => {
  const { control, sent, shown, became, run, refuse } = taskSetup();
  control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  for (const text of ["[定时任务「每周审核」· 计划时间 …]\n\n这条为什么没发出去？", "[定时任务「每周审核」] 看一下", "[定时任务「", ` ${due("甲")}`, due("甲").replace("\n\n", "\n")]) {
    const requestId = run(sessionId, text);
    assert.equal(sent.at(-1).requestId, requestId);
    refuse();
    assert.deepEqual([shown.at(-1).requestId, shown.at(-1).ok], [requestId, false], text);
  }
  assert.deepEqual(became, []);
  control.close();
});

test("control: a task's message lost with the connection goes again as the same message", async () => {
  // The service of a computer that sees only its own sessions greets a new connection with an empty list.
  for (const sessions of [[], undefined]) {
    const carried = [];
    const first = taskSetup({ carried });
    first.control.observe({ type: "ready", adapter: "claude-code" });
    const sessionId = randomUUID();
    const requestId = first.run(sessionId, due("甲"));
    first.control.close();
    assert.deepEqual(first.became, [["甲", "waiting", "not_connected"]]);
    const next = taskSetup({ carried });
    next.control.observe({ type: "ready", adapter: "claude-code", sessions });
    next.control.observe({ type: "tunnel.ready" });
    await pause(40);
    assert.deepEqual(next.sent.map((message) => [message.requestId, message.sessionId, message.text]), [[requestId, sessionId, due("甲")]]);
    next.accept();
    assert.deepEqual([next.became, next.shown], [[["甲", "sent"]], []], "the new window did not ask for it");
    next.control.close();
    assert.equal(carried.length, 0);
  }
  // Refused in a way that shows that it had not arrived: on as usual. In a way that does not: once more as the same
  // message, which takes another connection.
  const carried = [];
  const first = taskSetup({ carried });
  first.control.observe({ type: "ready", adapter: "claude-code" });
  const requestId = first.run(randomUUID(), due("甲"));
  first.control.close();
  const second = taskSetup({ carried });
  second.control.observe({ type: "tunnel.ready" });
  await pause(20);
  second.refuse("service_upgrading");
  await pause(600);
  assert.deepEqual([second.sent.length, carried.length], [1, 1]);
  second.control.close();
  const third = taskSetup({ carried });
  third.control.observe({ type: "tunnel.ready" });
  await pause(20);
  assert.equal(third.sent[0].requestId, requestId);
  third.refuse("capacity");
  await pause(600);
  assert.notEqual(third.sent[1].requestId, requestId, "one connection has one answer for each requestId");
  third.refuse("service_upgrading"); // nothing unsure about this one
  await pause(1100);
  assert.equal(third.sent.length, 3);
  // Lost again, this time an attempt with an id of its own.
  third.control.close();
  assert.equal(carried[0].underway, third.sent[2].requestId);
  // Unsure for too long, and unsure when the user runs it again: neither is kept to swallow the next one.
  for (const again of [false, true]) {
    const kept = [];
    const lost = taskSetup({ carried: kept });
    lost.control.observe({ type: "ready", adapter: "claude-code" });
    const sessionId = randomUUID();
    lost.run(sessionId, due("乙"));
    lost.control.close();
    if (!again) kept[0].until = Date.now() + 60;
    const back = taskSetup({ carried: kept });
    back.control.observe({ type: "tunnel.ready" });
    await pause(20);
    back.refuse("session_busy");
    if (!again) await pause(100);
    assert.deepEqual([back.became.at(-1), kept.length], again ? [["乙", "waiting", "session_busy"], 1] : [["乙", "unknown", "session_busy"], 0]);
    back.run(sessionId, due("乙"));
    assert.deepEqual([back.sent.length, kept.length], [2, 0]);
    back.control.close();
  }
  // Away for longer than a task is tried for: said, not silent.
  carried[0].until = Date.now() - 1;
  const late = taskSetup({ carried });
  late.control.observe({ type: "tunnel.ready" });
  assert.deepEqual([late.sent.length, late.became, carried.length], [0, [["甲", "unknown", "not_connected"]], 0], "it may have arrived");
  late.control.close();
  // The window looks at a terminal it opened there: that, too, is refused before the service looks at the requestId.
  const kept = [];
  const lost = taskSetup({ carried: kept });
  lost.control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  lost.run(sessionId, due("丁"));
  lost.control.close();
  const back = taskSetup({ carried: kept });
  back.window({ type: "terminal.open", requestId: randomUUID(), sessionId });
  back.control.observe({ type: "tunnel.ready" });
  await pause(20);
  back.refuse("native_busy");
  await pause(600);
  assert.deepEqual([back.messages().length, kept.length], [1, 1]);
  back.control.close();
});

test("control: the window's read of a session does not get in the way of a message sent again there", async () => {
  const carried = [];
  const first = taskSetup({ carried });
  first.control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = randomUUID();
  first.run(sessionId, due("甲"));
  first.control.close();
  const next = taskSetup({ carried, pace: { idle: 100, again: 10 } });
  const read = () => next.window({ type: "session.status", requestId: randomUUID(), sessionId });
  next.control.observe({ type: "ready", adapter: "claude-code" });
  const early = read(); // before commands can run
  next.control.observe({ type: "tunnel.ready" });
  read();
  await pause(150);
  assert.deepEqual(next.sent.map((message) => message.requestId), [early], "the message waits for the read that is going on, a later read for the message");
  next.service({ type: "response", requestId: early, ok: true, sessionId });
  await pause(50);
  assert.equal(next.sent.at(-1).type, "message.send");
  next.accept();
  await pause(20);
  assert.equal(next.sent.at(-1).type, "session.status");
  next.control.close();
});

test("control: a waiting task keeps out of a run that is going on in its session", async () => {
  const { control, sent, became, run, refuse } = taskSetup({ pace: { patience: 1500 } });
  const id = randomUUID();
  const session = (activeRun) => ({ type: "session.updated", session: { id, projectPath: "/x", activeRun } });
  control.observe({ type: "ready", adapter: "claude-code", sessions: [] });
  run(id, due("甲"));
  refuse();
  control.observe(session({ id: randomUUID(), status: "running" })); // the user typed something there
  await pause(700);
  assert.equal(sent.length, 1);
  control.observe(session(null));
  await pause(60);
  assert.equal(sent.length, 2);
  refuse();
  control.observe(session({ id: randomUUID(), status: "running" }));
  await pause(1200);
  assert.deepEqual([sent.length, became.at(-1)], [2, ["甲", "failed", "run_active"]]);
  control.close();
  // One that was on its way may be the run itself. It asks when that is over, as the same message.
  const carried = [];
  const first = taskSetup({ carried });
  first.control.observe({ type: "ready", adapter: "claude-code" });
  const requestId = first.run(id, due("乙"));
  first.control.close();
  const next = taskSetup({ carried });
  next.control.observe({ type: "ready", adapter: "claude-code", sessions: [session({ id: randomUUID(), status: "running" }).session] });
  next.control.observe({ type: "tunnel.ready" });
  next.window({ type: "session.status", requestId: randomUUID(), sessionId: id });
  await pause(40);
  assert.deepEqual(next.sent.map((message) => message.type), ["session.status"], "the read is not held for as long as that takes");
  next.service({ type: "response", requestId: next.sent[0].requestId, ok: false, code: "native_busy" });
  next.control.observe(session(null));
  await pause(60);
  assert.equal(next.sent.at(-1).requestId, requestId);
  next.control.close();
});

test("control: a connection that ends tells the window about its tasks, and notes those that got no message", async () => {
  const carried = [];
  const { control, sent, shown, became, run, made, window, service } = taskSetup({ carried });
  control.observe({ type: "ready", adapter: "claude-code" });
  const used = made("/a", "发过的");
  run(used, due("发过的"));
  service({ type: "response", requestId: sent.at(-1).requestId, ok: true, sessionId: used });
  made("/b", "建好没发");
  window({ type: "session.create", requestId: randomUUID(), title: "正在建", projectPath: "/c" });
  window({ type: "session.create", requestId: randomUUID(), title: "新会话", projectPath: "/c" }); // the user's
  const flying = run(randomUUID(), due("在路上"));
  became.length = 0;
  control.close();
  assert.deepEqual([shown.at(-1).requestId, shown.at(-1).ok], [flying, true]);
  assert.deepEqual(became, [["在路上", "waiting", "not_connected"], ["正在建", "failed", "not_connected"], ["建好没发", "failed", "not_connected"]]);
  // Told before the window hears that the connection is gone, and once.
  const ended = taskSetup();
  ended.control.observe({ type: "ready", adapter: "claude-code" });
  const last = ended.run(randomUUID(), due("最后一条"));
  ended.service({ type: "connection.error", code: "connection_lost", message: "x" });
  ended.control.close();
  assert.deepEqual(ended.shown.map((message) => message.requestId ?? message.type), [last, "connection.error"]);
  // The window has not noticed yet.
  const count = sent.length;
  const late = run(randomUUID(), due("晚了一步"));
  assert.deepEqual([sent.length, shown.at(-1).requestId, became.at(-1)], [count, late, ["晚了一步", "waiting", "not_connected"]]);
  const next = taskSetup({ carried });
  next.control.observe({ type: "tunnel.ready" });
  await pause(30);
  assert.deepEqual(next.sent.map((message) => [message.text, message.requestId === flying]), [[due("在路上"), true], [due("晚了一步"), false]]);
  next.control.close();
});

test("control: the read of a task's new session waits for the first answer only", async () => {
  const { control, sent, run, made, refuse, window } = taskSetup({ pace: { idle: 5000 } });
  control.observe({ type: "ready", adapter: "claude-code" });
  const sessionId = made("/a");
  window({ type: "session.status", requestId: randomUUID(), sessionId });
  run(sessionId, due("任务"));
  assert.equal(sent.at(-1).type, "message.send");
  refuse();
  assert.equal(sent.at(-1).type, "session.status", "the window locks its input until it has the answer");
  control.close();
});

test("control: without any answer the window is told before it gives up, and the task is noted", async () => {
  const { control, shown, became, run, accept } = taskSetup({ pace: { silent: 20 } });
  control.observe({ type: "ready", adapter: "claude-code" });
  const requestId = run(randomUUID(), due("甲"));
  await pause(50);
  assert.deepEqual([shown.map((message) => [message.requestId, message.ok]), became], [[[requestId, true]], [["甲", "waiting", "no_answer"]]]);
  accept();
  assert.deepEqual([shown.length, became.at(-1)], [1, ["甲", "sent"]]);
  const quick = run(randomUUID(), due("乙"));
  accept(quick);
  await pause(50);
  assert.deepEqual([shown.length, became.slice(2)], [2, [["乙", "sent"]]], "nothing more to say about one that is answered in time");
  control.close();
});

test("control: how the client lists a task, and the record of tasks", () => {
  const file = join(scratch, "schedules.json");
  const task = { name: "每周审核", prompt: "做事" };
  const write = (tasks) => writeFileSync(file, `\uFEFF${JSON.stringify({ tasks })}`);
  assert.deepEqual(taskListed(join(scratch, "nothing.json"), task), { state: "unknown" });
  const target = { type: "new" };
  const own = { ...task, id: "1", target };
  const other = { ...task, id: "2", target };
  for (const [tasks, asked, state, id] of [
    [[own], task, "on", "1"],
    [[{ ...own, prompt: " 做事\n", enabled: true }], task, "on", "1"],
    [[{ ...own, enabled: false }, { ...other, name: "同样的事" }], task, "off", "1"],
    [[{ ...own, prompt: "改过的事" }], task, "gone"],
    [[{ ...own, name: "改过", prompt: "改过的事", enabled: false }], { ...task, id: "1" }, "off", "1"],
    [[other], { ...task, id: "1" }, "gone"],
    [[{ ...own, target: { type: "session", sessionId: "a" } }, { ...other, enabled: false, target: { type: "session", sessionId: "b" } }], { ...task, sessionId: "b" }, "off", "2"],
    [[{ ...own, target: { type: "session", sessionId: "a" } }], { ...task, sessionId: "copied to" }, "gone"],
    [[{ ...own, target: { type: "session", sessionId: "moved" } }], { ...task, id: "1", sessionId: "a" }, "on", "1"],
    [[{ ...own, target: { type: "new", projectPath: "/a" } }, { ...other, target: { type: "new", projectPath: "/b" } }], { ...task, sessionId: "x", madeIn: "/b" }, "on", "2"],
    ["broken", task, "unknown"],
  ]) {
    write(tasks);
    assert.deepEqual(taskListed(file, asked), id ? { state, id } : { state }, JSON.stringify(tasks));
  }
  const record = join(scratch, "one.tasks.json");
  const read = () => JSON.parse(readFileSync(record, "utf8")).tasks;
  endTasks(record); // nothing there yet
  recordTask(record, { name: "a", since: 1, state: "waiting", code: "capacity", tries: 1 }, 5);
  recordTask(record, { name: "b", since: 2, state: "sent", tries: 0 }, 6);
  endTasks(record, 9); // the client was quit
  assert.deepEqual(read(), [{ name: "a", since: 1, state: "failed", code: "quit", tries: 1, at: 9 }], "what was taken at once is not kept");
  recordTask(record, { name: "c", since: 3, state: "waiting", code: "no_answer", unsure: true, tries: 0 }, 9);
  endTasks(record, 9);
  assert.deepEqual([read().at(-1).state, read().at(-1).code], ["unknown", "quit"], "it may have arrived");
  recordTask(record, { name: "c", since: 13 * 3600_000, state: "sent", tries: 0 }, 13 * 3600_000);
  assert.equal(read().at(-1).state, "unknown", "the next day's does not make up for it");
  recordTask(record, { name: "c", since: 4, state: "sent", tries: 0 }, 9);
  assert.deepEqual(read().slice(-2).map((item) => item.state), ["late", "sent"]);
  rmSync(record);
  recordTask(record, { name: "a", since: 1, state: "failed", code: "quit", tries: 1 }, 9);
  recordTask(record, { name: "b", id: "1", since: 3, state: "failed", tries: 1 }, 10);
  recordTask(record, { name: "a", since: 4, state: "sent", tries: 0 }, 11);
  recordTask(record, { name: "b", id: "2", since: 5, state: "sent", tries: 0 }, 11);
  assert.deepEqual(read().map((item) => [item.name, item.state]), [["a", "late"], ["b", "failed"], ["a", "sent"]], "taken later: made up for");
  for (let i = 0; i < 40; i++) recordTask(record, { name: "b", since: 100 + i, state: "failed", tries: 9 }, 7);
  assert.deepEqual([read().length, read().at(-1).since], [30, 139]);
});

test("control: a scheduled task sent again keeps its opening line", async () => {
  const { open, saved } = openingSetup("task");
  const site = session("/work/site");
  const { control, sent } = fakeConnection({ openings: open(), pace: { again: 1, slowest: 2, patience: 1000, idle: 50, settle: 5 } });
  control.observe({ type: "ready", adapter: "claude-code", sessions: [site] });
  const requestId = randomUUID();
  const message = { type: "message.send", requestId, sessionId: site.id, text: due("x") };
  control.fromWindow(message);
  control.observe({ type: "response", requestId, ok: false, code: "native_busy" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sent[0].text, `${due("x")}\n\nRead the rules and site.`);
  control.observe({ type: "response", requestId: sent[0].requestId, ok: true, sessionId: site.id });
  assert.equal(saved().sessions[site.id].id, "site");
  const next = { type: "message.send", requestId: randomUUID(), sessionId: site.id, text: "再来" };
  control.fromWindow(next);
  assert.equal(next.text, "再来");
  control.close();
});

test("control: what the user writes while a task waits is not without its opening line", async () => {
  const { open, saved } = openingSetup("queued");
  const site = session("/work/site");
  const { control, sent, run, refuse, accept } = taskSetup({ openings: open(), pace: { patience: 300 } });
  control.observe({ type: "ready", adapter: "claude-code", sessions: [site] });
  const line = "\n\nRead the rules and site.";
  run(site.id, due("x"));
  refuse();
  run(site.id, "先说一句");
  assert.equal(sent.at(-1).text, `先说一句${line}`);
  accept();
  run(site.id, "再说一句");
  assert.equal(sent.at(-1).text, "再说一句");
  await pause(700);
  accept();
  assert.equal(saved().sessions[site.id].id, "site");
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
  const { open } = openingSetup("away");
  let openings = open();
  const site = session("/work/site");
  // The service sends a session's record when a run begins and when it ends. The mark is taken away in between,
  // without a word.
  const record = (compacted, activeRun = null) => ({ ...site, activeRun, prompt: { projectPath: site.projectPath, compacted } });
  const update = (...of) => openings.observe({ type: "session.updated", session: record(...of) });
  const run = (compacts, mark = false) => {
    const active = { id: randomUUID(), status: "running" };
    update(mark, active);
    update(compacts);
  };
  const again = "hello\n\nSite changed; read again.";
  openings.observe({ type: "ready", sessions: [site] });
  sendTo(openings, site);
  run(false);
  assert.equal(sendTo(openings, site), "hello");
  run(true);
  update(true);
  assert.equal(sendTo(openings, site), again);
  run(false, true);
  assert.equal(sendTo(openings, site), "hello", "once for each compaction");
  run(true, true);
  assert.equal(sendTo(openings, site), again, "every run can have one");
  run(true, true);
  assert.equal(sendTo(openings, site), again);
  update(true, { id: randomUUID(), status: "running" });
  assert.equal(sendTo(openings, site), "hello", "a mark on a session at work may be the one before");
  update(true);
  openings = open(); // a restart in between
  openings.observe({ type: "ready", sessions: [record(true)] });
  assert.equal(sendTo(openings, site), again);
});

test("opening: a compaction on screen is told of once", () => {
  const openings = openingSetup("on-screen").open();
  const site = session("/work/site");
  const active = { id: randomUUID(), status: "running" };
  const update = (compacted, activeRun = null) => openings.observe({ type: "session.updated", session: { ...site, activeRun, prompt: { projectPath: site.projectPath, compacted } } });
  openings.observe({ type: "ready", sessions: [site] });
  sendTo(openings, site);
  update(false, active);
  openings.observe({ type: "session.event", event: { sessionId: site.id, runId: active.id, payload: { type: "native.compact" } } });
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.", "typed while the run goes on");
  update(true);
  assert.equal(sendTo(openings, site), "hello");
  const next = { id: randomUUID(), status: "running" };
  update(true, next);
  update(true);
  assert.equal(sendTo(openings, site), "hello\n\nSite changed; read again.", "the next run is another matter");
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
