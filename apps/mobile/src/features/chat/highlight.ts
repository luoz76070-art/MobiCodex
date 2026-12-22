/** #84: a small tokenizer for code blocks. It only colours text; it never runs or rewrites it. */
export type CodeToken = { type: "comment" | "string" | "number" | "keyword" | "tag" | null; text: string };

const strings = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;
const number = String.raw`\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b`;
const word = String.raw`[A-Za-z_$][\w$]*`;
const rule = (parts: { comment?: string; string?: string; tag?: string }) => new RegExp([
  parts.comment && `(?<comment>${parts.comment})`, `(?<string>${parts.string ?? strings})`, parts.tag && `(?<tag>${parts.tag})`,
  `(?<number>${number})`, `(?<word>${word})`,
].filter(Boolean).join("|"), "giu");
const cComment = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, hashComment = String.raw`(?<![^\s])#[^\n]*`;
const words = (text: string) => new Set(text.split(" "));

const script = words("as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield");
const compiled = words("abstract bool boolean break byte case catch char class const continue default defer do double else enum extends extern false final finally float fn for func go if impl implements import in int interface let long match mod mut new nil null package private protected pub public return self static string struct super switch this throw true try type unsafe use val var void where while");
const python = words("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield");
const shell = words("case do done elif else esac exit export fi for function if in local return then while");
const query = words("add all alter and as asc begin between by case commit create delete desc distinct drop else end exists from group having in index inner insert into is join key left like limit not null on or order outer primary references right select set table then union unique update values view when where with");
const literals = words("true false null yes no on off");

const jsTag = String.raw`(?<=<\/?)[A-Za-z][\w.-]*`;
const families = {
  js: { pattern: rule({ comment: cComment, string: `${strings}|\`(?:\\\\.|[^\`\\\\])*\``, tag: jsTag }), keywords: script },
  c: { pattern: rule({ comment: cComment }), keywords: compiled },
  py: { pattern: rule({ comment: hashComment, string: String.raw`"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|${strings}` }), keywords: python },
  sh: { pattern: rule({ comment: hashComment }), keywords: shell },
  sql: { pattern: rule({ comment: String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)` }), keywords: query },
  data: { pattern: rule({ comment: hashComment }), keywords: literals },
  css: { pattern: rule({ comment: String.raw`\/\*[\s\S]*?(?:\*\/|$)` }), keywords: words("important") },
  html: { pattern: rule({ comment: String.raw`<!--[\s\S]*?(?:-->|$)`, tag: jsTag }), keywords: words("") },
} as const;
const languages: Record<string, keyof typeof families> = {
  js: "js", jsx: "js", ts: "js", tsx: "js", javascript: "js", typescript: "js", mjs: "js", cjs: "js",
  java: "c", kotlin: "c", kt: "c", swift: "c", go: "c", rust: "c", rs: "c", c: "c", cpp: "c", "c++": "c", h: "c", cs: "c", csharp: "c", php: "c", dart: "c",
  py: "py", python: "py", sh: "sh", bash: "sh", zsh: "sh", shell: "sh", console: "sh", sql: "sql",
  json: "data", jsonc: "data", yaml: "data", yml: "data", toml: "data", ini: "data", css: "css", scss: "css", html: "html", xml: "html", svg: "html", vue: "html",
};
const maxLength = 20_000;

/** Unknown languages and very long blocks come back as one plain token. */
export function highlightCode(code: string, language: string): CodeToken[] {
  const family = languages[language.trim().split(/[\s{,:]/u)[0].toLowerCase()];
  if (!family || code.length > maxLength) return [{ type: null, text: code }];
  const { pattern, keywords } = families[family], result: CodeToken[] = [];
  const push = (type: CodeToken["type"], text: string) => {
    if (!text) return;
    const last = result.at(-1);
    if (last && last.type === type) last.text += text; else result.push({ type, text });
  };
  let end = 0;
  for (const match of code.matchAll(pattern)) {
    push(null, code.slice(end, match.index));
    const group = match.groups!, text = match[0];
    push(group.comment !== undefined ? "comment" : group.string !== undefined ? "string" : group.tag !== undefined ? "tag" : group.number !== undefined ? "number"
      : keywords.has(family === "sql" || family === "data" ? text.toLowerCase() : text) ? "keyword" : null, text);
    end = match.index + text.length;
  }
  push(null, code.slice(end));
  return result.length ? result : [{ type: null, text: code }];
}
