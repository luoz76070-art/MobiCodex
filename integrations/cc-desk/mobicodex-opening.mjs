// Opening lines for the CC Desk Tunnel client: a line this computer adds to the end of a session's first message.
//
// CC Desk runs every session in an empty directory of its own on the service's computer, so nothing a project keeps
// on this one (its rules, what was done last) is read unless the user says so each time. With an `openings.json` in
// the control directory, the first message of a session ends with the line that file has for the session's project,
// for example "Read ~/notes/rules.md first." Without the file nothing is added.
//
//   { "openings": [ { "id": "site", "paths": ["/Users/me/site"], "line": "…", "again": "…",
//                     "now": ["/Users/me/notes/rules.md"], "later": ["/Users/me/notes/site.md"] } ] }
//
// - The entry with the longest path containing the session's project applies; "/" is for everything else, and
//   `"line": null` keeps a project's sessions as they are.
// - `again` (or `line`) is added once more when a file in `now` changed, when one in `later` changed and the session
//   was last told six hours ago or more, or when the session's context was compacted. One text for all three, so it
//   should not name a single reason.
// - The service sends this connection the events of the session on screen only. A compaction elsewhere shows as
//   `prompt.compacted` in that session's record. The next run takes the mark away without a word, so it says nothing
//   while a run goes on; after one, it means a compaction in that run.
// - The service refuses a message sent again with the same requestId and another text, so what was added to a
//   message is kept, also over a restart, and added to it again.
// - Whether a session then opened the first file of `now` is noted when its tool calls pass by here. That is known
//   only for the sessions this connection follows.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";

export const OPENING_VERSION = 2;
const LATER_MS = 6 * 60 * 60 * 1000;
const MAX_TEXT = 16_000; // the service's limit for a message
const MAX_CONFIG = 256 * 1024;
const MAX_WATCHED = 1024 * 1024;
const MAX_SESSIONS = 400;
const MAX_MESSAGES = 200;

const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string" && item) : []);
const within = (path, root) => root === "/" || path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
// "/compact" or "/review src/a.ts", but not "/Users/me/shot.png what is this?".
const isCommand = (text) => /^\s*\/[^\s/]+(\s|$)/.test(text);
const trim = (record, limit) => {
  const keys = Object.keys(record);
  for (const key of keys.slice(0, Math.max(0, keys.length - limit))) delete record[key];
};

export function createOpenings({ config, state, log = () => {}, now = Date.now }) {
  const projects = new Map(); // sessionId → project path
  const creating = new Map(); // requestId of a session.create → project path
  const ran = new Map(); // sessionId → its latest run
  const seen = new Map(); // sessionId → the latest run that was seen to compact, and was dealt with then
  const sending = new Map(); // requestId of a message → what its session has been told once the service takes it
  let kept = null;

  function load() {
    if (kept) return kept;
    kept = { sessions: {}, messages: {} };
    try {
      const saved = JSON.parse(readFileSync(state, "utf8"));
      if (saved.sessions && saved.messages) kept = { sessions: saved.sessions, messages: saved.messages };
    } catch {}
    return kept;
  }
  function save() {
    trim(kept.sessions, MAX_SESSIONS);
    trim(kept.messages, MAX_MESSAGES);
    const temporary = `${state}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(kept), { mode: 0o600 });
    renameSync(temporary, state);
  }
  function entryFor(path) {
    let text;
    try {
      if (statSync(config).size > MAX_CONFIG) return null;
      text = readFileSync(config, "utf8");
    } catch {
      return null;
    }
    let best = null;
    for (const item of JSON.parse(text).openings ?? []) {
      if (typeof item?.id !== "string") continue;
      for (const root of strings(item.paths))
        if (within(path, root) && root.length > (best?.root.length ?? 0)) best = { ...item, root };
    }
    return best && typeof best.line === "string" && best.line.trim() ? best : null;
  }
  // What the files say, not when they were written: a sync rewrites files that did not change.
  function digest(files) {
    const hash = createHash("sha256");
    for (const file of strings(files)) {
      try {
        hash.update(statSync(file).size > MAX_WATCHED ? "large" : readFileSync(file));
      } catch {
        hash.update("missing");
      }
      hash.update("\0");
    }
    return hash.digest("hex").slice(0, 16);
  }

  return {
    // The text a message.send leaves with.
    text({ requestId, sessionId, text }) {
      if (typeof text !== "string" || typeof requestId !== "string" || typeof sessionId !== "string") return text;
      const { sessions, messages } = load();
      const add = (line) => (line ? `${text.trimEnd()}\n\n${line}` : text);
      // "/compact" and the like stay whole; and without a session's project there is no telling what applies to it.
      const entry = isCommand(text) || !projects.has(sessionId) ? null : entryFor(projects.get(sessionId));
      const next = entry && { id: entry.id, now: digest(entry.now), later: digest(entry.later), at: now() };
      if (Object.hasOwn(messages, requestId)) {
        if (messages[requestId] && next) sending.set(requestId, { sessionId, told: next });
        return add(messages[requestId]);
      }
      let line = "";
      if (entry) {
        const told = [...sending.values()].findLast((item) => item.sessionId === sessionId && !item.waiting)?.told ?? sessions[sessionId];
        const first = !told || told.id !== entry.id;
        if (first || told.stale || told.now !== next.now || (told.later !== next.later && next.at - told.at >= LATER_MS)) {
          const wanted = (!first && typeof entry.again === "string" && entry.again.trim()) || entry.line.trim();
          const already = text.includes(wanted); // a message edited and sent again brings its line along
          if (already || add(wanted).length <= MAX_TEXT) {
            if (!already) line = wanted;
            sending.set(requestId, { sessionId, told: next });
          } else log("MobiCodex opening: no room in this message; the next one gets the line.");
        }
      }
      messages[requestId] = line;
      save();
      if (line) log("MobiCodex opening: line added.");
      return add(line);
    },
    // The message was refused and goes out some time later; until then its session has been told nothing.
    wait(requestId) {
      if (sending.has(requestId)) sending.get(requestId).waiting = true;
    },
    fromWindow(message) {
      if (message?.type === "session.create" && typeof message.projectPath === "string") creating.set(message.requestId, message.projectPath);
    },
    observe(message) {
      const { sessions } = load();
      const learn = (session) => {
        if (!session?.id || typeof session.projectPath !== "string") return;
        projects.set(session.id, session.projectPath);
        if (session.activeRun) ran.set(session.id, session.activeRun.id);
        const told = sessions[session.id];
        if (!told || told.stale || session.activeRun || session.prompt?.compacted !== true) return;
        if (seen.has(session.id) && seen.get(session.id) === ran.get(session.id)) return;
        told.stale = true;
        save();
      };
      switch (message?.type) {
        case "ready":
          for (const session of message.sessions ?? []) learn(session);
          break;
        case "session.updated":
        case "session.snapshot":
          learn(message.session);
          break;
        case "session.deleted":
          for (const known of [projects, ran, seen]) known.delete(message.sessionId);
          if (sessions[message.sessionId]) { delete sessions[message.sessionId]; save(); }
          break;
        case "response": {
          if (creating.has(message.requestId)) {
            if (message.ok && message.sessionId && !projects.has(message.sessionId)) projects.set(message.sessionId, creating.get(message.requestId));
            creating.delete(message.requestId);
          }
          const sent = sending.get(message.requestId);
          if (!sent) break;
          sending.delete(message.requestId);
          if (!message.ok) break;
          delete sessions[sent.sessionId]; // the newest last: the oldest go first when there are too many
          sessions[sent.sessionId] = sent.told;
          save();
          break;
        }
        case "session.event": {
          const { sessionId, runId, payload } = message.event ?? {};
          const told = sessions[sessionId];
          if (!told) break;
          if (payload?.type === "native.compact") {
            ran.set(sessionId, runId);
            seen.set(sessionId, runId);
            told.stale = true;
            save();
          } else if ((payload?.type === "tool.requested" || payload?.type === "tool.input") && !told.read && typeof payload.input === "string") {
            const file = strings(entryFor(projects.get(sessionId))?.now)[0];
            if (file?.split("/").slice(-2).every((part) => payload.input.includes(part))) told.read = now();
            else if (told.tools) break;
            else told.tools = now(); // seen at work, not seen reading: only of these can it be said that they did not
            save();
          }
          break;
        }
      }
    },
    // A message whose reply never came may or may not have arrived; its session is told again.
    close() {
      sending.clear();
      creating.clear();
    },
  };
}
