import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { BaseMessage } from '@sandforge/shared';
import { useLatestRef } from './useLatestRef';
import { useMessageListener } from './useMessageBus';

/**
 * Call `onReturn` each time the user comes back to the panel: its tab shown
 * again, or the window brought back to the front with the page in it. What
 * another VS Code window did meanwhile sends this one no message.
 *
 * @param onReturn - What to do then; the latest one given is called.
 * @returns Whether the panel is hidden now, kept current for a listener to read.
 */
export function usePanelReturn(onReturn: () => void): Readonly<MutableRefObject<boolean>> {
  const latest = useLatestRef(onReturn);
  const hidden = useRef(false);
  useMessageListener<BaseMessage & { payload: { visible: boolean } }>('panel:visibility', (msg) => {
    const returned = msg.payload.visible && hidden.current;
    hidden.current = !msg.payload.visible;
    if (returned) latest.current();
  });
  useEffect(() => {
    let left = false;
    const leave = (): void => {
      left = true;
    };
    const comeBack = (): void => {
      if (left) latest.current();
      left = false;
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', comeBack);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', comeBack);
    };
  }, [latest]);
  return hidden;
}
