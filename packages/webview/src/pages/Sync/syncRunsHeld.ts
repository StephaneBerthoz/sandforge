import { create } from 'zustand';
import type { SyncRunControlAnswer } from '@sandforge/shared';

/**
 * The Sync runs held, by the request that started each, as the extension last
 * said it: to a pause or a resume asked from the page, or from Live
 * Operations.
 *
 * Kept outside the page, which held it in its controls: the History tab
 * opened while a run was paused, and the Sync tab again, the run read as
 * going on, with a Pause where its Resume was; paused or let go on from Live
 * Operations, it was not said on its page at all.
 */
export const useSyncRunsHeld = create<{ held: ReadonlySet<string> }>(() => ({
  held: new Set<string>(),
}));

/** The answers that say whether a run is held. Every panel receives every panel's. */
const ANSWERS: ReadonlySet<unknown> = new Set(['sync:pause:response', 'sync:resume:response']);

/** Take what the extension says of a run held, or let go on. */
export function takeSyncRunHeld(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview host.
  if (event.origin && !event.origin.startsWith('vscode-webview://')) return;
  const data = event.data as
    | { type?: unknown; payload?: Partial<SyncRunControlAnswer> }
    | null
    | undefined;
  if (!data || typeof data !== 'object' || !ANSWERS.has(data.type)) return;
  const { operationId, success, paused } = data.payload ?? {};
  if (typeof operationId !== 'string' || operationId === '') return;
  const { held } = useSyncRunsHeld.getState();
  // One the extension cannot find any more is not held.
  const isHeld = success === true && paused === true;
  if (held.has(operationId) === isHeld) return;
  const now = new Set(held);
  if (isHeld) now.add(operationId);
  else now.delete(operationId);
  useSyncRunsHeld.setState({ held: now });
}

// HMR-safe listener registration, as the stores register theirs.
let heldListenerRegistered = false;
function registerHeldListener(): void {
  if (heldListenerRegistered || typeof window === 'undefined') return;
  heldListenerRegistered = true;
  window.addEventListener('message', takeSyncRunHeld);
  if (typeof import.meta !== 'undefined' && import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('message', takeSyncRunHeld);
      heldListenerRegistered = false;
    });
  }
}
registerHeldListener();
