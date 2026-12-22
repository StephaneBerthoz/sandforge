import { act } from '@testing-library/react';
import { OrgSafetyTier, type SalesforceOrg } from '@sandforge/shared';

/** A message the panel sent, out of its envelope. */
export interface SentMessage {
  id: string;
  type: string;
  payload?: Record<string, unknown>;
}

/**
 * A stand-in for the extension host, for the tests that draw a page with its
 * real hooks: what the page sends is kept, and a test answers each request
 * when it wants, late or never.
 */
export interface HostDouble {
  /** What `useVSCodeApi` and `getVscodeApi` are to return. */
  api: {
    postMessage: (message: unknown) => void;
    getState: () => unknown;
    setState: (state: unknown) => void;
  };
  /** The state the panel persists; set before the page is drawn to reopen it on one. */
  persisted: Record<string, unknown>;
  /** Every message of a type the page sent, in order. */
  sent: (type: string) => SentMessage[];
  /** Post a message to the page, in answer to a request when its id is given. */
  post: (type: string, payload: unknown, correlationId?: string) => void;
  /** Answer the last request of a type. */
  answerLast: (requestType: string, responseType: string, payload: unknown) => void;
  /** Forget what was sent and what was persisted. */
  clear: () => void;
}

/** Create a host double: one per test file, as the page's modules keep the API they acquired. */
export function createHostDouble(): HostDouble {
  const messages: SentMessage[] = [];
  let posted = 0;
  const double: HostDouble = {
    persisted: {},
    api: {
      postMessage: (message) => {
        messages.push((message as { payload: SentMessage }).payload);
      },
      getState: () => double.persisted,
      setState: (state) => {
        double.persisted = state as Record<string, unknown>;
      },
    },
    sent: (type) => messages.filter((message) => message.type === type),
    post: (type, payload, correlationId) => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { id: `ext-${++posted}`, type, timestamp: Date.now(), correlationId, payload },
          }),
        );
      });
    },
    answerLast: (requestType, responseType, payload) => {
      const last = double.sent(requestType).at(-1);
      if (!last) throw new Error(`The page sent no ${requestType}`);
      double.post(responseType, payload, last.id);
    },
    clear: () => {
      messages.length = 0;
      double.persisted = {};
    },
  };
  return double;
}

/** Let what a message or a click started settle: lazy parts, effects, timers of a few milliseconds. */
export async function settle(milliseconds = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  });
}

/** A connected sandbox, as the org store holds one. */
export function sandboxOrg(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `user@${alias}.example`,
    instanceUrl: `https://${alias}.example.com`,
    orgId: `org-id-${id}`,
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00Z',
    tags: [],
  };
}
