import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import "./pages.css";

/** Keeps Tab inside the innermost dialog; a sheet above a page has its own. */
function trapTab(event: KeyboardEvent<HTMLElement>, root: HTMLElement) {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), textarea:not(:disabled), select:not(:disabled), input:not([hidden]):not(:disabled)"));
  const first = nodes[0], last = nodes.at(-1), active = document.activeElement;
  if (event.shiftKey && (active === first || active === root)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && (active === last || !root.contains(active))) { event.preventDefault(); first?.focus(); }
}

/** Focus moves into the dialog and back; Escape closes it and stays away from what is underneath. */
function useDialog(onClose: () => void) {
  const root = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return { ref: root, tabIndex: -1, role: "dialog", "aria-modal": true, onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    // Portalled children bubble through React but are not inside this element.
    if (!root.current?.contains(event.target as Node)) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    else if (event.key === "Tab") { event.stopPropagation(); trapTab(event, root.current); }
  } } as const;
}

/** #85: a function opened from the home page covers the whole screen. The caller registers the back layer. */
export function FullPage({ label, onClose, children, className = "" }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  return <section {...useDialog(onClose)} className={`full-page ${className}`} aria-label={label}>{children}</section>;
}

/** One header for every page: leave on the left, title with a short line, at most one action on the right. */
export function Page({ title, subtitle, onBack, onClose, action, footer, children, className = "" }: {
  title: string; subtitle?: string; onBack?: () => void; onClose?: () => void; action?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string;
}) {
  return <div className={`app-page ${className}`}>
    <header className="app-page-header">
      {onBack ? <button type="button" className="icon-button" onClick={onBack} aria-label="返回"><ChevronLeft size={24} aria-hidden="true" /></button>
        : onClose && <button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={22} aria-hidden="true" /></button>}
      <div className="app-page-heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      {action}
    </header>
    <div className="app-page-content">{children}</div>
    {footer && <div className="app-page-footer">{footer}</div>}
  </div>;
}

export function PageCard({ children, className = "" }: { children: ReactNode; className?: string }) { return <section className={`page-card ${className}`}>{children}</section>; }

/** A row in a card. With onClick it is a button ending in an arrow; text in `trailing` is the current value, `null` leaves the end empty. */
export function PageRow({ children, icon, onClick, trailing, disabled, pressed, className = "" }: {
  children: ReactNode; icon?: ReactNode; onClick?: () => void; trailing?: ReactNode; disabled?: boolean; pressed?: boolean; className?: string;
}) {
  const content = <>{icon && <span className="page-row-icon" aria-hidden="true">{icon}</span>}<span className="page-row-main">{children}</span>
    {trailing !== null && (trailing || onClick) && <span className="page-row-trailing">{trailing}{onClick && <ChevronRight size={18} aria-hidden="true" />}</span>}</>;
  return onClick ? <button type="button" className={`page-row ${className}`} disabled={disabled} aria-pressed={pressed} onClick={onClick}>{content}</button> : <div className={`page-row ${className}`}>{content}</div>;
}

export function PageSwitch({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return <button type="button" className={`page-switch${checked ? " is-on" : ""}`} role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={onChange}><span /></button>;
}

/** Details or a short choice above a page. */
export function BottomSheet({ title, subtitle, onClose, children, className = "" }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode; className?: string }) {
  return <div className="voice-scrim page-sheet-scrim" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section {...useDialog(onClose)} className={`voice-sheet page-sheet ${className}`} aria-label={title}>
      <div className="page-sheet-heading"><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      {children}
    </section>
  </div>;
}
