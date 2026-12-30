import { useEffect, useRef, type RefObject } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useForgeRunGateStore } from './runGate';

/**
 * The notice of why the last run came back — stopped at its gate, or refused
 * as it went on from another —, brought into view and handed the keyboard
 * once, as `ForgeRunGateNotice` says why.
 *
 * A frame later rather than in the effect: the page hands the phase drawn the
 * focus in its own effect (`useFocusOnChange`), and a parent's effect runs
 * after its children's. Review drawn in the commit that changes the phase
 * would see the focus taken back; the transition between phases draws it a
 * commit later, which the frame does not count on. Marked revealed within the
 * frame, so a mount StrictMode undoes at once, its frame cancelled, marks
 * nothing.
 *
 * @param shown - What the notice says; nothing while it is not drawn.
 */
export function useNoticeRevealed(
  shown: object | null | undefined,
): RefObject<HTMLDivElement | null> {
  const revealed = useForgeRunGateStore((s) => s.revealed);
  const markRevealed = useForgeRunGateStore((s) => s.markRevealed);
  const noticeRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    if (!shown || revealed) return undefined;
    const id = requestAnimationFrame(() => {
      const el = noticeRef.current;
      if (!el) return;
      el.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
      const focused = document.activeElement;
      if (focused === null || focused === document.body || focused.contains(el)) {
        el.focus({ preventScroll: true });
      }
      markRevealed();
    });
    return () => cancelAnimationFrame(id);
  }, [shown, revealed, reduceMotion, markRevealed]);
  return noticeRef;
}
