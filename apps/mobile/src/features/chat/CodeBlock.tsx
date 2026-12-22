import { memo, useEffect, useMemo, useState, type SyntheticEvent } from "react";
import { Copy } from "lucide-react";
import { writeClipboard } from "../../shared/clipboard";
import { highlightCode } from "./highlight";

/** The message around the block opens its own menu on Enter and long press; the copy button must not. */
const own = (event: SyntheticEvent) => event.stopPropagation();

export const CodeBlock = memo(function CodeBlock({ language, code }: { language: string; code: string }) {
  const [feedback, setFeedback] = useState("");
  const tokens = useMemo(() => highlightCode(code, language), [code, language]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 1_600);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  return <div className="code-block">
    <div className="code-head"><small>{language || "代码"}</small>
      <button type="button" className="code-copy" aria-label="复制代码" onKeyDown={own} onPointerDown={own} onClick={event => {
        own(event);
        void writeClipboard(code).then(() => setFeedback("已复制"), () => setFeedback("没能复制"));
      }}><Copy size={14} aria-hidden="true" /><span role="status">{feedback || "复制"}</span></button></div>
    <pre><code>{tokens.map((token, index) => token.type ? <span key={index} className={`code-${token.type}`}>{token.text}</span> : token.text)}</code></pre>
  </div>;
});
