import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type {
  BaseMessage,
  SalesforceOrg,
  SeedExecutionResult,
  SeedScenarioPreparation,
} from '@sandforge/shared';
import { RETAIL_ORDERS_PACK } from '@sandforge/shared';
import '../../../i18n';

/*
 * The card of an object on a scenario's results says how a limit made the
 * run cut its calls, as a note: kept among the errors, the note of a seed
 * that wrote every record was grouped as a refusal.
 */

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { ScenarioFlow } from './ScenarioFlow';
import { useOrgStore } from '../../../stores/useOrgStore';

/** The messages the flow sent of a type, unwrapped from their envelope. */
function sent(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/** The extension's answer to the last request of `requestType`. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sent(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SCRATCH',
  username: 'dev@example.com.test',
  orgType: 'Scratch',
  status: 'connected',
} as unknown as SalesforceOrg;

const PREPARATION: SeedScenarioPreparation = {
  options: { seed: 1, caseStatus: { open: 'Received', closed: 'Resolved' } },
  objects: [
    { objectApiName: 'Account', recordCount: 10 },
    { objectApiName: 'Case', recordCount: 30 },
  ],
  tests: 14,
  caseStatusFrom: { from: 'org' },
  knowledge: {
    available: false,
    why: 'absent',
    reason: 'Salesforce Knowledge is not turned on in it',
  },
};

const NOTE =
  'Case: Ledger_Trigger hit Too many SOQL queries on a call of 30: sent 15 at a time, 1 call more.';

const RESULT: SeedExecutionResult = {
  templateId: 'scenario-retail-orders',
  operationId: 'run-1',
  status: 'success',
  objectResults: [
    {
      objectApiName: 'Case',
      recordsCreated: 30,
      recordsFailed: 0,
      createdIds: [],
      errors: [],
      notes: [NOTE],
    },
  ],
  totalRecordsCreated: 30,
  totalRecordsFailed: 0,
  duration: 1,
  timestamp: '2026-10-28T00:00:00.000Z',
};

describe('ScenarioFlow, the notes of an object', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV], selectedOrgId: 'org-dev' });
  });

  it('says how a limit made the run cut its calls as a note of the card, never as a refusal', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:execute:response', RESULT);

    expect(screen.getByTestId('scenario-result-notes-Case').textContent).toBe(NOTE);
    expect(screen.queryByTestId('scenario-result-error-group-Case-0')).toBeNull();
  });
});
