import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

import type { BaseMessage } from '@sandforge/shared';

import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { sayErrorsOf } from '../utils/channelWords';
import { loadSchemaIssues } from '../utils/schemaIssuesLoader';

import { handlerErrorWords, RUN_OUTLIVED_WAIT, useMessageResponse } from './useMessageResponse';
import type { MessageResponseHandler, UseMessageResponseOptions } from './useMessageResponse';

/** Dispatch a simulated extension-to-webview message. */
function simulateResponse(type: string, payload: unknown, correlationId?: string): void {
  const message: BaseMessage & { payload: unknown } = {
    id: `resp-${Date.now()}`,
    type,
    timestamp: Date.now(),
    payload,
  };
  if (correlationId) {
    message.correlationId = correlationId;
  }
  window.dispatchEvent(new MessageEvent('message', { data: message }));
}

const defaultOptions: UseMessageResponseOptions = {
  requestType: 'org:list',
  responseType: 'org:list:response',
  timeoutMs: 5000,
};

describe('useMessageResponse', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should start with idle state', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('should listen for the correct response type and populate data', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['org-1', 'org-2'] }, 'req-1');
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ orgs: ['org-1', 'org-2'] });
    expect(result.current.error).toBeNull();
  });

  it('should set error on timeout, the type of the request in the console alone', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(
      'SandForge did not answer within 5 s. Try again; if it keeps happening, look in the SandForge output channel.',
    );
    expect(warned).toHaveBeenCalledWith('SandForge %s: %s', 'org:list', 'bridge.timedOut');
    warned.mockRestore();
    expect(result.current.data).toBeNull();
  });

  it('writes the timeout in the interface language', async () => {
    // It used to be developer text in English whatever the language:
    // "Bridge query 'org:list' timed out after 5000ms".
    i18n.addResourceBundle('fr', 'translation', fr);
    vi.useRealTimers();
    await i18n.changeLanguage('fr');
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useMessageResponse<unknown>(defaultOptions));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-fr');
      });
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(result.current.error).toBe(
        "SandForge n'a pas répondu en 5 s. Réessayez ; si cela se reproduit, consultez le canal de sortie SandForge.",
      );
    } finally {
      vi.useRealTimers();
      await i18n.changeLanguage('en');
      vi.useFakeTimers();
    }
  });

  it('says a run it stopped waiting for may still be writing, and never to try again', () => {
    // A seed's page gave up after 120 s and said "Try again" while the run went
    // on in the extension: a second run wrote its records twice.
    const { result } = renderHook(() =>
      useMessageResponse<unknown>({
        requestType: 'seed:execute',
        responseType: 'seed:execute:response',
        timeoutMs: 12 * 60 * 60 * 1000,
        runOutlivesWait: true,
      }),
    );

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-run');
    });
    act(() => {
      vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(
      "SandForge stopped waiting for the end of the run after 12 h, but the run may still be writing. Monitor's Live Operations shows where it is; starting it again would write its records twice.",
    );
    expect(result.current.error).not.toContain('Try again');
    // Under a code of its own, so a page keeps the run in view rather than fail it.
    expect(result.current.errorCode).toBe(RUN_OUTLIVED_WAIT);
  });

  it('should clean up event listener via returned cleanup function', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    let cleanup: () => void = () => undefined;
    act(() => {
      cleanup = result.current.listen('req-1');
    });

    expect(addSpy).toHaveBeenCalledWith('message', expect.any(Function));

    act(() => {
      cleanup();
    });

    expect(removeSpy).toHaveBeenCalledWith('message', expect.any(Function));

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('should ignore non-matching response types', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    act(() => {
      simulateResponse('settings:response', { settings: {} });
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it('should reset all state when reset is called', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['org-1'] }, 'req-1');
    });

    expect(result.current.data).not.toBeNull();

    act(() => {
      result.current.reset();
    });

    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('should not update state after unmount', () => {
    const { result, unmount } = renderHook(() =>
      useMessageResponse<{ orgs: string[] }>(defaultOptions),
    );

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    unmount();

    act(() => {
      simulateResponse('org:list:response', { orgs: ['late'] }, 'req-1');
    });

    // After unmount, the last captured state should remain unchanged
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it('should ignore stale responses when a new listen call replaces the active request', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-1');
    });

    // Start a second listen, making req-1 stale
    act(() => {
      result.current.listen('req-2');
    });

    // A reply correlated to req-1 must be ignored: activeRequestId is req-2.
    act(() => {
      simulateResponse('org:list:response', { orgs: ['stale'] }, 'req-1');
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();

    // req-2's own reply closes it.
    act(() => {
      simulateResponse('org:list:response', { orgs: ['org-1'] }, 'req-2');
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ orgs: ['org-1'] });
  });

  it('should accept response with matching correlationId', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-42');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['org-a'] }, 'req-42');
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ orgs: ['org-a'] });
  });

  it('should reject response with wrong correlationId', () => {
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-42');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['wrong'] }, 'req-99');
    });

    // Response should be rejected — still loading
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it('does not answer a pending request with an uncorrelated message of its type', () => {
    // Handler replies are correlated at the source, so an uncorrelated message
    // of a response type is a host broadcast. Taken by type, one landing
    // between a request and its reply closed the request, and the reply that
    // actually answered it was then dropped as stale.
    const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-42');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['pushed'] });
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();

    act(() => {
      simulateResponse('org:list:response', { orgs: ['answer'] }, 'req-42');
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ orgs: ['answer'] });
  });

  it('takes the uncorrelated push where the caller opted in', () => {
    // Taking a push by type alone stays possible, but only for a caller that
    // asks for it.
    const { result } = renderHook(() =>
      useMessageResponse<{ orgs: string[] }>({ ...defaultOptions, acceptUncorrelated: true }),
    );

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-42');
    });

    act(() => {
      simulateResponse('org:list:response', { orgs: ['pushed'] });
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ orgs: ['pushed'] });
  });

  it('ignores an uncorrelated message of the response type when told to, and still takes its own reply', () => {
    // `ai:status:response` is also pushed with no request behind it whenever
    // the AI wiring changes. Accepted by type, that push closed the Settings
    // query it happened to land on, and the real reply was then dropped.
    // Settings states the refusal rather than leaning on the default.
    const { result } = renderHook(() =>
      useMessageResponse<{ enabled: boolean }>({
        requestType: 'ai:status',
        responseType: 'ai:status:response',
        timeoutMs: 5000,
        acceptUncorrelated: false,
      }),
    );

    act(() => {
      result.current.setLoading(true);
      result.current.listen('req-status');
    });

    act(() => {
      simulateResponse('ai:status:response', { enabled: false });
    });

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();

    act(() => {
      simulateResponse('ai:status:response', { enabled: true }, 'req-status');
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.data).toEqual({ enabled: true });
  });

  it('says what broke a restore, then what it told beside, each in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    const broken = {
      code: 'UNKNOWN',
      message: 'socket hang up. Which Contact records came back from the recycle bin …',
      restoreBroken: {
        said: 'socket hang up',
        notices: [
          { code: 'MASKING_NOT_TOLD', params: { object: 'Contact', why: 'QUERY_TIMEOUT' } },
        ],
      },
    };
    const { words, code } = handlerErrorWords('dataops:rollback', 'dataops:error', broken);
    expect(code).toBe('UNKNOWN');
    expect(words).toMatch(/^socket hang up\. .*Contact revenus de la corbeille .*QUERY_TIMEOUT/);
    expect(words).not.toContain('came back');
    // Of one that had written: how many records of which objects, then what is left.
    expect(
      handlerErrorWords('dataops:rollback', 'dataops:error', {
        ...broken,
        restoreBroken: {
          said: 'socket hang up',
          notices: [
            {
              code: 'RESTORE_BROKE_AFTER',
              params: { count: 1201, formatted: 1201, objects: 'Account (1), Contact (1200)' },
            },
          ],
        },
      }).words,
    ).toMatch(
      /^socket hang up\. .*réécrit 1\s201 enregistrements : Account \(1\), Contact \(1200\)\. Relancez/,
    );
    // The duplicate rules wrote nothing: what broke it is all there is to say.
    expect(
      handlerErrorWords('dataops:rollback', 'dataops:error', {
        ...broken,
        restoreBroken: { said: 'socket hang up', notices: [] },
      }).words,
    ).toBe('socket hang up');
    await i18n.changeLanguage('en');
  });

  it('should allow setLoading and setError to be called externally', () => {
    const { result } = renderHook(() => useMessageResponse<unknown>(defaultOptions));

    act(() => {
      result.current.setLoading(true);
    });
    expect(result.current.loading).toBe(true);

    act(() => {
      result.current.setError('custom error');
    });
    expect(result.current.error).toBe('custom error');

    act(() => {
      result.current.setLoading(false);
      result.current.setError(null);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  describe('envelope rejection (bridge:error)', () => {
    it('fails the request the broker actually dropped, instead of timing out', () => {
      // bridge:error fires when the envelope loses Zod validation, before any
      // handler sees the message — so no `<domain>:error` will ever arrive and
      // the hook would sit out its whole timeout showing the raw timeout text.
      const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-77');
      });

      act(() => {
        simulateResponse(
          'bridge:error',
          { reason: 'invalid-payload', details: 'payload.limit: expected number' },
          'req-77',
        );
      });

      expect(result.current.loading).toBe(false);
      expect(result.current.timedOut).toBe(false);
      expect(result.current.error).toBe(
        'SandForge turned down the request. The SandForge output channel says why.',
      );
    });

    it('does NOT claim a rejection belonging to another request', () => {
      // The regression this replaces: bridge:error carried no correlationId, so
      // the only way to claim it was a time window, and every hook whose
      // request was younger than that window reported someone else's failure.
      const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-mine');
      });

      act(() => {
        simulateResponse(
          'bridge:error',
          { reason: 'invalid-payload', details: 'someone else' },
          'req-someone-else',
        );
      });

      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(true);
    });

    it('ignores an unattributable rejection rather than blaming the nearest request', () => {
      // A payload too malformed to yield an id still produces a bridge:error.
      // Nobody can own that one, and guessing is what caused the regression.
      const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(defaultOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-mine');
      });

      act(() => {
        simulateResponse('bridge:error', { reason: 'invalid-payload', details: 'no id' });
      });

      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(true);
    });
  });

  describe('error channel (errorType)', () => {
    const optionsWithError: UseMessageResponseOptions = {
      ...defaultOptions,
      errorType: 'org:error',
    };

    it('should surface the handler error message immediately instead of timing out', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });

      act(() => {
        simulateResponse('org:error', { message: 'org unreachable', code: 'CONN_FAIL' }, 'req-1');
      });

      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBe('org unreachable');
      expect(result.current.data).toBeNull();

      // The timeout timer must have been cleared: advancing past timeoutMs
      // must not overwrite the handler error.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.error).toBe('org unreachable');
    });

    it.each([
      ['AUTOPILOT_STORAGE_EXCEEDED', 'common.refusal.autopilotStorageExceeded'],
      ['AUTOPILOT_WRITE_DECLINED', 'common.refusal.autopilotWriteDeclined'],
      ['AUTOPILOT_CONFIRMATION_UNAVAILABLE', 'common.refusal.autopilotConfirmationUnavailable'],
      ['AUTOPILOT_RUNNING', 'common.refusal.autopilotRunning'],
      // A seed the user declined at the question its unread storage asks.
      ['SEED_WRITE_DECLINED', 'common.refusal.seedWriteDeclined'],
      // A Sync, a backup or a restore whose message came a second time.
      ['SENT_TWICE', 'common.refusal.sentTwice'],
    ])(
      'says a run its write gate, a run still writing or its first sending stopped (%s) in the interface language',
      (code, key) => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));

        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse('org:error', { message: 'Nothing was written.', code }, 'req-1');
        });

        expect(result.current.errorCode).toBe(code);
        expect(result.current.error).toBe(i18n.t(key));
        expect(result.current.error).not.toBe('Nothing was written.');
      },
    );

    /** The answer the host gives a Sync run refused for rules that name no field. */
    function refusedForFieldlessRules(rules: unknown): void {
      simulateResponse(
        'org:error',
        {
          message: 'The rule Uppercase on Account names no field: open the configuration…',
          code: 'TRANSFORM_RULE_NO_FIELD',
          rules,
        },
        'req-1',
      );
    }

    it('names in the interface language a rule whose pattern is no regular expression, its place and its pattern', async () => {
      i18n.addResourceBundle('fr', 'translation', fr);
      vi.useRealTimers();
      await i18n.changeLanguage('fr');
      vi.useFakeTimers();
      try {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() =>
          simulateResponse(
            'org:error',
            {
              message:
                'Invalid payload — config.objects.0: The rule Regex replace on Account.Name…',
              code: 'TRANSFORM_RULE_BAD_PATTERN',
              rules: [
                {
                  objectApiName: 'Account',
                  field: 'Name',
                  pattern: '[a-',
                  reason: 'Unterminated character class',
                },
              ],
            },
            'req-1',
          ),
        );

        expect(result.current.errorCode).toBe('TRANSFORM_RULE_BAD_PATTERN');
        expect(result.current.error).toBe(
          "La règle Remplacement par regex sur Account.Name, « [a- » (Unterminated character class) a un motif qui n'est pas une expression régulière : ouvrez la configuration et corrigez-le, ou retirez la règle. Exécutée, elle arrêterait la synchronisation à cet objet avant l'écriture de ses enregistrements. Rien n'a été lu ni écrit.",
        );
      } finally {
        vi.useRealTimers();
        await i18n.changeLanguage('en');
        vi.useFakeTimers();
      }
    });

    describe('with no code a page words', () => {
      const GONE = 'Schedule not found: 6f1e';

      it('says in the interface language what the extension wrote, and once', async () => {
        vi.useRealTimers();
        i18n.addResourceBundle('fr', 'translation', fr);
        await i18n.changeLanguage('fr');
        try {
          const said: Array<string | null> = [];
          const { result } = renderHook(() => {
            const response = useMessageResponse<unknown>(optionsWithError);
            if (said.at(-1) !== response.error) said.push(response.error);
            return response;
          });
          act(() => {
            result.current.setLoading(true);
            result.current.listen('req-1');
          });
          act(() => simulateResponse('org:error', { message: GONE, code: 'NOT_FOUND' }, 'req-1'));
          await waitFor(() => expect(result.current.loading).toBe(false));

          expect(result.current.errorCode).toBe('NOT_FOUND');
          expect(said).toEqual([null, fr.refusals.scheduleGone]);
        } finally {
          await i18n.changeLanguage('en');
        }
      });

      it('says what an org refused a reading with without the statement it quotes', () => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.listen('req-1');
        });
        const message =
          'MALFORMED_QUERY: \nSELECT Id FROM\n       ^\nERROR at Row:1:Column:8\nno end';
        act(() => simulateResponse('org:error', { message, code: 'READ_FAILED' }, 'req-1'));

        expect(result.current.error).toBe('MALFORMED_QUERY: no end');
        expect(result.current.errorPayload).toMatchObject({ message });
      });

      it('leaves what an org answered, and the English of an English page, as it came', async () => {
        vi.useRealTimers();
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.listen('req-1');
        });
        act(() => simulateResponse('org:error', { message: GONE }, 'req-1'));
        expect(result.current.error).toBe(GONE);

        await i18n.changeLanguage('fr');
        try {
          act(() => {
            result.current.listen('req-2');
          });
          act(() => simulateResponse('org:error', { message: 'UNABLE_TO_LOCK_ROW' }, 'req-2'));
          await waitFor(() => expect(result.current.error).toBe('UNABLE_TO_LOCK_ROW'));
        } finally {
          await i18n.changeLanguage('en');
        }
      });
    });

    describe('of a request refused as it came', () => {
      const refused = {
        message: 'Invalid payload — config.objects.0.matchKey: Account is matched on Name twice…',
        code: 'INVALID_PAYLOAD',
        issues: [
          {
            path: 'config.objects.0.matchKey',
            message:
              'Account is matched on Name twice: name each field once. The sync was not started.',
          },
        ],
      };

      it('says in the interface language where it is wrong and why', async () => {
        vi.useRealTimers();
        i18n.addResourceBundle('fr', 'translation', fr);
        await i18n.changeLanguage('fr');
        try {
          const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
          act(() => {
            result.current.setLoading(true);
            result.current.listen('req-1');
          });
          act(() => simulateResponse('org:error', refused, 'req-1'));
          await waitFor(() => expect(result.current.loading).toBe(false));

          expect(result.current.errorCode).toBe('INVALID_PAYLOAD');
          expect(result.current.error).toBe(
            'SandForge a refusé cette demande avant de commencer. objects[0].matchKey : ' +
              'Account est apparié deux fois sur Name : nommez chaque champ une fois.',
          );
        } finally {
          await i18n.changeLanguage('en');
        }
      });

      it('says in the interface language the key of an imported configuration no run reads, and the one to write', async () => {
        vi.useRealTimers();
        i18n.addResourceBundle('fr', 'translation', fr);
        await i18n.changeLanguage('fr');
        try {
          const message =
            'Account: "externalId" is not a key of an object of a Sync configuration, which takes ' +
            'objectApiName, operation, externalIdField. Write externalIdField in its place.';
          const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
          act(() => {
            result.current.setLoading(true);
            result.current.listen('req-1');
          });
          act(() =>
            simulateResponse(
              'org:error',
              {
                message: `${message} Nothing was saved.`,
                code: 'INVALID_PAYLOAD',
                issues: [{ path: 'objects.0.externalId', message }],
              },
              'req-1',
            ),
          );
          await waitFor(() => expect(result.current.loading).toBe(false));

          expect(result.current.error).toBe(
            'SandForge a refusé cette demande avant de commencer. objects[0].externalId : ' +
              "Account : « externalId » est une clé qu'aucune exécution ne lit ici. " +
              'Ce qui se lit ici : objectApiName, operation, externalIdField. ' +
              'Écrivez externalIdField à sa place.',
          );
        } finally {
          await i18n.changeLanguage('en');
        }
      });

      it('leaves the next request alone when it was sent before the words came', async () => {
        vi.useRealTimers();
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => simulateResponse('org:error', refused, 'req-1'));
        act(() => {
          result.current.listen('req-2');
        });
        await act(async () => {
          await loadSchemaIssues();
          await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(result.current.error).toBeNull();
        expect(result.current.loading).toBe(true);
      });

      it('leaves the host its words when it says no issue apart', () => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => simulateResponse('org:error', { ...refused, issues: [null] }, 'req-1'));

        expect(result.current.error).toBe(refused.message);
      });
    });

    it('leaves the host its words when a rule refused for its pattern comes unnamed', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() =>
        simulateResponse(
          'org:error',
          { message: 'The host said why.', code: 'TRANSFORM_RULE_BAD_PATTERN', rules: 'garbled' },
          'req-1',
        ),
      );

      expect(result.current.error).toBe('The host said why.');
    });

    it('names in the interface language the rule that names no field, and its object', async () => {
      i18n.addResourceBundle('fr', 'translation', fr);
      vi.useRealTimers();
      await i18n.changeLanguage('fr');
      vi.useFakeTimers();
      try {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => refusedForFieldlessRules([{ objectApiName: 'Account', type: 'uppercase' }]));

        expect(result.current.errorCode).toBe('TRANSFORM_RULE_NO_FIELD');
        expect(result.current.error).toBe(
          'La règle Majuscules sur Account ne nomme aucun champ : ouvrez la configuration et ' +
            "choisissez son champ. Sans champ, elle modifierait chaque champ de chaque enregistrement, types d'enregistrement et champs de référence compris. Rien n'a été lu ni écrit.",
        );
      } finally {
        vi.useRealTimers();
        await i18n.changeLanguage('en');
        vi.useFakeTimers();
      }
    });

    it('names every rule that names no field, listed as the language lists them', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() =>
        refusedForFieldlessRules([
          { objectApiName: 'Account', type: 'trim' },
          { objectApiName: 'Contact', type: 'regex_replace' },
        ]),
      );

      expect(result.current.error).toMatch(
        /^The rules Trim on Account and Regex replace on Contact name no field: open the configuration and pick their fields\./,
      );
    });

    it('keeps the host’s words when it names no rule', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => refusedForFieldlessRules(undefined));

      expect(result.current.error).toBe(
        'The rule Uppercase on Account names no field: open the configuration…',
      );
    });

    it('says an expired session in the interface language', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'ORG_AUTH_EXPIRED: The session with "my-dev-org" has expired…',
            code: 'ORG_AUTH_EXPIRED',
            orgId: 'org-7',
          },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        `${i18n.t('errors.orgAuthExpired.explanation')} ${i18n.t('errors.orgAuthExpired.action')}`,
      );
    });

    it('says a session that ended under what a run had done by then, in the interface language', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              '12 records were written before it stopped. The session with "UAT" expired while ' +
              'it was used. Reconnect it on the Organizations page (Try Reconnect on its card).',
            said: '12 records were written before it stopped.',
            code: 'UNKNOWN',
            orgId: 'org-7',
            connection: { org: 'UAT' },
            sessionEnded: true,
          },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        '12 records were written before it stopped. ' +
          `${i18n.t('errors.orgAuthExpired.named', { org: 'UAT' })} ${i18n.t('errors.orgAuthExpired.action')}`,
      );
    });

    it('says a certificate refused on the way to an org in the interface language, that org named', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'CERTIFICATE_NOT_TRUSTED: "my-dev-org" was not reached. The certificate…',
            code: 'CERTIFICATE_NOT_TRUSTED',
            orgId: 'org-7',
            connection: { org: 'my-dev-org', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
          },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        `${i18n.t('errors.certificateNotTrusted.named', { org: 'my-dev-org' })} ${i18n.t(
          'errors.certificateNotTrusted.action',
        )}`,
      );
      expect(result.current.error).toContain('my-dev-org');
    });

    it('keeps what a run did before its session ended', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      const message =
        'INVALID_SESSION_ID: Session expired or invalid — 200 masked before it stopped; 400 ' +
        'still hold their original values (Contact 400).';
      act(() => {
        simulateResponse(
          'org:error',
          { message, code: 'UNKNOWN', orgId: 'org-7', sessionEnded: true },
          'req-1',
        );
      });

      expect(result.current.error).toBe(message);
    });

    it('says a masking stopped part way by what it did, not by the line written for the command line', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              'ERROR_HTTP_502: … — 200 masked (1 more held nothing to mask) before it stopped; ' +
              '400 still hold their original values (Contact 400).',
            code: 'UNKNOWN',
            maskingStopped: {
              org: 'uat',
              cause: 'network',
              said: 'socket hang up',
              masked: 200,
              nothingToMask: 1,
              left: [{ objectApiName: 'Contact', records: 400 }],
              resume: { id: 'run-1', savedAt: '2026-12-28T10:00:00.000Z' },
            },
          },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        'The masking of uat stopped: the org could not be reached (socket hang up). 200 records ' +
          'masked. 1 held nothing to mask. 400 keep their original values (Contact 400). Resume ' +
          'masks only what is left.',
      );
    });

    it('says an error by the page it is sent to first, and one that page does not know by itself', () => {
      sayErrorsOf('org:error', (code) =>
        code === 'ITS_OWN' ? 'in the words of the page' : undefined,
      );
      for (const [code, words] of [
        ['ITS_OWN', 'in the words of the page'],
        ['ANOTHER', 'host words'],
      ]) {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => simulateResponse('org:error', { message: 'host words', code }, 'req-1'));
        expect(result.current.error).toBe(words);
      }
    });

    it('says a restore that waits for a call the org may still be running, with when to ask again', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              'A masking of this org stopped as it was writing over records this backup holds, ' +
              'and the org may still be writing them, which would mask them again over the ' +
              'restored values. Nothing was restored. 2 Contact record(s): their update got no ' +
              'answer: the org may still be running it, which Salesforce lets last ten minutes ' +
              'at most, and what it writes would come after this read: ask again from ' +
              '2026-01-05T14:10:00Z, in about 8 minute(s)',
            code: 'RESTORE_CALL_UNDERWAY',
          },
          'req-1',
        );
      });

      expect(result.current.error).toContain('it would mask them again over the restored values');
      expect(result.current.error).toContain('Contact (2): the call that carried them');
      expect(result.current.error).not.toContain('record(s)');
    });

    it('says an import that found no org in the CLI by the catalogue, with no terminal command', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              'The Salesforce CLI holds no connected org yet. Sign in with OAuth (Web) on the Organizations page.',
            code: 'NO_CLI_ORGS',
          },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        `${i18n.t('errors.noCliOrgs.explanation')} ${i18n.t('errors.noCliOrgs.action')}`,
      );
      expect(result.current.errorCode).toBe('NO_CLI_ORGS');
    });

    it('says an org left alone after repeated failures in the interface language, with no circuit breaker', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          { message: 'ORG_TEMPORARILY_UNREACHABLE: …', code: 'ORG_TEMPORARILY_UNREACHABLE' },
          'req-1',
        );
      });

      expect(result.current.error).toBe(
        `${i18n.t('errors.orgTemporarilyUnreachable.explanation')} ${i18n.t('errors.orgTemporarilyUnreachable.action')}`,
      );
      expect(result.current.error).not.toMatch(/circuit/i);
    });

    it('says an Autopilot run its data storage stopped with the figures it was refused on', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              'The records to write take about 64.5 MB of data storage. Nothing was written.',
            code: 'AUTOPILOT_STORAGE_EXCEEDED',
            estimateMB: 64.512,
            remainingMB: 22,
            maxMB: 200,
            org: 'QASandbox',
          },
          'req-1',
        );
      });
      expect(result.current.error).toBe(
        i18n.t('common.refusal.autopilotStorageExceededFigures', {
          estimate: '64.6',
          remaining: '22',
          max: '200',
          org: 'QASandbox',
        }),
      );
      expect(result.current.error).toContain('about 64.6 MB of data storage');
      expect(result.current.error).toContain('Fit the plan to storage');
    });

    it('says an Autopilot run its storage stopped without figures as it did, when the host sent none', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          { message: 'Too big.', code: 'AUTOPILOT_STORAGE_EXCEEDED' },
          'req-1',
        );
      });
      expect(result.current.error).toBe(i18n.t('common.refusal.autopilotStorageExceeded'));
    });

    it.each([
      ['AUTOPILOT_FIT_STORAGE_UNREAD', 'common.refusal.autopilotFitStorageUnread', true],
      ['AUTOPILOT_FIT_READ_REFUSED', 'common.refusal.autopilotFitReadRefused', true],
      ['AUTOPILOT_FIT_STALE', 'common.refusal.autopilotFitStale', false],
      ['AUTOPILOT_NO_PLAN', 'common.refusal.autopilotNoPlan', false],
    ] as const)(
      'says a fit of an Autopilot plan refused as %s in the interface language, the reason as the host said it',
      (code, key, keepsReason) => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse(
            'org:error',
            { message: 'The plan could not be fitted.', code, reason: 'REQUEST_LIMIT_EXCEEDED' },
            'req-1',
          );
        });
        expect(result.current.error).toBe(
          keepsReason ? i18n.t(key, { reason: 'REQUEST_LIMIT_EXCEEDED' }) : i18n.t(key),
        );
      },
    );

    it('says a seed its data storage stopped in the interface language, with the figures', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message:
              'The records to write take about 14.9 MB of data storage. Nothing was written.',
            code: 'SEED_STORAGE_EXCEEDED',
            estimateMB: 14.853_515_625,
            remainingMB: 5,
            maxMB: 5,
            org: 'my-dev-org',
          },
          'req-1',
        );
      });
      expect(result.current.errorCode).toBe('SEED_STORAGE_EXCEEDED');
      expect(result.current.error).toBe(
        i18n.t('common.refusal.seedStorageExceeded', {
          estimate: 14.9,
          remaining: 5,
          max: 5,
          org: 'my-dev-org',
        }),
      );
      expect(result.current.error).toContain('14.9');
      expect(result.current.error).toContain('my-dev-org');
      expect(result.current.error).not.toContain('Nothing was written');
    });

    it('says what the gate took off what the org says it has left, after a seed, an import or an Autopilot run refused for their storage', () => {
      // 3 MB refused with 5 MB said left, minutes after a run took 2 of them.
      const said = (code: string, figures: Record<string, unknown>): string | null => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse(
            'org:error',
            {
              message: 'Refused.',
              code,
              estimateMB: 3,
              remainingMB: 5,
              maxMB: 5,
              org: 'my-dev-org',
              uncountedWrites: { mb: 2, runs: 1, minutes: 2 },
              roundingMB: 0.5,
              ...figures,
            },
            'req-1',
          );
        });
        return result.current.error;
      };
      const taken =
        ` ${i18n.t('common.refusal.storageUncounted', { mb: '2', window: 10 })}` +
        ` ${i18n.t('common.refusal.storageRounding', { mb: '0.5' })}`;

      expect(said('SEED_STORAGE_EXCEEDED', {})).toBe(
        i18n.t('common.refusal.seedStorageExceeded', {
          estimate: 3,
          remaining: 5,
          max: 5,
          org: 'my-dev-org',
        }) + taken,
      );
      expect(said('CSV_STORAGE_EXCEEDED', { rows: 1_536, fitting: 1_280 })?.endsWith(taken)).toBe(
        true,
      );
      expect(said('AUTOPILOT_STORAGE_EXCEEDED', {})?.endsWith(taken)).toBe(true);
      // Nothing taken off, nothing more said.
      expect(
        said('SEED_STORAGE_EXCEEDED', { uncountedWrites: undefined, roundingMB: undefined }),
      ).toBe(
        i18n.t('common.refusal.seedStorageExceeded', {
          estimate: 3,
          remaining: 5,
          max: 5,
          org: 'my-dev-org',
        }),
      );
    });

    it('says how to fit an Autopilot plan the target would not say the storage of, and what to do when the source refused its read', () => {
      // Each said the plan was not fitted, and nothing of what to do next.
      const said = (code: string): string => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse(
            'org:error',
            { message: 'The plan could not be fitted.', code, reason: 'INSUFFICIENT_ACCESS' },
            'req-1',
          );
        });
        return String(result.current.error);
      };
      expect(said('AUTOPILOT_FIT_STORAGE_UNREAD')).toContain(
        'Fill in “Use no more than (MB)” with the most it may take, then fit it to that.',
      );
      expect(said('AUTOPILOT_FIT_READ_REFUSED')).toContain(
        'Fit it again; if the source refuses again, narrow the selection, or run the plan ' +
          'unfitted where it fits the target.',
      );
    });

    it('says a scenario its emails stopped by the counts of its pack, not an object set to 0', () => {
      // A scenario's page has no count to set to 0: its counts are its pack's.
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'The seed was refused before it wrote anything.',
            code: 'SEED_EMAILS_EXCEEDED',
            org: 'my-dev-org',
            limit: 'SingleEmail',
            emails: 40,
            remaining: 15,
            max: 15,
            objects: ['Contact'],
            senders: ['Welcome Email'],
            scenario: true,
          },
          'req-1',
        );
      });
      expect(result.current.error).toContain('Go Back and lower customers.count with Edit as JSON');
      expect(result.current.error).not.toContain('to 0');
    });

    it('says a CSV import its data storage stopped with how many rows fit, and to split the file', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'The import was refused before it wrote anything: the English of the host.',
            code: 'CSV_STORAGE_EXCEEDED',
            org: 'my-dev-org',
            rows: 3000,
            fitting: 2560,
            estimateMB: 5.859,
            remainingMB: 5,
            maxMB: 5,
          },
          'req-1',
        );
      });
      expect(result.current.errorCode).toBe('CSV_STORAGE_EXCEEDED');
      expect(result.current.error).toBe(
        'The import was refused before it wrote anything: its 3,000 rows take about 5.86 MB of ' +
          'data storage, and my-dev-org has 5 MB left of 5 MB, room for about 2,560 of them. ' +
          'Split the file and import one part at a time, freeing data storage in my-dev-org in ' +
          'between as needed.',
      );
    });

    it('says a CSV import none of whose rows fits to free data storage, not to split the file', () => {
      // Under half a MB left, it said "room for about 0 of them. Split the
      // file", which no part of the file gets through.
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'The import was refused before it wrote anything: the English of the host.',
            code: 'CSV_STORAGE_EXCEEDED',
            org: 'my-dev-org',
            rows: 3,
            fitting: 0,
            estimateMB: 0.006,
            remainingMB: 0,
            maxMB: 5,
          },
          'req-1',
        );
      });
      expect(result.current.error).toBe(
        'The import was refused before it wrote anything: its rows (3) take about 0.01 MB of ' +
          'data storage, and my-dev-org has 0 MB left of 5 MB, room for none of them. Free data ' +
          'storage in my-dev-org, then import it again.',
      );
    });

    it('says a masking run refused for a field the org hides in the interface language, the field named and what to do', () => {
      const said = 'The template "People" masks Contact.Birthdate: the English of the host.';
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: said,
            code: 'MASKING_FIELDS_UNSEEN',
            fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Birthdate' }],
            objectsNotCovered: [],
          },
          'req-1',
        );
      });

      expect(result.current.errorCode).toBe('MASKING_FIELDS_UNSEEN');
      expect(result.current.error).toBe(
        `${i18n.t('common.refusal.maskingFieldsUnseen', { fields: 'Contact.Birthdate' })} ` +
          i18n.t('common.refusal.maskingNothingMasked'),
      );
      expect(result.current.error).not.toBe(said);
    });

    it('says that the rules of a masking changed since they were listed, and to read them again', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          { message: 'The rules the org gives', code: 'MASKING_RULES_CHANGED' },
          'req-1',
        );
      });

      expect(result.current.errorCode).toBe('MASKING_RULES_CHANGED');
      expect(result.current.error).toBe(i18n.t('common.refusal.maskingRulesChanged'));
      expect(result.current.error).toContain('Nothing was masked.');
    });

    it('keeps the host’s words for a masking refusal that came with nothing to name', () => {
      const said = 'The template "People" would mask nothing.';
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse('org:error', { message: said, code: 'MASKING_MASKS_NOTHING' }, 'req-1');
      });

      expect(result.current.error).toBe(said);
    });

    it.each([
      ['MUTE_PRODUCTION', 'common.refusal.muteProduction', false],
      ['MUTE_NO_RIGHT', 'common.refusal.muteNoRight', false],
      ['MUTE_FAILED', 'common.refusal.muteFailed', true],
      ['MUTE', 'common.refusal.muteCheckpoint', true],
    ] as const)(
      'says a run refused as %s, asked to mute the target’s automation, in the interface language',
      (code, key, keepsReason) => {
        const said = 'The target would not say who the run writes as (INVALID_SESSION_ID).';
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse('org:error', { message: said, code }, 'req-1');
        });

        expect(result.current.errorCode).toBe(code);
        expect(result.current.error).toBe(
          keepsReason ? i18n.t(key, { reason: said }) : i18n.t(key),
        );
        expect(result.current.error).not.toBe(said);
      },
    );

    it.each([
      ['CHECKPOINT_REFUSED', { checkpointRefusal: 'RUN_WRITING' }, 'Another SandForge run, take'],
      ['CHECKPOINT_REFUSED', {}, 'the SandForge output says why'],
      ['SEED_CONFIRMATION_UNAVAILABLE', {}, 'it needed your confirmation'],
    ] as const)('says %s in the interface language, %o beside it', (code, beside, words) => {
      const said = 'The checkpoint before the run was refused: in the English of the log.';
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse('org:error', { message: said, code, ...beside }, 'req-1');
      });

      expect(result.current.errorCode).toBe(code);
      expect(result.current.error).toContain(words);
      expect(result.current.error).not.toContain(said);
    });

    it.each(['RUN_WRITING', 'RETRY_TOO_SOON'])(
      'names the run at work a removal, a resume or a retry waits for, refused as %s',
      (code) => {
        const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
        const answered = (payload: Record<string, unknown>): string | null => {
          act(() => {
            result.current.setLoading(true);
            result.current.listen('req-1');
          });
          act(() => {
            simulateResponse(
              'org:error',
              { message: 'The English of the log.', code, ...payload },
              'req-1',
            );
          });
          return result.current.error;
        };

        expect(
          answered({
            writing: { by: 'editor', since: '2026-11-14T14:02:00.000Z', pid: 12345, host: 'pc' },
          }),
        ).toMatch(
          /^The run still writes, started in VS Code on .* \(process 12345 on pc\): try again/,
        );
        // A host that names none is shown as it came.
        expect(answered({})).toBe('The English of the log.');
        expect(answered({ writing: 'a run' })).toBe('The English of the log.');
      },
    );

    it('says a Sync or Seed run stopped as it took its checkpoint in the interface language, and no other cancel so', () => {
      const said =
        'The run was stopped while it took the checkpoint first: in the English of the log.';
      const stoppedOn = (errorType: string): string | null => {
        const { result } = renderHook(() =>
          useMessageResponse<unknown>({ ...defaultOptions, errorType }),
        );
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse(errorType, { message: said, code: 'RUN_CANCELLED' }, 'req-1');
        });
        return result.current.error;
      };

      for (const errorType of ['sync:error', 'seed:error', 'seed:csv:error']) {
        expect(stoppedOn(errorType), errorType).toBe(i18n.t('errors.checkpointRefused.stopped'));
      }
      // A Forge run's error carries the code for any cancel.
      expect(stoppedOn('forge:execute:error')).toBe(said);
    });

    it('says a run its lease left senders running in the interface language, with no flag of a command line', async () => {
      const said =
        "The mute's lease does not hold every permission set it was to assign. Nothing was written. Add --accept-emails to sync all the same.";
      const refusedOn = (errorType: string): MessageResponseHandler<unknown> => {
        const { result } = renderHook(() =>
          useMessageResponse<unknown>({ ...defaultOptions, errorType }),
        );
        act(() => {
          result.current.setLoading(true);
          result.current.listen('req-1');
        });
        act(() => {
          simulateResponse(errorType, { message: said, code: 'EMAILS_NOT_ACCEPTED' }, 'req-1');
        });
        return result.current;
      };
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      vi.useRealTimers();
      await i18n.changeLanguage('fr');
      vi.useFakeTimers();
      try {
        for (const errorType of ['sync:error', 'autopilot:error', 'seed:error']) {
          const refused = refusedOn(errorType);
          expect(refused.error, errorType).toBe(
            `${fr.errors.emailsNotAccepted.explanation} ${fr.errors.emailsNotAccepted.action}`,
          );
          expect(refused.error, errorType).not.toContain('--accept-emails');
          // The page keeps the code, as it keeps any refusal's.
          expect(refused.errorCode, errorType).toBe('EMAILS_NOT_ACCEPTED');
        }
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('says a seed its emails stopped in the interface language, with the figures and the ways out', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          {
            message: 'The seed was refused before it wrote anything. Nothing was written.',
            code: 'SEED_EMAILS_EXCEEDED',
            org: 'my-dev-org',
            limit: 'SingleEmail',
            emails: 225,
            remaining: 15,
            max: 15,
            objects: ['Contact'],
            senders: ['Contact_Welcome', 'Welcome Email'],
            bypasses: [],
          },
          'req-1',
        );
      });
      expect(result.current.errorCode).toBe('SEED_EMAILS_EXCEEDED');
      expect(result.current.error).toBe(
        'The seed was refused before it wrote anything. Single emails these records would make ' +
          'my-dev-org send: about 225, with 15 of 15 left today. Lower the record counts, set ' +
          'Contact to 0, turn off “Contact_Welcome” and “Welcome Email”, or tick Mute the ' +
          "target's automation for this run: for the run alone, it gives you the bypasses they test.",
      );

      // Without its figures, the host's own words.
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-2');
      });
      act(() => {
        simulateResponse(
          'org:error',
          { message: 'Too many emails.', code: 'SEED_EMAILS_EXCEEDED' },
          'req-2',
        );
      });
      expect(result.current.error).toBe('Too many emails.');
    });

    it("keeps the host's words for a storage refusal that came without its figures", () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));
      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse(
          'org:error',
          { message: 'Too big.', code: 'SEED_STORAGE_EXCEEDED' },
          'req-1',
        );
      });
      expect(result.current.error).toBe('Too big.');
    });

    it('should use a generic message when the error payload has no message string', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });

      act(() => {
        simulateResponse('org:error', { code: 'UNKNOWN' }, 'req-1');
      });

      expect(result.current.error).toBe(
        'The request failed without a reason from SandForge. Look in the SandForge output channel.',
      );
    });

    it('should ignore error channel messages with a wrong correlationId', () => {
      const { result } = renderHook(() => useMessageResponse<unknown>(optionsWithError));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-42');
      });

      act(() => {
        simulateResponse('org:error', { message: 'not for us' }, 'req-99');
      });

      expect(result.current.loading).toBe(true);
      expect(result.current.error).toBeNull();
    });

    it('should not fail on the error channel of an already-answered request', () => {
      const { result } = renderHook(() => useMessageResponse<{ orgs: string[] }>(optionsWithError));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-1');
      });
      act(() => {
        simulateResponse('org:list:response', { orgs: ['a'] }, 'req-1');
      });
      act(() => {
        simulateResponse('org:error', { message: 'late error' }, 'req-1');
      });

      expect(result.current.error).toBeNull();
      expect(result.current.data).toEqual({ orgs: ['a'] });
    });
  });

  describe('error attribution across concurrent requests of one domain', () => {
    // useBridgeQuery and useBridgeMutation both default `errorType` to
    // `<domain>:error`, so every hook of a domain is subscribed to the same
    // error channel at once. Who owns a given error is decided here and
    // nowhere else.
    const syncOptions: UseMessageResponseOptions = {
      requestType: 'sync:execute',
      responseType: 'sync:execute:response',
      timeoutMs: 5000,
      errorType: 'sync:error',
    };

    it('claims an error correlated to its own request, and closes the request', () => {
      const { result } = renderHook(() => useMessageResponse<{ status: string }>(syncOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-mine');
      });

      act(() => {
        simulateResponse('sync:error', { message: 'sync failed' }, 'req-mine');
      });

      expect(result.current.error).toBe('sync failed');
      expect(result.current.loading).toBe(false);

      // Correlated means certain: the request is over and nothing revives it.
      act(() => {
        simulateResponse('sync:execute:response', { status: 'success' }, 'req-mine');
      });

      expect(result.current.data).toBeNull();
      expect(result.current.error).toBe('sync failed');
    });

    it('never claims an error correlated to another request', () => {
      const { result } = renderHook(() => useMessageResponse<{ status: string }>(syncOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-mine');
      });

      act(() => {
        simulateResponse('sync:error', { message: 'describe failed on Account' }, 'req-describe');
      });

      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(true);

      act(() => {
        simulateResponse('sync:execute:response', { status: 'success' }, 'req-mine');
      });

      expect(result.current.data).toEqual({ status: 'success' });
    });

    it('ignores an error that names no request, and still takes its own response', () => {
      // Every handler error names its request now — `sendHandlerError` takes a
      // typed origin — so an error without a correlationId cannot be
      // attributed. Claiming it is how a multi-minute sync used to show
      // "describe failed on Account": another request's failure.
      const { result } = renderHook(() => useMessageResponse<{ status: string }>(syncOptions));

      act(() => {
        result.current.setLoading(true);
        result.current.listen('req-execute');
      });

      act(() => {
        simulateResponse('sync:error', { message: 'describe failed on Account' });
      });

      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(true);

      act(() => {
        simulateResponse('sync:execute:response', { status: 'success' }, 'req-execute');
      });

      expect(result.current.data).toEqual({ status: 'success' });
      expect(result.current.loading).toBe(false);
    });
  });
});
