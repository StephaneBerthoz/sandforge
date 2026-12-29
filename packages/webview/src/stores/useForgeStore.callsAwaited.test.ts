import { describe, it, expect, beforeEach } from 'vitest';
import { useForgeStore } from './useForgeStore';
import { wholeOrgGraph } from '../pages/Forge/testing/wholeOrg';

function getState(): ReturnType<typeof useForgeStore.getState> {
  return useForgeStore.getState();
}

/** A message of the extension, as the window hands it to every listener. */
function fromTheExtension(type: string, payload: unknown, correlationId = 'wv-run-1'): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { id: `host-${type}`, type, timestamp: Date.now(), correlationId, payload },
    }),
  );
}

const TEN_CONTACTS = { objects: [{ objectApiName: 'Contact', rows: 10 }], leftMs: 480_000 };

describe('the calls a run taken up waits for', () => {
  beforeEach(() => {
    getState().reset();
    getState().setConfig({
      inputMode: 'org',
      depth: 'all',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    });
    getState().setGraph(wholeOrgGraph());
    getState().setExecutionRequestId('wv-run-1');
    getState().setPhase('execution');
  });

  it('are kept as the extension says them, with when it said so', () => {
    const before = Date.now();

    fromTheExtension('forge:calls-awaited', TEN_CONTACTS);

    expect(getState().callsAwaited).toMatchObject(TEN_CONTACTS);
    expect(getState().callsAwaited?.saidAt).toBeGreaterThanOrEqual(before);
  });

  it('are gone once the wait is over', () => {
    fromTheExtension('forge:calls-awaited', TEN_CONTACTS);

    fromTheExtension('forge:calls-awaited', { objects: [], leftMs: 0 });

    expect(getState().callsAwaited).toBeNull();
  });

  it('leave the run on screen alone when they are of another, or not readable', () => {
    fromTheExtension('forge:calls-awaited', TEN_CONTACTS, 'wv-another-panel');
    fromTheExtension('forge:calls-awaited', { objects: 'Contact', leftMs: 1 });
    fromTheExtension('forge:calls-awaited', { objects: TEN_CONTACTS.objects, leftMs: 'long' });
    fromTheExtension('forge:calls-awaited', null);

    expect(getState().callsAwaited).toBeNull();
  });

  it('are gone with the run that waited for them, stopped or not', () => {
    fromTheExtension('forge:calls-awaited', TEN_CONTACTS);
    fromTheExtension('forge:execute:error', { message: 'Stopped', code: 'ABORTED_BEFORE_START' });
    expect(getState().callsAwaited).toBeNull();

    getState().setExecutionRequestId('wv-run-1');
    fromTheExtension('forge:calls-awaited', TEN_CONTACTS);
    getState().setExecutionRequestId('wv-run-2');

    expect(getState().callsAwaited).toBeNull();
  });
});
