import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { renderHook, act, type RenderHookResult } from '@testing-library/react';
import { createInstance, type i18n as I18n } from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from '../../../i18n/locales/en.json';
import fr from '../../../i18n/locales/fr.json';
import { useClone, type UseCloneReturn } from './useClone';
import { WRITE_RUN_TIMEOUT_MS } from '../../../hooks/writeRunTimeout';

/* ------------------------------------------------------------------ */
/* Mocks                                                               */
/* ------------------------------------------------------------------ */

const mockDescribeMutate = vi.fn();
const mockDescribeReset = vi.fn();
const mockPreviewMutate = vi.fn();
const mockPreviewReset = vi.fn();
const mockExecuteMutate = vi.fn();
const mockExecuteReset = vi.fn();

let mockDescribeState = {
  mutate: mockDescribeMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockDescribeReset,
};

let mockPreviewState = {
  mutate: mockPreviewMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockPreviewReset,
  requestId: null as string | null,
};

let mockExecuteState = {
  mutate: mockExecuteMutate,
  data: null as Record<string, unknown> | null,
  loading: false,
  error: null as string | null,
  reset: mockExecuteReset,
  requestId: null as string | null,
};

/** Every mutation the hook creates, with the error channel it asked for. */
const mutationCalls: Array<{ type: string; errorType?: string }> = [];
/** The options each mutation was set up with, by request type. */
const mutationOptions = new Map<string, unknown>();

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options?: { errorType?: string }) => {
    mutationCalls.push({ type, errorType: options?.errorType });
    mutationOptions.set(type, options);
    if (type === 'seed:clone:describe-source') return mockDescribeState;
    if (type === 'seed:clone:preview') return mockPreviewState;
    if (type === 'seed:clone:execute') return mockExecuteState;
    return { mutate: vi.fn(), data: null, loading: false, error: null, reset: vi.fn() };
  },
}));

/** Deliver an `operation:failed` the way the extension posts it. */
function operationFailed(
  operationId: string,
  error: string,
  code?: string,
  beside: Record<string, unknown> = {},
): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: 'host-failed',
          type: 'operation:failed',
          timestamp: Date.now(),
          payload: { operationId, error, retryable: false, ...(code ? { code } : {}), ...beside },
        },
      }),
    );
  });
}

/** Deliver a `seed:clone:error` the way the extension posts it, correlated to its request. */
function cloneError(correlationId: string, message: string, code: string): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        id: 'host-error',
        type: 'seed:clone:error',
        timestamp: Date.now(),
        correlationId,
        payload: { message, code, retryable: false },
      },
    }),
  );
}

/** What the bridge answers a request it refuses with: its own check, in English. */
const REFUSED =
  'Invalid payload — objects.0.whereClause: A WHERE clause may only filter: no LIMIT, OFFSET, ' +
  'ORDER BY, GROUP BY, HAVING, FOR, WITH, ALL ROWS, subquery or DML keyword, no semicolon or ' +
  'comment, and every parenthesis and quote closed.';

/** What `seed:clone:preview` answers for one Account. */
const ACCOUNT_PREVIEW = {
  objects: [{ objectApiName: 'Account', recordCount: 3, sampleRecords: [], relationships: [] }],
  insertOrder: ['Account'],
};

/** The org selected in SandForge, which the hook is rendered with: a test may select another. */
let selectedTarget = 'target-1';

/**
 * The hook at its preview of Account, from source-1 into the selected org:
 * picked, asked as request `wv-preview`, and answered.
 */
function previewed(): RenderHookResult<UseCloneReturn, unknown> {
  const hook = renderHook(() => useClone(selectedTarget));
  act(() => {
    hook.result.current.handleSourceOrgSelected('source-1');
  });
  act(() => {
    hook.result.current.handleObjectToggle('Account');
  });
  act(() => {
    hook.result.current.handlePreview();
  });
  mockPreviewState = { ...mockPreviewState, data: ACCOUNT_PREVIEW, requestId: 'wv-preview' };
  hook.rerender();
  return hook;
}

/**
 * A real i18next instance, not a key-echoing stub: what the wizard shows for a
 * failed clone is the translation of the code the host sent, so only a loaded
 * catalogue can tell a translated sentence from a key or from English prose.
 */
let i18nInstance: I18n;

describe('useClone', () => {
  beforeAll(async () => {
    i18nInstance = createInstance();
    await i18nInstance.use(initReactI18next).init({
      resources: { en: { translation: en }, fr: { translation: fr } },
      lng: 'en',
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
    });
  });

  beforeEach(async () => {
    await i18nInstance.changeLanguage('en');
    mockDescribeMutate.mockClear();
    mutationCalls.length = 0;
    mockDescribeReset.mockClear();
    mockPreviewMutate.mockClear();
    mockPreviewReset.mockClear();
    mockExecuteMutate.mockClear();
    mockExecuteReset.mockClear();

    mockDescribeState = {
      mutate: mockDescribeMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockDescribeReset,
    };
    mockPreviewState = {
      mutate: mockPreviewMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockPreviewReset,
      requestId: null,
    };
    mockExecuteState = {
      mutate: mockExecuteMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockExecuteReset,
      requestId: null,
    };
    // A reset drops what the request was answered with, as the mutation's own does.
    mockDescribeReset.mockImplementation(() => {
      mockDescribeState = { ...mockDescribeState, data: null, error: null };
    });
    mockPreviewReset.mockImplementation(() => {
      mockPreviewState = { ...mockPreviewState, data: null, error: null, requestId: null };
    });
    mockExecuteReset.mockImplementation(() => {
      mockExecuteState = { ...mockExecuteState, data: null, error: null, requestId: null };
    });
    selectedTarget = 'target-1';
  });

  it('should initialize with default state', () => {
    const { result } = renderHook(() => useClone('target-1'));

    expect(result.current.sourceOrgId).toBe('');
    expect(result.current.targetOrgId).toBe('target-1');
    expect(result.current.sourceObjects).toEqual([]);
    expect(result.current.selectedObjects).toEqual([]);
    expect(result.current.previewResult).toBeNull();
    expect(result.current.executionStatus).toBe('idle');
    expect(result.current.executionResult).toBeNull();
    expect(result.current.step).toBe('source');
    expect(result.current.error).toBeNull();
  });

  it('names the clone by the id of its request, which a Cancel sends to stop it', () => {
    mockExecuteState = { ...mockExecuteState, requestId: 'wv-clone-run' };
    const { result } = renderHook(() => useClone('org-1'));

    expect(result.current.runRequestId).toBe('wv-clone-run');
  });

  it('should set sourceOrgId and send describe-source message on handleSourceOrgSelected', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleSourceOrgSelected('source-1');
    });

    expect(result.current.sourceOrgId).toBe('source-1');
    // With the target: of a source its user only reads, what can be copied is
    // what the target lets its own user create.
    expect(mockDescribeMutate).toHaveBeenCalledWith({
      sourceOrgId: 'source-1',
      targetOrgId: 'target-1',
    });
  });

  describe('the source listed for the target selected', () => {
    const listing = (...names: string[]) => ({
      ...mockDescribeState,
      data: { objects: names.map((name) => ({ apiName: name, label: name, recordCount: -1 })) },
    });

    it('is listed without one until a target is chosen, then again with it', () => {
      const hook = renderHook(({ target }) => useClone(target), { initialProps: { target: '' } });
      act(() => hook.result.current.handleSourceOrgSelected('source-1'));
      expect(mockDescribeMutate).toHaveBeenCalledWith({ sourceOrgId: 'source-1' });

      hook.rerender({ target: 'target-1' });

      expect(mockDescribeMutate).toHaveBeenCalledTimes(2);
      expect(mockDescribeMutate).toHaveBeenLastCalledWith({
        sourceOrgId: 'source-1',
        targetOrgId: 'target-1',
      });
      hook.rerender({ target: 'target-1' });
      expect(mockDescribeMutate).toHaveBeenCalledTimes(2);
    });

    it('keeps the list and the picks on show until another target answers, and when none does', () => {
      const hook = renderHook(({ target }) => useClone(target), {
        initialProps: { target: 'target-1' },
      });
      act(() => hook.result.current.handleSourceOrgSelected('source-1'));
      mockDescribeState = listing('Account', 'Case');
      hook.rerender({ target: 'target-1' });
      act(() => hook.result.current.handleObjectToggle('Case'));
      const shown = () => hook.result.current.sourceObjects.map((object) => object.name);

      mockDescribeState = { ...mockDescribeState, data: null, loading: true };
      hook.rerender({ target: 'target-2' });
      expect(mockDescribeMutate).toHaveBeenCalledTimes(2);
      expect(shown()).toEqual(['Account', 'Case']);

      mockDescribeState = { ...mockDescribeState, loading: false, error: 'The org did not answer' };
      hook.rerender({ target: 'target-2' });
      expect(hook.result.current.error).toBe('The org did not answer');
      expect(shown()).toEqual(['Account', 'Case']);
      expect(hook.result.current.selectedObjects).toEqual([{ objectApiName: 'Case' }]);
    });

    it('asks nothing once the target is gone, and shows a target that lists nothing as it is', () => {
      const hook = renderHook(({ target }) => useClone(target), {
        initialProps: { target: 'target-1' },
      });
      act(() => hook.result.current.handleSourceOrgSelected('source-1'));
      mockDescribeState = listing('Account');
      hook.rerender({ target: 'target-1' });
      act(() => hook.result.current.handleObjectToggle('Account'));

      hook.rerender({ target: '' });
      expect(mockDescribeMutate).toHaveBeenCalledTimes(1);
      expect(hook.result.current.sourceObjects).toHaveLength(1);

      hook.rerender({ target: 'target-2' });
      mockDescribeState = listing();
      hook.rerender({ target: 'target-2' });
      const shown = () => hook.result.current.sourceObjects.map((object) => object.name);
      expect(shown()).toEqual(['Account']);
      act(() => hook.result.current.handleObjectToggle('Account'));
      expect(shown()).toEqual([]);
    });

    it('drops why the list failed with no target once it is asked for with one', () => {
      const hook = renderHook(({ target }) => useClone(target), { initialProps: { target: '' } });
      act(() => hook.result.current.handleSourceOrgSelected('source-1'));
      mockDescribeState = { ...mockDescribeState, error: 'The org did not answer' };
      hook.rerender({ target: '' });
      expect(hook.result.current.error).toBe('The org did not answer');
      mockDescribeReset.mockImplementationOnce(() => {
        mockDescribeState = { ...mockDescribeState, error: null };
      });

      hook.rerender({ target: 'target-1' });

      expect(mockDescribeMutate).toHaveBeenCalledTimes(2);
      expect(hook.result.current.error).toBeNull();
    });

    it('keeps the picks another target does not list on show, to be unticked', () => {
      const hook = renderHook(({ target }) => useClone(target), {
        initialProps: { target: 'target-1' },
      });
      act(() => hook.result.current.handleSourceOrgSelected('source-1'));
      mockDescribeState = listing('Account', 'Case');
      hook.rerender({ target: 'target-1' });
      act(() => hook.result.current.handleObjectToggle('Case'));

      hook.rerender({ target: 'target-2' });
      mockDescribeState = listing('Account');
      hook.rerender({ target: 'target-2' });

      const shown = () => hook.result.current.sourceObjects.map((object) => object.name);
      expect(shown()).toEqual(['Case', 'Account']);
      act(() => hook.result.current.handleObjectToggle('Case'));
      expect(shown()).toEqual(['Account']);
    });
  });

  it('should add and remove objects via handleObjectToggle', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleObjectToggle('Account');
    });
    expect(result.current.selectedObjects).toHaveLength(1);
    expect(result.current.selectedObjects[0].objectApiName).toBe('Account');

    act(() => {
      result.current.handleObjectToggle('Contact');
    });
    expect(result.current.selectedObjects).toHaveLength(2);

    // Toggle off Account
    act(() => {
      result.current.handleObjectToggle('Account');
    });
    expect(result.current.selectedObjects).toHaveLength(1);
    expect(result.current.selectedObjects[0].objectApiName).toBe('Contact');
  });

  it('should update WHERE clause via handleWhereClauseChange', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleObjectToggle('Account');
    });
    act(() => {
      result.current.handleWhereClauseChange('Account', "Industry = 'Technology'");
    });

    expect(result.current.selectedObjects[0].whereClause).toBe("Industry = 'Technology'");
  });

  it('should clear WHERE clause when set to empty string', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleObjectToggle('Account');
    });
    act(() => {
      result.current.handleWhereClauseChange('Account', "Industry = 'Tech'");
    });
    act(() => {
      result.current.handleWhereClauseChange('Account', '');
    });

    expect(result.current.selectedObjects[0].whereClause).toBeUndefined();
  });

  it('should send preview mutation on handlePreview', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleSourceOrgSelected('source-1');
    });
    act(() => {
      result.current.handleObjectToggle('Account');
    });
    act(() => {
      result.current.handlePreview();
    });

    expect(result.current.executionStatus).toBe('previewing');
    expect(mockPreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceOrgId: 'source-1',
        targetOrgId: 'target-1',
        objects: [{ objectApiName: 'Account' }],
      }),
    );
  });

  it('sends no preview without a target org, and says why in words', () => {
    // Sent with an empty target, the preview was refused by the bridge, and
    // the wizard showed its check: "Invalid payload — targetOrgId: …".
    const { result } = renderHook(() => useClone(''));

    act(() => {
      result.current.handleSourceOrgSelected('source-1');
    });
    act(() => {
      result.current.handleObjectToggle('Account');
    });
    act(() => {
      result.current.handlePreview();
    });

    expect(mockPreviewMutate).not.toHaveBeenCalled();
    expect(result.current.executionStatus).toBe('idle');
    expect(result.current.error).toBe(en.seed.clone.wizard.needsBothOrgs);
  });

  describe('a request the bridge refuses', () => {
    /** Select a source and an object, and send the preview, as request `wv-preview`. */
    function previewSent(): RenderHookResult<UseCloneReturn, unknown> {
      const hook = renderHook(() => useClone('target-1'));
      act(() => {
        hook.result.current.handleSourceOrgSelected('source-1');
      });
      act(() => {
        hook.result.current.handleObjectToggle('Account');
      });
      act(() => {
        hook.result.current.handlePreview();
      });
      mockPreviewState = { ...mockPreviewState, loading: true, requestId: 'wv-preview' };
      hook.rerender();
      return hook;
    }

    it('is shown in words, not in the English of the check that refused it', () => {
      const { result, rerender } = previewSent();

      // The mutation takes the message as it came, from the same dispatch,
      // and renders the page with it.
      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: REFUSED };
        cloneError('wv-preview', REFUSED, 'INVALID_PAYLOAD');
      });
      rerender();

      expect(result.current.executionStatus).toBe('error');
      expect(result.current.error).toBe(en.seed.clone.error.INVALID_PAYLOAD);
    });

    it('is shown in the language the panel is set to', async () => {
      await i18nInstance.changeLanguage('fr');
      const { result, rerender } = previewSent();

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: REFUSED };
        cloneError('wv-preview', REFUSED, 'INVALID_PAYLOAD');
      });
      rerender();

      expect(result.current.error).toBe(fr.seed.clone.error.INVALID_PAYLOAD);
      expect(result.current.error).not.toContain('Invalid payload');
    });

    it('is shown in words for a run too', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();

      act(() => {
        mockExecuteState = { ...mockExecuteState, loading: false, error: REFUSED };
        cloneError('wv-clone-run', REFUSED, 'INVALID_PAYLOAD');
      });
      rerender();

      expect(result.current.executionStatus).toBe('error');
      expect(result.current.error).toBe(en.seed.clone.error.INVALID_PAYLOAD);
    });

    it('leaves a failure the org answered as the extension words it', () => {
      // What the org said is the reason, and the only one the page has.
      const { result, rerender } = previewSent();
      const failed =
        'Invoice__c could not be described in the target org: NOT_FOUND: The requested resource does not exist';

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: failed };
        cloneError('wv-preview', failed, 'UNKNOWN');
      });
      rerender();

      expect(result.current.error).toBe(failed);
    });

    it('says which object the target does not show, and how to go on: untick it, or deploy it first', () => {
      const { result, rerender } = previewSent();
      const failed = 'Invoice__c is not in the target org, or …';

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: failed };
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'host-error',
              type: 'seed:clone:error',
              timestamp: Date.now(),
              correlationId: 'wv-preview',
              payload: {
                message: failed,
                code: 'OBJECT_NOT_IN_TARGET',
                retryable: false,
                objectApiName: 'Invoice__c',
                org: 'my-dev-org',
              },
            },
          }),
        );
      });
      rerender();

      expect(result.current.error).toBe(
        'Invoice__c is not in my-dev-org, or the user SandForge connects as there may not see it, ' +
          'and nothing was written: untick it to clone the others, or deploy it to my-dev-org ' +
          'first with Compare (Deploy from Diff) and give that user access to it.',
      );
      expect(result.current.step).toBe('objects');
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
    });

    it('gives, for the target’s admin, the deploy and the grants that object needs, as long as its refusal is shown', () => {
      // The refusal said to deploy the object and give the user access to
      // it, and the user wrote it out again for whoever administers the target.
      const { result, rerender } = previewSent();
      const failed = 'Invoice__c is not in the target org, or …';
      expect(result.current.adminCopy).toBe('');

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: failed };
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'host-error',
              type: 'seed:clone:error',
              timestamp: Date.now(),
              correlationId: 'wv-preview',
              payload: {
                message: failed,
                code: 'OBJECT_NOT_IN_TARGET',
                retryable: false,
                objectApiName: 'Invoice__c',
                org: 'my-dev-org',
              },
            },
          }),
        );
      });
      rerender();

      expect(result.current.adminCopy).toBe(
        [
          'Changes to make in the Setup of my-dev-org for SandForge to write the records of these objects there:',
          '',
          '- Deploy Invoice__c to my-dev-org if it is not there (in SandForge: Compare, then Deploy from Diff), then give the user SandForge writes as Read and Create on Invoice__c (Setup > their profile or a permission set > Object Settings > Invoice__c).',
        ].join('\n'),
      );

      act(() => {
        result.current.dismissError();
      });
      expect(result.current.adminCopy).toBe('');
    });

    it('names every object the target does not show, and gives its admin the deploy and grants of each', () => {
      // One object was named a refusal: unticked or deployed, the next one
      // was refused the same way, and the admin got them one at a time.
      const { result, rerender } = previewSent();
      const failed = 'Invoice__c and Receipt__c are not in the target org, or …';

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: failed };
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'host-error',
              type: 'seed:clone:error',
              timestamp: Date.now(),
              correlationId: 'wv-preview',
              payload: {
                message: failed,
                code: 'OBJECT_NOT_IN_TARGET',
                retryable: false,
                objectApiName: 'Invoice__c',
                objectApiNames: ['Invoice__c', 'Receipt__c'],
                org: 'my-dev-org',
              },
            },
          }),
        );
      });
      rerender();

      expect(result.current.error).toBe(
        'Invoice__c and Receipt__c are not in my-dev-org, or the user SandForge connects as ' +
          'there may not see them, and nothing was written: untick them to clone the others, or ' +
          'deploy them to my-dev-org first with Compare (Deploy from Diff) and give that user ' +
          'access to them.',
      );
      expect(result.current.adminCopy.split('\n').filter((line) => line.startsWith('- '))).toEqual([
        '- Deploy Invoice__c to my-dev-org if it is not there (in SandForge: Compare, then Deploy from Diff), then give the user SandForge writes as Read and Create on Invoice__c (Setup > their profile or a permission set > Object Settings > Invoice__c).',
        '- Deploy Receipt__c to my-dev-org if it is not there (in SandForge: Compare, then Deploy from Diff), then give the user SandForge writes as Read and Create on Receipt__c (Setup > their profile or a permission set > Object Settings > Receipt__c).',
      ]);
    });

    it('gives nothing for the admin beside a refusal that asks nothing of them', () => {
      const { result, rerender } = previewSent();

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: REFUSED };
        cloneError('wv-preview', REFUSED, 'INVALID_PAYLOAD');
      });
      rerender();

      expect(result.current.error).toBe(en.seed.clone.error.INVALID_PAYLOAD);
      expect(result.current.adminCopy).toBe('');
    });

    it('is not taken for a refusal of another request', () => {
      const { result } = previewSent();

      act(() => {
        cloneError('wv-another-preview', REFUSED, 'INVALID_PAYLOAD');
      });

      expect(result.current.executionStatus).toBe('previewing');
      expect(result.current.error).toBeNull();
    });
  });

  describe('a preview, while it is prepared', () => {
    /** Select a source and an object, and send the preview, as request `wv-preview`. */
    function previewAskedFor(): RenderHookResult<UseCloneReturn, unknown> {
      const hook = renderHook(() => useClone('target-1'));
      act(() => {
        hook.result.current.handleSourceOrgSelected('source-1');
      });
      act(() => {
        hook.result.current.handleObjectToggle('Account');
      });
      act(() => {
        hook.result.current.handlePreview();
      });
      mockPreviewState = { ...mockPreviewState, loading: true, requestId: 'wv-preview' };
      hook.rerender();
      return hook;
    }

    it('is shown on the preview step from the moment it is asked for', () => {
      // The wizard stayed on the objects until the answer came, and the
      // preview step's own loading state was never drawn.
      const { result } = previewAskedFor();

      expect(result.current.step).toBe('preview');
      expect(result.current.executionStatus).toBe('previewing');
    });

    it('goes back to the objects when it fails, where the banner says why', () => {
      const { result, rerender } = previewAskedFor();
      const failed =
        'Invoice__c could not be described in the target org: NOT_FOUND: The requested resource does not exist';

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: failed };
        cloneError('wv-preview', failed, 'UNKNOWN');
      });
      rerender();

      expect(result.current.step).toBe('objects');
      expect(result.current.error).toBe(failed);
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
    });

    it('goes back to the objects when the bridge refuses it', () => {
      const { result, rerender } = previewAskedFor();

      act(() => {
        mockPreviewState = { ...mockPreviewState, loading: false, error: REFUSED };
        cloneError('wv-preview', REFUSED, 'INVALID_PAYLOAD');
      });
      rerender();

      expect(result.current.step).toBe('objects');
      expect(result.current.error).toBe(en.seed.clone.error.INVALID_PAYLOAD);
    });

    it('is set aside when another step is gone to, so its answer cannot bring the wizard back', () => {
      const { result } = previewAskedFor();
      mockPreviewReset.mockClear();

      act(() => {
        result.current.setStep('objects');
      });

      expect(mockPreviewReset).toHaveBeenCalled();
      expect(result.current.step).toBe('objects');
      expect(result.current.executionStatus).toBe('idle');
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
    });
  });

  describe('a run, which goes by its preview', () => {
    it('runs the clone of the orgs and objects its preview was made for, naming that preview', () => {
      const { result } = previewed();
      // Picked after the preview, and never previewed.
      act(() => {
        result.current.handleObjectToggle('Contact');
      });

      act(() => {
        result.current.handleExecute();
      });

      expect(result.current.executionStatus).toBe('executing');
      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect(mockExecuteMutate).toHaveBeenCalledWith({
        sourceOrgId: 'source-1',
        targetOrgId: 'target-1',
        objects: [{ objectApiName: 'Account' }],
        previewId: 'wv-preview',
      });
    });

    it('neutralizes the emails and phone numbers unless told to keep them, and says it in the run it sends', () => {
      const { result } = previewed();
      expect(result.current.keepContactPoints).toBe(false);

      act(() => {
        result.current.setKeepContactPoints(true);
      });
      act(() => {
        result.current.handleExecute();
      });

      expect(mockExecuteMutate).toHaveBeenCalledWith(
        expect.objectContaining({ keepContactPoints: true }),
      );
      // Started over, the wizard neutralizes them again.
      act(() => {
        result.current.reset();
      });
      expect(result.current.keepContactPoints).toBe(false);
    });

    it('sends no run that does not name its preview', () => {
      // The extension refuses a run that names none: the page never sends one.
      const { result, rerender } = previewed();
      mockPreviewState = { ...mockPreviewState, requestId: null };
      rerender();

      act(() => {
        result.current.handleExecute();
      });

      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('says in words that the extension refused a run naming no preview, and drops the preview it had', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();
      const refused = 'Clone refused: it names no preview. Preview it, then run the preview shown.';

      act(() => {
        mockExecuteState = { ...mockExecuteState, loading: false, error: refused };
        cloneError('wv-clone-run', refused, 'NOT_PREVIEWED');
      });
      rerender();

      expect(result.current.error).toBe(en.seed.clone.error.NOT_PREVIEWED);
      expect(result.current.previewResult).toBeNull();
      expect(result.current.step).toBe('objects');
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
    });

    it('says in words that the extension no longer holds the preview a run named, and drops it', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();
      const refused =
        'Clone refused: the preview it names is not one SandForge answered, or no longer holds. Preview it again.';

      act(() => {
        mockExecuteState = { ...mockExecuteState, loading: false, error: refused };
        cloneError('wv-clone-run', refused, 'PREVIEW_NOT_HELD');
      });
      rerender();

      expect(result.current.error).toBe(en.seed.clone.error.PREVIEW_NOT_HELD);
      expect(result.current.previewResult).toBeNull();
      expect(result.current.step).toBe('objects');
    });

    it('sends no run without a preview', () => {
      const { result } = renderHook(() => useClone('target-1'));
      act(() => {
        result.current.handleSourceOrgSelected('source-1');
      });
      act(() => {
        result.current.handleObjectToggle('Account');
      });

      act(() => {
        result.current.handleExecute();
      });

      expect(mockExecuteMutate).not.toHaveBeenCalled();
      expect(result.current.executionStatus).toBe('idle');
    });

    it('keeps its preview while the org it was made for stays selected, and drops it, saying why, once another is', () => {
      // The target is the org selected in SandForge, read again on every
      // render: selected after the preview, another org became the one the
      // run wrote to.
      const { result, rerender } = previewed();
      rerender();
      expect(result.current.previewResult).toEqual(ACCOUNT_PREVIEW);
      expect(result.current.error).toBeNull();

      selectedTarget = 'target-2';
      rerender();

      expect(result.current.previewResult).toBeNull();
      expect(result.current.step).toBe('objects');
      expect(result.current.error).toBe(en.seed.clone.wizard.targetChanged);
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
      expect(mockPreviewReset).toHaveBeenCalled();
      act(() => {
        result.current.handleExecute();
      });
      expect(mockExecuteMutate).not.toHaveBeenCalled();
    });

    it('drops a preview still to come when another org is selected meanwhile', () => {
      const { result, rerender } = renderHook(() => useClone(selectedTarget));
      act(() => {
        result.current.handleSourceOrgSelected('source-1');
      });
      act(() => {
        result.current.handleObjectToggle('Account');
      });
      act(() => {
        result.current.handlePreview();
      });
      mockPreviewReset.mockClear();

      selectedTarget = 'target-2';
      rerender();

      expect(mockPreviewReset).toHaveBeenCalled();
      expect(result.current.executionStatus).toBe('idle');
      expect(result.current.error).toBe(en.seed.clone.wizard.targetChanged);
    });

    it('refuses to run a finished clone again into an org selected since, and says why', () => {
      // Its results stay on screen when another org is selected; back on its
      // preview, Execute would have written to the org selected now.
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, data: { status: 'success' } };
      rerender();
      expect(result.current.executionStatus).toBe('complete');
      selectedTarget = 'target-2';
      rerender();
      expect(result.current.executionResult).toEqual({ status: 'success' });
      act(() => {
        result.current.setStep('preview');
      });

      act(() => {
        result.current.handleExecute();
      });

      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect(result.current.error).toBe(en.seed.clone.wizard.targetChanged);
      expect(result.current.previewResult).toBeNull();
      expect(result.current.step).toBe('objects');
    });

    it('names the org a result was written to, which stays the run’s once another is selected', () => {
      const { result, rerender } = previewed();
      expect(result.current.resultTargetOrgId).toBeUndefined();
      act(() => {
        result.current.handleExecute();
      });
      expect(result.current.resultTargetOrgId).toBeUndefined();
      mockExecuteState = { ...mockExecuteState, data: { status: 'success' } };
      rerender();
      expect(result.current.resultTargetOrgId).toBe('target-1');
      selectedTarget = 'target-2';
      rerender();
      expect(result.current.targetOrgId).toBe('target-2');
      expect(result.current.resultTargetOrgId).toBe('target-1');
    });

    it('says in words that the extension refused a run its preview was not made for, and drops that preview', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();
      const refused =
        'This clone was refused: its preview was made for another source or target org. Preview it again.';

      act(() => {
        mockExecuteState = { ...mockExecuteState, loading: false, error: refused };
        cloneError('wv-clone-run', refused, 'PREVIEWED_FOR_OTHER_ORGS');
      });
      rerender();

      expect(result.current.error).toBe(en.seed.clone.error.PREVIEWED_FOR_OTHER_ORGS);
      expect(result.current.previewResult).toBeNull();
      expect(result.current.step).toBe('objects');
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
    });

    it('moves to the execute step as soon as the run is sent', () => {
      const { result } = previewed();

      act(() => {
        result.current.handleExecute();
      });

      expect(result.current.step).toBe('execute');
      expect(result.current.executionStatus).toBe('executing');
    });

    it('sends no second run while one is in flight', () => {
      const { result } = previewed();
      act(() => {
        result.current.handleExecute();
      });

      act(() => {
        result.current.handleExecute();
      });

      expect(mockExecuteMutate).toHaveBeenCalledTimes(1);
      expect(result.current.step).toBe('execute');
    });

    it('goes back to its preview when the run ends without a result', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();

      operationFailed('wv-clone-run', 'Bulk job failed', 'CLONE_FAILED');

      expect(result.current.step).toBe('preview');
      expect(result.current.previewResult).toEqual(ACCOUNT_PREVIEW);
    });

    it('sets aside the result of the last run when a new preview is asked for', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, data: { status: 'success' } };
      rerender();
      expect(result.current.executionResult).toEqual({ status: 'success' });
      mockExecuteReset.mockClear();

      act(() => {
        result.current.handlePreview();
      });

      expect(result.current.executionResult).toBeNull();
      expect(mockExecuteReset).toHaveBeenCalled();
      expect(result.current.executionStatus).toBe('previewing');
    });
  });

  describe('the error banner, dismissed', () => {
    it('clears the error and nothing else: the orgs, the objects and the preview stay', () => {
      const { result, rerender } = previewed();
      act(() => {
        result.current.handleExecute();
      });
      mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
      rerender();
      operationFailed('wv-clone-run', 'Bulk job failed', 'CLONE_FAILED');
      expect(result.current.error).not.toBeNull();

      act(() => {
        result.current.dismissError();
      });

      expect(result.current.error).toBeNull();
      expect(result.current.sourceOrgId).toBe('source-1');
      expect(result.current.selectedObjects).toEqual([{ objectApiName: 'Account' }]);
      expect(result.current.previewResult).toEqual(ACCOUNT_PREVIEW);
      expect(result.current.step).toBe('preview');
    });

    it('does not bring back a describe failure once dismissed', () => {
      mockDescribeState = { ...mockDescribeState, error: 'Describe exploded' };
      const { result, rerender } = renderHook(() => useClone('target-1'));
      expect(result.current.error).toBe('Describe exploded');

      act(() => {
        result.current.dismissError();
      });
      rerender();

      expect(result.current.error).toBeNull();
    });
  });

  it('should reset all state on reset()', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.handleSourceOrgSelected('source-1');
    });
    act(() => {
      result.current.handleObjectToggle('Account');
    });
    act(() => {
      result.current.reset();
    });

    expect(result.current.sourceOrgId).toBe('');
    expect(result.current.selectedObjects).toEqual([]);
    expect(result.current.step).toBe('source');
    expect(result.current.executionStatus).toBe('idle');
    expect(mockDescribeReset).toHaveBeenCalled();
    expect(mockPreviewReset).toHaveBeenCalled();
    expect(mockExecuteReset).toHaveBeenCalled();
  });

  it('should allow manual step navigation via setStep', () => {
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.setStep('objects');
    });
    expect(result.current.step).toBe('objects');

    act(() => {
      result.current.setStep('source');
    });
    expect(result.current.step).toBe('source');
  });

  it('leaves a preview step with no preview to show for the objects', () => {
    // Neither prepared nor answered, the preview step stood empty.
    const { result } = renderHook(() => useClone('target-1'));

    act(() => {
      result.current.setStep('preview');
    });

    expect(result.current.step).toBe('objects');
  });

  /* ------------------------------------------------------------------ */
  /* seed:clone:error channel (fail fast, no 30 s timeout)               */
  /* ------------------------------------------------------------------ */

  it('waits on its run as long as a write run takes, and says the run may still be writing when it stops waiting', () => {
    // Held to 120 s, a long run lost its page and said "Try again" while it
    // went on writing in the extension.
    renderHook(() => useClone('target-1'));

    expect(mutationOptions.get('seed:clone:execute')).toMatchObject({
      timeoutMs: WRITE_RUN_TIMEOUT_MS,
      runOutlivesWait: true,
    });
  });

  it('listens for describe, preview and execute failures on seed:clone:error', () => {
    // The handler posts its failures on this channel, correlated to the
    // request, and the mutations listen there themselves. A separate
    // type-only listener used to catch them instead and hand each one to
    // whichever mutation happened to be loading.
    renderHook(() => useClone('target-1'));

    expect(mutationCalls).toEqual(
      expect.arrayContaining([
        { type: 'seed:clone:describe-source', errorType: 'seed:clone:error' },
        { type: 'seed:clone:preview', errorType: 'seed:clone:error' },
        { type: 'seed:clone:execute', errorType: 'seed:clone:error' },
      ]),
    );
  });

  it('unsticks the executing status when the execute mutation errors', () => {
    const { result, rerender } = previewed();

    act(() => {
      result.current.handleExecute();
    });
    expect(result.current.executionStatus).toBe('executing');

    mockExecuteState = { ...mockExecuteState, loading: false, error: 'Execute exploded' };
    act(() => {
      rerender();
    });

    expect(result.current.executionStatus).toBe('error');
    expect(result.current.error).toBe('Execute exploded');
  });

  it('surfaces a describe-source failure without touching the status', () => {
    mockDescribeState = { ...mockDescribeState, loading: false, error: 'Describe exploded' };
    const { result } = renderHook(() => useClone('target-1'));

    expect(result.current.error).toBe('Describe exploded');
    expect(result.current.executionStatus).toBe('idle');
  });

  /* ------------------------------------------------------------------ */
  /* Execute failures arrive on operation:failed                         */
  /* ------------------------------------------------------------------ */

  it('ends the run as soon as the extension reports its clone failed, without waiting out the timeout', () => {
    // The execute handler reports a failure — a declined production
    // confirmation included — only on operation:failed, which nothing here
    // listened to: the wizard sat on "executing" for 120 s, then showed a raw
    // timeout.
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();
    mockExecuteReset.mockClear();

    operationFailed(
      'wv-clone-run',
      'Operation cancelled by user (confirmation declined).',
      'PRODUCTION_CONFIRMATION_DECLINED',
    );

    expect(result.current.executionStatus).toBe('error');
    expect(result.current.error).toBe(en.seed.clone.error.PRODUCTION_CONFIRMATION_DECLINED);
    expect(mockExecuteReset).toHaveBeenCalled();
  });

  /** A preview run, the clone sent and under way. */
  function running(checkpointFirst = false): RenderHookResult<UseCloneReturn, unknown> {
    const hook = previewed();
    if (checkpointFirst) {
      act(() => {
        hook.result.current.setCheckpointFirst(true);
      });
    }
    act(() => {
      hook.result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    hook.rerender();
    return hook;
  }

  it('asks the run to take a checkpoint first only once its box is ticked', () => {
    running();
    expect(mockExecuteMutate.mock.calls[0][0]).not.toHaveProperty('checkpointFirst');
    mockExecuteMutate.mockClear();
    mockExecuteState = { ...mockExecuteState, loading: false, requestId: null };

    running(true);
    expect(mockExecuteMutate.mock.calls[0][0]).toMatchObject({ checkpointFirst: {} });
  });

  it('says a session that ended in the interface language, the org named, with what the copy was doing', () => {
    const { result } = running();
    operationFailed('wv-clone-run', 'ORG_AUTH_EXPIRED: The session…', 'ORG_AUTH_EXPIRED', {
      connection: { org: 'UAT' },
      sessionEnded: true,
    });
    const ended = `The session with UAT has expired. ${en.errors.orgAuthExpired.action}`;
    expect(result.current.error).toBe(ended);
  });

  it('says it once after the words of the copy, where the error says more than the refusal', () => {
    const { result } = running();
    operationFailed(
      'wv-clone-run',
      'Contact could not be described: Session expired or invalid',
      'CLONE_FAILED',
      {
        said: 'Contact could not be described: Session expired or invalid.',
        connection: { org: 'UAT' },
        sessionEnded: true,
      },
    );
    expect(result.current.error).toContain(
      'Contact could not be described: Session expired or invalid. The session with UAT has ' +
        `expired. ${en.errors.orgAuthExpired.action}`,
    );
  });

  it('says a clone refused for its checkpoint by what refused it, and goes back to its preview', () => {
    const { result, rerender } = running(true);

    operationFailed(
      'wv-clone-run',
      'The checkpoint before the run was refused.',
      'CHECKPOINT_REFUSED',
      {
        checkpointRefusal: 'DISK',
      },
    );
    rerender();

    expect(result.current.error).toContain("This machine's disk has too little room for it.");
    expect(result.current.error).not.toContain('The checkpoint before the run was refused.');
    expect(result.current.step).toBe('preview');
    expect(result.current.checkpointFirst).toBe(true);
  });

  it('says a clone nobody could answer for in the catalogue’s words', () => {
    const { result } = running(true);

    operationFailed('wv-clone-run', 'No one to ask.', 'SEED_CONFIRMATION_UNAVAILABLE');

    expect(result.current.error).toContain(en.errors.seedConfirmationUnavailable.explanation);
    expect(result.current.error).not.toContain('No one to ask.');
  });

  it('says a clone declined at its question as a clone', () => {
    const { result } = running(true);

    operationFailed('wv-clone-run', 'The clone was cancelled.', 'SEED_WRITE_DECLINED');

    expect(result.current.error).toBe(en.seed.clone.error.SEED_WRITE_DECLINED);
  });

  it('says what became of the checkpoint of a stopped clone, until another run starts', () => {
    const { result } = running(true);

    operationFailed('wv-clone-run', 'It broke.', 'CLONE_FAILED', {
      checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
    });
    expect(result.current.stoppedCheckpoint).toEqual({
      state: 'deleted',
      deleted: 'nothingWritten',
    });
    expect(result.current.resultTargetOrgId).toBe('target-1');

    act(() => {
      result.current.handleExecute();
    });
    expect(result.current.stoppedCheckpoint).toBeUndefined();
  });

  it('names the run of a clone an error ended once it had written, until another run starts', () => {
    const { result } = running();

    operationFailed('wv-clone-run', 'READ_CUT_SHORT: The read stopped.', 'CLONE_FAILED', {
      runId: 'wv-clone-run',
    });
    expect(result.current.stoppedRunId).toBe('wv-clone-run');

    act(() => {
      result.current.handleExecute();
    });
    expect(result.current.stoppedRunId).toBeUndefined();
  });

  it('shows the declined production confirmation in French, not the English the host logged', async () => {
    // The host keeps writing the failure in English for the output channel and
    // the fix-suggestion table; the wizard showed that same English sentence to
    // a French user. The code is what it translates now.
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'Operation cancelled by user (confirmation declined).',
      'PRODUCTION_CONFIRMATION_DECLINED',
    );

    expect(result.current.error).toBe(fr.seed.clone.error.PRODUCTION_CONFIRMATION_DECLINED);
    expect(result.current.error).not.toContain('Operation cancelled by user');
  });

  it('shows the production guard refusal in French, with no English detail under it', async () => {
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'Operation blocked by Production Guard: insert is not allowed on production org tgt',
      'PRODUCTION_GUARD_BLOCKED',
    );

    expect(result.current.error).toBe(fr.seed.clone.error.PRODUCTION_GUARD_BLOCKED);
    expect(result.current.error).not.toContain('Operation blocked');
  });

  it('says in French, from its figures, why a clone was refused for its emails', async () => {
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-failed',
            type: 'operation:failed',
            timestamp: Date.now(),
            payload: {
              operationId: 'wv-clone-run',
              error: 'The clone was refused before it wrote anything: …',
              retryable: false,
              code: 'CLONE_EMAILS_EXCEEDED',
              org: 'my-dev-org',
              limit: 'SingleEmail',
              emails: 40,
              remaining: 15,
              max: 15,
              objects: ['Contact'],
              senders: ['Welcome Email'],
              bypasses: [],
            },
          },
        }),
      );
    });

    expect(result.current.executionStatus).toBe('error');
    expect(result.current.error).toContain('Le clonage a été refusé');
    expect(result.current.error).toContain('my-dev-org');
    expect(result.current.error).toContain('40');
    expect(result.current.error).toContain('Welcome Email');
    expect(result.current.error).not.toContain('The clone was refused');
  });

  it('says, refusing a clone for its emails, that its storage refuses it too, from the figures of both', () => {
    // Said for the emails alone, the refusal for the storage came only once
    // the emails were dealt with.
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'The clone was refused before it wrote anything: …',
      'CLONE_EMAILS_EXCEEDED',
      {
        org: 'my-dev-org',
        limit: 'SingleEmail',
        emails: 3000,
        remaining: 15,
        max: 15,
        objects: ['Contact'],
        senders: ['Welcome Email'],
        bypasses: [],
        alsoRefused: [
          {
            code: 'CLONE_STORAGE_EXCEEDED',
            org: 'my-dev-org',
            estimateMB: 5.859,
            remainingMB: 5,
            maxMB: 5,
            heaviest: [{ objectApiName: 'Contact', rows: 3000, mb: 5.859 }],
          },
        ],
      },
    );

    expect(result.current.executionStatus).toBe('error');
    expect(result.current.error).toContain('about 3000, with 15 of 15 left today');
    expect(result.current.error).toContain(
      ' It would be refused for its data storage too: its records take about 5.86 MB, and ' +
        'my-dev-org has 5 MB left of 5 MB. The heaviest: Contact (3,000 records, 5.86 MB).',
    );
  });

  it('says, from its figures, why a clone was refused for its storage, with its heaviest objects and the sample Forge draws', () => {
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'The clone was refused before it wrote anything: …',
      'CLONE_STORAGE_EXCEEDED',
      {
        org: 'my-dev-org',
        estimateMB: 6.64,
        remainingMB: 5,
        maxMB: 5,
        heaviest: [
          { objectApiName: 'Contact', rows: 3000, mb: 5.859 },
          { objectApiName: 'Task', rows: 1, mb: 0.002 },
        ],
      },
    );

    expect(result.current.executionStatus).toBe('error');
    expect(result.current.error).toBe(
      'The clone was refused before it wrote anything: its records take about 6.64 MB of data ' +
        'storage, and my-dev-org has 5 MB left of 5 MB. The heaviest: Contact (3,000 records, ' +
        '5.86 MB) and Task (1 record, 0.01 MB). Narrow their filter or leave them out, then ' +
        'preview again; or copy a sample of the source that fits with Forge: Depth ALL, Records ' +
        'per object “A sample that fits the target”.',
    );
  });

  it('says in French a clone refused for the API requests the target has left, with the figures the host gave', async () => {
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'The run takes about 2 API requests, and my-dev-org has 1 of its 15000 daily requests left',
      'API_BUDGET_EXCEEDED',
    );

    expect(result.current.error).toContain(fr.seed.clone.error.API_BUDGET_EXCEEDED);
    expect(result.current.error).toContain('1 of its 15000 daily requests left');
  });

  it('falls back to the translated generic failure on a code it does not know', async () => {
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed('wv-clone-run', 'Bulk job failed', 'SOMETHING_NEW');

    expect(result.current.error).toContain(fr.seed.clone.error.generic);
    // The raw mutation fallback is what the wizard used to show.
    expect(result.current.error).not.toContain("Bridge mutation 'seed:clone:execute' failed");
    expect(result.current.error).not.toBe('Bulk job failed');
    // The host text survives as a detail, so the org's own words are not lost.
    expect(result.current.error).toContain('Bulk job failed');
  });

  it('keeps the org failure as a detail under the translated CLONE_FAILED sentence', async () => {
    await i18nInstance.changeLanguage('fr');
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed(
      'wv-clone-run',
      'STORAGE_LIMIT_EXCEEDED: storage limit exceeded',
      'CLONE_FAILED',
    );

    expect(result.current.error).toContain(fr.seed.clone.error.CLONE_FAILED);
    expect(result.current.error).toContain('STORAGE_LIMIT_EXCEEDED: storage limit exceeded');
  });

  it('ignores a failure reported for another operation', () => {
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = { ...mockExecuteState, loading: true, requestId: 'wv-clone-run' };
    rerender();

    operationFailed('wv-some-other-run', 'Bulk job failed');

    expect(result.current.executionStatus).toBe('executing');
    expect(result.current.error).toBeNull();
  });

  it('keeps a finished clone complete when a failure for it is reported afterwards', () => {
    const { result, rerender } = previewed();
    act(() => {
      result.current.handleExecute();
    });
    mockExecuteState = {
      ...mockExecuteState,
      loading: false,
      requestId: 'wv-clone-run',
      data: { success: true },
    };
    rerender();
    expect(result.current.executionStatus).toBe('complete');

    operationFailed('wv-clone-run', 'Bulk job failed');

    expect(result.current.executionStatus).toBe('complete');
    expect(result.current.error).toBeNull();
  });

  it('selects the source org it is opened with and describes it, without previewing or running anything', () => {
    const { result } = renderHook(() => useClone('target-1', 'source-9'));

    expect(result.current.sourceOrgId).toBe('source-9');
    expect(mockDescribeMutate).toHaveBeenCalledWith({
      sourceOrgId: 'source-9',
      targetOrgId: 'target-1',
    });
    expect(mockPreviewMutate).not.toHaveBeenCalled();
    expect(mockExecuteMutate).not.toHaveBeenCalled();
  });
});
