import { useEffect, useRef } from 'react';

export function focusRevealed(element) {
  if (!element) return;
  const focus = element.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])') || element;
  if (focus === element) element.tabIndex = -1;
  focus.focus({ preventScroll: true });
  const bounds = element.getBoundingClientRect();
  if (bounds.top < 0 || bounds.top > window.innerHeight - 100) element.scrollIntoView({ block: 'start', behavior: 'instant' });
}
export function useRevealFocus(trigger, selector) {
  useEffect(() => { if (trigger) focusRevealed(document.querySelector(selector)); }, [trigger, selector]);
}
export function TaskDialog({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => { const previous = document.activeElement; ref.current?.showModal(); return () => { ref.current?.close(); previous?.focus(); }; }, []);
  return <dialog ref={ref} className="panel governance-dialog" aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}>{children}</dialog>;
}
