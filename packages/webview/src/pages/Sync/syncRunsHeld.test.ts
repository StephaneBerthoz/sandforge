import { beforeEach, describe, expect, it } from 'vitest';
import { takeSyncRunHeld, useSyncRunsHeld } from './syncRunsHeld';

/** The extension answers a pause or a resume, whoever asked. */
function said(type: string, payload: unknown, origin = ''): void {
  takeSyncRunHeld(new MessageEvent('message', { origin, data: { type, payload } }));
}

const held = (): string[] => [...useSyncRunsHeld.getState().held];

describe('the Sync runs held', () => {
  beforeEach(() => useSyncRunsHeld.setState({ held: new Set() }));

  it('are those last said paused, each by its own request', () => {
    said('sync:pause:response', { success: true, operationId: 'run-1', paused: true });
    said('sync:pause:response', { success: true, operationId: 'run-2', paused: true });
    expect(held()).toEqual(['run-1', 'run-2']);

    said('sync:resume:response', { success: true, operationId: 'run-1', paused: false });
    expect(held()).toEqual(['run-2']);
  });

  it('are no more held once the extension does not find them', () => {
    said('sync:pause:response', { success: true, operationId: 'run-1', paused: true });
    said('sync:resume:response', { success: false, operationId: 'run-1', paused: false });
    expect(held()).toEqual([]);
  });

  it('are told by those answers alone, from the extension alone', () => {
    said('sync:pause', { success: true, operationId: 'run-1', paused: true });
    said('sync:pause:response', undefined);
    said(
      'sync:pause:response',
      { success: true, operationId: 'run-1', paused: true },
      'https://example.com',
    );
    expect(held()).toEqual([]);
  });
});
