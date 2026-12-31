import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletionStore } from '../../../stores/useRunDeletionStore';
import { useAppStore } from '../../../stores/useAppStore';
import { developerOrg, productionOrg } from '../../Checkpoint/testing/checkpointFixtures';
import { CloneResultsPanel } from './CloneResultsPanel';
import { loadRunNotes } from '../../../utils/useRunNotes';
import type { CloneExecutionResult, CloneObjectResult } from '@sandforge/shared';

// The removal card is the seed's, tested with it: here, which run it is handed.
vi.mock('../SeedRunRemoval', () => ({
  SeedRunRemoval: ({ runId, counted }: { runId: string; counted?: unknown }) => (
    <p data-testid="seed-removal-of" data-counted={JSON.stringify(counted)}>
      {runId}
    </p>
  ),
}));

const mockSuccessResult: CloneExecutionResult = {
  status: 'success',
  totalSourceRecords: 200,
  totalInserted: 200,
  totalFailed: 0,
  durationMs: 12500,
  objectResults: [
    {
      objectApiName: 'Account',
      sourceCount: 50,
      insertedCount: 50,
      failedCount: 0,
      idMappings: [
        { sourceId: '001xx001', targetId: '001yy001' },
        { sourceId: '001xx002', targetId: '001yy002' },
      ],
      errors: [],
    },
    {
      objectApiName: 'Contact',
      sourceCount: 150,
      insertedCount: 150,
      failedCount: 0,
      idMappings: [{ sourceId: '003xx001', targetId: '003yy001' }],
      errors: [],
    },
  ],
};

const mockPartialResult: CloneExecutionResult = {
  status: 'partial',
  totalSourceRecords: 100,
  totalInserted: 80,
  totalFailed: 20,
  durationMs: 8000,
  objectResults: [
    {
      objectApiName: 'Account',
      sourceCount: 50,
      insertedCount: 50,
      failedCount: 0,
      idMappings: [{ sourceId: '001xx001', targetId: '001yy001' }],
      errors: [],
    },
    {
      objectApiName: 'Contact',
      sourceCount: 50,
      insertedCount: 30,
      failedCount: 20,
      idMappings: [{ sourceId: '003xx001', targetId: '003yy001' }],
      errors: [
        { sourceId: '003xx002', message: 'REQUIRED_FIELD_MISSING: LastName' },
        { sourceId: '003xx003', message: 'DUPLICATE_VALUE: Email' },
      ],
    },
  ],
};

/** 30 failures on a single object, no mappings, so only the errors table renders. */
const mockManyErrorsResult: CloneExecutionResult = {
  status: 'failure',
  totalSourceRecords: 30,
  totalInserted: 0,
  totalFailed: 30,
  durationMs: 3000,
  objectResults: [
    {
      objectApiName: 'Contact',
      sourceCount: 30,
      insertedCount: 0,
      failedCount: 30,
      idMappings: [],
      errors: Array.from({ length: 30 }, (_, i) => ({
        sourceId: `003xx${String(i).padStart(3, '0')}`,
        message: `REQUIRED_FIELD_MISSING: LastName #${i}`,
      })),
    },
  ],
};

/** Both tables overflow a page, so each needs its own pagination state. */
const mockBothOverflowResult: CloneExecutionResult = {
  status: 'partial',
  totalSourceRecords: 60,
  totalInserted: 30,
  totalFailed: 30,
  durationMs: 4000,
  objectResults: [
    {
      objectApiName: 'Contact',
      sourceCount: 60,
      insertedCount: 30,
      failedCount: 30,
      idMappings: Array.from({ length: 30 }, (_, i) => ({
        sourceId: `003src${String(i).padStart(3, '0')}`,
        targetId: `003tgt${String(i).padStart(3, '0')}`,
      })),
      errors: Array.from({ length: 30 }, (_, i) => ({
        sourceId: `003err${String(i).padStart(3, '0')}`,
        message: `DUPLICATE_VALUE: Email #${i}`,
      })),
    },
  ],
};

describe('CloneResultsPanel', () => {
  it('names the columns of its Ids in the interface language, and hands its counts to the removal', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <CloneResultsPanel result={{ ...mockPartialResult, runId: 'op-1' }} onDone={vi.fn()} />,
      );
      for (const toggle of screen.getAllByRole('button', { expanded: false })) {
        fireEvent.click(toggle);
      }

      const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
      expect(new Set(headers)).toEqual(
        new Set(['Id dans la source', 'Id dans la cible', 'Erreur']),
      );
      expect(JSON.parse(screen.getByTestId('seed-removal-of').dataset['counted'] ?? '')).toEqual([
        { objectApiName: 'Account', count: 50 },
        { objectApiName: 'Contact', count: 30 },
      ]);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names the checkpoint the clone took with the way to rewind to it, and one it deleted', () => {
    useOrgStore.setState({ orgs: [developerOrg()] });
    const { rerender } = render(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          checkpoint: {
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
          },
        }}
        targetOrgId="org-dev"
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-results-checkpoint-action').textContent).toBe(
      'Rewind to before this run…',
    );

    rerender(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
        }}
        targetOrgId="org-dev"
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-results-checkpoint-deleted')).toBeDefined();
  });

  it('should render success status with counts', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-panel')).toBeDefined();
    expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
      'Created 200 records in the org.',
    );
    expect(screen.getByTestId('clone-result').dataset.outcome).toBe('done');

    const counts = screen.getByTestId('clone-results-counts');
    expect(counts.textContent).toContain('200');
  });

  it('writes the records an object took as it writes those it was sent', () => {
    const account = {
      ...mockSuccessResult.objectResults[0],
      sourceCount: 2000,
      insertedCount: 1500,
    };
    render(
      <CloneResultsPanel
        result={{ ...mockSuccessResult, objectResults: [account] }}
        onDone={vi.fn()}
      />,
    );

    expect(screen.getByText('Account — 1,500/2,000 inserted')).toBeDefined();
  });

  it('opens on one sentence naming the org, then the refusals by reason, the next steps and the objects under them', () => {
    // It opened on a badge and four counts, and what the target refused was
    // at the bottom, one closed line an object.
    useOrgStore.setState({ orgs: [developerOrg()] });
    render(
      <CloneResultsPanel
        result={{
          ...mockPartialResult,
          runId: 'clone-1',
          objectResults: [
            mockPartialResult.objectResults[0],
            {
              ...mockPartialResult.objectResults[1],
              errors: [
                { sourceId: '003xx002', message: 'DUPLICATE_VALUE: Email' },
                { sourceId: '003xx003', message: 'DUPLICATE_VALUE: Email' },
              ],
            },
          ],
        }}
        targetOrgId="org-dev"
        onDone={vi.fn()}
      />,
    );

    const sentence = screen.getByTestId('clone-result-sentence');
    expect(sentence.textContent).toBe(
      `Created 80 of 100 records in ${developerOrg().alias}. 20 records failed.`,
    );
    expect(screen.getByTestId('clone-result').dataset.outcome).toBe('short');
    // Grouped by reason, with how many of the refusals it lists.
    const refusals = screen.getByTestId('clone-result-refusals');
    expect(within(refusals).getByText('Contact')).toBeDefined();
    expect(within(refusals).queryByText('Account')).toBeNull();
    expect(
      within(refusals).getByTestId('clone-result-error-group-Contact-0').textContent,
    ).toContain('2 × DUPLICATE_VALUE');
    expect(within(refusals).getByTestId('clone-result-errors-listed-Contact')).toBeDefined();

    const inOrder = [
      sentence,
      refusals,
      screen.getByTestId('clone-result-next'),
      screen.getByText('Account — 50/50 inserted'),
      screen.getByTestId('clone-results-counts'),
    ];
    for (const [index, part] of inOrder.slice(1).entries()) {
      expect(
        inOrder[index]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('draws a clone whose every record was refused as failed, and one the target already held whole as one that had nothing to create', () => {
    const { rerender } = render(
      <CloneResultsPanel result={mockManyErrorsResult} onDone={vi.fn()} />,
    );
    expect(screen.getByTestId('clone-result-header').dataset.tone).toBe('failed');
    expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
      'Nothing was created in the org. 30 records failed.',
    );

    rerender(
      <CloneResultsPanel
        result={{ ...mockSuccessResult, totalInserted: 0, totalLinked: 200 }}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-result-header').dataset.tone).toBe('quiet');
    expect(screen.getByTestId('clone-results-linked').textContent).toContain('200');
  });

  it.each<[string, Partial<CloneExecutionResult>, Partial<CloneObjectResult>, string]>([
    [
      'a field the target lacks',
      {},
      { fieldsNotInTarget: ['Legacy__c'] },
      'clone-results-fields-not-in-target',
    ],
    [
      'an owner the target lacks',
      {},
      { lookupsNotCarried: [{ field: 'OwnerId', records: 50 }] },
      'clone-results-lookups-not-carried',
    ],
    [
      'a picklist value the target’s list lacks',
      {},
      {
        picklistValuesChanged: [
          {
            objectApiName: 'Account',
            field: 'Tier__c',
            reason: 'not-in-target',
            values: ['Tin'],
            rows: 1,
          },
        ],
      },
      'clone-picklist-values',
    ],
    [
      'a value a list of the target refused',
      {},
      {
        writtenWithoutFields: {
          rows: 1,
          fields: [
            {
              field: 'Rating',
              refusedBy: 'restricted-picklist',
              reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: Lukewarm',
              rows: 1,
            },
          ],
        },
      },
      'clone-results-written-without-Account',
    ],
    [
      'a record left a draft',
      {},
      { statusesLeftDraft: { records: 1, reasons: [] } },
      'clone-results-left-drafts',
    ],
    [
      'a product of an order it activated',
      {},
      { statusesGivenShort: { lacking: 'OrderItem', records: 1, named: [] } },
      'clone-results-given-short',
    ],
    ['an encrypted field', {}, { encryptedLeftOut: ['SSN__c'] }, 'clone-results-encrypted'],
    [
      'a lookup its second pass left empty',
      { secondPass: { owed: 3, filled: 2, samples: [] } },
      {},
      'clone-results-second-pass',
    ],
  ])(
    'never draws a clone that went in without %s in the success colour, and says it under the sentence',
    (_case, ofRun, ofAccount, said) => {
      // Its status is a success all the same: every record went in.
      const [account, contact] = mockSuccessResult.objectResults;
      render(
        <CloneResultsPanel
          result={{
            ...mockSuccessResult,
            ...ofRun,
            objectResults: [{ ...account!, ...ofAccount }, contact!],
          }}
          onDone={vi.fn()}
        />,
      );

      const header = screen.getByTestId('clone-result-header');
      expect(header.dataset.tone).toBe('short');
      expect(within(header).getByTestId(said)).toBeDefined();
    },
  );

  it('counts neither the records linked nor those the platform writes among the ones it was to create', () => {
    render(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          totalInserted: 140,
          totalLinked: 50,
          totalLeftToThePlatform: 10,
        }}
        onDone={vi.fn()}
      />,
    );

    expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
      'Created 140 records in the org.',
    );
  });

  it('says how the clone ended in the language the panel is set to', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<CloneResultsPanel result={mockPartialResult} onDone={vi.fn()} />);

      expect(screen.getByTestId('clone-result-sentence').textContent).toContain(
        fr.seed.results.outcome.failed_other.replace('{{formatted}}', '20'),
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should show duration', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-duration').textContent).toContain('12.5');
  });

  it('should show per-object results in accordion', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    const panel = screen.getByTestId('clone-results-panel');
    expect(panel.textContent).toContain('Account');
    expect(panel.textContent).toContain('Contact');
  });

  it('sets each object apart from its counts with a dash, not two hyphens', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    const panel = screen.getByTestId('clone-results-panel');
    expect(panel.textContent).toContain('Account — 50/50');
    expect(panel.textContent).not.toContain(' -- ');
  });

  it('should show failed count for partial results', () => {
    render(<CloneResultsPanel result={mockPartialResult} onDone={vi.fn()} />);

    const counts = screen.getByTestId('clone-results-counts');
    expect(counts.textContent).toContain('80');
  });

  it('counts the records linked to ones the target already held apart from the inserted ones', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      totalInserted: 150,
      totalLinked: 50,
      objectResults: [
        { ...mockSuccessResult.objectResults[0], insertedCount: 0, linkedCount: 50 },
        mockSuccessResult.objectResults[1],
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    const counts = screen.getByTestId('clone-results-counts');
    expect(counts.textContent).toContain('Inserted: 150');
    expect(screen.getByTestId('clone-results-linked').textContent).toBe('Linked to existing: 50');
  });

  it("says, of an object's rows linked, the contact roles the platform wrote with their opportunity", () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'OpportunityContactRole',
          insertedCount: 0,
          linkedCount: 1,
          writtenByThePlatform: 1,
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-object-written-by-the-platform').textContent).toBe(
      'Written by the platform with their opportunity, for its contact: 1',
    );
  });

  it('says the contact roles the target refused the fields of, and is short of them', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'OpportunityContactRole',
          insertedCount: 0,
          linkedCount: 3,
          writtenByThePlatform: 3,
          rolesRefused: { records: 2, refusal: 'bad value for restricted picklist field' },
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-object-roles-refused').textContent).toBe(
      "Left as the platform wrote them, without the source's fields: 2. The target's words: " +
        'bad value for restricted picklist field',
    );
    expect(screen.getByTestId('clone-result').getAttribute('data-outcome')).toBe('short');
  });

  it('says the relations of events linked without their invitation, and is short of them', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      status: 'partial',
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'EventRelation',
          insertedCount: 0,
          linkedCount: 2,
          linkedWithout: [
            { field: 'IsInvitee', records: 1, why: 'refused', refusal: 'no invitee here' },
          ],
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('linked-without').textContent).toBe(
      '1 EventRelation record linked without IsInvitee: the target org refused the update. ' +
        "The target's words: no invitee here",
    );
    expect(screen.getByTestId('clone-result').getAttribute('data-outcome')).toBe('short');
  });

  it('says what the relations of contacts with their own accounts were given, and is short of a field refused', () => {
    const relations = (without: boolean): CloneExecutionResult => ({
      ...mockSuccessResult,
      status: without ? 'partial' : 'success',
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'AccountContactRelation',
          insertedCount: 0,
          linkedCount: 3,
          directRelations: {
            records: 3,
            given: 2,
            kept: { records: 1, fields: ['IsActive'] },
            ...(without
              ? { without: { records: 1, fields: ['Roles'], refusal: 'bad value for Roles' } }
              : {}),
          },
        },
      ],
    });
    const { unmount } = render(<CloneResultsPanel result={relations(false)} onDone={vi.fn()} />);
    const said = screen.getByTestId('forge-results-direct-relations').textContent;
    expect(said).toContain("given the source's fields they lacked: 2.");
    expect(said).toContain('the target org held the contact before the run');
    unmount();

    render(<CloneResultsPanel result={relations(true)} onDone={vi.fn()} />);
    expect(screen.getByTestId('forge-results-direct-relations').textContent).toContain(
      'without Roles, which the target refused',
    );
  });

  it("says, of a contact's rows linked, those the platform wrote with their person account", () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'Contact',
          insertedCount: 0,
          linkedCount: 2,
          writtenByThePlatform: 2,
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-object-written-by-the-platform').textContent).toBe(
      'Written by the platform with their person account: 2',
    );
  });

  it('says the tasks the platform wrote with their email', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'Task',
          insertedCount: 0,
          linkedCount: 2,
          writtenByThePlatform: 2,
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-object-written-by-the-platform').textContent).toBe(
      'Written by the platform with their email: 2',
    );
  });

  it('says the posts of a feed the platform wrote, and those sent without a look at its own', () => {
    const feed = (over: Partial<CloneExecutionResult['objectResults'][number]>) => ({
      ...mockSuccessResult,
      objectResults: [
        { ...mockSuccessResult.objectResults[0], objectApiName: 'FeedItem', ...over },
      ],
    });
    const { rerender } = render(
      <CloneResultsPanel
        result={feed({ linkedCount: 4, writtenByThePlatform: 4 })}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-object-written-by-the-platform').textContent).toBe(
      'Written by the platform with the record or the email they tell of: 4',
    );
    expect(screen.queryByTestId('clone-object-posts-unread')).toBeNull();

    const postsNotLookedUp = { records: 2, why: 'QUERY_TIMEOUT: too slow' };
    rerender(<CloneResultsPanel result={feed({ postsNotLookedUp })} onDone={vi.fn()} />);
    const text = screen.getByTestId('clone-object-posts-unread').textContent;
    expect(text).toMatch(/^2 /);
    expect(text).toContain('QUERY_TIMEOUT: too slow');
    expect(screen.queryByTestId('clone-object-posts-untied')).toBeNull();

    rerender(<CloneResultsPanel result={feed({ postsNotTied: 2 })} onDone={vi.fn()} />);
    expect(screen.getByTestId('clone-object-posts-untied').textContent).toBe(
      '2 posts of the feed went as read, with the comments left on them, and may stand beside ' +
        'those the platform wrote: which email, comment, activity or article each tells of could ' +
        'not be told.',
    );
  });

  it('shows no linked count for a clone the target held nothing of', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('clone-results-linked')).toBeNull();
  });

  it('counts apart the records left out because the platform writes them, or what they depend on, itself', () => {
    // A tracked change is never sent — the platform refuses one from a copy —
    // and neither inserted nor failed, it would count nowhere else.
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      totalSourceRecords: 203,
      totalLeftToThePlatform: 3,
      objectResults: [
        { ...mockSuccessResult.objectResults[0], sourceCount: 53, leftToThePlatform: 3 },
        mockSuccessResult.objectResults[1],
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-left-to-the-platform').textContent).toBe(
      'Left out (the platform writes them, or what they depend on, itself): 3',
    );
  });

  it('says of events the copies and the series it left out, in words of their own', () => {
    const events = {
      ...mockSuccessResult.objectResults[0],
      objectApiName: 'Event',
      leftToThePlatform: 2,
    };
    render(
      <CloneResultsPanel
        result={{ ...mockSuccessResult, totalLeftToThePlatform: 2, objectResults: [events] }}
        onDone={vi.fn()}
      />,
    );
    if (screen.queryByTestId('clone-object-left-to-the-platform') === null) {
      fireEvent.click(screen.getByRole('button', { name: /Event/ }));
    }

    // Its relations were not cloned: no user is invited, and no copy is made.
    const said =
      'Left out (copies of events in invitees’ calendars, as the clone invited no user in the target, EventRelation not being one of its objects, and series, whose occurrences are written one by one): 2';
    expect(screen.getByTestId('clone-object-left-to-the-platform').textContent).toBe(said);
    expect(screen.getByTestId('clone-results-calendar-left-out').textContent).toBe(said);
    expect(screen.queryByTestId('clone-results-left-to-the-platform')).toBeNull();
  });

  it('counts the copies of events apart from what the platform writes, made when their relations went too', () => {
    const [first] = mockSuccessResult.objectResults;
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      totalLeftToThePlatform: 6,
      objectResults: [
        { ...first, objectApiName: 'Task', leftToThePlatform: 1 },
        { ...first, objectApiName: 'Event', leftToThePlatform: 2 },
        { ...first, objectApiName: 'EventRelation', leftToThePlatform: 3 },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-left-to-the-platform').textContent).toBe(
      'Left out (the platform writes them, or what they depend on, itself): 3',
    );
    expect(screen.getByTestId('clone-results-calendar-left-out').textContent).toBe(
      'Left out (copies of events in invitees’ calendars, as Salesforce makes one for each user invited in the target, and series, whose occurrences are written one by one): 3',
    );
  });

  it('says of an object the relations of emails it could not tie to anybody', () => {
    const relations = {
      ...mockSuccessResult.objectResults[0],
      objectApiName: 'EmailMessageRelation',
      leftToThePlatform: 4,
      emailRelationsUntied: 2,
      emailRelationsWithoutAddress: 1,
    };
    render(
      <CloneResultsPanel
        result={{ ...mockSuccessResult, totalLeftToThePlatform: 4, objectResults: [relations] }}
        onDone={vi.fn()}
      />,
    );
    if (screen.queryByTestId('clone-object-email-relations-untied') === null) {
      fireEvent.click(screen.getByRole('button', { name: /EmailMessageRelation/ }));
    }

    expect(screen.getByTestId('clone-object-email-relations-untied').textContent).toBe(
      'Of them, email relations tied to nobody, no match being found in the target for their contact, lead or user: 2',
    );
    expect(screen.getByTestId('clone-object-email-relations-without-address').textContent).toBe(
      // Not one of them: the platform does not write it.
      'Email relations not written, their email in the target not holding their address, and Salesforce taking no new one on an email already saved: 1. ' +
        "The address was left out of the run or of the dataset, the run's user may not read or write it, or the target held those emails before. " +
        'Put that right, delete those emails from the target, then run again.',
    );
  });

  it('shows no such count for a clone that left nothing to the platform', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('clone-results-left-to-the-platform')).toBeNull();
  });

  it('says how many lookups the second pass filled in', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      secondPass: { owed: 3, filled: 3, samples: [] },
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-second-pass').textContent).toBe(
      'Second pass — lookups filled in once the record they point at was in: 3/3',
    );
  });

  it('says why the second pass could not fill in a lookup', async () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      secondPass: {
        owed: 2,
        filled: 1,
        samples: [
          {
            record: 'Account source=001xx002 target=001yy002 Key_Contact__c=<source 003xx009>',
            messages: [
              "Cycle FK 'Key_Contact__c' could not be resolved — referenced parent (source 003xx009) was not cloned",
            ],
          },
        ],
      },
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    const pass = screen.getByTestId('clone-results-second-pass');
    expect(pass.querySelector('p')?.textContent).toBe(
      'Second pass — lookups filled in once the record they point at was in: 1/2',
    );
    // The words of a run's sentences come after the first results drawn.
    await vi.waitFor(() =>
      expect(pass.querySelector('li')?.textContent).toBe(
        'Account source=001xx002 target=001yy002 Key_Contact__c=<source 003xx009> — ' +
          'The lookup Key_Contact__c stays empty: the record it names (source 003xx009) was not cloned.',
      ),
    );
  });

  it('says in the interface language what the run did of a lookup the target would not lock', async () => {
    const refusal = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      secondPass: {
        owed: 1,
        filled: 0,
        samples: [
          {
            record: 'Account',
            messages: [
              `${refusal} — sent again 3 times, waiting longer each time: the target still could ` +
                'not lock a record the write needed',
            ],
          },
        ],
      },
    };
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    // The words of a run's lines, which the first results drawn fetch, are in.
    await loadRunNotes();
    await i18n.changeLanguage('fr');
    try {
      render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

      const pass = screen.getByTestId('clone-results-second-pass');
      expect(pass.querySelector('li')?.textContent).toBe(
        `Account — ${refusal} — ${fr.common.rowNote.stillLocked_other.replace('{{count}}', '3')}`,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names, per object, the fields left out because the target does not have them', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        { ...mockSuccessResult.objectResults[0], fieldsNotInTarget: ['Legacy__c', 'Region__c'] },
        mockSuccessResult.objectResults[1],
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    const fields = screen.getByTestId('clone-results-fields-not-in-target');
    expect(fields.querySelector('p')?.textContent).toBe(
      'Left out of every record: the target org does not have these fields.',
    );
    expect([...fields.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Account — Legacy__c, Region__c',
    ]);
  });

  it('names, per object, the owners the target holds no user of, which its records went without', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        mockSuccessResult.objectResults[0],
        {
          ...mockSuccessResult.objectResults[1],
          lookupsNotCarried: [{ field: 'OwnerId', records: 3 }],
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    const owners = screen.getByTestId('clone-results-lookups-not-carried');
    expect(owners.querySelector('p')?.textContent).toBe(
      'Written without a user or a queue the target org does not have: the platform filled the field itself, the owner with the user the clone writes as.',
    );
    expect([...owners.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Contact — OwnerId on 3 records',
    ]);
  });

  it('says in the interface language, record by record, why a refused one is linked to none', async () => {
    const refusal = 'DUPLICATES_DETECTED: Use one of these records?';
    const note =
      'Not linked to the record the target names: Phone holds a phone number of the range kept ' +
      "for fiction, which two people may share, and that record does not carry this one's name.";
    const [, contacts] = mockPartialResult.objectResults;
    const result: CloneExecutionResult = {
      ...mockPartialResult,
      objectResults: [
        {
          ...contacts,
          failedCount: 1,
          errors: [{ sourceId: '003xx002', message: `${refusal} ${note}` }],
        },
      ],
    };
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

      const cell = (await screen.findByRole('cell', { name: '003xx002' })).nextElementSibling;
      await waitFor(() => expect(cell?.textContent).toContain("Pas lié à l'enregistrement"));
      expect(cell?.textContent).toContain(refusal);
      expect(cell?.textContent).not.toContain('Not linked');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  describe('the records whose parent did not go in', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });
    const [accounts, contacts] = mockSuccessResult.objectResults;

    it('says them apart from what the target refused, under their object and record by record', async () => {
      // Under the code and the English sentence of the run, a French page read
      // half in English.
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      const parent = {
        objectApiName: 'Account',
        field: 'AccountId',
        sourceId: '001Fk00000AcMeAIAV',
        why: 'refused' as const,
      };
      const held = {
        sourceId: '003Fk00000DoEjOIAV',
        message: 'PARENT_REFUSED: the Account record its AccountId names was refused in this run',
        parent,
      };
      const result: CloneExecutionResult = {
        ...mockPartialResult,
        objectResults: [
          {
            ...mockPartialResult.objectResults[1],
            failedCount: 3,
            errors: [...mockPartialResult.objectResults[1].errors, held],
          },
        ],
      };
      render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

      // The two refusals are all listed: no line says only the first are.
      expect(screen.getByTestId('clone-result-errors-Contact').textContent).toContain(
        'REQUIRED_FIELD_MISSING',
      );
      expect(screen.queryByTestId('clone-result-errors-listed-Contact')).toBeNull();
      expect(screen.getByTestId('clone-result-held-Contact').textContent).toContain(
        "1 enregistrement non envoyé : l'enregistrement Account dont il dépend (AccountId) a été refusé, plus haut.",
      );
      expect(
        screen.getByText(
          "Non envoyé : il dépend de l'enregistrement Account 001Fk00000AcMeAIAV (AccountId), qui n'est pas entré.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/PARENT_REFUSED/)).toBeNull();
    });

    it('counts the lookups written empty as something it is short of', () => {
      const result: CloneExecutionResult = {
        ...mockSuccessResult,
        objectResults: [
          accounts,
          {
            ...contacts,
            lookupsLeftEmpty: [
              { field: 'ReportsToId', records: 2, why: 'notWritten' },
              { field: 'Broker__c', records: 1, why: 'notInTarget' },
            ],
          },
        ],
      };
      render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

      expect(screen.getByTestId('clone-results-lookups-empty-notWritten').textContent).toContain(
        'Contact — ReportsToId on 2 records',
      );
      expect(screen.getByTestId('clone-results-lookups-empty-notInTarget').textContent).toContain(
        'Contact — Broker__c on 1 record',
      );
      expect(screen.getByTestId('clone-result').getAttribute('data-outcome')).toBe('short');
    });

    it('says the records tied to one the target held under the same id, which is no loss', () => {
      const result: CloneExecutionResult = {
        ...mockSuccessResult,
        objectResults: [
          accounts,
          { ...contacts, lookupsUnderSameId: [{ field: 'AccountId', records: 3 }] },
        ],
      };
      render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

      const tied = screen.getByTestId('clone-results-lookups-same-id');
      expect(tied.textContent).toMatch(/already held under the same Id as the source org:/);
      expect(tied.textContent).toContain('Contact — AccountId on 3 records');
      expect(screen.getByTestId('clone-result').getAttribute('data-outcome')).toBe('done');
    });
  });

  it('says which orders stay drafts, with the reason of the target or that the clone was cancelled', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      status: 'partial',
      objectResults: [
        {
          ...mockSuccessResult.objectResults[0],
          objectApiName: 'Contract',
          statusesLeftDraft: { records: 2, reasons: [], cancelled: true },
        },
        {
          ...mockSuccessResult.objectResults[1],
          objectApiName: 'Order',
          statusesLeftDraft: {
            records: 1,
            reasons: ['FAILED_ACTIVATION: An order must have at least one product.'],
          },
        },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    const drafts = screen.getByTestId('clone-results-left-drafts');
    expect([...drafts.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Contract: 2 records stay drafts, without the status they had in the source. Set their status in the target org. The clone was cancelled before this update.',
      'Order: 1 record stays a draft, without the status it had in the source. Set its status in the target org. FAILED_ACTIVATION: An order must have at least one product.',
    ]);
  });

  it('names, per object, the encrypted fields its records went without, read masked by the source user', () => {
    const result: CloneExecutionResult = {
      ...mockSuccessResult,
      objectResults: [
        mockSuccessResult.objectResults[0],
        { ...mockSuccessResult.objectResults[1], encryptedLeftOut: ['SSN__c'] },
      ],
    };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields the user SandForge reads the source org as sees masked, lacking View Encrypted Data. Left out of every record written, rather than copied as masks.',
    );
  });

  it('says why they went without them when the org would not tell whether the source user views them', () => {
    const contact = {
      ...mockSuccessResult.objectResults[1],
      encryptedLeftOut: ['SSN__c'],
      encryptedUnread: 'ECONNRESET',
    };
    const result: CloneExecutionResult = { ...mockSuccessResult, objectResults: [contact] };
    render(<CloneResultsPanel result={result} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-results-encrypted').textContent).toBe(
      'Contact.SSN__c: encrypted fields. Whether the user SandForge reads the source org as has View Encrypted Data could not be read (ECONNRESET): left out of every record written, as they may be masks. Run it again once the org answers.',
    );
  });

  describe('a clone a cancel stopped', () => {
    /** Cancelled once the accounts were in: the contacts were never read. */
    const cancelled: CloneExecutionResult = {
      status: 'partial',
      cancelled: true,
      totalSourceRecords: 16,
      totalInserted: 16,
      totalFailed: 0,
      durationMs: 2100,
      objectResults: [
        { ...mockSuccessResult.objectResults[0], sourceCount: 16, insertedCount: 16 },
      ],
    };

    /** The pass it never ran: three lookups owed, and why they stay empty, as the host words it. */
    const beforeItsSecondPass: CloneExecutionResult = {
      ...cancelled,
      secondPass: {
        owed: 3,
        filled: 0,
        cancelledBefore: true,
        samples: [
          {
            record: 'Account: 3 lookups not sent',
            messages: ['The run was cancelled before they were filled in: they stay empty.'],
          },
        ],
      },
    };

    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('reads as cancelled, not as partially done, and says what it created before it stopped', () => {
      // A cancelled clone showed the badge of one that had run to its end
      // with failures, and nothing said the records it wrote stay in the org.
      render(<CloneResultsPanel result={cancelled} onDone={vi.fn()} />);

      expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
        'Stopped after creating 16 records in the org.',
      );
      expect(screen.getByTestId('clone-results-cancelled').textContent).toBe(
        'The clone was cancelled before it finished. By then it had created 16 records in the target org; they stay there.',
      );
      expect(screen.queryByTestId('clone-results-not-reached')).toBeNull();
    });

    it('counts what it created out of the records it had read, and names the objects it never reached', () => {
      render(
        <CloneResultsPanel
          result={{
            ...cancelled,
            totalSourceRecords: 25,
            objectResults: [{ ...cancelled.objectResults[0], sourceCount: 25 }],
            notReached: ['Contact', 'Case'],
          }}
          onDone={vi.fn()}
        />,
      );

      expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
        'Stopped after creating 16 records in the org, of the 25 it had read.',
      );
      expect(screen.getByTestId('clone-results-not-reached').textContent).toBe(
        'Not reached before the run stopped: Contact, Case.',
      );
    });

    it('names the objects it never got to, and each lookup it left empty with what fills it', () => {
      render(
        <CloneResultsPanel
          result={{
            ...beforeItsSecondPass,
            notReached: ['Contact', 'Case'],
            secondPass: {
              owed: 3,
              filled: 0,
              samples: [],
              cancelledBefore: true,
              leftEmpty: [
                { objectApiName: 'Account', field: 'ParentId', records: 2 },
                { objectApiName: 'Account', field: 'Key_Contact__c', records: 1 },
              ],
            },
          }}
          onDone={vi.fn()}
        />,
      );

      expect(screen.getByTestId('clone-results-not-reached').textContent).toBe(
        'Not reached before the run stopped: Contact, Case.',
      );
      expect(screen.getByTestId('clone-results-lookups-left').textContent).toBe(
        'Left empty: Account.ParentId (2), Account.Key_Contact__c (1). Set them by hand, or ' +
          'delete the records of this clone, then clone again: a second clone beside them would ' +
          'create every record twice.',
      );
    });

    it('says so when it was cancelled before it created any record', () => {
      render(
        <CloneResultsPanel
          result={{ ...cancelled, totalInserted: 0, objectResults: [] }}
          onDone={vi.fn()}
        />,
      );

      expect(screen.getByTestId('clone-results-cancelled').textContent).toBe(
        'The clone was cancelled before it created any record in the target org.',
      );
    });

    it('never says it created none when a call of it was never answered', () => {
      render(
        <CloneResultsPanel
          result={{ ...cancelled, totalInserted: 0, mayHaveWritten: true, objectResults: [] }}
          onDone={vi.fn()}
        />,
      );

      expect(screen.getByTestId('clone-result-sentence').textContent).toContain(
        'Stopped: a call to the org was never answered, and what it wrote there is not known.',
      );
      expect(screen.queryByTestId('clone-results-cancelled')).toBeNull();
    });

    it('reads as stopped, never as cancelled, when its own file stopped it, and says what to do', () => {
      const why = "The run's file could not take the line of a call of Contact (ENOSPC).";
      render(<CloneResultsPanel result={{ ...cancelled, stoppedByFile: why }} onDone={vi.fn()} />);

      expect(screen.getByTestId('clone-result').dataset.outcome).toBe('short');
      expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
        'Stopped after creating 16 records in the org.',
      );
      const said = screen.getByTestId('clone-results-cancelled').textContent;
      expect(said).toContain('its own file, which lists what it creates, could not be written');
      expect(said).toContain(why);
      expect(said).not.toContain('cancelled');
      // Its file cut short, the results name no run: the removal is in History.
      expect(screen.queryByTestId('seed-removal-of')).toBeNull();
      expect(said).toContain(
        'If History on the Seed page lists this clone, delete its records there with “Sweep first” ticked: the sweep counts what it finds of those records, and what it does not delete, you delete by hand. Then run the clone again.',
      );
    });

    it('says what it had left to do stays undone because it stopped, never because it was cancelled, when its own file stopped it', () => {
      render(
        <CloneResultsPanel
          result={{
            ...beforeItsSecondPass,
            stoppedByFile: "The run's file could not take the line of a call of Contact (ENOSPC).",
            objectResults: [
              {
                ...mockSuccessResult.objectResults[0],
                objectApiName: 'Order',
                statusesLeftDraft: { records: 2, reasons: [], cancelled: true },
              },
            ],
          }}
          onDone={vi.fn()}
        />,
      );

      expect(screen.getByTestId('clone-results-second-pass').textContent).toContain(
        'The clone stopped before this pass: the 3 lookups it owed stay empty.',
      );
      expect(screen.getByTestId('clone-results-left-drafts').textContent).toContain(
        'The clone stopped before this update.',
      );
      expect(screen.getByTestId('clone-results-panel').textContent).not.toContain('cancelled');
    });

    it('says the lookups it owed stay empty when the cancel came before its second pass', () => {
      render(<CloneResultsPanel result={beforeItsSecondPass} onDone={vi.fn()} />);

      const pass = screen.getByTestId('clone-results-second-pass');
      expect([...pass.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
        'Second pass — lookups filled in once the record they point at was in: 0/3',
        'The clone was cancelled before this pass: the 3 lookups it owed stay empty.',
      ]);
      // The host's sample says the same, in English only: not listed again.
      expect(pass.querySelector('li')).toBeNull();
    });

    it('says it in the language the panel is set to', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      render(<CloneResultsPanel result={beforeItsSecondPass} onDone={vi.fn()} />);

      expect(screen.getByTestId('clone-result-sentence').textContent).toBe(
        fr.seed.results.outcome.stopped_other
          .replace('{{formatted}}', '16')
          .replace('{{org}}', fr.seed.results.outcome.theOrg),
      );
      expect(screen.getByTestId('clone-results-cancelled').textContent).toBe(
        fr.seed.clone.results.cancelled_other.replace('{{count}}', '16'),
      );
      expect(screen.getByTestId('clone-results-second-pass').textContent).toContain(
        fr.seed.clone.results.secondPassCancelled_other.replace('{{count}}', '3'),
      );
    });

    it('says nothing of a cancel for a clone that ran to its end', () => {
      render(<CloneResultsPanel result={mockPartialResult} onDone={vi.fn()} />);

      expect(screen.queryByTestId('clone-results-cancelled')).toBeNull();
      expect(screen.getByTestId('clone-result-sentence').textContent).not.toContain('Stopped');
    });
  });

  it('says nothing of a second pass or of missing fields when the clone had neither', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('clone-results-second-pass')).toBeNull();
    expect(screen.queryByTestId('clone-results-fields-not-in-target')).toBeNull();
  });

  it('should call onDone when clicking Done button', () => {
    const onDone = vi.fn();
    render(<CloneResultsPanel result={mockSuccessResult} onDone={onDone} />);

    fireEvent.click(screen.getByTestId('clone-results-done'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('should have export mapping button', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.getByTestId('clone-export-mapping')).toBeDefined();
  });

  it('should render errors for failed objects in partial results', () => {
    render(<CloneResultsPanel result={mockPartialResult} onDone={vi.fn()} />);

    const panel = screen.getByTestId('clone-results-panel');
    // The accordion content contains error info for Contact
    expect(panel.textContent).toContain('Contact');
  });

  it('should paginate the errors table instead of rendering every failure', () => {
    render(<CloneResultsPanel result={mockManyErrorsResult} onDone={vi.fn()} />);

    expect(screen.getAllByTestId(/^table-row-/)).toHaveLength(25);
    expect(screen.getByTestId('pagination-summary').textContent).toContain('30');
    expect(screen.getByText('REQUIRED_FIELD_MISSING: LastName #24')).toBeDefined();
    expect(screen.queryByText('REQUIRED_FIELD_MISSING: LastName #25')).toBeNull();
  });

  it('should show the remaining errors on the next page', () => {
    render(<CloneResultsPanel result={mockManyErrorsResult} onDone={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    expect(screen.getAllByTestId(/^table-row-/)).toHaveLength(5);
    expect(screen.getByText('REQUIRED_FIELD_MISSING: LastName #25')).toBeDefined();
    expect(screen.queryByText('REQUIRED_FIELD_MISSING: LastName #24')).toBeNull();
  });

  it('should page the errors table without moving the mappings table', () => {
    render(<CloneResultsPanel result={mockBothOverflowResult} onDone={vi.fn()} />);

    const [mappingsTable, errorsTable] = screen.getAllByTestId('data-table');
    const errorsNext = screen.getAllByRole('button', { name: 'Next page' })[1];
    fireEvent.click(errorsNext);

    expect(within(errorsTable).getByText('DUPLICATE_VALUE: Email #25')).toBeDefined();
    expect(within(mappingsTable).getAllByTestId(/^table-row-/)).toHaveLength(25);
    expect(within(mappingsTable).getByText('003src000')).toBeDefined();
  });

  it('says how many email addresses and phone numbers the clone neutralized, field by field', () => {
    render(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          contactPoints: {
            neutralized: true,
            fields: [
              { objectApiName: 'Contact', field: 'Email', kind: 'email', values: 150 },
              { objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 120 },
            ],
            values: 270,
          },
        }}
        onDone={vi.fn()}
      />,
    );

    const section = screen.getByTestId('forge-results-contact-points');
    expect(within(section).getAllByTestId('forge-results-contact-points-row')).toHaveLength(2);
    expect(section.textContent).toContain('Contact.Email');
    expect(section.textContent).toContain('270');
  });

  it('says the records it wrote in another currency, and how their prices went', () => {
    render(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          objectResults: mockSuccessResult.objectResults.map((object, at) =>
            at > 0
              ? object
              : {
                  ...object,
                  currenciesReplaced: [
                    {
                      objectApiName: object.objectApiName,
                      from: 'GBP',
                      to: 'USD',
                      chosenBy: 'corporate',
                      rows: 3,
                      fields: ['AnnualRevenue'],
                    },
                  ],
                  pricesSettled: [
                    { from: 'GBP', to: 'USD', how: 'replaced', forLines: false, prices: 1 },
                  ],
                  listPricesLeftOut: 2,
                  pricesAtStandard: 2,
                  writtenWithoutFields: {
                    rows: 1,
                    fields: [
                      {
                        field: 'Email',
                        rows: 1,
                        refusedBy: 'invalid-email',
                        reason: 'INVALID_EMAIL_ADDRESS',
                      },
                    ],
                  },
                },
          ),
        }}
        onDone={vi.fn()}
      />,
    );

    expect(screen.getByTestId('clone-list-prices-left-out').textContent).toContain(
      '2 order products go in without the list price that was read',
    );
    expect(screen.getByTestId('clone-list-prices-left-out-standard').textContent).toContain(
      '2 prices that use the standard price go in at the amount the target org holds that one at',
    );
    expect(screen.getByTestId('clone-results-written-without-Account').textContent).toMatch(
      /^Account1 record written again without the fields .*INVALID_EMAIL_ADDRESS$/,
    );
    const said = screen.getByTestId('forge-results-currencies').textContent;
    expect(said).toContain('Written in another currency');
    expect(said).toContain('3 rows in GBP, written in USD');
    expect(screen.getByTestId('results-price-currencies-row').textContent).toContain(
      '1 price in GBP, replaced by',
    );
  });

  it('says nothing of a currency when every record kept its own', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('forge-results-currencies')).toBeNull();
    expect(screen.queryByTestId('results-price-currencies')).toBeNull();
  });

  it('warns when the clone wrote them as the source holds them', () => {
    render(
      <CloneResultsPanel
        result={{
          ...mockSuccessResult,
          contactPoints: { neutralized: false, fields: [], values: 0 },
        }}
        onDone={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-kept')).toBeDefined();
  });

  it('says nothing of them for a result that does not tell', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('forge-results-contact-points')).toBeNull();
  });

  it('offers the removal of what the clone created, by the id the extension kept it under', () => {
    render(
      <CloneResultsPanel
        result={{ ...mockSuccessResult, runId: 'req-clone-3' }}
        onDone={vi.fn()}
      />,
    );

    expect(screen.getByTestId('seed-removal-of').textContent).toBe('req-clone-3');
  });

  it('offers no removal of a clone that created nothing it kept', () => {
    render(<CloneResultsPanel result={mockSuccessResult} onDone={vi.fn()} />);

    expect(screen.queryByTestId('seed-removal-of')).toBeNull();
  });

  describe('Take a checkpoint now', () => {
    beforeEach(() => {
      useOrgStore.setState({ orgs: [developerOrg(), productionOrg()], selectedOrgId: 'org-dev' });
      useAppStore.setState({ currentRoute: 'seed', navigationIntent: null });
    });
    afterEach(() => {
      useOrgStore.setState({ orgs: [], selectedOrgId: null });
    });

    it('offers, above Done, a checkpoint of the org the clone filled, opening its take', () => {
      render(
        <CloneResultsPanel result={mockSuccessResult} targetOrgId="org-dev" onDone={vi.fn()} />,
      );
      const offer = screen.getByTestId('clone-checkpoint-now');
      expect(
        offer.compareDocumentPosition(screen.getByTestId('clone-results-done')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(within(offer).getByRole('button', { name: 'Take a checkpoint now' }));
      expect(useAppStore.getState().navigationIntent).toEqual({
        route: 'checkpoint',
        takeCheckpoint: true,
        targetOrgId: 'org-dev',
      });
    });

    it('offers none of a clone deleted since, and says its records are gone', () => {
      useRunDeletionStore.setState({
        byRun: { 'clone-1': { at: '2026-12-30T10:00:00.000Z', whole: true } },
      });
      render(
        <CloneResultsPanel
          result={{ ...mockSuccessResult, runId: 'clone-1' }}
          targetOrgId="org-dev"
          onDone={vi.fn()}
        />,
      );
      expect(screen.getByTestId('clone-result-deleted').textContent).toContain(
        'The records this run created were deleted on',
      );
      expect(screen.queryByTestId('clone-checkpoint-now')).toBeNull();
      expect(screen.queryByTestId('clone-result-reaction')).toBeNull();
      useRunDeletionStore.setState({ byRun: {} });
    });

    it('offers none after a clone that inserted nothing', () => {
      render(
        <CloneResultsPanel result={mockManyErrorsResult} targetOrgId="org-dev" onDone={vi.fn()} />,
      );
      expect(screen.queryByTestId('clone-checkpoint-now')).toBeNull();
    });

    it('offers none for a production org, which a checkpoint refuses', () => {
      render(
        <CloneResultsPanel result={mockSuccessResult} targetOrgId="org-prod" onDone={vi.fn()} />,
      );
      expect(screen.queryByTestId('clone-checkpoint-now')).toBeNull();
    });
  });

  it('says per object what a limit of the target’s automation cost its records, and nothing of the others', () => {
    const [account, contact] = mockPartialResult.objectResults;
    render(
      <CloneResultsPanel
        result={{
          ...mockPartialResult,
          objectResults: [
            account,
            {
              ...contact,
              limitCost: {
                automation: 'Ledger_Trigger',
                limit: 'Too many SOQL queries',
                from: 50,
                size: 13,
                extraCalls: 4,
                refusedAlone: 20,
                notTried: 0,
                allowed: 500,
              },
            },
          ],
        }}
        onDone={vi.fn()}
      />,
    );

    const note = screen.getByTestId('clone-results-limit-Contact');
    expect(note.textContent).toContain('Contact — ');
    expect(note.textContent).toContain('The run sent them again 13 at a time');
    expect(note.textContent).toContain('20 records stayed refused');
    expect(screen.queryByTestId('clone-results-limit-Account')).toBeNull();
  });

  it('tells what a limit cost the updates of an object apart from what it cost its records', () => {
    const [account] = mockPartialResult.objectResults;
    const cost = {
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 119,
      size: 30,
      extraCalls: 4,
      refusedAlone: 0,
      notTried: 0,
      allowed: 500,
    };
    const { rerender } = render(
      <CloneResultsPanel
        result={{
          ...mockPartialResult,
          objectResults: [{ ...account, limitCostOfUpdates: cost }],
        }}
        onDone={vi.fn()}
      />,
    );

    const note = screen.getByTestId('clone-results-limit-updates-Account');
    expect(note.textContent).toContain('Account — Large updates refused for a Salesforce limit');
    expect(note.textContent).toContain('30 at a time, which took 4 more API requests');
    expect(screen.queryByTestId('clone-results-limit-Account')).toBeNull();

    rerender(
      <CloneResultsPanel
        result={{
          ...mockPartialResult,
          objectResults: [
            { ...account, limitCost: { ...cost, from: 120 }, limitCostOfUpdates: cost },
          ],
        }}
        onDone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-results-limit-Account').textContent).toContain(
      'on a call of 120 records',
    );
    expect(screen.getByTestId('clone-results-limit-updates-Account').textContent).toContain(
      'on a call of 119 records',
    );
  });
});
