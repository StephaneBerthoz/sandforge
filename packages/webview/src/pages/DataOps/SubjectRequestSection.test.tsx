import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import type { MutedAutomation, SubjectSearchResult, SubjectTexts } from '@sandforge/shared';
import {
  SubjectRequestSection,
  erasedHolding,
  holdersFitting,
  selectedRecords,
  withHolders,
} from './SubjectRequestSection';

/* ------------------------------------------------------------------ */
/* Bridge hooks                                                        */
/* ------------------------------------------------------------------ */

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

/**
 * The review and the erasure are two hooks on one channel: the review waits
 * five minutes on the host, the erasure ten — that is what tells them apart here.
 */
let states: Record<string, MutationState>;

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options?: { timeoutMs?: number }) => {
    if (type === 'dataops:dsr:erase') {
      return options?.timeoutMs === 300_000 ? states.review : states.erase;
    }
    return states[type];
  },
}));

/** What the org runs as the erasure writes over the records, as the extension answers a read of it: nothing. */
const NOTHING_FIRES = {
  act: 'masking',
  objects: [{ objectApiName: 'Contact', records: 2 }],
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

/** What `dataops:copies` answers for the org, once the erasure asks. */
let copiesFound: {
  organizationIds: string[];
  copies: Array<{ kind: string; id: string; objects: string[] }>;
  unread: unknown[];
} | null = null;

/** What the page asked of the copies, the last time. */
let copiesAsked: unknown;

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (_type: string, payload: unknown) => {
    copiesAsked = payload;
    return { data: copiesFound, loading: false, error: null, refetch: vi.fn() };
  },
}));

const REQUEST = '5b0a9b8c-1111-4000-8000-000000000000';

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
      counted: 2,
      records: [
        { id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email'] },
        { id: '003000000000002AAA', name: 'Jane Doe', matchedBy: ['Email', 'Phone'] },
      ],
      truncated: false,
      searched: [
        { fieldApiName: 'Email', label: 'Email', kind: 'email' },
        { fieldApiName: 'Phone', label: 'Business Phone', kind: 'phone' },
      ],
    },
    { status: 'skipped', objectApiName: 'Account', label: 'Account' },
  ],
};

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
  copiesFound = null;
});

function section(objects = ['Contact', 'Account'], onLogged = vi.fn()) {
  const view = render(
    <SubjectRequestSection orgId="org-1" orgName="dev1" objects={objects} onLogged={onLogged} />,
  );
  return { ...view, onLogged };
}

describe('SubjectRequestSection', () => {
  it('asks for an inventory first when there is nothing to search in', () => {
    section([]);

    expect(screen.getByTestId('dsr-needs-inventory')).toBeDefined();
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'jane@example.com' },
    });
    expect((screen.getByTestId('dsr-search-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses to search with an identifier that is not one, and says why', () => {
    section();

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'not-an-address' },
    });

    expect(screen.getByText('Enter an email address, such as name@example.com.')).toBeDefined();
    expect((screen.getByTestId('dsr-search-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('searches the inventory’s objects for what was typed, trimmed', () => {
    section();

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: '  jane@example.com ' },
    });
    fireEvent.change(screen.getByLabelText('Phone number'), {
      target: { value: '+33 1 23 45 67 89' },
    });
    fireEvent.click(screen.getByTestId('dsr-search-btn'));

    expect(states['dataops:dsr:search'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      objects: ['Contact', 'Account'],
      email: 'jane@example.com',
      phone: '+33 1 23 45 67 89',
    });
  });

  it('lists what was found, every record ticked for erasure, and says why each matched', () => {
    states['dataops:dsr:search'].data = found;
    const { onLogged } = section();

    expect(screen.getByTestId('dsr-request').textContent).toBe(
      'Request 5b0a9b8c: 2 records found.',
    );
    const contact = screen.getByTestId('dsr-object-Contact');
    expect(contact.textContent).toContain('Email, Phone');
    // Both are Jane Doe: each box is named with its record's Id as well.
    const boxes = [
      screen.getByRole('checkbox', { name: 'Erase Jane Doe (003000000000001AAA)' }),
      screen.getByRole('checkbox', { name: 'Erase Jane Doe (003000000000002AAA)' }),
    ] as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);
    expect(screen.getByTestId('dsr-object-Account').textContent).toBe(
      'Account: no field to look in for what was given.',
    );
    // A search opens the request in the log.
    expect(onLogged).toHaveBeenCalled();
  });

  it('adds a second search to the request the first one opened', () => {
    states['dataops:dsr:search'].data = found;
    section();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Jane Doe' } });
    fireEvent.click(screen.getByTestId('dsr-search-btn'));

    expect(states['dataops:dsr:search'].mutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Jane Doe', requestId: REQUEST }),
    );
  });

  it('exports the request’s records and says where the file went', () => {
    states['dataops:dsr:search'].data = found;
    states['dataops:dsr:export'].data = {
      requestId: REQUEST,
      records: 2,
      saved: { status: 'saved', path: '/home/me/request.json' },
    };
    section();

    fireEvent.click(screen.getByTestId('dsr-export-btn'));

    expect(states['dataops:dsr:export'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      requestId: REQUEST,
    });
    expect(screen.getByTestId('dsr-export-status').textContent).toBe(
      'Saved 2 records to /home/me/request.json.',
    );
  });

  it('reviews the erasure of the records still ticked, in the way picked', () => {
    states['dataops:dsr:search'].data = found;
    section();

    fireEvent.click(screen.getByTestId('dsr-select-003000000000001AAA'));
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    fireEvent.click(screen.getByTestId('dsr-review-btn'));

    expect(states.review.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      requestId: REQUEST,
      mode: 'delete',
      records: [{ objectApiName: 'Contact', ids: ['003000000000002AAA'] }],
      dryRun: true,
    });
  });

  it('takes what keeps a record there with it when asked, and reviews the whole again', () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: true,
      plan: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          related: [],
          uncounted: [],
          blocking: [
            {
              objectApiName: 'Case',
              label: 'Case',
              records: 1,
              how: 'refused',
              holds: 1,
              ids: ['500000000000001AAA'],
            },
          ],
          heldBack: 1,
        },
      ],
    };
    section();
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    states.review.mutate.mockClear();
    fireEvent.click(screen.getByTestId('removal-plan-take-holders'));

    const contacts = {
      objectApiName: 'Contact',
      ids: ['003000000000001AAA', '003000000000002AAA'],
    };
    expect(states.review.mutate).toHaveBeenLastCalledWith({
      orgId: 'org-1',
      requestId: REQUEST,
      mode: 'delete',
      records: [contacts, { objectApiName: 'Case', ids: ['500000000000001AAA'] }],
      dryRun: true,
    });

    // A record unticked since takes back what kept it: the next review asks for the ticked alone.
    fireEvent.click(screen.getByTestId('dsr-select-003000000000002AAA'));
    fireEvent.click(screen.getByTestId('dsr-review-btn'));
    expect(states.review.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
      }),
    );
  });

  it('keeps the keyboard on Review while what keeps a record there is reviewed with it, which goes with the plan', () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: true,
      plan: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          related: [],
          uncounted: [],
          blocking: [
            {
              objectApiName: 'Case',
              label: 'Case',
              records: 1,
              how: 'refused',
              holds: 1,
              ids: ['500000000000001AAA'],
            },
          ],
          heldBack: 1,
        },
      ],
    };
    const { rerender } = section();
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    pressFromTheKeyboard(screen.getByTestId('removal-plan-take-holders'));
    states.review.data = null;
    states.review.loading = true;
    rerender(
      <SubjectRequestSection
        orgId="org-1"
        orgName="dev1"
        objects={['Contact', 'Account']}
        onLogged={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('removal-plan-take-holders')).toBeNull();
    expect(keyboardOn()).toBe('dsr-review-btn');
  });

  it('names each object of an erasure once, whatever it holds twice', () => {
    expect(
      withHolders(
        [{ objectApiName: 'Case', ids: ['a'] }],
        [
          { objectApiName: 'Case', ids: ['a', 'b'] },
          { objectApiName: 'Order', ids: ['c'] },
        ],
      ),
    ).toEqual([
      { objectApiName: 'Case', ids: ['a', 'b'] },
      { objectApiName: 'Order', ids: ['c'] },
    ]);
  });

  describe('past what one erasure takes', () => {
    const idsOf = (prefix: string, count: number): string[] =>
      Array.from({ length: count }, (_, at) => `${prefix}${String(at + 1).padStart(12, '0')}AAA`);

    it.each([
      ['200 records of an object', 150, 50, true],
      ['201 records of an object', 150, 51, false],
    ])('takes %s or not', (_said, ticked, held, fits) => {
      const holders = [{ objectApiName: 'Case', ids: idsOf('501', held) }];
      const fitting = holdersFitting(
        [{ objectApiName: 'Case', ids: idsOf('500', ticked) }],
        holders,
      );
      expect(fitting).toEqual(fits ? holders : []);
    });

    it.each([
      ['10 objects', 9, true],
      ['11 objects', 10, false],
    ])('takes %s or not', (_said, ticked, fits) => {
      const targets = Array.from({ length: ticked }, (_, at) => ({
        objectApiName: `Object${at}__c`,
        ids: idsOf('a01', 1),
      }));
      const holders = [{ objectApiName: 'Entitlement', ids: idsOf('550', 1) }];
      expect(holdersFitting(targets, holders)).toEqual(fits ? holders : []);
    });

    it('counts together what it takes at once, and leaves out what would go past it alone', () => {
      const [cases, orders, more] = [
        { objectApiName: 'Case', ids: idsOf('500', 1) },
        { objectApiName: 'Order', ids: idsOf('801', 1) },
        { objectApiName: 'Contact', ids: idsOf('004', 200) },
      ];
      const targets = Array.from({ length: 8 }, (_, at) => ({
        objectApiName: at === 0 ? 'Contact' : `Object${at}__c`,
        ids: idsOf('003', 1),
      }));
      const last = { objectApiName: 'Asset', ids: idsOf('02i', 1) };
      expect(holdersFitting(targets, [more, cases, orders, last])).toEqual([cases, orders]);
    });

    it('offers what still fits, and sends to Salesforce for the rest', () => {
      const listed = (objectApiName: string, ids: string[]) => ({
        status: 'searched' as const,
        objectApiName,
        label: objectApiName,
        counted: ids.length,
        records: ids.map((id) => ({ id, name: 'Jane Doe', matchedBy: ['Email'] })),
        truncated: false,
        searched: [],
      });
      const [accounts, cases] = [idsOf('001', 1), idsOf('500', 150)];
      states['dataops:dsr:search'].data = {
        ...found,
        objects: [listed('Account', accounts), listed('Case', cases)],
      };
      const blocker = (objectApiName: string, ids: string[]) => ({
        objectApiName,
        label: objectApiName,
        records: ids.length,
        how: 'refused' as const,
        holds: 1,
        ids,
      });
      const entitlement = blocker('Entitlement', idsOf('550', 1));
      states.review.data = {
        requestId: REQUEST,
        mode: 'delete',
        dryRun: true,
        plan: [
          {
            objectApiName: 'Account',
            label: 'Account',
            records: 1,
            related: [],
            uncounted: [],
            blocking: [blocker('Case', idsOf('501', 100)), entitlement],
            heldBack: 1,
          },
        ],
      };
      section();
      fireEvent.click(screen.getByTestId('dsr-mode-delete'));

      expect(screen.getByTestId('removal-plan-holders').textContent).toContain(
        'One erasure takes at most 200 records of an object, and 10 objects: delete these first ' +
          'in Salesforce, then review again: Case: 100 records.',
      );
      const take = screen.getByTestId('removal-plan-take-holders');
      expect(take.textContent).toBe('Delete this record too, before them');
      states.review.mutate.mockClear();
      fireEvent.click(take);
      // The extension refused the request the button built, in the words of its shape.
      expect(states.review.mutate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          records: [
            { objectApiName: 'Account', ids: accounts },
            { objectApiName: 'Case', ids: cases },
            { objectApiName: 'Entitlement', ids: entitlement.ids },
          ],
        }),
      );
    });
  });

  it('erases only once the plan is shown and the confirmation typed', () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'anonymize',
      dryRun: true,
      plan: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
          kept: [],
        },
      ],
    };
    section();

    expect(screen.getByTestId('removal-plan-fields').textContent).toBe(
      'Overwrites: Email (made up)',
    );
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    expect(states.erase.mutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(states['dataops:automation'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      act: 'masking',
      objects: [{ objectApiName: 'Contact', records: 2 }],
      erasure: true,
    });
    // Confirmed once what the org runs as the records are written was listed.
    expect(states.erase.mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      requestId: REQUEST,
      mode: 'anonymize',
      records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA', '003000000000002AAA'] }],
      dryRun: false,
      acceptAutomation: true,
    });
  });

  it('holds a delete until what the org runs as the records go is read, and names it the erasure', () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: true,
      plan: [{ objectApiName: 'Contact', label: 'Contact', records: 2 }],
    };
    states['dataops:automation'].data = null;
    const { rerender } = section();
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });

    expect(states['dataops:automation'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      act: 'cleanup',
      objects: [{ objectApiName: 'Contact', records: 2 }],
      erasure: true,
    });
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('danger-held').textContent).toContain('Waiting for what dev1 runs');

    // The read lands: a flow before the delete.
    states['dataops:automation'].data = {
      ...NOTHING_FIRES,
      act: 'cleanup',
      steps: { delete: ['Contact'] },
      automation: {
        ...NOTHING_FIRES.automation,
        objects: [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Guard_Delete',
                label: 'Guard Delete',
                timing: 'beforeSave',
                startsOn: 'delete',
                condition: 'read',
                permissions: [],
              },
            ],
            triggers: [],
          },
        ],
      },
    };
    rerender(
      <SubjectRequestSection
        orgId="org-1"
        orgName="dev1"
        objects={['Contact']}
        onLogged={vi.fn()}
      />,
    );

    const listed = screen.getByTestId('dataops-automation-cleanup').textContent ?? '';
    expect(listed).toContain('As the erasure deletes these records, dev1 runs:');
    expect(listed).toContain('Guard Delete');
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(states.erase.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'delete', dryRun: false, acceptAutomation: true }),
    );
  });

  describe('the confirmation of an erasure', () => {
    beforeEach(() => {
      states['dataops:dsr:search'].data = found;
      states.review.data = {
        requestId: REQUEST,
        mode: 'anonymize',
        dryRun: true,
        plan: [
          {
            objectApiName: 'Contact',
            label: 'Contact',
            records: 2,
            fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
            kept: [],
          },
        ],
      };
    });

    it('asks for the org’s name, not the word erase', () => {
      // The word was erase, 消去 in Japanese, typed only through an input method.
      section();
      fireEvent.click(screen.getByTestId('dsr-erase-btn'));

      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'erase' } });
      expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says to delete the backups that still hold the values, never to take one first', () => {
      // It advised "Take a backup first if you may need them", and once the
      // erasure was done the same panel warned that such a backup brings the
      // person back, and offered to delete it.
      section();
      fireEvent.click(screen.getByTestId('dsr-erase-btn'));

      const said = screen.getByRole('dialog').textContent ?? '';
      expect(said).toContain(
        'Any backup of this org on this machine still holds these values: delete it once the erasure is done.',
      );
      expect(said).not.toContain('Take a backup');
    });
  });

  it('reads what fires on the records the dry run says the erasure deletes itself, while its review counts what goes along', () => {
    // A contact's tasks go with it, and the platform runs none of what fires
    // before a task's delete as they go: the dry run counts them in its plan,
    // and names the contacts alone as what the confirmation reads it on.
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: true,
      plan: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          related: [{ objectApiName: 'Task', label: 'Task', records: 3 }],
        },
      ],
      written: [{ objectApiName: 'Contact', records: 2 }],
    };
    section();
    fireEvent.click(screen.getByTestId('dsr-mode-delete'));
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));

    expect(screen.getByTestId('removal-plan-related').textContent).toContain('Task: 3 records');
    expect(states['dataops:automation'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      act: 'cleanup',
      objects: [{ objectApiName: 'Contact', records: 2 }],
      erasure: true,
    });
  });

  it('keeps the keyboard on the line that says the person is being erased until the outcome says how it went', async () => {
    states['dataops:dsr:search'].data = found;
    states.review.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: true,
      plan: [{ objectApiName: 'Contact', label: 'Contact', records: 2 }],
    };
    const panel = () => (
      <SubjectRequestSection
        orgId="org-1"
        orgName="dev1"
        objects={['Contact']}
        onLogged={vi.fn()}
      />
    );
    const { rerender } = render(panel());
    pressFromTheKeyboard(screen.getByTestId('dsr-erase-btn'));
    // Its plan goes with the yes, and the button that asked with it.
    states.review.data = null;
    states.erase.loading = true;
    await confirmFromTheKeyboard('dev1');

    expect(screen.queryByTestId('dsr-plan')).toBeNull();
    expect(keyboardOn()).toBe('dsr-erasing');
    expect(screen.getByTestId('dsr-erasing').textContent).toBe("Erasing this person's records…");

    states.erase.loading = false;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: false,
      plan: [],
      outcome: { status: 'success', done: 2, failed: 0, objects: [], errors: [] },
    };
    rerender(panel());
    expect(screen.queryByTestId('dsr-erasing')).toBeNull();
    expect(keyboardOn()).toBe('removal-outcome');
  });

  describe('the texts that name the person', () => {
    const CASES: SubjectTexts['replaced'][number] = {
      objectApiName: 'Case',
      objectLabel: 'Case',
      fieldApiName: 'Subject',
      fieldLabel: 'Subject',
      records: 3,
    };
    const texts = (more: Partial<SubjectTexts> = {}): SubjectTexts => ({
      asked: false,
      replaced: [CASES],
      left: [{ ...CASES, fieldApiName: 'Description', fieldLabel: 'Description', why: 'readOnly' }],
      unread: [],
      writes: [{ objectApiName: 'Case', records: 3 }],
      ...more,
    });
    const reviewed = (mode: 'anonymize' | 'delete', said: SubjectTexts) => {
      states['dataops:dsr:search'].data = found;
      states.review.data = {
        requestId: REQUEST,
        mode,
        dryRun: true,
        plan: [{ objectApiName: 'Contact', label: 'Contact', records: 2 }],
        written: [{ objectApiName: 'Contact', records: 2 }],
        texts: said,
      };
      section();
      fireEvent.click(screen.getByTestId(`dsr-mode-${mode}`));
    };

    it('names those an erasure in place replaces and those it leaves, before anything is written', () => {
      reviewed('anonymize', texts({ asked: true }));
      expect(screen.getByTestId('dsr-texts-replaced').textContent).toContain(
        'Case, Subject (3 records)',
      );
      expect(screen.getByTestId('dsr-texts-left-readOnly').textContent).toContain(
        'since you may not edit them: Case, Description (3 records)',
      );
      fireEvent.click(screen.getByTestId('dsr-erase-btn'));
      // In place they always go: nothing to ask.
      expect(screen.queryByTestId('dsr-confirm-texts')).toBeNull();
    });

    it('says what a delete leaves in the records that stay, and takes them out once asked', () => {
      reviewed('delete', texts());
      expect(screen.getByTestId('dsr-texts-replaced').textContent).toContain(
        'These records stay in the org, and their texts name the person, or hold an address, a number or a birth date of theirs: Case, Subject (3 records).',
      );
      fireEvent.click(screen.getByTestId('dsr-erase-btn'));
      const box = screen.getByRole('checkbox', {
        name: 'Take the person out of these texts too, before the records are deleted',
      }) as HTMLInputElement;
      expect(box.checked).toBe(false);
      fireEvent.click(box);
      // What the org runs is read again, on the cases too.
      expect(states['dataops:automation'].mutate).toHaveBeenLastCalledWith({
        orgId: 'org-1',
        act: 'cleanup',
        objects: [
          { objectApiName: 'Contact', records: 2 },
          { objectApiName: 'Case', records: 3, writesOver: true },
        ],
        erasure: true,
      });
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(states.erase.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'delete', dryRun: false, replaceTexts: true }),
      );
    });

    it('asks for nothing of them when the box is left as it is', () => {
      reviewed('delete', texts());
      fireEvent.click(screen.getByTestId('dsr-erase-btn'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(states.erase.mutate.mock.calls[0][0]).not.toHaveProperty('replaceTexts');
    });

    it('says what became of them, apart from the records of the person', () => {
      states['dataops:dsr:search'].data = found;
      states.erase.data = {
        requestId: REQUEST,
        mode: 'anonymize',
        dryRun: false,
        plan: [],
        outcome: {
          status: 'success',
          done: 2,
          failed: 0,
          objects: [{ objectApiName: 'Contact', done: 2, failed: 0 }],
          errors: [],
        },
        texts: texts({
          asked: true,
          wrote: { done: 3, failed: 0 },
          unread: [
            { objectApiName: 'Task', objectLabel: 'Task', why: 'many' },
            { objectApiName: 'Note', objectLabel: 'Note', why: 'refused', reason: 'NO_ACCESS' },
          ],
        }),
      };
      section();
      expect(screen.getByTestId('removal-outcome').textContent).toBe('2 records overwritten.');
      const said = screen.getByTestId('dsr-texts-result').textContent ?? '';
      expect(said).toContain('The person was taken out of these texts: Case, Subject (3 records).');
      expect(said).toContain('3 other records had a text written over for it.');
      expect(said).toContain('since you may not edit them: Case, Description (3 records)');
      expect(said).toContain("too many records hang from the person's: Task.");
      expect(said).toContain('Not read, since the org refused: Note (NO_ACCESS).');
    });

    it('names among the copies to look in those of the records whose texts were written over', () => {
      const answer = {
        plan: [],
        outcome: {
          status: 'success' as const,
          done: 1,
          failed: 0,
          objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
          errors: [],
        },
      };
      expect(
        erasedHolding({ ...answer, texts: texts({ wrote: { done: 3, failed: 0 } }) }, [], {}).along,
      ).toEqual(['Case']);
      expect(erasedHolding({ ...answer, texts: texts() }, [], {}).along).toBeUndefined();
    });
  });

  it('shows what the erasure did', () => {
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
        objects: [{ objectApiName: 'Contact', done: 2, failed: 0 }],
        errors: [],
      },
    };
    section();

    expect(screen.getByTestId('removal-outcome').textContent).toBe('2 records deleted.');
  });

  /** What an erasure that muted says it did of the org's automation, as its lease answers it. */
  const MUTED: MutedAutomation = {
    state: 'muted',
    assigned: ['Flow_Bypass'],
    held: [],
    permissions: ['Skip_Flows'],
    silenced: [
      { objectApiName: 'Contact', kind: 'flow', name: 'Notify Owner', permission: 'Skip_Flows' },
    ],
    stillRan: [],
    released: true,
    takenBack: ['Flow_Bypass'],
  };

  it('shows what the erasure muted: what it assigned, kept quiet and took back', () => {
    // The page said how many records were erased, and nothing of the set the
    // erasure had assigned to the user it wrote as.
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'anonymize',
      dryRun: false,
      plan: [],
      outcome: {
        status: 'success',
        done: 2,
        failed: 0,
        objects: [{ objectApiName: 'Contact', done: 2, failed: 0 }],
        errors: [],
      },
      mutedAutomation: MUTED,
    };
    section();

    expect(screen.getByTestId('dsr-erase-muted-said').textContent).toBe(
      'Flow_Bypass was assigned to the user the run wrote as in dev1, for the run alone.',
    );
    expect(screen.getByTestId('dsr-erase-muted-released').textContent).toBe(
      'Taken back as the run ended: Flow_Bypass.',
    );
    expect(screen.getByTestId('dsr-erase-muted-silenced-Contact').textContent).toContain(
      'Notify Owner',
    );
  });

  it('shows, beside the failure of an erasure cancelled half way, what its mute did', () => {
    states['dataops:dsr:search'].data = found;
    states.erase.requestId = 'req-erase';
    states.erase.error = 'Cancelled: 1 record(s) overwritten before the cancel.';
    section();
    expect(screen.queryByTestId('dsr-erase-muted')).toBeNull();

    // Another request's failure says nothing of this erasure.
    const failure = (correlationId: string): void =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: `err-${correlationId}`,
              type: 'dataops:error',
              timestamp: Date.now(),
              correlationId,
              payload: { message: 'Cancelled', code: 'RUN_CANCELLED', mutedAutomation: MUTED },
            },
          }),
        );
      });
    failure('req-other');
    expect(screen.queryByTestId('dsr-erase-muted')).toBeNull();

    failure('req-erase');
    expect(screen.getByTestId('dsr-erase-error').textContent).toContain('Cancelled: 1 record');
    expect(screen.getByTestId('dsr-erase-muted-released').textContent).toBe(
      'Taken back as the run ended: Flow_Bypass.',
    );
  });

  it('offers, once the erasure is done, to delete the copies that would bring the person back', () => {
    // A backup taken before the erasure still held the person's records, and
    // restoring it brought them back: the page said nothing of it. Then it
    // named the panel's backups alone, and a checkpoint or a snapshot of the
    // command line taken before the erasure held the person all the same.
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'anonymize',
      dryRun: false,
      plan: [],
      outcome: {
        status: 'success',
        done: 2,
        failed: 0,
        objects: [{ objectApiName: 'Contact', done: 2, failed: 0 }],
        errors: [],
      },
    };
    copiesFound = {
      organizationIds: ['00Dxx0000001234EAA'],
      copies: [
        { kind: 'backup', id: 'bk-1', objects: ['Contact'] },
        { kind: 'checkpoint', id: 'ck-20261120-080000-a1b2', objects: ['Contact'] },
        { kind: 'snapshot', id: 'cli-op-1', objects: ['Contact'] },
      ],
      unread: [],
    };
    section();

    expect(screen.getByTestId('dsr-backups-kind-checkpoint').textContent).toBe(
      '1 checkpoint, deleted with the journals of its rewinds',
    );
    expect(screen.getByTestId('dsr-backups-kind-snapshot')).toBeDefined();
    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));
    expect(states['backup:delete'].mutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      operationIds: ['bk-1'],
    });
    expect(states['checkpoint:delete'].mutate).toHaveBeenCalledWith({
      checkpointIds: ['ck-20261120-080000-a1b2'],
    });
  });

  it('asks for the copies that hold the records it erased, by what the search was sent, whatever is typed and ticked since', () => {
    const { rerender } = section();
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'jane@example.com' },
    });
    fireEvent.click(screen.getByTestId('dsr-search-btn'));
    states['dataops:dsr:search'].data = found;
    const plan = [
      {
        objectApiName: 'Contact',
        label: 'Contact',
        records: 1,
        related: [{ objectApiName: 'Task', label: 'Task', records: 3 }],
      },
    ];
    states.review.data = { requestId: REQUEST, mode: 'delete', dryRun: true, plan };
    const again = (): void =>
      rerender(
        <SubjectRequestSection
          orgId="org-1"
          orgName="dev1"
          objects={['Contact', 'Account']}
          onLogged={vi.fn()}
        />,
      );
    again();
    // The homonym is kept in the org.
    fireEvent.click(screen.getByTestId('dsr-select-003000000000002AAA'));
    fireEvent.click(screen.getByTestId('dsr-erase-btn'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    states.erase.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: false,
      plan,
      outcome: {
        status: 'success',
        done: 1,
        failed: 0,
        objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
        errors: [],
      },
    };
    again();
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'other@example.com' },
    });
    fireEvent.click(screen.getByTestId('dsr-select-003000000000002AAA'));

    expect(copiesAsked).toEqual({
      orgId: 'org-1',
      holding: {
        objects: ['Contact'],
        ids: ['003000000000001AAA'],
        along: ['Task'],
        email: 'jane@example.com',
      },
    });
  });

  it('asks for no copy of an object none of whose records were erased', () => {
    expect(
      erasedHolding(
        {
          plan: [],
          outcome: {
            status: 'partial',
            done: 1,
            failed: 1,
            objects: [
              { objectApiName: 'Contact', done: 1, failed: 0 },
              { objectApiName: 'Lead', done: 0, failed: 1 },
            ],
            errors: [],
          },
        },
        [
          { objectApiName: 'Contact', ids: ['003000000000001AAA'] },
          { objectApiName: 'Lead', ids: ['00Q000000000001AAA'] },
        ],
        { name: 'Jane Doe' },
      ),
    ).toEqual({ objects: ['Contact'], ids: ['003000000000001AAA'], name: 'Jane Doe' });
  });

  it('offers nothing of the backups before anything was erased', () => {
    states['dataops:dsr:search'].data = found;
    copiesFound = {
      organizationIds: [],
      copies: [{ kind: 'backup', id: 'bk-1', objects: ['Contact'] }],
      unread: [],
    };
    section();

    expect(screen.queryByTestId('dsr-backups-before')).toBeNull();
  });

  it('offers, once the erasure is done, to delete the checkpoints a rewind would bring the person back from', () => {
    states['dataops:dsr:search'].data = found;
    states.erase.data = {
      requestId: REQUEST,
      mode: 'delete',
      dryRun: false,
      plan: [],
      outcome: {
        status: 'success',
        done: 1,
        failed: 0,
        objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
        errors: [],
      },
    };
    copiesFound = {
      organizationIds: [],
      copies: [
        { kind: 'checkpoint', id: 'ck-1', objects: ['Contact'] },
        { kind: 'checkpoint', id: 'ck-2', objects: ['Contact'] },
      ],
      unread: [],
    };
    section();

    fireEvent.click(screen.getByTestId('dsr-backups-delete'));
    fireEvent.click(screen.getByTestId('dsr-backups-delete-confirm'));
    expect(states['checkpoint:delete'].mutate).toHaveBeenCalledWith({
      checkpointIds: ['ck-1', 'ck-2'],
    });
    expect(states['backup:delete'].mutate).not.toHaveBeenCalled();
  });

  it('says when more records matched than the ones it can act on', () => {
    states['dataops:dsr:search'].data = {
      ...found,
      objects: [
        {
          ...found.objects[0],
          counted: 350,
          truncated: true,
        } as SubjectSearchResult['objects'][number],
      ],
    };
    section();

    expect(screen.getByTestId('dsr-object-truncated').textContent).toContain('350');
  });

  it('names the records to erase per object, from what is ticked', () => {
    expect(
      selectedRecords(
        found.objects,
        new Set(['Contact:003000000000002AAA', 'Lead:00Q000000000001AAA']),
      ),
    ).toEqual([{ objectApiName: 'Contact', ids: ['003000000000002AAA'] }]);
  });

  it('says to the page when its erasure is under way, a review being none', () => {
    const onActChange = vi.fn();
    const view = () => (
      <SubjectRequestSection
        orgId="org-1"
        orgName="dev1"
        objects={['Contact']}
        onLogged={vi.fn()}
        onActChange={onActChange}
      />
    );
    states.review.loading = true;
    const { rerender } = render(view());
    expect(onActChange.mock.calls).toEqual([[false]]);

    states.erase.loading = true;
    rerender(view());
    expect(onActChange.mock.calls).toEqual([[false], [true]]);
  });
});
