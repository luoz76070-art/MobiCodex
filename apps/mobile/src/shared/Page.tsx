import type { ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import "./pages.css";

export function Page({ title, subtitle, onBack, onClose, action, children, className = "" }: {
  title: string; subtitle?: string; onBack?: () => void; onClose?: () => void; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return <main className={`app-page ${className}`}>
    <header className="app-page-header">
      <div className="app-page-leading">{onBack && <button type="button" className="page-icon-button" onClick={onBack} aria-label="返回"><ArrowLeft size={20} /></button>}</div>
      <div className="app-page-heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
      <div className="app-page-trailing">{action}{onClose && <button type="button" className="page-icon-button" onClick={onClose} aria-label="关闭"><X size={20} /></button>}</div>
    </header>
    <div className="app-page-content">{children}</div>
  </main>;
}

export function PageCard({ children, className = "" }: { children: ReactNode; className?: string }) { return <section className={`page-card ${className}`}>{children}</section>; }
export function PageRow({ children, onClick, trailing, className = "" }: { children: ReactNode; onClick?: () => void; trailing?: ReactNode; className?: string }) {
  const content = <><span className="page-row-main">{children}</span>{trailing && <span className="page-row-trailing">{trailing}</span>}</>;
  return onClick ? <button type="button" className={`page-row ${className}`} onClick={onClick}>{content}</button> : <div className={`page-row ${className}`}>{content}</div>;
}
export function PageSwitch({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return <button type="button" className={`page-switch${checked ? " is-on" : ""}`} role="switch" aria-label={label} aria-checked={checked} onClick={onChange}><span /></button>;
}
