import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { useOrgStore } from '../../stores/useOrgStore';
import { useRunDeletionStore } from '../../stores/useRunDeletionStore';
import { useAppStore } from '../../stores/useAppStore';
import { developerOrg, productionOrg } from '../Checkpoint/testing/checkpointFixtures';
import { actStarted } from '../../hooks/useOutcomeFocus';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { QuickSeedFlow } from './QuickSeedFlow';
import type { QuickSeedState } from './useQuickSeed';
import { OrgSafetyTier } from '@sandforge/shared';
import type {
  RunCheckpointTaken,
  SalesforceOrg,
  SeedTemplate,
  SeedExecutionResult,
  SeedFitProposal,
} from '@sandforge/shared';

/* ------------------------------------------------------------------ */
/* Bridge double: what the results post                                */
/* ------------------------------------------------------------------ */
const mockPostMessage = vi.fn();
const vscodeApi = {
  postMessage: mockPostMessage,
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

/* What a removal would take is asked of the extension on its own: covered elsewhere. */
vi.mock('./SeedRunRemoval', () => ({
  SeedRunRemoval: ({ runId }: { runId: string }) => <span data-testid="removal-of">{runId}</span>,
}));

/** The messages the flow posted, unwrapped from their envelope. */
function posted(type: string): Array<{ type: string; payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      ([envelope]) =>
        (envelope as { payload: { type: string; payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/* ------------------------------------------------------------------ */
/* Test fixtures                                                       */
/* ------------------------------------------------------------------ */

const mockTemplate: SeedTemplate = {
  id: 'prebuilt-minimal-demo',
  name: 'seed.templates.minimalDemo.name',
  description: 'seed.templates.minimalDemo.description',
  version: 1,
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Account',
      recordCount: 50,
      fieldRules: [],
      excludedFields: [],
      insertOrder: 0,
      batchSize: 200,
    },
    {
      objectApiName: 'Contact',
      recordCount: 100,
      fieldRules: [],
      excludedFields: [],
      insertOrder: 1,
      batchSize: 200,
    },
  ],
  tags: ['prebuilt', 'demo'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const mockOrgs: SalesforceOrg[] = [
  {
    id: 'org-1',
    alias: 'dev1',
    username: 'user@dev1.com',
    instanceUrl: 'https://dev1.sf.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
];

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const mockExecutionResult: SeedExecutionResult = {
  templateId: 'prebuilt-minimal-demo',
  operationId: 'op-1',
  status: 'success',
  objectResults: [
    {
      objectApiName: 'Contact',
      recordsCreated: 100,
      recordsFailed: 0,
      createdIds: [fakeId('003', 1)],
      errors: [],
    },
    {
      objectApiName: 'Account',
      recordsCreated: 50,
      recordsFailed: 0,
      createdIds: [fakeId('001', 1), fakeId('001', 2)],
      errors: [],
    },
  ],
  totalRecordsCreated: 150,
  totalRecordsFailed: 0,
  duration: 5000,
  timestamp: '2026-03-26T00:00:00Z',
};

const baseQuickSeed: QuickSeedState = {
  phase: 'idle',
  selectedTemplate: null,
  customizedCounts: {},
  selectedOrgId: '',
  locale: '',
  muteAutomation: false,
  checkpointFirst: false,
  keepContactPoints: false,
  contactPointsReplaced: [],
  stoppedCheckpoint: undefined,
  stoppedRunId: undefined,
  canSetUpAgain: false,
  isRunning: false,
  executionResult: undefined,
  objectProgress: [],
  overallPercent: 0,
  elapsedMs: 0,
  error: null,
  operationId: null,
  fitProposal: null,
  fitApplied: null,
  startQuickSeed: vi.fn(),
  setCount: vi.fn(),
  selectOrg: vi.fn(),
  setLocale: vi.fn(),
  setMuteAutomation: vi.fn(),
  setCheckpointFirst: vi.fn(),
  setKeepContactPoints: vi.fn(),
  execute: vi.fn(),
  seedFitted: vi.fn(),
  cancel: vi.fn(),
  seedAgain: vi.fn(),
  backToConfirm: vi.fn(),
  reset: vi.fn(),
  setError: vi.fn(),
};

const TAKEN: RunCheckpointTaken = {
  state: 'taken',
  checkpointId: 'ck-20261101-101500-a1b2',
  name: 'Before Seed run 2026-11-01 10:15 UTC',
  takenAt: '2026-11-01T10:15:00.000Z',
  expiresAt: '2026-11-08T10:15:00.000Z',
  objects: ['Account'],
  records: 38,
  bytes: 2_200_000,
  requests: 68,
  added: [],
  notHeld: [],
};

/** What fits, enough for the flow to know it has a proposal to show. */
const FIT_PROPOSAL: SeedFitProposal = {
  share: 0.5,
  budget: {
    budgetMB: 1,
    remainingMB: 2,
    maxMB: 5,
    share: 0.8,
    roundingMB: 0.5,
    limitedBy: 'storage',
    automationMB: 0,
  },
  objects: [{ objectApiName: 'Account', before: 10, after: 5 }],
  estimateMB: 1,
};

/* Mock GrappeProgressPanel used inside Step7Execute */
vi.mock('../../stores/useGrappeStore', () => ({
  useGrappeStore: () => ({ active: false, operationId: null }),
}));

describe('QuickSeedFlow', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
  });

  describe('after a run stopped for its checkpoint', () => {
    const stopped: QuickSeedState = {
      ...baseQuickSeed,
      phase: 'executing',
      selectedTemplate: mockTemplate,
      selectedOrgId: 'org-1',
      error: 'The run was refused before it wrote anything.',
      canSetUpAgain: true,
    };

    it('goes back to the confirmation, where the box it says to untick is', () => {
      const backToConfirm = vi.fn();
      render(<QuickSeedFlow quickSeed={{ ...stopped, backToConfirm }} orgs={mockOrgs} />);

      fireEvent.click(screen.getByTestId('btn-quick-seed-back-to-confirm'));
      expect(backToConfirm).toHaveBeenCalledTimes(1);
    });

    it('offers no second way back under the counts that fit', () => {
      render(
        <QuickSeedFlow
          quickSeed={{ ...stopped, fitProposal: { ...FIT_PROPOSAL } }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.queryByTestId('btn-quick-seed-back-to-confirm')).toBeNull();
    });

    it('says what became of the checkpoint it took', () => {
      useOrgStore.setState({ orgs: [developerOrg({ id: 'org-1' })] });
      render(
        <QuickSeedFlow
          quickSeed={{
            ...stopped,
            stoppedCheckpoint: { state: 'deleted', deleted: 'nothingWritten' },
          }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.getByTestId('quick-seed-error-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );
    });

    it('offers the deletion of what a run an error ended had created by then', () => {
      const { rerender } = render(<QuickSeedFlow quickSeed={stopped} orgs={mockOrgs} />);
      expect(screen.queryByTestId('removal-of')).toBeNull();

      rerender(<QuickSeedFlow quickSeed={{ ...stopped, stoppedRunId: 'run-1' }} orgs={mockOrgs} />);
      expect(screen.getByTestId('removal-of').textContent).toBe('run-1');
    });
  });

  it('names in the results the checkpoint the run took, with the way to rewind to it', () => {
    useOrgStore.setState({ orgs: [developerOrg({ id: 'org-1' })] });
    render(
      <QuickSeedFlow
        quickSeed={{
          ...baseQuickSeed,
          phase: 'results',
          selectedTemplate: mockTemplate,
          selectedOrgId: 'org-1',
          executionResult: { ...mockExecutionResult, checkpoint: TAKEN },
        }}
        orgs={mockOrgs}
      />,
    );

    expect(screen.getByTestId('quick-seed-result-checkpoint-taken').textContent).toContain(
      TAKEN.name,
    );
    expect(screen.getByTestId('quick-seed-result-checkpoint-action').textContent).toBe(
      'Rewind to before this run…',
    );
  });

  describe('the one confirmation of a template', () => {
    it('asks for the counts and the org on one card, with one Start', () => {
      // The counts were set in a dialog whose "Start Seeding" started nothing,
      // then a second step asked for the org under a second "Start Seeding".
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        customizedCounts: { Contact: 20 },
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const card = screen.getByTestId('quick-seed-confirm');
      expect((screen.getByTestId('quick-seed-count-Account') as HTMLInputElement).value).toBe('50');
      expect((screen.getByTestId('quick-seed-count-Contact') as HTMLInputElement).value).toBe('20');
      expect(screen.getByTestId('quick-seed-org-selector')).toBeDefined();
      expect(within(card).getByText('70 records')).toBeDefined();
      expect(screen.getAllByRole('button', { name: 'Start seeding' })).toHaveLength(1);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('says the counts on one line, their inputs closed under Change the counts', () => {
      // Seven inputs labelled with API names put Start under the fold of a first fill.
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      expect(screen.getByTestId('quick-seed-counts-line').textContent).toBe(
        'Record Count Account 50 · Contact 100',
      );
      const toggle = screen.getByRole('button', { name: 'Change the counts' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const inputs = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      expect(inputs?.hidden).toBe(true);
      expect(inputs?.contains(screen.getByTestId('quick-seed-count-Account'))).toBe(true);

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('quick-seed-count-Account').closest('[hidden]')).toBeNull();
    });

    it.each([
      ['counts other than the template’s, a fit’s or typed', { customizedCounts: { Account: 20 } }],
      ['no count left to write', { customizedCounts: { Account: 0, Contact: 0 } }],
    ])('opens the counts by themselves for %s', (_what, state) => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...baseQuickSeed,
            phase: 'confirm',
            selectedTemplate: mockTemplate,
            ...state,
          }}
          orgs={mockOrgs}
        />,
      );
      expect(
        screen.getByRole('button', { name: 'Change the counts' }).getAttribute('aria-expanded'),
      ).toBe('true');
      expect(screen.getByTestId('quick-seed-count-Account').closest('[hidden]')).toBeNull();
    });

    it('opens the counts by themselves back from a run the org refused, to set them by hand', () => {
      const confirm: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
      };
      const { rerender } = render(<QuickSeedFlow quickSeed={confirm} orgs={mockOrgs} />);
      rerender(
        <QuickSeedFlow
          quickSeed={{
            ...confirm,
            phase: 'executing',
            error: 'Refused.',
            fitProposal: FIT_PROPOSAL,
          }}
          orgs={mockOrgs}
        />,
      );
      rerender(<QuickSeedFlow quickSeed={confirm} orgs={mockOrgs} />);

      expect(
        screen.getByRole('button', { name: 'Change the counts' }).getAttribute('aria-expanded'),
      ).toBe('true');
    });

    it('asks for the org before the counts, which are the org’s to hold', () => {
      // The counts came first, the org under them.
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const org = screen.getByTestId('quick-seed-org-selector');
      const counts = screen.getByTestId('quick-seed-counts');
      expect(org.compareDocumentPosition(counts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('offers the locale the names and addresses are drawn in, the org’s own by default', () => {
      // The run drew in the org's default locale, and the panel offered no other.
      const setLocale = vi.fn();
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
        setLocale,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const card = screen.getByTestId('quick-seed-confirm');
      const picker = within(card).getByLabelText('Names and addresses') as HTMLSelectElement;
      expect(picker).toBe(screen.getByTestId('quick-seed-locale'));
      expect(picker.value).toBe('');
      expect(picker.options[0].textContent).toBe("The org's own locale (default)");

      fireEvent.change(picker, { target: { value: 'fr_FR' } });
      expect(setLocale).toHaveBeenCalledWith('fr_FR');
    });

    it('sets the count typed for an object', () => {
      const setCount = vi.fn();
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        setCount,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      fireEvent.change(screen.getByTestId('quick-seed-count-Account'), {
        target: { value: '7' },
      });

      expect(setCount).toHaveBeenCalledWith('Account', 7);
    });

    it('says of an object that gives its own rows that it writes one record per row', () => {
      const [account, contact] = mockTemplate.objects;
      const rows = [
        { key: 'north', values: { Name: 'North' } },
        { key: 'south', values: { Name: 'South' } },
      ];
      render(
        <QuickSeedFlow
          quickSeed={{
            ...baseQuickSeed,
            phase: 'confirm',
            selectedTemplate: {
              ...mockTemplate,
              objects: [{ ...account, recordCount: 2, rows }, contact],
            },
          }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.getByTestId('quick-seed-rows-Account').textContent).toBe(
        'one record per row of the template, or 0 to leave it out',
      );
      expect(screen.getByTestId('quick-seed-count-Account').getAttribute('max')).toBe('2');
      expect(screen.queryByTestId('quick-seed-rows-Contact')).toBeNull();
    });

    it('counts an object given twice on one line, the records of both entries together', () => {
      const [account, contact] = mockTemplate.objects;
      const setCount = vi.fn();
      render(
        <QuickSeedFlow
          quickSeed={{
            ...baseQuickSeed,
            phase: 'confirm',
            selectedTemplate: {
              ...mockTemplate,
              objects: [
                { ...account, recordCount: 20 },
                { ...account, recordCount: 10 },
                { ...contact, recordCount: 5 },
              ],
            },
            setCount,
          }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.getByTestId('quick-seed-counts-line').textContent).toContain(
        'Account 30 · Contact 5',
      );
      const typed = screen.getAllByTestId<HTMLInputElement>('quick-seed-count-Account');
      expect(typed.map((input) => input.value)).toEqual(['30']);
      expect(screen.getByTestId('quick-seed-confirm').textContent).toContain('35');
      fireEvent.change(typed[0], { target: { value: '12' } });
      expect(setCount).toHaveBeenCalledWith('Account', 12);
    });

    it('takes 0 for an object, counts no record of it, and starts nothing once all are 0', () => {
      // The count stopped at 1, and an object could not be left out.
      const setCount = vi.fn();
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
        customizedCounts: { Contact: 0 },
        setCount,
      };

      const { rerender } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      fireEvent.change(screen.getByTestId('quick-seed-count-Account'), { target: { value: '' } });
      expect(setCount).toHaveBeenCalledWith('Account', 0);
      expect(
        within(screen.getByTestId('quick-seed-confirm')).getByText('50 records'),
      ).toBeDefined();
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(
        false,
      );

      rerender(
        <QuickSeedFlow
          quickSeed={{ ...quickSeed, customizedCounts: { Account: 0, Contact: 0 } }}
          orgs={mockOrgs}
        />,
      );
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(true);
    });

    it('says what the org runs on every object of the template, and holds Start past the emails it has left', () => {
      // A seed of 75 contacts left a Developer Edition at -60 of its 15
      // single emails a day, a workflow rule emailing each contact, with
      // nothing said before the run.
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
      };
      const { rerender } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      const [asked] = posted('seed:automation') as unknown as Array<{
        id: string;
        payload: Record<string, unknown>;
      }>;
      expect(asked.payload).toEqual({ orgId: 'org-1', objects: ['Account', 'Contact'] });
      // Start is not held while the org is read.
      expect(screen.getByTestId('seed-automation-reading')).toBeDefined();
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(
        false,
      );

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-1',
              type: 'seed:automation:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                orgId: 'org-1',
                objects: ['Account', 'Contact'],
                preview: {
                  org: 'dev1',
                  objectsRead: ['Account', 'Contact'],
                  objects: [
                    {
                      objectApiName: 'Contact',
                      entries: [
                        {
                          kind: 'flow',
                          name: 'Welcome Email',
                          when: 'after',
                          emails: 2,
                          messages: [],
                          creates: [],
                          afterCommit: true,
                          bypasses: [],
                          keptQuiet: false,
                          unread: false,
                        },
                      ],
                    },
                  ],
                  emailsPerRecord: [
                    {
                      objectApiName: 'Contact',
                      limit: 'SingleEmail',
                      perRecord: 2,
                      sentBy: ['Welcome Email'],
                    },
                  ],
                  limits: { SingleEmail: { max: 15, remaining: 15 } },
                  alertsAsSingle: true,
                  bypasses: [],
                  bypassesHeld: [],
                  unread: [],
                  blinded: false,
                  conditionsNotRead: 0,
                },
              },
            },
          }),
        );
      });
      expect(screen.getByRole('alert').textContent).toContain(
        'Single emails these records make dev1 send: about 200, with 15 of 15 left today.',
      );
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(true);

      // Seven contacts send fourteen: Start again, from the same read.
      rerender(
        <QuickSeedFlow
          quickSeed={{ ...quickSeed, customizedCounts: { Contact: 7 } }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.queryByRole('alert')).toBeNull();
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(
        false,
      );
      expect(posted('seed:automation')).toHaveLength(1);
    });

    it('names the org’s rules that may refuse the phone a template draws, before Start', () => {
      const [account, contact] = mockTemplate.objects;
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: {
          ...mockTemplate,
          objects: [
            account,
            {
              ...contact,
              fieldRules: [
                { fieldApiName: 'Phone', fieldType: 'phone', ruleType: 'faker', config: {} },
              ],
            },
          ],
        },
        selectedOrgId: 'org-1',
      };
      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      const [asked] = posted('seed:automation') as unknown as Array<{ id: string }>;
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-rules',
              type: 'seed:automation:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                orgId: 'org-1',
                objects: ['Account', 'Contact'],
                preview: {
                  org: 'dev1',
                  objectsRead: ['Account', 'Contact'],
                  objects: [],
                  emailsPerRecord: [],
                  alertsAsSingle: false,
                  bypasses: [],
                  bypassesHeld: [],
                  unread: [],
                  blinded: false,
                  conditionsNotRead: 0,
                  contactPointRules: {
                    rules: [
                      {
                        objectApiName: 'Contact',
                        name: 'Phone_Format',
                        message: 'Phone format',
                        field: 'Phone',
                        reads: ['Phone'],
                      },
                    ],
                  },
                },
              },
            },
          }),
        );
      });

      expect(screen.getByTestId('seed-contact-rule-Contact-Phone_Format').textContent).toContain(
        'Phone_Format (Phone) — Phone format',
      );
      // Named, not a refusal: Start stays free.
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(
        false,
      );
    });

    it('holds Start back by the emails of what still runs once the box that mutes is ticked', () => {
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
      };
      const { rerender } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      const [asked] = posted('seed:automation') as unknown as Array<{ id: string }>;
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-muted-emails',
              type: 'seed:automation:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                orgId: 'org-1',
                objects: ['Account', 'Contact'],
                preview: {
                  org: 'dev1',
                  objectsRead: ['Account', 'Contact'],
                  objects: [],
                  // Two a contact, both from the welcome flow a set of the org silences.
                  emailsPerRecord: [
                    {
                      objectApiName: 'Contact',
                      limit: 'SingleEmail',
                      perRecord: 2,
                      sentBy: ['Welcome Email'],
                    },
                  ],
                  emailsPerRecordMuted: [],
                  limits: { SingleEmail: { max: 15, remaining: 15 } },
                  alertsAsSingle: true,
                  bypasses: [],
                  bypassesHeld: [],
                  unread: [],
                  blinded: false,
                  conditionsNotRead: 0,
                },
              },
            },
          }),
        );
      });
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(true);

      rerender(
        <QuickSeedFlow quickSeed={{ ...quickSeed, muteAutomation: true }} orgs={mockOrgs} />,
      );
      expect(screen.queryByRole('alert')).toBeNull();
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(
        false,
      );
    });

    it('offers on the confirmation the checkpoint first of the org picked, off', () => {
      useOrgStore.setState({ orgs: [developerOrg({ id: 'org-1' })] });
      const setCheckpointFirst = vi.fn();
      render(
        <QuickSeedFlow
          quickSeed={{
            ...baseQuickSeed,
            phase: 'confirm',
            selectedTemplate: mockTemplate,
            selectedOrgId: 'org-1',
            setCheckpointFirst,
          }}
          orgs={mockOrgs}
        />,
      );

      const toggle = screen.getByTestId('quick-seed-checkpoint-first-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      fireEvent.click(toggle);
      expect(setCheckpointFirst).toHaveBeenCalledWith(true);
    });

    it('names on the confirmation the address the template fixes, and offers to keep it', () => {
      const setKeepContactPoints = vi.fn();
      const [first, ...others] = mockTemplate.objects;
      render(
        <QuickSeedFlow
          quickSeed={{
            ...baseQuickSeed,
            phase: 'confirm',
            selectedTemplate: {
              ...mockTemplate,
              objects: [
                {
                  ...first,
                  fieldRules: [
                    {
                      fieldApiName: 'Email',
                      ruleType: 'static',
                      config: { staticValue: 'jane@acme.com' },
                    },
                  ],
                },
                ...others,
              ],
            },
            selectedOrgId: 'org-1',
            setKeepContactPoints,
          }}
          orgs={mockOrgs}
        />,
      );

      expect(screen.getByTestId('quick-seed-keep-contact-points-option').textContent).toContain(
        `${first.objectApiName}.Email`,
      );
      fireEvent.click(screen.getByTestId('quick-seed-keep-contact-points'));
      expect(setKeepContactPoints).toHaveBeenCalledWith(true);
    });

    it('names a phone field its name does not tell once the org gave its type, and one the last run replaced', () => {
      const [account, contact] = mockTemplate.objects;
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: {
          ...mockTemplate,
          objects: [
            account,
            {
              ...contact,
              fieldRules: [
                {
                  fieldApiName: 'Direct_Line__c',
                  ruleType: 'static',
                  config: { staticValue: '+33 6 12 34 56 78' },
                },
              ],
            },
          ],
        },
        selectedOrgId: 'org-1',
      };
      const option = () => screen.queryByTestId('quick-seed-keep-contact-points-option');
      const { rerender } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      expect(option()).toBeNull();

      // The run's result says to tick the box: it is there, whatever was read of the org.
      rerender(
        <QuickSeedFlow
          quickSeed={{ ...quickSeed, contactPointsReplaced: ['Contact.Direct_Line__c'] }}
          orgs={mockOrgs}
        />,
      );
      expect(option()?.textContent).toContain('Contact.Direct_Line__c');
      rerender(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const [asked] = posted('seed:automation') as unknown as Array<{ id: string }>;
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-fields',
              type: 'seed:automation:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                orgId: 'org-1',
                objects: ['Account', 'Contact'],
                preview: {
                  org: 'dev1',
                  objectsRead: ['Account', 'Contact'],
                  objects: [],
                  emailsPerRecord: [],
                  alertsAsSingle: false,
                  bypasses: [],
                  bypassesHeld: [],
                  unread: [],
                  blinded: false,
                  conditionsNotRead: 0,
                  contactPointRules: { rules: [] },
                  contactPointFields: [
                    { objectApiName: 'Account', fields: [{ name: 'Phone', type: 'phone' }] },
                    {
                      objectApiName: 'Contact',
                      fields: [{ name: 'Direct_Line__c', type: 'phone' }],
                    },
                  ],
                },
              },
            },
          }),
        );
      });
      expect(option()?.textContent).toContain('Contact.Direct_Line__c');
    });

    it('offers on the confirmation the box that mutes what a set of the org silences, ticking the run', () => {
      const setMuteAutomation = vi.fn();
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
        setMuteAutomation,
      };
      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      const [asked] = posted('seed:automation') as unknown as Array<{ id: string }>;
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'resp-mute',
              type: 'seed:automation:response',
              timestamp: Date.now(),
              correlationId: asked.id,
              payload: {
                orgId: 'org-1',
                objects: ['Account', 'Contact'],
                preview: {
                  org: 'dev1',
                  objectsRead: ['Account', 'Contact'],
                  objects: [
                    {
                      objectApiName: 'Contact',
                      entries: [
                        {
                          kind: 'flow',
                          name: 'Welcome Email',
                          when: 'after',
                          emails: 0,
                          messages: [],
                          creates: [],
                          afterCommit: false,
                          bypasses: [{ name: 'Skip_Welcome', held: false }],
                          keptQuiet: false,
                          unread: false,
                        },
                      ],
                    },
                  ],
                  emailsPerRecord: [],
                  alertsAsSingle: false,
                  bypasses: [{ permission: 'Skip_Welcome', permissionSet: 'Welcome_Bypass' }],
                  bypassesHeld: [],
                  unread: [],
                  blinded: false,
                  conditionsNotRead: 0,
                },
              },
            },
          }),
        );
      });

      expect(screen.getByTestId('seed-automation-mute-silenced-Contact').textContent).toBe(
        'Contact: Flow: Welcome Email · bypass Skip_Welcome',
      );
      fireEvent.click(screen.getByTestId('seed-automation-mute-toggle'));
      expect(setMuteAutomation).toHaveBeenCalledWith(true);
    });

    it('says in its results what the run muted of the org’s automation', () => {
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'results',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
        executionResult: {
          templateId: 'tpl-1',
          operationId: 'op-1',
          status: 'success',
          objectResults: [],
          totalRecordsCreated: 0,
          totalRecordsFailed: 0,
          duration: 1000,
          timestamp: '2026-10-31T00:00:00.000Z',
          mutedAutomation: {
            state: 'nothing',
            assigned: [],
            held: [],
            permissions: [],
            silenced: [],
            stillRan: [],
          },
        },
      };
      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      expect(screen.getByTestId('quick-seed-result-muted-said').textContent).toMatch(
        /^Nothing could be muted in .+: the run went ahead as without the option\.$/,
      );
    });

    it('starts the run on Start once an org is chosen, and not before', () => {
      const execute = vi.fn();
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        execute,
      };

      const { rerender } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);
      expect((screen.getByTestId('btn-quick-seed-start') as HTMLButtonElement).disabled).toBe(true);

      rerender(
        <QuickSeedFlow quickSeed={{ ...quickSeed, selectedOrgId: 'org-1' }} orgs={mockOrgs} />,
      );
      fireEvent.click(screen.getByTestId('btn-quick-seed-start'));

      expect(execute).toHaveBeenCalledOnce();
    });

    it('offers each org under the type the org badges give it, a scratch org as one', () => {
      // Every org but a production one used to be offered as [SBX].
      const scratch: SalesforceOrg = {
        ...mockOrgs[0],
        id: 'org-2',
        alias: 'feature',
        orgType: 'Scratch',
      };
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={[...mockOrgs, scratch]} />);

      expect(screen.getByRole('option', { name: 'dev1 [SANDBOX]' })).toBeDefined();
      expect(screen.getByRole('option', { name: 'feature [SCRATCH]' })).toBeDefined();
      expect(screen.queryByText(/\[SBX\]/)).toBeNull();
    });
  });

  describe('the run', () => {
    const running: QuickSeedState = {
      ...baseQuickSeed,
      phase: 'executing',
      selectedTemplate: mockTemplate,
      isRunning: true,
      /* Figures from operation:progress: Account written, Contact under way. */
      objectProgress: [
        { objectApiName: 'Account', total: 50, completed: 50, failed: 0, status: 'done' },
        { objectApiName: 'Contact', total: 100, completed: 40, failed: 0, status: 'running' },
      ],
      overallPercent: 60,
      elapsedMs: 2000,
    };

    it('shows the progress the extension reports', () => {
      render(<QuickSeedFlow quickSeed={running} orgs={mockOrgs} />);

      expect(screen.getByTestId('quick-seed-executing')).toBeDefined();
      expect(screen.getByTestId('step-execute')).toBeDefined();
      expect(screen.getAllByRole('progressbar')[0].getAttribute('aria-valuenow')).toBe('60');
    });

    it('can be stopped once it has reported progress, after a question with nothing to type', () => {
      // The one-click path had no Cancel: a seed started by mistake ran to its end.
      const cancel = vi.fn();
      render(
        <QuickSeedFlow quickSeed={{ ...running, operationId: 'op-1', cancel }} orgs={mockOrgs} />,
      );

      fireEvent.click(screen.getByTestId('btn-quick-seed-cancel'));
      expect(cancel).not.toHaveBeenCalled();
      expect(screen.queryByTestId('danger-input')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));
      expect(cancel).not.toHaveBeenCalled();

      // Named as every run's stop is: it read Cancel run.
      expect(screen.getByTestId('btn-quick-seed-cancel').textContent).toBe('Stop the run');
      fireEvent.click(screen.getByTestId('btn-quick-seed-cancel'));
      const question = screen.getByRole('dialog', { name: 'Stop the run' });
      fireEvent.click(within(question).getByRole('button', { name: 'Stop the run' }));

      expect(cancel).toHaveBeenCalledOnce();
    });

    it('offers no Cancel before the run has reported progress, nor once it has ended', () => {
      const { rerender } = render(<QuickSeedFlow quickSeed={running} orgs={mockOrgs} />);
      expect(screen.queryByTestId('btn-quick-seed-cancel')).toBeNull();

      rerender(
        <QuickSeedFlow
          quickSeed={{ ...running, isRunning: false, operationId: 'op-1' }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.queryByTestId('btn-quick-seed-cancel')).toBeNull();
    });
  });

  describe('the results', () => {
    const results: QuickSeedState = {
      ...baseQuickSeed,
      phase: 'results',
      selectedTemplate: mockTemplate,
      selectedOrgId: 'org-1',
      executionResult: mockExecutionResult,
      overallPercent: 100,
    };

    it('renders the summary and its actions', () => {
      render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);

      expect(screen.getByTestId('quick-seed-results')).toBeDefined();
      expect(screen.getByTestId('quick-seed-result-summary')).toBeDefined();
      expect(screen.getByText('150')).toBeDefined();
      expect(screen.getByTestId('btn-back-to-gallery')).toBeDefined();
      expect(screen.getByTestId('btn-seed-again-quick')).toBeDefined();
    });

    it('goes back on Seed again… to the confirmation, and runs nothing', () => {
      // It wrote another full copy of the template at once, with no
      // confirmation, after a partial run as after a whole one.
      const seedAgain = vi.fn();
      const execute = vi.fn();
      render(<QuickSeedFlow quickSeed={{ ...results, seedAgain, execute }} orgs={mockOrgs} />);

      const again = screen.getByTestId('btn-seed-again-quick');
      expect(again.textContent).toBe(en.seed.seedAgain);
      fireEvent.click(again);

      expect(seedAgain).toHaveBeenCalledTimes(1);
      expect(execute).not.toHaveBeenCalled();
    });

    it('opens on one sentence of what it created, where, and how many failed, its figures under the table', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: { ...mockExecutionResult, status: 'partial', totalRecordsFailed: 3 },
          }}
          orgs={mockOrgs}
        />,
      );

      const sentence = screen.getByTestId('quick-seed-result-sentence');
      expect(sentence.tagName).toBe('H2');
      expect(sentence.textContent).toBe('Created 150 of 153 records in dev1. 3 records failed.');
      expect(screen.getByTestId('quick-seed-result-header').getAttribute('data-tone')).toBe(
        'short',
      );
      const summary = screen.getByTestId('quick-seed-result-summary');
      expect(
        screen.getByTestId('quick-seed-result-objects').compareDocumentPosition(summary) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(summary.textContent).toContain('Records created: 150');
      expect(summary.textContent).toContain('Records failed: 3');
      expect(summary.textContent).toContain('Execution time: 5.0s');
    });

    it('says the refusals of a partial run right under its sentence, above the record to open and the table', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: {
              ...mockExecutionResult,
              status: 'partial',
              objectResults: [
                {
                  ...mockExecutionResult.objectResults[0],
                  recordsCreated: 97,
                  recordsFailed: 3,
                  errors: Array.from(
                    { length: 3 },
                    () => 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
                  ),
                },
                mockExecutionResult.objectResults[1],
              ],
              totalRecordsCreated: 147,
              totalRecordsFailed: 3,
            },
          }}
          orgs={mockOrgs}
        />,
      );

      const order = [
        'quick-seed-result-sentence',
        'seed-result-refusals',
        'quick-seed-result-primary',
        'quick-seed-result-objects',
      ].map((testId) => screen.getByTestId(testId));
      for (let at = 1; at < order.length; at += 1) {
        expect(
          order[at - 1].compareDocumentPosition(order[at]) & Node.DOCUMENT_POSITION_FOLLOWING,
          `${order[at - 1].dataset.testid} before ${order[at].dataset.testid}`,
        ).toBeTruthy();
      }
    });

    it('opens first a created account in the org the run wrote to, naming the run and the record', () => {
      // The payoff was one step away and not offered: nothing led to the data.
      render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);

      const primary = screen.getByTestId('quick-seed-result-primary');
      const open = within(primary).getAllByRole('button')[0];
      expect(open.textContent).toBe('Open a created Account in dev1');
      // Right under the sentence, before the next steps.
      expect(
        open.compareDocumentPosition(screen.getByTestId('quick-seed-result-next')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(open);

      expect(posted('seed:open-record').map((m) => m.payload)).toEqual([
        { runId: 'op-1', recordId: fakeId('001', 1) },
      ]);
    });

    it('offers first, under the run’s next steps, to verify what the template wrote, by the run’s id', async () => {
      // The wizard's results alone offered it: a template's sent the person to History.
      render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);

      const verify = await screen.findByTestId('quick-seed-result-verify');
      const next = screen.getByTestId('quick-seed-result-next');
      expect(next.contains(verify)).toBe(true);
      expect(
        verify.compareDocumentPosition(screen.getByTestId('quick-seed-checkpoint-now')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(posted('seed:verify')).toEqual([]);
      fireEvent.click(within(verify).getByTestId('seed-verify-run'));
      expect(posted('seed:verify').map((message) => message.payload)).toEqual([
        { runId: mockExecutionResult.operationId },
      ]);
    });

    it('says of a run deleted from its results that its records are gone, and offers nothing of them', async () => {
      // "100 deleted, none left" stood above a record to open, a
      // verification to ask and a checkpoint to take of what was gone.
      render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);
      await screen.findByTestId('quick-seed-result-verify');

      act(() =>
        useRunDeletionStore
          .getState()
          .note(mockExecutionResult.operationId, { at: '2026-12-30T10:00:00.000Z', whole: true }),
      );

      expect(screen.getByTestId('quick-seed-result-deleted').textContent).toContain(
        'The records this run created were deleted on',
      );
      expect(screen.queryByTestId('quick-seed-result-verify')).toBeNull();
      expect(screen.queryByTestId('quick-seed-result-reaction')).toBeNull();
      expect(screen.queryByTestId('quick-seed-checkpoint-now')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open a created Account in dev1' })).toBeNull();
      act(() => useRunDeletionStore.setState({ byRun: {} }));
    });

    it('offers no verification of a run that created nothing', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: { ...mockExecutionResult, totalRecordsCreated: 0 },
          }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.queryByTestId('quick-seed-result-verify')).toBeNull();
    });

    describe('Take a checkpoint now', () => {
      beforeEach(() => {
        useOrgStore.setState({ orgs: [...mockOrgs, productionOrg()], selectedOrgId: null });
        useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
      });

      it('offers, under the run’s next steps, a checkpoint of the org the template filled', () => {
        render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);
        const offer = screen.getByTestId('quick-seed-checkpoint-now');
        expect(screen.getByTestId('quick-seed-result-next').contains(offer)).toBe(true);
        expect(offer.textContent).toContain('keep dev1 as it is now');
        fireEvent.click(screen.getByTestId('quick-seed-checkpoint-now-action'));
        expect(useAppStore.getState().navigationIntent).toEqual({
          route: 'checkpoint',
          takeCheckpoint: true,
          targetOrgId: 'org-1',
        });
        expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
      });

      it('offers none after a run that created nothing', () => {
        render(
          <QuickSeedFlow
            quickSeed={{
              ...results,
              executionResult: { ...mockExecutionResult, totalRecordsCreated: 0 },
            }}
            orgs={mockOrgs}
          />,
        );
        expect(screen.queryByTestId('quick-seed-checkpoint-now')).toBeNull();
      });

      it('offers none for a production org, which a checkpoint refuses', () => {
        render(
          <QuickSeedFlow quickSeed={{ ...results, selectedOrgId: 'org-prod' }} orgs={mockOrgs} />,
        );
        expect(screen.queryByTestId('quick-seed-checkpoint-now')).toBeNull();
      });
    });

    it('groups the refusals of an object by reason, with a count, in place of a line each', () => {
      const refused: SeedExecutionResult = {
        ...mockExecutionResult,
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Contact',
            recordsCreated: 47,
            recordsFailed: 53,
            createdIds: [],
            errors: [
              ...Array.from(
                { length: 50 },
                () => 'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
              ),
              'DUPLICATES_DETECTED: Use one of these records?',
              'DUPLICATES_DETECTED: Use one of these records?',
              'DUPLICATES_DETECTED: Use one of these records?',
            ],
          },
        ],
      };

      render(
        <QuickSeedFlow quickSeed={{ ...results, executionResult: refused }} orgs={mockOrgs} />,
      );

      const errors = screen.getByTestId('seed-result-errors-Contact');
      expect(within(errors).getAllByRole('group')).toHaveLength(2);
      expect(screen.getByTestId('seed-result-error-group-Contact-0').textContent).toContain(
        '50 × REQUIRED_FIELD_MISSING (LastName)',
      );
      expect(screen.getByTestId('seed-result-error-group-Contact-1').textContent).toContain(
        '3 × DUPLICATES_DETECTED',
      );
      expect(within(errors).queryAllByText(/Required fields are missing/)).toHaveLength(1);
    });

    it('says on the card of a role object what it linked to the roles the platform wrote, as the Seed results do', () => {
      // The card said it in its badge alone: "1 linked", nothing of what was
      // given to the role the platform wrote, nor of what the org refused.
      const linked: SeedExecutionResult = {
        ...mockExecutionResult,
        objectResults: [
          {
            objectApiName: 'OpportunityContactRole',
            recordsCreated: 0,
            recordsFailed: 0,
            createdIds: [],
            errors: [],
            writtenByThePlatform: {
              records: 2,
              given: 1,
              refusal: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Role: bad value',
            },
          },
        ],
      };

      render(<QuickSeedFlow quickSeed={{ ...results, executionResult: linked }} orgs={mockOrgs} />);

      expect(
        screen.getByTestId('quick-seed-result-written-by-the-platform-OpportunityContactRole')
          .textContent,
      ).toBe(
        '2 contact roles linked to the ones the platform wrote with their opportunity, for the ' +
          'contact each went in with, not written; given the fields generated for them: 1. ' +
          "The others stay as the platform wrote them. The target's words: " +
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Role: bad value',
      );
    });

    it('says of how many it created a seed short of an object it skipped, the same numbers on the page and to a screen reader', () => {
      // Partial with no record failed: the page read "Created 50 records in
      // dev1." while the announcer said "Written: 50 of 150".
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: {
              ...mockExecutionResult,
              status: 'partial',
              objectResults: [
                {
                  objectApiName: 'Contact',
                  recordsCreated: 0,
                  recordsFailed: 0,
                  createdIds: [],
                  errors: ['Skipped: the org does not take Contact records.'],
                },
                mockExecutionResult.objectResults[1],
              ],
              totalRecordsCreated: 50,
            },
          }}
          orgs={mockOrgs}
        />,
      );

      expect(screen.getByTestId('quick-seed-result-sentence').textContent).toBe(
        'Created 50 of 150 records in dev1.',
      );
      expect(screen.getByTestId('quick-seed-result-status').textContent).toBe(
        'Created 50 of 150 records in dev1.',
      );
    });

    it('says whole a success whose relation placed fewer children than their count, the most it takes', () => {
      // Under the success colour, "Created 113 of 150 records" read as a seed
      // that lost some, where none was refused and none skipped.
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: {
              ...mockExecutionResult,
              objectResults: [
                { ...mockExecutionResult.objectResults[0], recordsCreated: 63 },
                mockExecutionResult.objectResults[1],
              ],
              totalRecordsCreated: 113,
            },
          }}
          orgs={mockOrgs}
        />,
      );

      expect(screen.getByTestId('quick-seed-result-sentence').textContent).toBe(
        'Created 113 records in dev1.',
      );
      expect(screen.getByTestId('quick-seed-result-header').getAttribute('data-tone')).toBe('done');
      expect(screen.getByTestId('quick-seed-result-status').textContent).toBe(
        'Created 113 records in dev1.',
      );
    });

    it('draws as an error a seed the org refused every record of', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: {
              ...mockExecutionResult,
              status: 'failure',
              objectResults: [
                {
                  ...mockExecutionResult.objectResults[1],
                  recordsCreated: 0,
                  recordsFailed: 50,
                  createdIds: [],
                  errors: ['REQUIRED_FIELD_MISSING: Required fields are missing: [Name]'],
                },
              ],
              totalRecordsCreated: 0,
              totalRecordsFailed: 50,
            },
          }}
          orgs={mockOrgs}
        />,
      );

      expect(screen.getByTestId('quick-seed-result-sentence').textContent).toBe(
        'Nothing was created in dev1. 50 records failed.',
      );
      expect(screen.getByTestId('quick-seed-result-header').getAttribute('data-tone')).toBe(
        'failed',
      );
    });

    it('says whole a seed whose optional object the org did not take, on the page and to a screen reader', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: {
              ...mockExecutionResult,
              objectResults: [
                {
                  objectApiName: 'Contact',
                  recordsCreated: 0,
                  recordsFailed: 0,
                  createdIds: [],
                  errors: ['Skipped: the org does not take Contact records.'],
                  optional: true,
                },
                mockExecutionResult.objectResults[1],
              ],
              totalRecordsCreated: 50,
            },
          }}
          orgs={mockOrgs}
        />,
      );

      expect(screen.getByTestId('quick-seed-result-sentence').textContent).toBe(
        'Created 50 records in dev1.',
      );
      expect(screen.getByTestId('quick-seed-result-status').textContent).toBe(
        'Created 50 records in dev1.',
      );
    });

    it('says a quick seed a cancel stopped stopped, not partially complete', () => {
      render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            executionResult: { ...mockExecutionResult, status: 'partial', cancelled: true },
          }}
          orgs={mockOrgs}
        />,
      );

      const sentence = screen.getByTestId('quick-seed-result-sentence');
      expect(sentence.textContent).toBe('Stopped after creating 150 records in dev1.');
      expect(sentence.textContent).not.toContain('Partially');
    });

    describe('Report this run, and the review asked once', () => {
      // Both are a part of their own, fetched the first time the results draw one.
      beforeAll(async () => {
        await import('../../components/ui/RunReport');
      });

      /** The query of the report link once it is drawn. */
      async function reportQuery(): Promise<URLSearchParams> {
        const link = await screen.findByTestId('quick-seed-result-report-link');
        return new URL(link.getAttribute('href') ?? '').searchParams;
      }

      const partly: SeedExecutionResult = {
        ...mockExecutionResult,
        operationId: 'op-partly',
        status: 'partial',
        objectResults: [
          {
            objectApiName: 'Account',
            recordsCreated: 50,
            recordsFailed: 0,
            createdIds: [fakeId('001', 1)],
            errors: [],
          },
          {
            objectApiName: 'Contact',
            recordsCreated: 47,
            recordsFailed: 3,
            createdIds: [],
            errors: [
              'REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]',
              'FIELD_CUSTOM_VALIDATION_EXCEPTION: Jane Doe (jane.doe@example.com) already owns 001xx000003DGb2AAG',
              'NORTHWIND_HOLDINGS: refused by the org of acme-uat',
            ],
          },
        ],
        totalRecordsCreated: 97,
        totalRecordsFailed: 3,
      };

      it('offers to report a run that partly failed, with its counts by object and the codes the catalogue explains', async () => {
        render(
          <QuickSeedFlow quickSeed={{ ...results, executionResult: partly }} orgs={mockOrgs} />,
        );
        const query = await reportQuery();
        expect(query.get('template')).toBe('bug_report.yml');
        expect(query.get('module')).toBe('Seed');
        expect(query.get('orgtype')).toBe('Sandbox');
        expect(query.get('title')).toBe('[Bug]: Seed run partly failed');
        expect(query.get('actual')).toContain('- Account: written 50, failed 0');
        expect(query.get('actual')).toContain(
          '- Contact: written 47, failed 3 (REQUIRED_FIELD_MISSING, FIELD_CUSTOM_VALIDATION_EXCEPTION)',
        );
        const readable = decodeURIComponent(
          (screen.getByTestId('quick-seed-result-report-link').getAttribute('href') ?? '').replace(
            /\+/g,
            ' ',
          ),
        );
        for (const word of ['Jane', 'jane', '001xx', 'NORTHWIND', 'acme', 'dev1', 'user@dev1']) {
          expect(readable).not.toContain(word);
        }
      });

      it('offers to report a run that failed', async () => {
        render(
          <QuickSeedFlow
            quickSeed={{
              ...results,
              executionResult: { ...partly, operationId: 'op-failed', status: 'failure' },
            }}
            orgs={mockOrgs}
          />,
        );
        expect((await reportQuery()).get('title')).toBe('[Bug]: Seed run failed');
      });

      it('offers no report under a run that worked, nor under one a cancel stopped', async () => {
        const { unmount } = render(
          <QuickSeedFlow
            quickSeed={{
              ...results,
              executionResult: { ...partly, operationId: 'op-cancelled', cancelled: true },
            }}
            orgs={mockOrgs}
          />,
        );
        await act(async () => {
          await Promise.resolve();
        });
        expect(screen.queryByTestId('quick-seed-result-report')).toBeNull();
        unmount();

        render(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);
        await act(async () => {
          await Promise.resolve();
        });
        expect(screen.queryByTestId('quick-seed-result-report')).toBeNull();
      });

      it('asks once, under a fill that worked, whether it did what was expected', async () => {
        render(
          <QuickSeedFlow
            quickSeed={{
              ...results,
              executionResult: { ...mockExecutionResult, operationId: 'op-worked' },
            }}
            orgs={mockOrgs}
          />,
        );
        await vi.waitFor(() => expect(posted('report:review:claim')).toHaveLength(1));
        expect(screen.queryByTestId('quick-seed-result-review')).toBeNull();

        const [asked] = posted('report:review:claim') as unknown as Array<{ id: string }>;
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                id: 'resp-claim',
                type: 'report:review:claim:response',
                timestamp: Date.now(),
                correlationId: asked.id,
                payload: { offer: true },
              },
            }),
          );
        });
        const line = await screen.findByTestId('quick-seed-result-review');
        expect(line.textContent).toContain(en.report.expected.question);
        // No opens the bug form, filled with what the run's report may say.
        const no = screen.getByTestId('quick-seed-result-review-no');
        const query = new URL(no.getAttribute('href') ?? '').searchParams;
        expect(query.get('title')).toBe('[Bug]: Seed run did not do what was expected');
        expect(query.get('module')).toBe('Seed');
        // Yes says where to say so.
        fireEvent.click(screen.getByTestId('quick-seed-result-review-yes'));
        expect(screen.getByTestId('quick-seed-result-review-discussions')).toBeDefined();
        expect(screen.getByTestId('quick-seed-result-review-marketplace')).toBeDefined();
      });

      it('asks nothing under a run that did not work, nor under one that wrote nothing', async () => {
        mockPostMessage.mockClear();
        const { unmount } = render(
          <QuickSeedFlow quickSeed={{ ...results, executionResult: partly }} orgs={mockOrgs} />,
        );
        await screen.findByTestId('quick-seed-result-report-link');
        unmount();
        render(
          <QuickSeedFlow
            quickSeed={{
              ...results,
              executionResult: {
                ...mockExecutionResult,
                operationId: 'op-nothing',
                objectResults: [],
                totalRecordsCreated: 0,
              },
            }}
            orgs={mockOrgs}
          />,
        );
        await act(async () => {
          await Promise.resolve();
        });
        expect(posted('report:review:claim')).toEqual([]);
      });
    });
  });

  it('offers to report the run its error ended, with nothing of the error’s words', async () => {
    await import('../../components/ui/RunReport');
    render(
      <QuickSeedFlow
        quickSeed={{
          ...baseQuickSeed,
          phase: 'executing',
          selectedTemplate: mockTemplate,
          selectedOrgId: 'org-1',
          error: 'STORAGE_LIMIT_EXCEEDED: storage limit exceeded for jane.doe@example.com',
        }}
        orgs={mockOrgs}
      />,
    );
    const link = await screen.findByTestId('quick-seed-error-report-link');
    const query = new URL(link.getAttribute('href') ?? '').searchParams;
    expect(query.get('title')).toBe('[Bug]: Seed run failed (STORAGE_LIMIT_EXCEEDED)');
    expect(query.get('orgtype')).toBe('Sandbox');
    expect(link.getAttribute('href')).not.toContain('jane');
  });

  it('shows error banner when error is set', () => {
    const quickSeed: QuickSeedState = {
      ...baseQuickSeed,
      phase: 'confirm',
      selectedTemplate: mockTemplate,
      error: 'Connection failed',
    };

    render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

    expect(screen.getByText('Connection failed')).toBeDefined();
  });

  describe('for the keyboard and a screen reader', () => {
    it('hands the confirmation card its title when the flow opens from the gallery', () => {
      // "Use This" unmounts with the gallery: its focus fell to <body>.
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const title = screen.getByRole('heading', { name: 'Template: Minimal Demo' });
      expect(document.activeElement).toBe(title);
    });

    it('hands the run the focus Start dropped, then the results the focus the run held', () => {
      const confirm: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'confirm',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
      };
      const { rerender } = render(<QuickSeedFlow quickSeed={confirm} orgs={mockOrgs} />);
      screen.getByTestId('btn-quick-seed-start').focus();

      rerender(
        <QuickSeedFlow
          quickSeed={{ ...confirm, phase: 'executing', isRunning: true }}
          orgs={mockOrgs}
        />,
      );
      expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Seeding data...' }));

      rerender(
        <QuickSeedFlow
          quickSeed={{ ...confirm, phase: 'results', executionResult: mockExecutionResult }}
          orgs={mockOrgs}
        />,
      );
      // The sentence of the run, which says how it went.
      expect(document.activeElement).toBe(screen.getByTestId('quick-seed-result-sentence'));
    });

    it('says how the run ended from the results, the execution screen gone with its announcer', async () => {
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'results',
        selectedTemplate: mockTemplate,
        executionResult: mockExecutionResult,
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const status = screen.getByTestId('quick-seed-result-status');
      expect(status.getAttribute('role')).toBe('status');
      expect(status.textContent).toBe('Created 150 records in the org.');
      expect(status.textContent).toBe(screen.getByTestId('quick-seed-result-sentence').textContent);
    });

    it('says a cancelled run stopped, with what it wrote of what it planned', () => {
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'results',
        selectedTemplate: mockTemplate,
        executionResult: {
          ...mockExecutionResult,
          status: 'partial',
          cancelled: true,
          totalRecordsCreated: 20,
        },
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      expect(screen.getByTestId('quick-seed-result-status').textContent).toBe(
        'Stopped after creating 20 of 150 records in the org.',
      );
    });

    it('says a seed its own file stopped stopped, and why, on the screen and out loud, never cancelled', () => {
      const why =
        "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
        'device, write): the call was not sent, nor any after it, and the run stopped there.';
      const quickSeed: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'results',
        selectedTemplate: mockTemplate,
        executionResult: {
          ...mockExecutionResult,
          status: 'partial',
          cancelled: true,
          stoppedByFile: why,
          objectResults: [
            mockExecutionResult.objectResults[1],
            {
              objectApiName: 'Contact',
              recordsCreated: 0,
              recordsFailed: 0,
              createdIds: [],
              errors: [why],
            },
          ],
          totalRecordsCreated: 50,
        },
      };

      render(<QuickSeedFlow quickSeed={quickSeed} orgs={mockOrgs} />);

      const spoken = screen.getByTestId('quick-seed-result-status').textContent;
      expect(spoken).toMatch(/^Stopped after creating 50 of 150 records in the org\./);
      expect(spoken).toContain('Free some disk space, or restore the right to write there.');
      expect(screen.getByTestId('quick-seed-result-sentence').textContent).toBe(
        'Stopped after creating 50 of 150 records in the org.',
      );
      const note = screen.getByTestId('quick-seed-result-stopped-by-file');
      expect(note.textContent).toContain('The seed stopped by itself');
      expect(note.textContent).toContain('ENOSPC');
      // No record was refused: the reason is no refusal of an object.
      expect(screen.queryByTestId('seed-result-refusals')).toBeNull();
      expect(screen.getByTestId('quick-seed-flow').textContent).not.toContain('Cancelled');
    });
  });

  describe('a template refused for what its org has left', () => {
    const PROPOSAL: SeedFitProposal = {
      share: 0.4,
      budget: {
        budgetMB: 0.24,
        remainingMB: 1,
        maxMB: 5,
        share: 0.8,
        roundingMB: 0.5,
        limitedBy: 'storage',
        automationMB: 0,
      },
      objects: [
        { objectApiName: 'Account', before: 50, after: 20 },
        { objectApiName: 'Contact', before: 100, after: 40 },
      ],
      estimateMB: 0.1171875,
    };
    const refused: QuickSeedState = {
      ...baseQuickSeed,
      phase: 'executing',
      selectedTemplate: mockTemplate,
      selectedOrgId: 'org-1',
      error: 'The seed was refused before it wrote anything.',
      fitProposal: PROPOSAL,
    };

    it('shows the counts that fit under the refusal, seeds them, or goes back to set them by hand', () => {
      const seedFitted = vi.fn();
      const seedAgain = vi.fn();
      render(<QuickSeedFlow quickSeed={{ ...refused, seedFitted, seedAgain }} orgs={mockOrgs} />);

      const card = screen.getByRole('region', { name: 'What fits in dev1' });
      expect(within(card).getByTestId('quick-seed-fit-total').textContent).toBe(
        'Records: 60 of 150, about 0.12 MB.',
      );
      fireEvent.click(within(card).getByRole('button', { name: 'Seed these counts' }));
      expect(seedFitted).toHaveBeenCalledTimes(1);
      fireEvent.click(within(card).getByRole('button', { name: 'Change the counts' }));
      expect(seedAgain).toHaveBeenCalledTimes(1);
    });

    it('hands the keyboard to the run again as its counts that fit are seeded, then to why it was refused', () => {
      // The refusal is drawn in place of the run, on the same phase: the
      // button that seeded the counts went, and the focus fell to the page.
      const { rerender } = render(
        <QuickSeedFlow quickSeed={{ ...refused, seedFitted: actStarted }} orgs={mockOrgs} />,
      );
      pressFromTheKeyboard(screen.getByRole('button', { name: 'Seed these counts' }));
      rerender(
        <QuickSeedFlow
          quickSeed={{ ...refused, isRunning: true, error: null, operationId: 'op-1' }}
          orgs={mockOrgs}
        />,
      );
      expect(keyboardOn()).toBe('quick-seed-executing');
      rerender(<QuickSeedFlow quickSeed={refused} orgs={mockOrgs} />);
      expect(keyboardOn()).toBe('quick-seed-error');
    });

    it('shows no proposal while the fitted run is in flight', () => {
      render(
        <QuickSeedFlow
          quickSeed={{ ...refused, isRunning: true, error: null, operationId: 'op-1' }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.queryByTestId('quick-seed-fit')).toBeNull();
    });

    it('says in the results that the counts were fitted, and nothing for a run that was not', () => {
      const results: QuickSeedState = {
        ...baseQuickSeed,
        phase: 'results',
        selectedTemplate: mockTemplate,
        selectedOrgId: 'org-1',
        executionResult: mockExecutionResult,
      };
      const { rerender } = render(
        <QuickSeedFlow
          quickSeed={{
            ...results,
            fitApplied: {
              counts: { Account: 20, Contact: 40 },
              records: 60,
              fit: { share: 0.4, before: 150 },
            },
          }}
          orgs={mockOrgs}
        />,
      );
      expect(screen.getByTestId('quick-seed-result-fitted').textContent).toBe(
        'Counts fitted to the data storage of dev1: 60 of the 150 records the template asked for, 40% of every count.',
      );

      rerender(<QuickSeedFlow quickSeed={results} orgs={mockOrgs} />);
      expect(screen.queryByTestId('quick-seed-result-fitted')).toBeNull();
    });
  });
});
