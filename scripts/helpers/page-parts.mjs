/** shared/Page.tsx for component drivers that do not run React: each part expands to plain elements, header action and footer included. */
export function pageParts(h) {
  const part = render => Object.assign(render, { inline: true });
  return {
    FullPage: part(({ label, children }) => h('section', { 'aria-label': label }, children)),
    Page: part(({ title, subtitle, action, footer, children }) => h('div', {}, h('h1', {}, title), subtitle, action, children, footer)),
    PageCard: part(({ children }) => h('div', {}, children)),
    PageRow: part(({ children, onClick, trailing, disabled }) => h(onClick ? 'button' : 'div', { onClick, disabled }, children, trailing)),
    PageSwitch: part(({ checked, onChange, label }) => h('button', { role: 'switch', 'aria-label': label, 'aria-checked': checked, onClick: onChange })),
  };
}
/** Wraps a driver's `h` so parts, and the named functions of the file under test, render in place. */
export const inlineParts = (h, names = []) => (type, props, ...children) =>
  typeof type === 'function' && (type.inline || names.includes(type.name)) ? type({ ...props, children }) : h(type, props, ...children);
