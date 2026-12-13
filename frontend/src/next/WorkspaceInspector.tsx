import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { frameResizeObserver } from '../lib/frameResizeObserver';
import { sideBySideCapacity } from '../lib/paneCapacity';
import { useEscapeLayer, ESCAPE_PRIORITIES } from '../lib/escape/escape';

const minimumWidth = 272;
const maximumWidth = 448;
const widthKey = 'vaultor-next.inspector-width';
const clampWidth = (value: number) => Math.min(maximumWidth, Math.max(minimumWidth, Math.round(value)));
const readWidth = () => {
  try {
    const saved = Number(localStorage.getItem(widthKey));
    if (Number.isFinite(saved) && saved >= minimumWidth) return clampWidth(saved);
  } catch { /* Optional per-device presentation setting. */ }
  return 336;
};

export function inspectorPlacement(workspace: number, width: number, panes: number) {
  const remainder = workspace - width;
  const visibleEditors = Math.min(panes, sideBySideCapacity(workspace));
  return remainder >= 460 && sideBySideCapacity(remainder) >= visibleEditors ? 'docked' : 'drawer';
}

type Drag = { handle: HTMLElement; pointerId: number; start: number; initial: number; latest: number; frame: number };

export default function WorkspaceInspector({ title, context, panes, setHost, close, children }: {
  title: string;
  context: string;
  panes: number;
  setHost: (host: HTMLDivElement | null) => void;
  close: () => void;
  children?: ReactNode;
}) {
  const shell = useRef<HTMLElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const [workspace, setWorkspace] = useState(0);
  const [width, setWidth] = useState(readWidth);
  const [resizing, setResizing] = useState(false);
  const [focused, setFocused] = useState(false);

  useLayoutEffect(() => {
    const parent = shell.current?.parentElement;
    if (!parent) return;
    const measure = () => setWorkspace(parent.clientWidth);
    measure();
    const observer = frameResizeObserver(measure);
    observer.observe(parent);
    return () => {
      observer.disconnect();
      if (drag.current) cancelAnimationFrame(drag.current.frame);
    };
  }, []);

  const save = (value: number) => {
    setWidth(value);
    try { localStorage.setItem(widthKey, String(value)); } catch { /* Keep the current window usable. */ }
  };
  const cancel = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    cancelAnimationFrame(current.frame);
    drag.current = undefined;
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    setWidth(current.initial);
    setResizing(false);
  }, []);
  useEscapeLayer({ active: resizing, priority: ESCAPE_PRIORITIES.commandPalette + 50, close: cancel, restoreFocusOnEscape: false });
  useEscapeLayer({ active: focused, priority: ESCAPE_PRIORITIES.editorFocus + 50, close, restoreFocusOnEscape: false });

  return <aside id="next-workspace-inspector" ref={shell} className="next-workspace-inspector"
    aria-label={title + ' inspector'} data-placement={inspectorPlacement(workspace, width, panes)}
    data-resizing={resizing} style={{ '--inspector-width': width + 'px' } as CSSProperties}
    onFocusCapture={() => setFocused(true)}
    onBlurCapture={event => {
      if (event.currentTarget.contains(event.relatedTarget)) return;
      setFocused(false);
      cancel();
    }}>
    <div className="next-inspector-resizer" role="separator" aria-label="Resize inspector"
      aria-orientation="vertical" aria-valuemin={minimumWidth} aria-valuemax={maximumWidth}
      aria-valuenow={width} tabIndex={0}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || drag.current) return;
        event.preventDefault();
        save(event.key === 'Home' ? minimumWidth : event.key === 'End' ? maximumWidth :
          clampWidth(width + (event.key === 'ArrowLeft' ? 8 : -8)));
      }}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { handle: event.currentTarget, pointerId: event.pointerId, start: event.clientX, initial: width, latest: width, frame: 0 };
        setResizing(true);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.latest = clampWidth(current.initial + current.start - event.clientX);
        if (current.frame) return;
        current.frame = requestAnimationFrame(() => {
          current.frame = 0;
          setWidth(current.latest);
        });
      }}
      onPointerUp={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        cancelAnimationFrame(current.frame);
        drag.current = undefined;
        setResizing(false);
        save(current.latest);
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel} />
    <header className="next-inspector-header">
      <div><h2>{title}</h2><p title={context}>{context}</p></div>
      <button type="button" className="browse-icon-button" aria-label="Close inspector" onClick={close}><X size={16}/></button>
    </header>
    <div className="next-inspector-body" ref={setHost}>{children}</div>
  </aside>;
}
