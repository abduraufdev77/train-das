import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT, type InfoKey } from "../lib/i18n";

const OPEN_EVENT = "infotip:open";

/**
 * Small "i" button. A click opens a popover with what the value means and how it is calculated.
 * Only one popover is open at a time; it closes on a second click, outside click, Esc or scroll of the page.
 */
export default function InfoTip({ k, light = false }: { k: InfoKey; light?: boolean }) {
  const T = useT();
  const info = T.info[k];
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);

  // close when another tip opens, on Esc and on outside clicks
  useEffect(() => {
    const other = (e: Event) => { if ((e as CustomEvent<string>).detail !== id) setOpen(false); };
    window.addEventListener(OPEN_EVENT, other);
    return () => window.removeEventListener(OPEN_EVENT, other);
  }, [id]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    // the popover is fixed to the screen, so close it when the page under it scrolls
    const scroll = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", down, true); window.removeEventListener("scroll", scroll, true);
    };
  }, [open]);

  // place the popover under the button (or above when there is no room), inside the viewport
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => {
      const r = btn.current!.getBoundingClientRect();
      const w = Math.min(330, window.innerWidth - 24);
      const h = pop.current?.offsetHeight ?? 220;
      const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2));
      const up = r.bottom + 8 + h > window.innerHeight - 8 && r.top - 8 - h > 8;
      setPos({ left, top: up ? r.top - 8 - h : r.bottom + 8, up });
    };
    place();
    const raf = requestAnimationFrame(place); // second pass with the real popover height
    window.addEventListener("resize", place);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", place); };
  }, [open]);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!open) window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
    setOpen(!open);
  };

  return (
    <>
      <button ref={btn} type="button" className={`info-btn${light ? " light" : ""}${open ? " on" : ""}`} onClick={toggle}
        aria-label={`${info.title}: ${T.infoAria}`} aria-expanded={open} aria-controls={open ? id : undefined}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.6" /><path d="M10 9v5" /><circle cx="10" cy="6.2" r="1.1" className="dot" /></svg>
      </button>
      {open && createPortal(
        <div ref={pop} id={id} role="dialog" aria-label={info.title} className={`info-pop${pos?.up ? " up" : ""}`}
          style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: Math.min(330, window.innerWidth - 24) }}>
          <div className="info-head">
            <b>{info.title}</b>
            <button type="button" className="info-x" onClick={() => setOpen(false)} aria-label={T.close}>✕</button>
          </div>
          <p>{info.what}</p>
          <div className="info-how">
            <span className="lbl">{T.infoHow}</span>
            {info.how.map((line, i) => <p key={i}>{line}</p>)}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
