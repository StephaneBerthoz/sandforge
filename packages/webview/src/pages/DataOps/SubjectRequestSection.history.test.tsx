import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { SubjectSearchResult } from '@sandforge/shared';
import { SubjectRequestSection } from './SubjectRequestSection';

/**
 * An erasure in place and field history: what the history keeps of the
 * fields it overwrites, said in its review and where it is confirmed, with
 * the box that deletes it once written; and what it deleted.
 */

interface MutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  reset: ReturnType<typeof vi.fn>;
  requestId: string | null;
}

const idle = (): MutationState => ({
  mutate: vi.fn(),
  data: null,
  loading: false,
  error: null,
  reset: vi.fn(),
  requestId: null,
});

let states: Record<string, MutationState>;

// The review and the erasure are two hooks on one channel, told apart by how long they wait.
vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options?: { timeoutMs?: number }) => {
    if (type === 'dataops:dsr:erase') {
      return options?.timeoutMs === 300_000 ? states.review : states.erase;
    }
    return states[type];
  },
}));
vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => ({ data: null, loading: false, error: null, refetch: vi.fn() }),
}));

const REQUEST = '5b0a9b8c-1111-4000-8000-000000000000';
const JANE = '003000000000001AAA';

const found: SubjectSearchResult = {
  requestId: REQUEST,
  orgId: 'org-1',
  searchedAt: '2026-09-23T10:00:00.000Z',
  limit: 200,
  objects: [
    {
      status: 'searched',
      objectApiName: 'Contact',
      label: 'Contact',
      counted: 1,
      records: [{ id: JANE, name: 'Jane Doe', matchedBy: ['Email'] }],
      truncated: false,
      searched: [{ fieldApiName: 'Email', label: 'Email', kind: 'email' }],
    },
  ],
};

/** What the org runs as the erasure writes over the records: nothing. */
const NOTHING_FIRES = {
  act: 'masking',
  objects: [{ objectApiName: 'Contact', records: 1 }],
  steps: { giveBack: ['Contact'] },
  automation: {
    objectsRead: ['Contact'],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 1,
  },
  lines: [],
  emails: [],
  emailsAsk: false,
  refusals: [],
};

function reviewed(deletable: boolean): void {
  states['dataops:dsr:search'].data = found;
  states.review.data = {
    requestId: REQUEST,
    mode: 'anonymize',
    dryRun: true,
    plan: [
      {
        objectApiName: 'Contact',
        label: 'Contact',
        records: 1,
        fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
        kept: [],
      },
    ],
    history: [
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        rows: 1,
        deletable,
      },
    ],
  };
}

beforeEach(() => {
  states = {
    'dataops:dsr:search': idle(),
    'dataops:dsr:export': idle(),
    review: idle(),
    erase: idle(),
    'backup:delete': idle(),
    'checkpoint:delete': idle(),
    'dataops:automation': { ...idle(), data: NOTHING_FIRES },
  };
});

function section() {
  return render(
    <SubjectRequestSection orgId="org-1" orgName="dev1" objects={['Contact']} onLogged={vi.fn()} />,
  );
}

describe('SubjectRequestSection — field history', () => {
  it('says in the review what the history keeps of the fields the erasure overwrites for the person', () => {
    reviewed(true);
    section();
    expect(screen.getByTestId('dsr-history-Contact').textContent).toContain(
      'its field history (ContactHistory) keeps Email',
    );
  });

  it('deletes the history only once its box is ticked where the erasure is confirmed', () => {
    reviewed(true);
    section();
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    fireEvent.click(screen.getByTestId('dsr-confirm-history-purge'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(states.erase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: false, purgeHistory: true }),
    );
  });

  it('says the posts of the person’s feed, and deletes them, those commented on by their own box', () => {
    reviewed(true);
    const review = states.review.data as { history: unknown[] };
    review.history.push({
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
      ...{ trackedFields: ['LastName'], rows: 2, commented: 1, deletable: true },
    });
    section();
    expect(screen.getByTestId('dsr-history-Contact-feed').textContent).toContain('2 posts');
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    expect(
      screen.getByText(/what this erasure overwrites, and the posts of its feed/),
    ).toBeDefined();
    fireEvent.click(screen.getByTestId('dsr-confirm-history-purge'));
    fireEvent.click(screen.getByTestId('dsr-confirm-history-purge-commented'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(states.erase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ purgeHistory: true, purgeCommentedPosts: true }),
    );
  });

  it('says what other records keep of a person deleted, and deletes it by the box of the confirmation', () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      ...{ requestId: REQUEST, mode: 'delete', dryRun: true },
      plan: [
        { objectApiName: 'Contact', label: 'Contact', records: 1, related: [], uncounted: [] },
      ],
      history: [
        {
          ...{ objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true },
          ...{ trackedFields: ['ContactId'], rows: 2, deletable: true },
        },
      ],
    };
    section();
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    expect(screen.getByTestId('dsr-history-elsewhere-Case').textContent).toContain('2 lines');
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    fireEvent.click(screen.getByTestId('dsr-confirm-history-purge'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(states.erase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'delete', dryRun: false, purgeHistory: true }),
    );
  });

  it('offers no box where the user may not delete the lines, and sends no delete', () => {
    reviewed(false);
    section();
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    expect(screen.queryByTestId('dsr-confirm-history-purge')).toBeNull();
    expect(screen.getByTestId('dsr-confirm-history-not-deletable')).toBeDefined();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(states.erase.mutate.mock.calls[0]?.[0]).not.toHaveProperty('purgeHistory');
  });

  it('says what the erasure deleted of the history', () => {
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'anonymize',
      dryRun: false,
      plan: [],
      outcome: { status: 'success', done: 1, failed: 0, errors: [], objects: [] },
      historyRun: {
        purge: true,
        objects: [
          {
            objectApiName: 'Contact',
            historyObject: 'ContactHistory',
            trackedFields: ['Email'],
            deleted: 2,
            refused: 0,
            left: 0,
          },
        ],
      },
    };
    section();
    expect(screen.getByTestId('dsr-history-result-Contact').textContent).toBe(
      'ContactHistory: 2 deleted, 0 refused by the org, 0 left holding a value',
    );
    expect(screen.getByTestId('dsr-history-result-archive').textContent).toContain(
      'Field Audit Trail, where the org keeps one, holds its own copy',
    );
    expect(screen.queryByTestId('dsr-activities')).toBeNull();
    expect(screen.getByTestId('dsr-approvals').textContent).toContain(
      'Not read: the comments people left on approval steps, which may name this person.',
    );
  });

  it('says nothing of the approvals while nothing was erased', () => {
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'anonymize',
      dryRun: false,
      plan: [],
      outcome: { status: 'failed', done: 0, failed: 1, errors: [], objects: [] },
    };
    section();
    expect(screen.queryByTestId('dsr-approvals')).toBeNull();
  });

  it('says that the history of an activity erased was not read', () => {
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: false,
      plan: [],
      outcome: {
        status: 'success',
        done: 2,
        failed: 0,
        errors: [],
        objects: [
          { objectApiName: 'Contact', done: 1, failed: 0 },
          { objectApiName: 'Task', done: 1, failed: 0 },
        ],
      },
    };
    section();
    expect(screen.getByTestId('dsr-activities').textContent).toContain('it tracks of Task.');
  });
});
