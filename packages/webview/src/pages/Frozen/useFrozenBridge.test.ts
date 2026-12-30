import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useFrozenMutation, useFrozenPushChannels } from './useFrozenBridge';
import type { BridgeMutationState } from '../../hooks/useBridgeMutation';
import type { SalesforceOrg } from '@sandforge/shared';

const mockPostMessage = vi.fn();
const api = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => api,
  getVscodeApi: () => api,
}));

/** Deliver a `frozen:load:error` correlated to `correlationId`. */
function loadError(
  correlationId: string,
  payload: Record<string, unknown> = {
    message: 'Load failed',
    code: 'LOAD_ERROR',
    retryable: false,
  },
): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'host-err',
          type: 'frozen:load:error',
          timestamp: Date.now(),
          correlationId,
          payload,
        },
      }),
    );
  });
}

/** Deliver a host message of `type` carrying `correlationId`. */
function push(type: string, correlationId: string, payload: unknown): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `host-${type}`, type, timestamp: Date.now(), correlationId, payload },
      }),
    );
  });
}

const PROGRESS = { phase: 'load', status: 'started', progress: 10, message: 'Loading Account' };
const VERDICT = {
  status: 'passed',
  checks: [],
  attempts: 1,
  measuredAt: '2026-02-24T10:00:00.000Z',
};
const CONTROL_REPORT = {
  passed: true,
  checks: [],
  author: 'me',
  checkedAt: '2026-02-24T10:00:00Z',
};

/** The Frozen panel: one load mutation plus the push-channel subscriptions. */
function renderPanel(): ReturnType<typeof renderHook<BridgeMutationState<{ ok: boolean }>, void>> {
  return renderHook(() => {
    const load = useFrozenMutation<{ ok: boolean }>('frozen:load', {
      responseType: 'frozen:load:response',
    });
    useFrozenPushChannels();
    return load;
  });
}

/** Start a load and return the request id the panel sent. */
function startLoad(result: { current: BridgeMutationState<{ ok: boolean }> }): string {
  act(() => {
    result.current.mutate({ datasetPath: '/data/set' });
  });
  const sent = mockPostMessage.mock.calls.at(-1)?.[0] as { payload: { id: string } };
  return sent.payload.id;
}

describe('useFrozenMutation', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useFrozenStore.setState({ lastError: null });
  });

  it('ignores an error answering a request it did not send', () => {
    // Every panel receives every error. This listener used to take any
    // frozen:load:error, so another panel's failed load cancelled this one.
    const { result } = renderHook(() => useFrozenMutation<{ ok: boolean }>('frozen:load'));
    act(() => {
      result.current.mutate({ datasetPath: '/data/set' });
    });

    loadError('wv-another-panel');

    expect(useFrozenStore.getState().lastError).toBeNull();
    expect(result.current.loading).toBe(true);
  });

  it('records the error answering its own request and stops waiting', () => {
    const { result } = renderHook(() => useFrozenMutation<{ ok: boolean }>('frozen:load'));
    act(() => {
      result.current.mutate({ datasetPath: '/data/set' });
    });
    const sent = mockPostMessage.mock.calls[0][0] as { payload: { id: string } };

    loadError(sent.payload.id);

    expect(useFrozenStore.getState().lastError).toEqual({
      source: 'frozen:load',
      message: 'Load failed',
      code: 'LOAD_ERROR',
      retryable: false,
    });
    expect(result.current.loading).toBe(false);
  });

  it('forgets why a request was refused as the next is sent, from this tab or the other', () => {
    // A load refused, asked again and written whole kept the refusal at the
    // head of the page, above its own report.
    const load = renderHook(() => useFrozenMutation<{ ok: boolean }>('frozen:load'));
    const extract = renderHook(() => useFrozenMutation<{ ok: boolean }>('frozen:extract'));
    for (const next of [load, extract]) {
      act(() => load.result.current.mutate({ datasetPath: '/data/set' }));
      const calls = mockPostMessage.mock.calls;
      loadError((calls[calls.length - 1][0] as { payload: { id: string } }).payload.id);
      expect(useFrozenStore.getState().lastError?.message).toBe('Load failed');

      act(() => next.result.current.mutate({ datasetPath: '/data/set' }));

      expect(useFrozenStore.getState().lastError).toBeNull();
    }
  });
});

describe('useFrozenMutation, a load asked to mute that could not be', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useFrozenStore.setState({ lastError: null });
  });

  it('records it in the interface language, the org’s answer after its own words', () => {
    const { result } = renderHook(() => useFrozenMutation<{ ok: boolean }>('frozen:load'));
    act(() => {
      result.current.mutate({ targetOrgId: 'org-dev', muteAutomation: true });
    });
    const sent = mockPostMessage.mock.calls[0][0] as { payload: { id: string } };

    loadError(sent.payload.id, {
      message: 'The permission sets to assign could not be read (INVALID_SESSION_ID).',
      code: 'MUTE_FAILED',
      retryable: false,
    });

    expect(useFrozenStore.getState().lastError).toEqual({
      source: 'frozen:load',
      message:
        "The target's automation couldn't be muted, so nothing was written: The permission sets to assign could not be read (INVALID_SESSION_ID).",
      code: 'MUTE_FAILED',
      retryable: false,
    });
  });
});

describe('useFrozenMutation, the refusals a first run meets', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useFrozenStore.setState({ lastError: null });
    useOrgStore.setState({
      orgs: [{ id: 'org-uat', alias: 'UAT', status: 'connected' } as unknown as SalesforceOrg],
    });
  });

  /** Send a request of `requestType` and answer it on its error channel with `payload`. */
  function refused(requestType: string, payload: Record<string, unknown>): void {
    const { result } = renderHook(() => useFrozenMutation<{ ok: boolean }>(requestType));
    act(() => {
      result.current.mutate({ targetOrgId: 'org-uat' });
    });
    const sent = mockPostMessage.mock.calls.at(-1)?.[0] as { payload: { id: string } };
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-err',
            type: `${requestType}:error`,
            timestamp: Date.now(),
            correlationId: sent.payload.id,
            payload: { retryable: false, ...payload },
          },
        }),
      );
    });
  }

  // The host words them in English for its log: "manifest source.orgId" on
  // the first load the Load tab offered, in every locale.
  it('says a load into the dataset’s own source in the interface language, naming the org', () => {
    refused('frozen:load', {
      message: 'Refusing frozen-dataset load on org-uat: this org is the dataset SOURCE',
      code: 'GUARD_REFUSED',
      guard: 'source-is-target',
      orgId: 'org-uat',
    });

    expect(useFrozenStore.getState().lastError).toMatchObject({
      code: 'GUARD_REFUSED',
      message:
        'UAT is the org this dataset was extracted from: a load never goes back into its source, and nothing was written. Pick another sandbox as the target.',
    });
  });

  describe('of another language than the host’s', () => {
    beforeEach(async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
    });
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('says by its sentence a refusal no code has words for, and what the org answered as it came', async () => {
      refused('frozen:load', {
        message:
          'UNABLE_TO_LOCK_ROW: try again\nThe load failed after it had created 2 record(s) (Account: 2). What it created is kept in the mapping: a removal deletes it, and a reload deletes it or finds it again.',
        code: 'LOAD_ERROR',
        orgId: 'org-uat',
      });

      await waitFor(() =>
        expect(useFrozenStore.getState().lastError).toEqual({
          source: 'frozen:load',
          message:
            'UNABLE_TO_LOCK_ROW: try again\nLe chargement a échoué après avoir écrit — enregistrements créés : 2 (Account: 2). ' +
            "Ce qu'il a créé est gardé dans le mapping : une suppression l'efface, et un rechargement le supprime ou le retrouve.",
          code: 'LOAD_ERROR',
          retryable: false,
        }),
      );
    });
  });

  describe('of a session the org ended', () => {
    it('keeps what the load left in the target', () => {
      const message =
        'INVALID_SESSION_ID: Session expired or invalid\nThe load failed after it had created 2 ' +
        'record(s) (Account: 2). The mapping could not be written, and nothing names what it created';
      refused('frozen:load', {
        message,
        code: 'LOAD_ERROR',
        orgId: 'org-uat',
        sessionEnded: true,
      });

      expect(useFrozenStore.getState().lastError).toMatchObject({ code: 'LOAD_ERROR', message });
    });

    it('says it in the interface language when the error says nothing more', () => {
      refused('frozen:select', {
        message: 'ORG_AUTH_EXPIRED: The session with "UAT" expired while it was used.',
        code: 'ORG_AUTH_EXPIRED',
        orgId: 'org-uat',
        sessionEnded: true,
      });

      expect(useFrozenStore.getState().lastError?.message).toBe(
        `${i18n.t('errors.orgAuthExpired.explanation')} ${i18n.t('errors.orgAuthExpired.action')}`,
      );
    });
  });

  it('says a run with nothing saved, and an extraction with no rules file, with what to click', () => {
    refused('frozen:select', { message: 'frozen:config:save: …', code: 'CONFIG_MISSING' });
    expect(useFrozenStore.getState().lastError?.message).toBe(
      'No project configuration is saved, and the runs read the saved one. Click Save configuration on the Extract tab first.',
    );

    refused('frozen:extract', {
      message: 'Pseudonymization rules file not found at /sas/rules.json',
      code: 'RULES_MISSING',
      rulesPath: '/sas/rules.json',
    });
    expect(useFrozenStore.getState().lastError?.message).toContain(
      'No pseudonymization rules file at /sas/rules.json',
    );
  });
});

describe('useFrozenPushChannels', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useFrozenStore.setState({
      progress: [],
      controlReport: null,
      verdict: null,
      lastError: null,
      activeRequestIds: new Set<string>(),
      lastRequestIdByType: {},
    });
  });

  it('ignores progress, a control result and a verdict answering another panel', () => {
    const { result } = renderPanel();
    startLoad(result);

    push('frozen:load:progress', 'wv-another-panel', PROGRESS);
    push('frozen:control:result', 'wv-another-panel', { report: CONTROL_REPORT });
    push('frozen:verify:result', 'wv-another-panel', { verdict: VERDICT });

    expect(useFrozenStore.getState().progress).toEqual([]);
    expect(useFrozenStore.getState().controlReport).toBeNull();
    expect(useFrozenStore.getState().verdict).toBeNull();
  });

  it('applies the same messages when they answer its own request', () => {
    const { result } = renderPanel();
    const requestId = startLoad(result);

    push('frozen:load:progress', requestId, PROGRESS);
    push('frozen:control:result', requestId, { report: CONTROL_REPORT });

    expect(useFrozenStore.getState().progress).toEqual([PROGRESS]);
    expect(useFrozenStore.getState().controlReport).toEqual(CONTROL_REPORT);
  });

  it('keeps reading the chain the load answer opens: the verification runs after it', () => {
    const { result } = renderPanel();
    const requestId = startLoad(result);

    push('frozen:load:response', requestId, { ok: true });
    push('frozen:load:progress', requestId, PROGRESS);
    push('frozen:verify:result', requestId, { verdict: VERDICT });

    expect(useFrozenStore.getState().progress).toEqual([PROGRESS]);
    expect(useFrozenStore.getState().verdict).toEqual(VERDICT);
  });

  it('stops reading that chain once the panel has been reset', () => {
    const { result } = renderPanel();
    const requestId = startLoad(result);

    act(() => {
      result.current.reset();
    });

    push('frozen:load:progress', requestId, PROGRESS);
    push('frozen:verify:result', requestId, { verdict: VERDICT });

    expect(useFrozenStore.getState().progress).toEqual([]);
    expect(useFrozenStore.getState().verdict).toBeNull();
  });

  it('stops reading that chain once the verdict has closed it', () => {
    const { result } = renderPanel();
    const requestId = startLoad(result);

    push('frozen:verify:result', requestId, { verdict: VERDICT });
    push('frozen:load:progress', requestId, PROGRESS);

    expect(useFrozenStore.getState().verdict).toEqual(VERDICT);
    expect(useFrozenStore.getState().progress).toEqual([]);
  });

  it('stops reading that chain once its verification has failed', () => {
    const { result } = renderPanel();
    const requestId = startLoad(result);

    push('frozen:verify:error', requestId, {
      message: 'Verify failed',
      code: 'VERIFY_ERROR',
      retryable: false,
    });
    push('frozen:load:progress', requestId, PROGRESS);

    expect(useFrozenStore.getState().activeRequestIds.has(requestId)).toBe(false);
    expect(useFrozenStore.getState().progress).toEqual([]);
  });

  it('keeps reading a running chain when only the tab that sent it goes away', () => {
    // Switching between the Extract and Load tabs unmounts the tab, not the
    // page; the load and its verification carry on and must still be shown.
    renderHook(() => useFrozenPushChannels());
    const tab = renderHook(() =>
      useFrozenMutation<{ ok: boolean }>('frozen:load', { responseType: 'frozen:load:response' }),
    );
    const requestId = startLoad(tab.result);

    tab.unmount();
    push('frozen:load:progress', requestId, PROGRESS);
    push('frozen:verify:result', requestId, { verdict: VERDICT });

    expect(useFrozenStore.getState().progress).toEqual([PROGRESS]);
    expect(useFrozenStore.getState().verdict).toEqual(VERDICT);
  });

  it('forgets every request and its progress when the Frozen page goes away', () => {
    const page = renderHook(() => useFrozenPushChannels());
    const tab = renderHook(() =>
      useFrozenMutation<{ ok: boolean }>('frozen:load', { responseType: 'frozen:load:response' }),
    );
    const requestId = startLoad(tab.result);
    push('frozen:load:progress', requestId, PROGRESS);

    page.unmount();

    expect(useFrozenStore.getState().activeRequestIds.size).toBe(0);
    expect(useFrozenStore.getState().progress).toEqual([]);
  });

  it('stops reading the earlier run once the same panel sends again', () => {
    const { result } = renderPanel();
    const first = startLoad(result);
    const second = startLoad(result);

    push('frozen:load:progress', first, PROGRESS);

    expect(useFrozenStore.getState().activeRequestIds.has(first)).toBe(false);
    expect(useFrozenStore.getState().activeRequestIds.has(second)).toBe(true);
    expect(useFrozenStore.getState().progress).toEqual([]);
  });

  it('stops reading the earlier run when a remounted tab sends the same request again', () => {
    // Switching tabs remounts the Load tab with a new mutation, which knows
    // nothing of the load the earlier mount sent.
    renderHook(() => useFrozenPushChannels());
    const loadTab = () =>
      renderHook(() =>
        useFrozenMutation<{ ok: boolean }>('frozen:load', { responseType: 'frozen:load:response' }),
      );
    const firstTab = loadTab();
    const first = startLoad(firstTab.result);
    firstTab.unmount();
    const secondTab = loadTab();
    const second = startLoad(secondTab.result);

    expect(useFrozenStore.getState().activeRequestIds.has(first)).toBe(false);
    expect(useFrozenStore.getState().activeRequestIds.has(second)).toBe(true);
    push('frozen:load:progress', first, PROGRESS);
    push('frozen:verify:result', first, { verdict: VERDICT });

    expect(useFrozenStore.getState().progress).toEqual([]);
    expect(useFrozenStore.getState().verdict).toBeNull();
  });

  it('keeps reading a request of another type when a tab sends', () => {
    renderHook(() => useFrozenPushChannels());
    const verify = renderHook(() =>
      useFrozenMutation<{ ok: boolean }>('frozen:verify', {
        responseType: 'frozen:verify:response',
      }),
    );
    const verifyId = startLoad(verify.result);
    const load = renderHook(() =>
      useFrozenMutation<{ ok: boolean }>('frozen:load', { responseType: 'frozen:load:response' }),
    );
    startLoad(load.result);

    push('frozen:load:progress', verifyId, PROGRESS);

    expect(useFrozenStore.getState().progress).toEqual([PROGRESS]);
  });

  it('remembers at most the last twenty requests', () => {
    const ids = Array.from({ length: 25 }, (_, i) => `wv-request-${i}`);
    for (const id of ids) {
      // Distinct request types, so no send replaces an earlier one.
      useFrozenStore.getState().replaceActiveRequestId(`frozen:type-${id}`, id);
    }

    const kept = useFrozenStore.getState().activeRequestIds;
    expect(kept.size).toBe(20);
    expect(kept.has(ids[24])).toBe(true);
    expect(kept.has(ids[4])).toBe(false);
  });
});
