// MobiCodex hook for the CC Desk Tunnel desktop client 0.3.2 (protocol 17).
//
// patch.mjs puts this file into a copy of the client, next to its proxy bridge: the place in the main process
// where the window's protocol frames pass as plain JSON. It opens a Unix socket that only this macOS account can
// reach and relays five commands from MobiCodex over the window's own connection, so the service sees the
// computer the session is on, with its execution channel, exactly as when the user types in the window.
//
// - Replies to relayed commands go back to the socket, never to the window.
// - Live events of a session that only MobiCodex is driving are kept from the window: the window shows the usage
//   and capability readings of any session it hears about as those of the session on screen.
// - Reading sessions is not done here. The service lets one connection follow one session at a time, so following
//   another over the window's connection would take the window's away; MobiCodex reads over a connection of its own.
// - A session's first message, typed here or sent by MobiCodex, can end with a line of this computer's choosing;
//   see mobicodex-opening.mjs.
// - A scheduled task the service cannot take at that moment is sent again instead of being lost; see TASK.
// - Nothing in here may break the bridge: every hook swallows its own errors and leaves the frame as it was.
import { createServer, connect } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createOpenings, OPENING_VERSION } from "./mobicodex-opening.mjs";

export const CONTROL_VERSION = 1;
export const RELAYED = Object.freeze(["message.send", "approval.reply", "run.cancel", "run.continue", "run.task.stop"]);
const relayed = new Set(RELAYED);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINE = 256 * 1024;
const MAX_CLIENTS = 8;
const REMEMBERED = 256;

// Scheduled tasks. The service takes no message to an idle session while as many runs are going as its memory allows
// (`capacity`; three on a small one), nor for the ten seconds or so in which it reads the state of any session
// (`native_busy`), which the window has it do for a session it just made. The client then reports the task as not
// sent, leaves an empty session behind and does not try again. So a task's message refused for a reason that passes
// is sent again for two hours, and the window's read of a session made for a task waits until the message is in.
// The service answers a requestId only once per connection, so each attempt has a new one; the window hears of the
// outcome alone. One still refused when the connection ends goes on over the next.
const TASK = Object.freeze({
  text: "[定时任务「", // how the client begins a task's message
  ownTitle: "新会话", // the title of a session the user makes; a task's session has the task's name
  passing: new Set(["native_busy", "capacity", "run_finishing", "session_busy", "input_busy", "execution_offline", "service_upgrading"]),
});
const PACE = Object.freeze({ again: 1000, slowest: 15_000, patience: 2 * 60 * 60_000, idle: 5000, settle: 1500 });

// One socket per client profile (CC Desk runs one process per connection, each with a profile of its own).
// Socket paths are limited to about 100 bytes on macOS, so the name is a short hash of the profile directory;
// the JSON beside it says which profile and service it belongs to.
export function controlDirectory(env = process.env) {
  return env.MOBICODEX_CCDESK_DIR || join(homedir(), ".mobicodex", "ccdesk");
}
export function socketPathFor(profile, env = process.env) {
  if (env.MOBICODEX_CCDESK_SOCKET) return env.MOBICODEX_CCDESK_SOCKET;
  const name = createHash("sha256").update(String(profile ?? "default")).digest("hex").slice(0, 12);
  return join(controlDirectory(env), `${name}.sock`);
}

const failure = (code, message) => Object.assign(new Error(message), { code });
const guard = (fn, fallback) => (value) => { try { return fn(value); } catch { return fallback; } };

// What one connection of the window needs: relaying, and keeping the window's frames as they would have been.
export function createConnectionControl({ send, isOpen = () => true, log = () => {}, timeoutMs = 30_000, onState = () => {}, openings = null, toWindow = () => {}, carried = [], pace = PACE }) {
  // An opening line is a courtesy: whatever goes wrong with it, the message leaves as it was written.
  const withOpening = (message) => {
    try {
      return openings?.text(message) ?? message.text;
    } catch (error) {
      log(`MobiCodex opening: left out (${error?.code ?? error?.message ?? error}).`);
      return message.text;
    }
  };
  const quietly = (hook, message) => { try { openings?.[hook](message); } catch {} };
  const pending = new Map();
  const relayedIds = new Set();
  const windowCreates = new Set();
  const taskCreates = new Set();
  const taskSessions = new Map(); // sessionId → { reads: the window's held frames, timer }
  const taskMessages = new Map(); // requestId of the latest attempt → { message, original, tries, until }
  const taskWaiting = new Set(); // refused, to be sent again
  const taskTimers = new Set();
  let kept = null; // the frame from the service being handled, when the window is not to see it
  const later = (fn, ms) => {
    const timer = setTimeout(() => { taskTimers.delete(timer); if (!control.closed) try { fn(); } catch {} }, ms);
    timer.unref?.();
    taskTimers.add(timer);
    return timer;
  };
  const releaseReads = (sessionId) => {
    const session = taskSessions.get(sessionId);
    if (!session) return;
    taskSessions.delete(sessionId);
    clearTimeout(session.timer);
    for (const read of session.reads) send(JSON.stringify(read));
  };
  const tryAgain = (task, ms) => {
    taskWaiting.add(task);
    later(() => {
      taskWaiting.delete(task);
      const requestId = randomUUID();
      taskMessages.set(requestId, task);
      send(JSON.stringify({ ...task.message, requestId }));
    }, ms);
  };
  // The service's answer to a task's message. Returns it as the window should have it, or null while trying on.
  function taskAnswered(message) {
    const task = taskMessages.get(message.requestId);
    if (!task) return message;
    taskMessages.delete(message.requestId);
    const { sessionId } = task.message;
    if (!message.ok) {
      const again = TASK.passing.has(message.code) && Date.now() < task.until;
      if (!task.tries || !again) log(`MobiCodex control: scheduled task refused (${message.code})${again ? "; trying again" : ""}.`);
      if (again) {
        task.tries += 1;
        tryAgain(task, Math.min(pace.slowest, pace.again + task.tries * 500));
        kept = message;
        return null;
      }
    } else if (task.tries) log(`MobiCodex control: scheduled task sent after ${task.tries + 1} attempts.`);
    later(() => releaseReads(sessionId), message.ok ? pace.settle : 0);
    if (message.requestId === task.original) return message;
    kept = message;
    const answer = { ...message, requestId: task.original };
    if (!task.carried) toWindow(JSON.stringify(answer)); // the window that asked is gone after a reconnection
    return answer;
  }
  // The sessions the service sends this connection live events for, as the window asked for them...
  let windowSubscriptions = new Set();
  // ...and those it sends only because a relayed message started or joined a run there.
  const phoneOnly = new Set();
  const remember = (id) => {
    relayedIds.add(id);
    if (relayedIds.size > REMEMBERED) relayedIds.delete(relayedIds.values().next().value);
  };
  const control = {
    closed: false,
    writable: false,
    adapter: null,
    connectionId: null,
    serviceVersion: null,
    protocolVersion: null,
    // Which computer the window says it is (its sign-in name and device frame; nothing else of the sign-in is
    // kept). A reader of MobiCodex's own must say exactly the same: the service renames this computer's
    // sessions after the name a connection gives, and shows a computer only its own sessions.
    deviceName: null,
    deviceId: null,
    devicePlatform: null,
    phoneOnlySessions: () => [...phoneOnly],
    setWritable(value) {
      if (control.writable === value) return;
      control.writable = value;
      onState();
      if (value) for (const task of carried.splice(0)) if (Date.now() < task.until) tryAgain({ ...task, carried: true }, pace.idle);
    },
    relay(command) {
      return new Promise((resolve, reject) => {
        if (control.closed || !isOpen()) return reject(failure("not_connected", "CC Desk is not connected to its service."));
        if (!control.writable) return reject(failure("not_ready", "CC Desk's execution channel is not ready yet."));
        if (pending.has(command.requestId)) return reject(failure("duplicate", "This requestId is already waiting for its reply."));
        const timer = setTimeout(() => {
          pending.delete(command.requestId);
          reject(failure("timeout", "No reply in time; resend with the same requestId."));
        }, timeoutMs);
        pending.set(command.requestId, { resolve, reject, timer });
        remember(command.requestId);
        // The service follows a session on the connection a message goes out on; see `consume`.
        if ((command.type === "message.send" || command.type === "run.continue") && !windowSubscriptions.has(command.sessionId))
          phoneOnly.add(command.sessionId);
        try {
          send(JSON.stringify(command.type === "message.send" ? { ...command, text: withOpening(command) } : command));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(command.requestId);
          return reject(failure("send_failed", String(error?.message ?? error)));
        }
        log(`MobiCodex control: relayed ${command.type}.`);
      });
    },
    // A frame from the window on its way to the service. Mirrors how the service keeps the connection's
    // subscriptions: following a session replaces all others, sending to one adds it.
    // The bridge sends on the very object it hands over here, so a text changed here is the text that leaves.
    // `false` keeps a frame back; it is sent from here later.
    fromWindow: guard((message) => {
      if (!message || typeof message !== "object") return;
      quietly("fromWindow", message);
      if (message.type === "session.status" && taskSessions.has(message.sessionId)) {
        taskSessions.get(message.sessionId).reads.push(message);
        return false;
      }
      if (message.type === "message.send") {
        const task = typeof message.text === "string" && message.text.startsWith(TASK.text);
        message.text = withOpening(message);
        if (task) {
          clearTimeout(taskSessions.get(message.sessionId)?.timer);
          taskMessages.set(message.requestId, { message: { ...message }, original: message.requestId, tries: 0, until: Date.now() + pace.patience });
        }
      }
      if (message.type === "auth" && typeof message.deviceName === "string") {
        control.deviceName = message.deviceName;
        onState();
      } else if (message.type === "device" && typeof message.id === "string") {
        control.deviceId = message.id;
        control.devicePlatform = typeof message.platform === "string" ? message.platform : null;
        onState();
      } else if (message.type === "session.subscribe" && typeof message.sessionId === "string") {
        windowSubscriptions = new Set([message.sessionId]);
        phoneOnly.clear();
      } else if ((message.type === "message.send" || message.type === "run.continue") && typeof message.sessionId === "string") {
        windowSubscriptions.add(message.sessionId);
        phoneOnly.delete(message.sessionId);
      } else if (message.type === "session.create" && typeof message.requestId === "string") {
        windowCreates.add(message.requestId);
        if (message.title !== TASK.ownTitle) taskCreates.add(message.requestId);
      }
    }),
    // Every frame from the service, before the bridge routes it.
    observe: guard((frame) => {
      kept = null;
      const message = frame?.type === "response" ? taskAnswered(frame) : frame;
      if (!message) return;
      quietly("observe", message);
      if (message.type === "response" && taskCreates.delete(message.requestId) && message.ok && message.sessionId)
        taskSessions.set(message.sessionId, { reads: [], timer: later(() => releaseReads(message.sessionId), pace.idle) });
      switch (message?.type) {
        case "ready":
          control.connectionId = message.connectionId ?? null;
          control.adapter = message.adapter ?? null;
          control.serviceVersion = message.version ?? null;
          control.protocolVersion = message.protocolVersion ?? null;
          // A native service runs commands only once this connection's execution channel is up (`tunnel.ready`).
          if (message.adapter !== "claude-code") control.setWritable(true);
          else onState();
          break;
        case "tunnel.ready":
          control.setWritable(true);
          break;
        case "connection.error":
          control.setWritable(false);
          break;
        case "response":
          // Creating a session follows it, as the service does for the connection that created it.
          if (windowCreates.delete(message.requestId) && message.ok && message.sessionId) {
            windowSubscriptions = new Set([message.sessionId]);
            phoneOnly.clear();
          }
          break;
        case "session.deleted":
          windowSubscriptions.delete(message.sessionId);
          phoneOnly.delete(message.sessionId);
          break;
      }
    }),
    // Whether a frame from the service stays off the window.
    consume: guard((message) => {
      if (message && message === kept) return true;
      if (message?.type === "response" && typeof message.requestId === "string") {
        const waiting = pending.get(message.requestId);
        if (waiting) {
          pending.delete(message.requestId);
          clearTimeout(waiting.timer);
          waiting.resolve({ ok: message.ok, sessionId: message.sessionId, code: message.code, message: message.message });
          return true;
        }
        return relayedIds.has(message.requestId);
      }
      if (message?.type === "session.event") return phoneOnly.has(message.event?.sessionId);
      if (message?.type === "session.fragment") return phoneOnly.has(message.sessionId);
      return false;
    }, false),
    close() {
      if (control.closed) return;
      control.closed = true;
      control.writable = false;
      quietly("close");
      for (const waiting of pending.values()) {
        clearTimeout(waiting.timer);
        waiting.reject(failure("connection_closed", "CC Desk's connection closed; resend with the same requestId."));
      }
      pending.clear();
      for (const timer of taskTimers) clearTimeout(timer);
      carried.push(...taskWaiting);
      taskWaiting.clear();
      taskMessages.clear();
      taskSessions.clear();
    },
  };
  return control;
}

const hub = { server: null, starting: null, path: null, info: null, openings: null, carried: [], clients: new Set(), current: null, log: () => {} };

function stateOf(control) {
  if (!control || control.closed) return { connected: false, writable: false, controlVersion: CONTROL_VERSION };
  return {
    connected: true,
    writable: control.writable,
    adapter: control.adapter,
    connectionId: control.connectionId,
    serviceVersion: control.serviceVersion,
    protocolVersion: control.protocolVersion,
    device: control.deviceId && control.deviceName
      ? { id: control.deviceId, name: control.deviceName, ...(control.devicePlatform ? { platform: control.devicePlatform } : {}) }
      : null,
    controlVersion: CONTROL_VERSION,
  };
}
function write(socket, message) {
  if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}
function announce() {
  const message = { event: "state", state: stateOf(hub.current) };
  for (const socket of hub.clients) write(socket, message);
}
function writeInfo() {
  if (!hub.path || !hub.info) return;
  const file = hub.path.replace(/\.sock$/, ".json");
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...hub.info, controlVersion: CONTROL_VERSION, openingVersion: OPENING_VERSION, pid: process.pid, socket: hub.path })}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

function handleLine(socket, line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return write(socket, { id: null, ok: false, error: { code: "bad_json", message: "Each line must be one JSON object." } });
  }
  const id = request?.id ?? null;
  const fail = (code, message) => write(socket, { id, ok: false, error: { code, message } });
  if (request?.op === "status") return write(socket, { id, ok: true, state: stateOf(hub.current) });
  if (request?.op !== "command") return fail("unknown_op", "op must be status or command.");
  const command = request.command;
  if (!command || typeof command !== "object" || Array.isArray(command) || !relayed.has(command.type))
    return fail("not_allowed", `Only ${RELAYED.join(", ")} are relayed.`);
  if (typeof command.requestId !== "string" || !UUID.test(command.requestId)) return fail("bad_request", "requestId must be a UUID.");
  if (typeof command.sessionId !== "string" || !UUID.test(command.sessionId)) return fail("bad_request", "sessionId must be a UUID.");
  const control = hub.current;
  if (!control || control.closed) return fail("not_connected", "CC Desk is not connected to its service.");
  control.relay(command).then(
    (response) => write(socket, { id, ok: true, response }),
    (error) => fail(error.code ?? "failed", error.message),
  );
}

function handleClient(socket) {
  if (hub.clients.size >= MAX_CLIENTS) {
    socket.end(`${JSON.stringify({ event: "error", error: { code: "busy", message: "Too many clients." } })}\n`);
    return;
  }
  hub.clients.add(socket);
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim()) handleLine(socket, line);
    }
    if (buffer.length > MAX_LINE) socket.destroy();
  });
  const drop = () => hub.clients.delete(socket);
  socket.on("close", drop);
  socket.on("error", drop);
  write(socket, { event: "state", state: stateOf(hub.current) });
}

function answering(path) {
  return new Promise((resolve) => {
    const probe = connect(path);
    const done = (value) => { probe.destroy(); resolve(value); };
    probe.once("connect", () => done(true));
    probe.once("error", () => done(false));
    setTimeout(() => done(false), 1000).unref();
  });
}
function present(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

async function ensureServer(path) {
  if (hub.starting) return hub.starting;
  hub.starting = (async () => {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    if (present(path)) {
      // Another process of the same profile cannot exist (the client holds a lock per profile), so a socket that
      // answers belongs to someone else: leave it alone rather than take it over.
      if (await answering(path)) {
        hub.log("MobiCodex control: the socket is answered by another process; not serving.");
        return;
      }
      unlinkSync(path);
    }
    const server = createServer(handleClient);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    chmodSync(path, 0o600);
    server.on("error", (error) => hub.log(`MobiCodex control: socket error ${error.code ?? error.message}.`));
    server.unref();
    hub.server = server;
    hub.path = path;
    writeInfo();
    hub.log("MobiCodex control: listening.");
  })().catch((error) => {
    hub.log(`MobiCodex control: cannot listen (${error.code ?? error.message}).`);
    hub.starting = null;
  });
  return hub.starting;
}

const inert = Object.freeze({ fromWindow() {}, observe() {}, consume: () => false });

// Called by the patched bridge for each connection of the window.
export function attachControl({ send, toWindow, isOpen, signal, log = () => {}, profile, service, timeoutMs, env = process.env } = {}) {
  try {
    if (env.MOBICODEX_CCDESK_CONTROL === "0") return inert;
    hub.log = log;
    hub.info = { profile: profile ?? null, service: service ?? null };
    // Kept over reconnections, so that a message sent again after one is the same message.
    hub.openings ??= createOpenings({
      config: join(controlDirectory(env), "openings.json"),
      state: socketPathFor(profile, env).replace(/\.sock$/, "") + ".openings.json",
      log: (line) => hub.log(line),
    });
    const control = createConnectionControl({
      send,
      toWindow,
      carried: hub.carried,
      isOpen,
      log,
      timeoutMs,
      openings: hub.openings,
      onState: () => {
        if (hub.current === control) announce();
      },
    });
    hub.current = control;
    announce();
    signal?.addEventListener(
      "abort",
      () => {
        control.close();
        if (hub.current === control) {
          hub.current = null;
          announce();
        }
      },
      { once: true },
    );
    if (hub.server) {
      try { writeInfo(); } catch {}
    } else void ensureServer(socketPathFor(profile, env));
    return control;
  } catch (error) {
    log(`MobiCodex control: disabled for this connection (${error?.message ?? error}).`);
    return inert;
  }
}
