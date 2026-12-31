import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  sendHandlerError,
  connectionToldOf,
  sendNotification,
  sendOperationFailed,
  objectsFailureContext,
  buildResponse,
  syntheticRequest,
  uncorrelated,
  PRODUCTION_GUARD_MISSING,
  GUARD_REFUSAL,
  guardBlockedError,
  guardRefusalCode,
  undeletableAsker,
  type InboundRequest,
  type SyntheticRequestKind,
  type UncorrelatedReason,
} from './HandlerTypes.js';
import { SENT_TWICE_MESSAGE } from './sentTwice.js';
import type * as vscode from 'vscode';
import type { BaseMessage } from '@sandforge/shared';
import { ErrorResolver, type AIProvider } from '../../modules/ai/ErrorResolver.js';
import { MessageBroker, type FixSuggestion } from '../MessageBroker.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import {
  CrudFlsGuard,
  type DescribeFetchFn,
  flsViolation,
} from '../../core/metadata/CrudFlsGuard.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { tlsNotOpened } from '../../core/common/tlsNotOpened.js';
import { ForgeTargetLostError } from '../../modules/forge/targetWatch.js';
import type { OrgRegistry } from '../../core/connection/OrgRegistry.js';
import type { OrgManager } from '../../core/connection/OrgManager.js';

/**
 * Creates a minimal mock of the handler deps required by sendHandlerError.
 */
function createMockDeps() {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: createMockBroker(),
    nextId: () => String(++idCounter),
  };
}

/** Stand-in for the bridge request a handler is answering. */
const REQUEST: InboundRequest = inboundRequest({
  id: 'req-7',
  type: 'sync:execute',
  timestamp: 1000,
});

describe('sendHandlerError', () => {
  it('logs the error with the context prefix', () => {
    const deps = createMockDeps();
    sendHandlerError(
      deps,
      'sync:describe-global',
      'sync:error',
      REQUEST,
      new Error('connection timeout'),
    );

    expect(deps.log).toHaveBeenCalledWith('[ERR] sync:describe-global: connection timeout');
  });

  it('posts an error message to the webview with the correct type and payload', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'seed:execute', 'seed:error', REQUEST, new Error('invalid template'));

    expect(deps.broker.postToWebview).toHaveBeenCalledTimes(1);
    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string; code: string; retryable: boolean };
    };
    expect(posted.type).toBe('seed:error');
    expect(posted.payload.message).toBe('invalid template');
    expect(posted.id).toBeDefined();
  });

  it('sends default code=UNKNOWN and retryable=false when no code/retryable provided', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'sync:error', 'sync:error', REQUEST, new Error('fail'));

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string; code: string; retryable: boolean };
    };
    expect(posted.payload.code).toBe('UNKNOWN');
    expect(posted.payload.retryable).toBe(false);
  });

  it('sends provided code and retryable values in payload', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'forge:plan', 'forge:plan:error', REQUEST, new Error('timed out'), {
      code: 'TIMEOUT',
      retryable: true,
    });

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string; code: string; retryable: boolean };
    };
    expect(posted.payload.code).toBe('TIMEOUT');
    expect(posted.payload.retryable).toBe(true);
  });

  it('sends retryable=false default when only code is provided', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'forge:execute', 'forge:execute:error', REQUEST, new Error('broken'), {
      code: 'EXECUTE_ERROR',
    });

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string; code: string; retryable: boolean };
    };
    expect(posted.payload.code).toBe('EXECUTE_ERROR');
    expect(posted.payload.retryable).toBe(false);
  });

  it('logs the TX line after posting', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'compare:start', 'compare:error', REQUEST, new Error('oops'));

    expect(deps.log).toHaveBeenCalledWith('[TX] compare:error: oops');
  });

  it('handles non-Error values by converting to string', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'monitor:refresh', 'monitor:error', REQUEST, 'raw string error');

    expect(deps.log).toHaveBeenCalledWith('[ERR] monitor:refresh: raw string error');
    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { message: string };
    };
    expect(posted.payload.message).toBe('raw string error');
  });

  it('handles null/undefined error values', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'ctx', 'type:error', REQUEST, null);

    expect(deps.log).toHaveBeenCalledWith('[ERR] ctx: null');
  });

  it('generates a unique message id via nextId', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'a', 'a:error', REQUEST, 'x');
    sendHandlerError(deps, 'b', 'b:error', REQUEST, 'y');

    const id1 = (deps.broker.postToWebview.mock.calls[0][0] as { id: string }).id;
    const id2 = (deps.broker.postToWebview.mock.calls[1][0] as { id: string }).id;
    expect(id1).not.toBe(id2);
  });

  it('stamps the origin request id as correlationId', () => {
    const deps = createMockDeps();
    sendHandlerError(deps, 'sync:execute', 'sync:error', REQUEST, new Error('boom'));

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage;
    expect(posted.correlationId).toBe('req-7');
  });

  it('omits correlationId and names the reason for an uncorrelated origin', () => {
    const deps = createMockDeps();
    sendHandlerError(
      deps,
      'sync:schedule:tick',
      'sync:error',
      // `UncorrelatedReason` is `never` today: only a test can name a reason, by cast.
      uncorrelated('schedule tick, no request' as never),
      new Error('boom'),
    );

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage;
    expect(posted.correlationId).toBeUndefined();
    // The admission is not only in the source: it reaches the output channel,
    // so an uncorrelated error is visible while debugging, not just at review.
    expect(deps.log).toHaveBeenCalledWith(
      '[ERR] sync:schedule:tick: boom (uncorrelated: schedule tick, no request)',
    );
  });

  describe('of a session an org refused part way through', () => {
    const refusal = (): Error => new Error('INVALID_SESSION_ID: Session expired or invalid');
    const sent = (err: unknown, code?: string) => {
      const deps = createMockDeps();
      sendHandlerError(deps, 'ctx', 'sync:error', REQUEST, err, { code });
      const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
        payload: { code: string; message: string; orgId?: string };
      };
      return posted.payload;
    };

    beforeEach(() => {
      forgetRefusedSessions();
      noteRefusedSession({ org: 'org-1', alias: 'SRC', renewal: 'Reconnect it.' });
      noteRefusedSession({ org: 'org-2', alias: 'DEV', renewal: 'Reconnect it.' });
    });
    afterEach(forgetRefusedSessions);

    it('names the org that refused it last, and what renews it', () => {
      const { code, orgId, message } = sent(refusal());
      expect({ code, orgId }).toEqual({ code: 'ORG_AUTH_EXPIRED', orgId: 'org-2' });
      expect(message).toContain('The session with "DEV" expired while it was used. Reconnect it.');
      expect(message).toContain('Session expired or invalid');
    });

    it('says it in place of the code a handler gives whatever fails, not of one that says more', () => {
      expect(sent(refusal(), 'PLAN_ERROR').code).toBe('ORG_AUTH_EXPIRED');
      expect(sent(refusal(), 'RUN_STOPPED')).toMatchObject({
        code: 'RUN_STOPPED',
        orgId: 'org-2',
        sessionEnded: true,
      });
    });

    it.each([
      [
        'what the run did',
        new Error('INVALID_SESSION_ID: Session expired or invalid — 12 records were written'),
        'INVALID_SESSION_ID: Session expired or invalid — 12 records were written. The session ' +
          'with "DEV" expired while it was used. Reconnect it.',
      ],
      [
        'what it was reading',
        new Error('Account could not be described: INVALID_SESSION_ID: Session expired or invalid'),
        'Account could not be described: INVALID_SESSION_ID: Session expired or invalid. The ' +
          'session with "DEV" expired while it was used. Reconnect it.',
      ],
      [
        'how it is renewed',
        new Error(
          'DEV refused the session (Session expired or invalid): reconnect it, then retry.',
        ),
        'DEV refused the session (Session expired or invalid): reconnect it, then retry.',
      ],
    ])('keeps the words of an error that says %s', (_case, err, message) => {
      // Under ORG_AUTH_EXPIRED the panel says its own words, and those were lost.
      expect(sent(err, 'LOAD_ERROR')).toMatchObject({
        code: 'LOAD_ERROR',
        orgId: 'org-2',
        sessionEnded: true,
        message,
      });
    });

    it('gives the page the words alone and the org, for it to say the rest in its language', () => {
      const wrote = new Error('INVALID_SESSION_ID: Session expired or invalid — 12 written');
      expect(sent(wrote, 'LOAD_ERROR')).toMatchObject({
        said: 'INVALID_SESSION_ID: Session expired or invalid — 12 written.',
        connection: { org: 'DEV' },
      });
      expect(sent(refusal())).toMatchObject({ connection: { org: 'DEV' } });
      expect(sent(refusal())).not.toHaveProperty('said');
      // The same for a run told of in the end of its operation alone.
      expect(connectionToldOf(refusal())).toEqual({
        code: 'ORG_AUTH_EXPIRED',
        orgId: 'org-2',
        connection: { org: 'DEV' },
        sessionEnded: true,
      });
      expect(connectionToldOf(wrote)).not.toHaveProperty('code');
      expect(connectionToldOf(new Error('No such column'))).toEqual({});
    });

    it('leaves the error of a clone whose target went as it is: it says what was written', () => {
      const lost = new ForgeTargetLostError(refusal(), 'session');
      expect(sent(lost, 'TARGET_LOST')).toMatchObject({
        code: 'TARGET_LOST',
        message: lost.message,
      });
    });

    it('names the org of the connection it was made of, whichever refused a session last', () => {
      const expired = new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-1', 'Reconnect "SRC".');
      const lost = new ForgeTargetLostError(expired, 'session');
      expect(sent(lost, 'TARGET_LOST')).toMatchObject({
        code: 'TARGET_LOST',
        message: lost.message,
        orgId: 'org-1',
        sessionEnded: true,
      });
    });

    it('tells the page what took the target of a clone, for it to say that in its language', () => {
      const code = 'EXECUTE_ERROR';
      expect(sent(new ForgeTargetLostError(refusal(), 'session'), code)).toMatchObject({
        code,
        orgId: 'org-2',
        connection: { org: 'DEV' },
        sessionEnded: true,
        targetLost: { loss: 'session', code: 'ORG_AUTH_EXPIRED' },
      });
      const facts = { org: 'SRC', status: 407 };
      const refused = new OrgConnectionError('PROXY_REFUSED', 'org-1', 'No.', undefined, facts);
      const byProxy = sent(new ForgeTargetLostError(refused, 'unreached'), code);
      expect(byProxy).toMatchObject({
        code,
        orgId: 'org-1',
        connection: facts,
        targetLost: { loss: 'unreached', code: 'PROXY_REFUSED' },
      });
      expect(byProxy).not.toHaveProperty('sessionEnded');
      const spent = sent(new ForgeTargetLostError(new Error('No more'), 'requests'), code);
      expect(spent).toMatchObject({ code, targetLost: { loss: 'requests' } });
      expect(spent).not.toHaveProperty('orgId');
    });

    it('changes nothing of another error, nor of one no org is known to have refused', () => {
      expect(sent(new Error('No such column')).code).toBe('UNKNOWN');
      forgetRefusedSessions();
      expect(sent(refusal(), 'PLAN_ERROR').code).toBe('PLAN_ERROR');
    });
  });

  describe('of a connection that failed', () => {
    const sent = (err: unknown, code: string) => {
      const deps = createMockDeps();
      sendHandlerError(deps, 'ctx', 'dataops:error', REQUEST, err, { code });
      return (deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & { payload: object })
        .payload;
    };
    const refused = tlsNotOpened(
      { code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' },
      'UAT',
    );
    const facts = { org: 'UAT', why: 'CERT_UNTRUSTED' };

    it('gives the page the code and the facts it words it by, in place of the code of whatever fails', () => {
      const asked = new OrgConnectionError(
        'CERTIFICATE_NOT_TRUSTED',
        'org-1',
        refused.said,
        { cause: refused },
        facts,
      );
      expect(sent(asked, 'BACKUP_ERROR')).toMatchObject({
        code: 'CERTIFICATE_NOT_TRUSTED',
        orgId: 'org-1',
        connection: facts,
      });
      // Part way through the operation, no org of SandForge's is on the error.
      const midway = sent(refused, 'BACKUP_ERROR');
      expect(midway).toMatchObject({ code: 'CERTIFICATE_NOT_TRUSTED', connection: facts });
      expect(midway).not.toHaveProperty('orgId');
      expect(midway).not.toHaveProperty('sessionEnded');
    });

    it('leaves a code that says more than whatever fails, the facts beside it', () => {
      expect(sent(refused, 'RUN_STOPPED')).toMatchObject({
        code: 'RUN_STOPPED',
        connection: facts,
      });
    });
  });

  it('requires an origin at the type level', () => {
    // The guard is tsc, not the runtime assertion: `pnpm typecheck` covers this
    // file (tsconfig.test.json includes src/**/*). If `origin` becomes optional
    // or accepts `undefined`, the annotation below stops matching `false` and
    // typecheck fails with TS2322 — checked by mutating the signature both ways.
    //
    // Deliberately NOT a `@ts-expect-error` on a call that omits `origin`:
    // dropping an argument shifts `err` into the origin slot, an Error is not an
    // ErrorOrigin, and the directive stays satisfied even with `origin?` — a
    // guard that cannot fail.
    const acceptsUndefined: undefined extends Parameters<typeof sendHandlerError>[3]
      ? true
      : false = false;

    expect(acceptsUndefined).toBe(false);
  });
});

describe('correlation origins', () => {
  it('rejects every origin that did not come from a request, at the type level', () => {
    // The guard is tsc: `pnpm typecheck` covers this file. Each annotation
    // stops matching the moment its shape becomes an accepted origin again.
    // These are the reviewed bypasses, not hypotheticals.
    type Origin = Parameters<typeof sendHandlerError>[3];
    // P1, P2, P8: any message-shaped value — an id of '' (read as "no
    // correlation" by the webview), a fabricated UUID, `{} as BaseMessage`.
    const plainMessage: BaseMessage extends Origin ? true : false = false;
    // A real request whose id was rewritten through a spread: `{ ...msg, id: '' }`.
    const rewrittenId: {
      id: string;
      type: string;
      timestamp: number;
    } extends Origin
      ? true
      : false = false;
    // P6: a hand-built admission that skips the helper.
    const handBuiltOrphan: { uncorrelated: true; reason: string } extends Origin ? true : false =
      false;
    // P3, P4, P5: a free-form reason, whatever its quoting, variable or import alias.
    const freeFormReason: string extends Parameters<typeof uncorrelated>[0] ? true : false = false;
    // Positive controls: without them, `Origin = never` would satisfy every line above.
    const routed: InboundRequest extends Origin ? true : false = true;
    const synthetic: ReturnType<typeof syntheticRequest> extends Origin ? true : false = true;
    const admitted: ReturnType<typeof uncorrelated> extends Origin ? true : false = true;

    expect([plainMessage, rewrittenId, handBuiltOrphan, freeFormReason]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([routed, synthetic, admitted]).toEqual([true, true, true]);
  });

  it('keeps both escape hatches closed lists', () => {
    // Adding a reason or a synthetic kind is a reviewed edit of HandlerTypes.ts
    // and of this pin; widening either one (to `string`, say) fails typecheck.
    type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
    const reasons: Exactly<UncorrelatedReason, never> = true;
    const kinds: Exactly<
      SyntheticRequestKind,
      'sync:schedule' | 'sync:pipeline' | 'seed:pipeline' | 'offline-replay'
    > = true;

    expect([reasons, kinds]).toEqual([true, true]);
  });

  it('prefixes a synthetic request id with its kind, so it is never empty nor a webview id', () => {
    const scheduled = syntheticRequest('sync:schedule', 'uuid-1', 'sync:execute');
    expect(scheduled).toMatchObject({
      id: 'sync:schedule:uuid-1',
      type: 'sync:execute',
    });
    expect(typeof scheduled.timestamp).toBe('number');
    expect(syntheticRequest('offline-replay', '', 'seed:execute').id).toBe('offline-replay-');
  });
});

describe('buildResponse', () => {
  it('copies request id as correlationId on the response', () => {
    const deps = createMockDeps();
    const request: InboundRequest = inboundRequest({
      id: 'req-42',
      type: 'sync:schedule:delete',
      timestamp: 1000,
    });
    const response = buildResponse(deps, request, 'sync:schedule:delete:response', {
      success: true,
      scheduleId: 'schedule-1',
    });

    expect(response.correlationId).toBe('req-42');
    expect(response.type).toBe('sync:schedule:delete:response');
    expect(response.payload).toEqual({ success: true, scheduleId: 'schedule-1' });
    expect(response.id).toBeDefined();
    expect(response.id).not.toBe('req-42');
  });

  it('generates a unique id for the response via nextId', () => {
    const deps = createMockDeps();
    const request: InboundRequest = inboundRequest({
      id: 'req-1',
      type: 'org:list',
      timestamp: 1000,
    });
    const r1 = buildResponse(deps, request, 'org:list:response', { orgs: [] });
    const r2 = buildResponse(deps, request, 'org:list:response', { orgs: [] });

    expect(r1.id).not.toBe(r2.id);
  });

  it('takes only the payload the webview reads under that type, and only a type it declares', () => {
    // The guard is tsc: `pnpm typecheck` covers this file. Each directive is
    // used only while `buildResponse` checks the payload against the shared
    // `ExtensionToWebViewMessage` member of its type; given `type: string` and
    // any record again, both directives go unused and typecheck fails (TS2578).
    // Every other argument of each call is valid, so nothing else satisfies them.
    const deps = createMockDeps();
    const request: InboundRequest = inboundRequest({
      id: 'req-7',
      type: 'sync:schedule:toggle',
      timestamp: 1000,
    });
    const sent = (): void => {
      // The page updates the entry from `scheduleId` and `enabled`: an answer
      // without them left the toggle as it was.
      // @ts-expect-error -- `enabled` is missing from a payload the page reads it from.
      buildResponse(deps, request, 'sync:schedule:toggle:response', {
        success: true,
        scheduleId: 'schedule-1',
      });
      // @ts-expect-error -- no message of this type goes to the webview.
      buildResponse(deps, request, 'sync:schedule:toggled', { success: true });
    };
    const answer = buildResponse(deps, request, 'sync:schedule:toggle:response', {
      success: true,
      scheduleId: 'schedule-1',
      enabled: false,
    });
    // The answer is typed as the page reads it, not as a bare record.
    const enabled: boolean = answer.payload.enabled;

    expect(sent).toBeTypeOf('function');
    expect(enabled).toBe(false);
    expect(answer.type).toBe('sync:schedule:toggle:response');
  });

  it('refuses a key the payload does not declare, spread into it or not', () => {
    // Held by tsc, as above: a key that comes from a spread is no excess key
    // to TypeScript, and three went to the page without being declared.
    const deps = createMockDeps();
    const request: InboundRequest = inboundRequest({
      id: 'req-8',
      type: 'sync:schedule:delete',
      timestamp: 1000,
    });
    const answer = { success: true, scheduleId: 'schedule-1' };
    const cost: { apiCalls?: number } = { apiCalls: 3 };
    const sent = (): void => {
      // @ts-expect-error -- `apiCalls` is not declared, whole as it is.
      buildResponse(deps, request, 'sync:schedule:delete:response', { ...answer, apiCalls: 3 });
      // @ts-expect-error -- nor when a spread brings it, set or not.
      buildResponse(deps, request, 'sync:schedule:delete:response', { ...answer, ...cost });
      const widened = { ...answer, ...cost };
      // @ts-expect-error -- nor when the payload was built before the call.
      buildResponse(deps, request, 'sync:schedule:delete:response', widened);
    };

    // A payload of more shapes than one takes the keys of each.
    const cancelled = { status: 'cancelled', checkpointId: 'checkpoint-1' } as const;
    const answered = buildResponse(deps, request, 'checkpoint:export:response', { ...cancelled });

    expect(sent).toBeTypeOf('function');
    expect(answered.payload).toEqual(cancelled);
  });
});

describe('sendNotification', () => {
  it('posts a notification message to the webview', () => {
    const deps = { ...createMockDeps() };
    sendNotification(deps, 'error', 'Test', 'Something went wrong');

    expect(deps.broker.postToWebview).toHaveBeenCalledTimes(1);
    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: { level: string; title: string; message: string };
    };
    expect(posted.type).toBe('notification');
    expect(posted.payload.level).toBe('error');
    expect(posted.payload.title).toBe('Test');
    expect(posted.payload.message).toBe('Something went wrong');
  });

  it('dismisses after five seconds and carries no action unless told otherwise', () => {
    const deps = { ...createMockDeps() };
    sendNotification(deps, 'info', 'Test', 'Done');

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: Record<string, unknown>;
    };
    expect(posted.payload.autoDismissMs).toBe(5000);
    expect(posted.payload).not.toHaveProperty('actions');
  });

  it('can stay up until dismissed and carry an action', () => {
    // Every caller used to get the same five-second toast with no button, so
    // a notification that asks the reader to go and do something could not
    // be written at all.
    const deps = { ...createMockDeps() };
    const action = { label: 'Open', command: 'open-page', url: 'https://example.com' };
    sendNotification(deps, 'warning', 'Test', 'Needs a step', {
      autoDismissMs: null,
      actions: [action],
    });

    const posted = deps.broker.postToWebview.mock.calls[0][0] as BaseMessage & {
      payload: Record<string, unknown>;
    };
    expect(posted.payload).not.toHaveProperty('autoDismissMs');
    expect(posted.payload.actions).toEqual([action]);
  });

  it('sends an error with no delay, whatever delay it is given', () => {
    // The panel ignores a delay on an error; every error was still sent with
    // the five-second default, and a caller could ask for another.
    const deps = { ...createMockDeps() };
    sendNotification(deps, 'error', 'Test', 'Something went wrong');
    sendNotification(deps, 'error', 'Test', 'Something went wrong', { autoDismissMs: 8000 });

    for (const [posted] of deps.broker.postToWebview.mock.calls as [
      BaseMessage & { payload: Record<string, unknown> },
    ][]) {
      expect(posted.payload).not.toHaveProperty('autoDismissMs');
    }
    expect(deps.broker.postToWebview).toHaveBeenCalledTimes(2);
  });
});

/**
 * The fix suggestion for a failed operation.
 *
 * `sendOperationFailed` is the only emitter of `operation:failed`, and the
 * broker fans that message out to every open panel. The suggestion is decided
 * once, here, and shown once by the host: the error catalogue's answer
 * whether AI is on or off — the one the panels' hints read — and a model
 * answer only while AI is on, for a Salesforce message, with a SandForge view
 * open.
 */
describe('sendOperationFailed — fix suggestion', () => {
  /** A broker with real panel bookkeeping, `panels` mock views and a spied host notifier. */
  function createResolvingDeps({ panels = 1, ai = true }: { panels?: number; ai?: boolean } = {}) {
    const showFixSuggestion = vi.fn<(suggestion: FixSuggestion) => void>();
    const broker = new MessageBroker({ showFixSuggestion });
    const webviews = Array.from({ length: panels }, () => {
      const panel = { webview: { onDidReceiveMessage: vi.fn(), postMessage: vi.fn() } };
      broker.registerPanel(panel as unknown as vscode.WebviewPanel, { inbound: false });
      return panel.webview;
    });
    const provider = vi.fn<AIProvider>(() =>
      Promise.resolve(
        JSON.stringify({
          explanation: 'model answer',
          suggestions: [{ title: 'ask', description: 'model fix', probability: 0.5 }],
          confidence: 0.4,
        }),
      ),
    );
    let idCounter = 0;
    return {
      log: vi.fn(),
      broker,
      nextId: () => String(++idCounter),
      ...(ai ? { errorResolver: new ErrorResolver(provider) } : {}),
      provider,
      showFixSuggestion,
      webviews,
    };
  }

  /** Let every pending resolution settle. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  it('answers a known error code from the catalogue the panels read, without calling the model', () => {
    const deps = createResolvingDeps();

    sendOperationFailed(
      deps,
      'op-1',
      'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
      true,
    );

    expect(deps.provider).not.toHaveBeenCalled();
    // The key of what the panel's hint says to do: the host words it in the
    // panels' language, where its own table gave other advice in English.
    expect(deps.showFixSuggestion).toHaveBeenCalledWith({
      source: 'catalogue',
      code: 'UNABLE_TO_LOCK_ROW',
      actionKey: 'errors.rowLocked.action',
    });
  });

  it("answers a trigger's refusal whose update met a lock with what a lock calls for, not with fixing the trigger", () => {
    const deps = createResolvingDeps();

    sendOperationFailed(
      deps,
      'op-1',
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ParentRollup: execution of AfterInsert caused by: ' +
        'System.DmlException: Update failed. First exception on row 0 with id 001000000000009AAA; ' +
        'first error: UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record: []',
      true,
    );

    expect(deps.showFixSuggestion).toHaveBeenCalledWith({
      source: 'catalogue',
      code: 'UNABLE_TO_LOCK_ROW',
      actionKey: 'errors.rowLocked.action',
    });
  });

  it('answers the codes the host table never held, as the panel does', () => {
    const deps = createResolvingDeps();

    sendOperationFailed(deps, 'op-1', 'ENTITY_IS_LOCKED: entity is locked for editing', true);

    expect(deps.provider).not.toHaveBeenCalled();
    expect(deps.showFixSuggestion).toHaveBeenCalledWith({
      source: 'catalogue',
      code: 'ENTITY_IS_LOCKED',
      actionKey: 'errors.entityLocked.action',
    });
  });

  it('shows nothing the panel that ran the operation already shows under the same failure', () => {
    // The host's table and the panel's hint both fired on one failure, and
    // gave conflicting advice for DUPLICATE_VALUE.
    const deps = createResolvingDeps();
    const failure = 'DUPLICATE_VALUE: duplicate value found: ExternalId__c';

    sendHandlerError(deps, 'sync:execute', 'sync:error', REQUEST, new Error(failure));
    sendOperationFailed(deps, 'op-1', failure, true);

    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
    expect(deps.provider).not.toHaveBeenCalled();
  });

  it('shows nothing of a session an org refused, which the panel was told of under the org’s name', () => {
    // The panel's error names the org and offers Reconnect; the operation's
    // own message keeps the words of Salesforce, another code.
    const deps = createResolvingDeps();
    const failure = 'INVALID_SESSION_ID: Session expired or invalid';
    noteRefusedSession({ org: 'org-1', alias: 'SRC', renewal: 'Reconnect it.' });
    try {
      sendHandlerError(deps, 'sync:execute', 'sync:error', REQUEST, new Error(failure));
      sendOperationFailed(deps, 'op-1', failure, true);
    } finally {
      forgetRefusedSessions();
    }

    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
    expect(deps.provider).not.toHaveBeenCalled();
  });

  it('still shows it when the error the panel was sent was another', () => {
    const deps = createResolvingDeps();

    sendHandlerError(
      deps,
      'sync:execute',
      'sync:error',
      REQUEST,
      new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access'),
    );
    sendOperationFailed(deps, 'op-1', 'DUPLICATE_VALUE: duplicate value found', true);

    expect(deps.showFixSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'DUPLICATE_VALUE' }),
    );
  });

  it('still shows it when the panel was sent the error with no request behind it', () => {
    // An uncorrelated error is shown by no panel's banner.
    const deps = createResolvingDeps();
    const failure = 'DUPLICATE_VALUE: duplicate value found';

    sendHandlerError(
      deps,
      'sync:execute',
      'sync:error',
      uncorrelated('schedule tick, no request' as never),
      new Error(failure),
    );
    sendOperationFailed(deps, 'op-1', failure, true);

    expect(deps.showFixSuggestion).toHaveBeenCalledTimes(1);
  });

  it('answers a known error code with AI off', () => {
    // The table is on disk and needs no key: gating it behind one left every
    // user without an Anthropic key with no hint at all.
    const deps = createResolvingDeps({ ai: false });

    sendOperationFailed(
      deps,
      'op-1',
      'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
      true,
    );

    expect(deps.showFixSuggestion).toHaveBeenCalledWith({
      source: 'catalogue',
      code: 'REQUEST_LIMIT_EXCEEDED',
      actionKey: 'errors.requestLimit.action',
    });
  });

  it('finds a known code in a later segment of an aggregated message', () => {
    const deps = createResolvingDeps();

    sendOperationFailed(
      deps,
      'op-1',
      'SOMETHING_EXOTIC: odd | DUPLICATE_VALUE: duplicate value found (+1 more)',
      false,
    );

    expect(deps.provider).not.toHaveBeenCalled();
    expect(deps.showFixSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'catalogue', code: 'DUPLICATE_VALUE' }),
    );
  });

  it('shows the suggestion once, with two panels open', async () => {
    const deps = createResolvingDeps({ panels: 2 });

    sendOperationFailed(deps, 'op-2', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', false);
    await vi.waitFor(() => expect(deps.showFixSuggestion).toHaveBeenCalled());
    await settle();

    // The lifecycle message reaches both panels; the suggestion is one model
    // call and one notification for the whole failure.
    for (const webview of deps.webviews) {
      expect(webview.postMessage).toHaveBeenCalledTimes(1);
      expect(webview.postMessage.mock.calls[0][0]).toMatchObject({ type: 'operation:failed' });
    }
    expect(deps.provider).toHaveBeenCalledTimes(1);
    expect(deps.showFixSuggestion).toHaveBeenCalledTimes(1);
    expect(deps.showFixSuggestion).toHaveBeenCalledWith({ source: 'model', text: 'model fix' });
  });

  it('sends the model no context line it does not know', async () => {
    const deps = createResolvingDeps();

    sendOperationFailed(deps, 'op-3', 'Network request failed after 3 attempts', true);
    await vi.waitFor(() => expect(deps.provider).toHaveBeenCalledTimes(1));

    const [prompt] = deps.provider.mock.calls[0];
    expect(prompt).toContain('Error code: UNKNOWN');
    expect(prompt).not.toContain('Module:');
    expect(prompt).not.toContain('Operation:');
    expect(prompt).not.toContain('Target object:');
    expect(prompt).not.toContain('Batch size:');
  });

  it('tells the model which module, operation, object and batch size failed', async () => {
    const deps = createResolvingDeps();

    sendOperationFailed(deps, 'op-8', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true, {
      context: { module: 'sync', operation: 'execute', objectName: 'Account', batchSize: 150 },
    });
    await vi.waitFor(() => expect(deps.provider).toHaveBeenCalledTimes(1));

    const [prompt] = deps.provider.mock.calls[0];
    expect(prompt).toContain('Module: sync');
    expect(prompt).toContain('Operation: execute');
    expect(prompt).toContain('Target object: Account');
    expect(prompt).toContain('Batch size: 150');
  });

  it('asks once about one failure raised from two operations', async () => {
    // The answer is remembered under the code and the message: what differs
    // between the runs is context for the prompt, not a second question.
    const deps = createResolvingDeps();

    sendOperationFailed(deps, 'op-9', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true, {
      context: { module: 'sync', objectName: 'Account' },
    });
    sendOperationFailed(deps, 'op-10', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true, {
      context: { module: 'seed', objectName: 'Contact', batchSize: 50 },
    });
    await vi.waitFor(() => expect(deps.showFixSuggestion).toHaveBeenCalledTimes(2));

    expect(deps.provider).toHaveBeenCalledTimes(1);
  });

  it('still posts the extra payload next to the context', () => {
    const deps = createResolvingDeps({ ai: false });

    sendOperationFailed(deps, 'op-11', 'ECONNRESET', true, {
      extraPayload: { retryHint: 'offline' },
      context: { module: 'seed' },
    });

    for (const webview of deps.webviews) {
      expect(webview.postMessage.mock.calls[0][0]).toMatchObject({
        type: 'operation:failed',
        payload: {
          operationId: 'op-11',
          error: 'ECONNRESET',
          retryable: true,
          retryHint: 'offline',
        },
      });
    }
  });

  it('never sends a message SandForge wrote itself to the model', async () => {
    const deps = createResolvingDeps();
    const productionBlock = new ProductionGuard().check({
      orgId: '00D000000000001AAA',
      orgTier: 'production',
      operation: 'delete',
      objectName: 'Account',
      recordCount: 1,
      module: 'dataops',
    });
    const noDescribe = await new CrudFlsGuard(() => Promise.resolve(undefined)).checkCrudPermission(
      'Account',
      'upsert',
    );
    const noUpsert = await new CrudFlsGuard(() =>
      Promise.resolve({ createable: false, updateable: false, fields: [] } as unknown as Awaited<
        ReturnType<DescribeFetchFn>
      >),
    ).checkCrudPermission('Account', 'upsert');
    const connectionFailure = async (org: unknown, credentials: unknown): Promise<string> => {
      const orgManager = { getOrg: () => org } as unknown as OrgManager;
      const orgRegistry = {
        getCredentials: () => Promise.resolve(credentials),
      } as unknown as OrgRegistry;
      return getJsforceConnection('00D000000000001AAA', orgRegistry, orgManager).then(
        () => '',
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
    };
    const orgNotFound = await connectionFailure(undefined, undefined);
    const noCredentials = await connectionFailure({ alias: 'dev', metadata: {} }, undefined);
    const selfAuthored = [
      orgNotFound,
      noCredentials,
      'Invalid username format: "not a username"',
      'Operation cancelled by user (confirmation declined).',
      SENT_TWICE_MESSAGE,
      'A backup or rollback operation is already running for org 00D000000000001AAA. Please wait for it to complete.',
      noDescribe.reason,
      noUpsert.reason,
      flsViolation('Account', ['Secret__c'], 'update'),
      `CRUD/FLS check failed for insert on Account: ${noUpsert.reason}`,
      'No backup found for operation req-3. Cannot rollback.',
      'Backup req-3 was taken from org 00D000000000001AAA and cannot be restored into org 00D000000000002AAA.',
      'Restore not run: uat answers as org 00D000000000002AAA, not as org 00D000000000001AAA, which backup req-3 was taken from, and the restore into the org it is now was not confirmed.',
      `Operation blocked by Production Guard: ${productionBlock.blockedReason ?? ''}`,
      PRODUCTION_GUARD_MISSING.message,
      'Pipeline failed',
    ];
    // The samples are the producers' own text, not a paraphrase of it.
    expect(noDescribe.reason).toMatch(/^Object describe not available for 'Account'/);
    expect(noUpsert.reason).toBe("CRUD_FLS_DENIED: User lacks 'upsert' permission on 'Account'.");
    expect(productionBlock.blockedReason).toContain('00D000000000001AAA');
    expect(orgNotFound).toBe('Org not found: 00D000000000001AAA');
    expect(noCredentials).toBe(
      'No credentials for org "dev" (00D000000000001AAA). Reconnect the org.',
    );

    for (const message of selfAuthored) {
      sendOperationFailed(deps, 'op-self', message, false);
    }
    await settle();
    expect(deps.provider).not.toHaveBeenCalled();
    expect(deps.showFixSuggestion).not.toHaveBeenCalled();

    // Positive control: a Salesforce message on the same deps still reaches it.
    sendOperationFailed(deps, 'op-sf', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', false);
    await vi.waitFor(() => expect(deps.provider).toHaveBeenCalledTimes(1));
  });

  it('never asks about a failure its call site says SandForge wrote, whatever it says', async () => {
    const deps = createResolvingDeps();

    sendOperationFailed(deps, 'op-own', 'SOMETHING_WE_HAVE_NEVER_SEEN: worded here', false, {
      authored: true,
    });
    await settle();

    expect(deps.provider).not.toHaveBeenCalled();
    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
    // Still posted to the panels, as every failure is.
    expect(deps.webviews[0].postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'operation:failed',
        payload: expect.objectContaining({ error: 'SOMETHING_WE_HAVE_NEVER_SEEN: worded here' }),
      }),
    );
  });

  it('asks nothing and shows nothing when no SandForge view is open', async () => {
    // A scheduled sync fails with every panel closed: nobody sees the failure,
    // so a model call about it is paid for and thrown away.
    const deps = createResolvingDeps({ panels: 0 });

    sendOperationFailed(deps, 'op-5', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true);
    sendOperationFailed(deps, 'op-6', 'UNABLE_TO_LOCK_ROW: locked', true);
    await settle();

    expect(deps.provider).not.toHaveBeenCalled();
    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
  });

  it('stays silent about an unknown code when the AI stack is not wired', async () => {
    const deps = createResolvingDeps({ ai: false });

    sendOperationFailed(deps, 'op-4', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true);
    await settle();

    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
  });

  it('logs a model call that fails, and shows nothing', async () => {
    const deps = createResolvingDeps();
    deps.provider.mockRejectedValueOnce(new Error('AI offline'));

    sendOperationFailed(deps, 'op-7', 'SOMETHING_WE_HAVE_NEVER_SEEN: odd', true);
    await vi.waitFor(() =>
      expect(deps.log).toHaveBeenCalledWith('[ERR] operation:failed resolution: AI offline'),
    );

    expect(deps.showFixSuggestion).not.toHaveBeenCalled();
  });
});

describe('a write Production Guard refused', () => {
  it('is thrown with the words every write path uses, and the code its catch answers with', () => {
    const refusal = guardBlockedError('insert is not allowed on production org org-1');

    expect(refusal.message).toBe(
      'Operation blocked by Production Guard: insert is not allowed on production org org-1',
    );
    expect(guardRefusalCode(refusal)).toBe(GUARD_REFUSAL.blocked);
    expect(GUARD_REFUSAL).toEqual({ blocked: 'GUARD_BLOCKED', declined: 'GUARD_DECLINED' });
  });

  it('gives no code to any other error, which keeps the default one', () => {
    expect(guardRefusalCode(new Error('Operation blocked by Production Guard: by hand'))).toBe(
      undefined,
    );
    expect(guardRefusalCode(Object.assign(new Error('socket'), { code: 'ECONNRESET' }))).toBe(
      undefined,
    );
    expect(guardRefusalCode('GUARD_BLOCKED')).toBe(undefined);
  });
});

describe('objectsFailureContext', () => {
  it('names the one object of a run and its batch size', () => {
    expect(objectsFailureContext([{ objectApiName: 'Account', batchSize: 200 }])).toEqual({
      objectName: 'Account',
      batchSize: 200,
    });
  });

  it('names every object, and gives a batch size only when they share one', () => {
    expect(
      objectsFailureContext([
        { objectApiName: 'Account', batchSize: 200 },
        { objectApiName: 'Contact', batchSize: 200 },
      ]),
    ).toEqual({ objectName: 'Account, Contact', batchSize: 200 });
    expect(
      objectsFailureContext([
        { objectApiName: 'Account', batchSize: 200 },
        { objectApiName: 'Contact', batchSize: 50 },
      ]),
    ).toEqual({ objectName: 'Account, Contact' });
  });

  it('says nothing about a run with no objects', () => {
    expect(objectsFailureContext([])).toEqual({});
  });
});

describe('undeletableAsker', () => {
  const objects = [{ objectApiName: 'Account', records: 12 }];
  const rest = [{ objectApiName: 'Contact', records: 24 }];
  const orgManager = { getOrg: () => ({ alias: 'DEV' }) } as unknown as OrgManager;

  it('asks the window, naming the org as the user knows it, and says it in the log', async () => {
    const ask = vi.fn(async () => false);
    const log = vi.fn();

    const answer = await undeletableAsker(
      {
        log,
        orgManager,
        infraServices: { confirmRemovalLeavingUndeletable: ask } as never,
      },
      '00D000000000001AAA',
      'sync:remove',
    )(objects, rest);

    expect(answer).toBe(false);
    expect(ask).toHaveBeenCalledWith({ org: 'DEV', objects, rest });
    expect(log.mock.calls[0][0]).toContain('sync:remove: the user may not delete Account (12)');
  });

  it('removes the rest when there is nobody to ask', async () => {
    expect(
      await undeletableAsker(
        { log: vi.fn(), orgManager },
        '00D000000000001AAA',
        'forge:undo',
      )(objects, rest),
    ).toBe(true);
  });
});
