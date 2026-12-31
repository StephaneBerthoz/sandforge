import { beforeAll, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { SyncExecutionResult, SyncObjectResult } from '@sandforge/shared';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import fr from '../../i18n/locales/fr.json';
import de from '../../i18n/locales/de.json';
import es from '../../i18n/locales/es.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import ja from '../../i18n/locales/ja.json';
import { SyncWrittenLines } from './SyncWrittenLines';
import {
  SyncObjectNotes,
  SyncRunOutcome,
  syncNotesOf,
  syncObjectsShort,
  syncOutcomeSentence,
  writtenOfObject,
} from './SyncOutcome';
import { loadHintWords } from '../../hooks/useHintWords';

/** An object of 100 accounts, all written. */
const ACCOUNT: SyncObjectResult = {
  objectApiName: 'Account',
  operation: 'upsert',
  processed: 100,
  success: 100,
  failed: 0,
  skipped: 0,
  conflictCount: 0,
  errors: [],
};

function runOf(
  objects: readonly SyncObjectResult[],
  more: Partial<SyncExecutionResult> = {},
): SyncExecutionResult {
  const sum = (count: (object: SyncObjectResult) => number) =>
    objects.reduce((total, object) => total + count(object), 0);
  return {
    configId: 'cfg',
    operationId: 'op',
    status: 'success',
    objectResults: [...objects],
    totalProcessed: sum((o) => o.processed),
    totalSuccess: sum((o) => o.success),
    totalFailed: sum((o) => o.failed),
    totalSkipped: sum((o) => o.skipped),
    duration: 1,
    timestamp: '2026-11-17T10:00:01.000Z',
    ...more,
  };
}

/** What a delta read of an object answers, with the deletions it carried. */
const delta = (deleted: number, deleteFailed = 0) => ({
  read: 'delta' as const,
  changed: 0,
  deletionsChecked: true,
  deleted,
  deleteFailed,
});

const nothingDone = { ...ACCOUNT, processed: 0, success: 0 };

/** An object a saved configuration deletes in the target: 50 cases, all deleted. */
const CASES_DELETED: SyncObjectResult = {
  ...ACCOUNT,
  objectApiName: 'Case',
  operation: 'delete',
  processed: 50,
  success: 50,
};

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('SyncRunOutcome', () => {
  it('names what someone set in the records of the run while it went on, under its sentence', () => {
    const { rerender } = render(
      <SyncRunOutcome
        result={runOf([ACCOUNT], {
          valuesSetSince: [
            {
              objectApiName: 'Account',
              field: 'ParentId',
              count: 1,
              recordIds: ['001000000000901AAA'],
            },
          ],
        })}
        org="UAT"
        testId="sync-result"
      >
        {null}
      </SyncRunOutcome>,
    );

    expect(screen.getByTestId('sync-result-set-since-Account-ParentId').textContent).toBe(
      'Account.ParentId — 1 record (001000000000901AAA)',
    );

    rerender(
      <SyncRunOutcome result={runOf([ACCOUNT])} org="UAT" testId="sync-result">
        {null}
      </SyncRunOutcome>,
    );
    expect(screen.queryByTestId('sync-result-set-since')).toBeNull();
  });
});

describe('syncOutcomeSentence', () => {
  it.each<[string, SyncExecutionResult, string]>([
    ['a run that wrote all it sent', runOf([ACCOUNT]), 'Synced 100 records into UAT.'],
    [
      'one the target refused part of',
      runOf([{ ...ACCOUNT, success: 1_198, failed: 2, processed: 1_200 }], { status: 'partial' }),
      'Synced 1,198 of 1,200 records into UAT. 2 records failed.',
    ],
    [
      // Counted as sent, a second run read "Synced 10 of 100".
      'one whose other records an earlier run copied',
      runOf([{ ...ACCOUNT, success: 10, skipped: 90 }]),
      'Synced 10 records into UAT.',
    ],
    [
      'one the target refused whole',
      runOf([{ ...ACCOUNT, success: 0, failed: 100 }], { status: 'failure' }),
      'Nothing was written to UAT. 100 records failed.',
    ],
    [
      // "6 records failed", and advice on records that were only to be sent again.
      'one stopped during its first try',
      runOf(
        [
          {
            ...ACCOUNT,
            success: 0,
            failed: 7,
            processed: 7,
            notSentAgain: {
              records: 6,
              refusal: 'INVALID_CROSS_REFERENCE_KEY: invalid',
              runAgain: 'sets',
            },
          },
        ],
        { status: 'failure', cancelled: true },
      ),
      'Stopped: nothing was written to UAT. 1 record failed. 6 records were not sent again. ' +
        'Run it again to write what is left.',
    ],
    [
      'one stopped during its first try, a call of it never answered',
      runOf(
        [
          {
            ...ACCOUNT,
            success: 1,
            failed: 1,
            processed: 2,
            notSentAgain: { records: 1, refusal: 'INVALID', runAgain: 'setsOnceSettled' },
          },
        ],
        { status: 'partial', cancelled: true },
      ),
      'Stopped after syncing 1 record into UAT. 1 record was not sent again. Run it again to ' +
        'write what is left, once the call that was never answered is settled.',
    ],
    [
      // Run again as it is, it inserts a second time the record it wrote.
      'one stopped during its first try, that the same run would copy again',
      runOf(
        [
          {
            ...ACCOUNT,
            success: 1,
            failed: 1,
            processed: 2,
            notSentAgain: { records: 1, refusal: 'INVALID', runAgain: 'copiesAgain' },
          },
        ],
        { status: 'partial', cancelled: true },
      ),
      'Stopped after syncing 1 record into UAT. 1 record was not sent again. Delete what this ' +
        'run created first, then run it again: as it is, it would copy those records a second time.',
    ],
    [
      'one with nothing to write',
      runOf([{ ...nothingDone, delta: delta(0) }]),
      'Nothing was written to UAT.',
    ],
    [
      // In no total of the result: the run read as one that did nothing.
      'one that only deleted what the source had',
      runOf([{ ...nothingDone, delta: delta(3, 1) }], { status: 'partial' }),
      '3 records deleted from UAT, as in the source. 1 record failed.',
    ],
    [
      // "After syncing 0 records", then "there", which named no org.
      'one a cancel stopped once it had only deleted',
      runOf([{ ...nothingDone, delta: delta(3) }], { status: 'partial', cancelled: true }),
      'Stopped before the end. 3 records deleted from UAT, as in the source.',
    ],
    [
      // Its successes are counted with the others: they read "synced into" the target.
      'one that only deletes',
      runOf([CASES_DELETED]),
      '50 records deleted from UAT.',
    ],
    [
      'one that writes an object and deletes another',
      runOf([ACCOUNT, CASES_DELETED]),
      'Synced 100 records into UAT. 50 records deleted from UAT.',
    ],
    [
      'one the target refused a write and two deletes of',
      runOf(
        [
          { ...ACCOUNT, success: 99, failed: 1 },
          { ...CASES_DELETED, success: 48, failed: 2 },
        ],
        { status: 'partial' },
      ),
      'Synced 99 of 100 records into UAT. 48 records deleted from UAT. 3 records failed.',
    ],
    [
      'one a cancel stopped as it deleted',
      runOf([ACCOUNT, { ...CASES_DELETED, processed: 1, success: 1 }], {
        status: 'partial',
        cancelled: true,
      }),
      'Stopped after syncing 100 records into UAT. 1 record deleted from UAT.',
    ],
    [
      'one that only set lookups an earlier run left owed',
      runOf([
        {
          ...nothingDone,
          lookupsFromEarlierRuns: { set: 4, held: 0, kept: [], fields: ['ReportsToId'] },
        },
      ]),
      'Synced 4 records into UAT.',
    ],
    [
      'one a cancel stopped',
      runOf([ACCOUNT], { status: 'partial', cancelled: true }),
      'Stopped after syncing 100 records into UAT.',
    ],
    [
      // Its first 26 sent of the 35 it had read, it read "after syncing 26 records", and "26/26" under it.
      'one a cancel stopped part way through an object',
      runOf([{ ...ACCOUNT, processed: 26, success: 26, notSent: 9 }], {
        status: 'partial',
        cancelled: true,
      }),
      'Stopped after syncing 26 records into UAT, of the 35 it had read.',
    ],
    [
      // Its error says why; the sentence read as that of a run that went through.
      'one its own file stopped, which nobody cancelled',
      runOf([ACCOUNT], { status: 'partial', stoppedByFile: true, error: 'Stopped before Case.' }),
      'Stopped after syncing 100 records into UAT.',
    ],
    [
      // As above: a session that expired after the first records.
      'one an error ended once it had written',
      runOf([ACCOUNT], { status: 'failure', error: 'The session with UAT expired.' }),
      'Stopped after syncing 100 records into UAT.',
    ],
    [
      'one refused before it wrote',
      runOf([], { status: 'failure', error: 'The session with UAT expired.' }),
      'Nothing was written to UAT.',
    ],
    [
      'one that wrote all it sent, some of which its file could not keep',
      runOf([ACCOUNT], { status: 'partial', error: 'Not all kept.' }),
      'Synced 100 records into UAT.',
    ],
    [
      'one a cancel stopped before it wrote',
      runOf([], { status: 'partial', cancelled: true }),
      'Stopped: nothing was written to UAT.',
    ],
    [
      'one a cancel stopped during a call the target never answered',
      runOf([{ ...nothingDone, failed: 200 }], {
        status: 'partial',
        cancelled: true,
        mayHaveWritten: true,
      }),
      'Stopped: a call to UAT was never answered, and what it wrote there is not known. ' +
        'No other new record was written. 200 records failed.',
    ],
    [
      'one that wrote nothing but, perhaps, what a call never answered did',
      runOf([{ ...nothingDone, failed: 200 }], { status: 'failure', mayHaveWritten: true }),
      'A call to UAT was never answered: what it wrote there is not known. ' +
        'No other new record was written. 200 records failed.',
    ],
  ])('says %s', (_case, result, said) => {
    expect(syncOutcomeSentence(i18n.t, result, 'UAT')).toBe(said);
  });

  it('names no org when the page knows none', () => {
    expect(syncOutcomeSentence(i18n.t, runOf([ACCOUNT]), '')).toBe(
      'Synced 100 records into the target org.',
    );
  });

  it.each(Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja }))(
    'names the org a run only deleted from, in %s',
    (locale, texts) => {
      i18n.addResourceBundle(locale, 'translation', texts, true, true);
      const t = i18n.getFixedT(locale);
      for (const run of [runOf([{ ...nothingDone, delta: delta(3) }]), runOf([CASES_DELETED])]) {
        expect(syncOutcomeSentence(t, run, 'UAT')).toContain('UAT');
      }
    },
  );
});

describe('syncObjectsShort', () => {
  const files = {
    copied: 1,
    versions: 0,
    bytes: 1,
    links: 0,
    unchanged: 0,
    tooLarge: 0,
    pastRunCap: 0,
    external: 0,
    recordNotWritten: 0,
    failed: 0,
  };

  it.each<[string, Partial<SyncObjectResult>, number]>([
    ['whole', {}, 0],
    ['with its files copied', { files }, 0],
    ['linked to a record the target held', { linkedToExisting: { records: 2 } }, 0],
    ['with a file past the largest', { files: { ...files, tooLarge: 1 } }, 1],
    ['with a file kept outside Salesforce', { files: { ...files, external: 1 } }, 1],
    ['without an encrypted field', { encryptedLeftOut: ['SSN__c'] }, 1],
    ['without a field the target refused', { writtenWithoutFields: { rows: 3, fields: [] } }, 1],
    [
      'with a value of the target set only at creation',
      { createOnlyKept: { records: 3, fields: ['OpportunityId'] } },
      1,
    ],
    [
      'without a lookup',
      { lookupsLeftOut: [{ records: 3, fields: ['OwnerId'], reason: 'notInTarget' }] },
      1,
    ],
  ])('counts an object %s', (_case, more, count) => {
    expect(syncObjectsShort(runOf([{ ...ACCOUNT, ...more }]))).toBe(count);
  });

  it('counts an object whose read the bound cut', () => {
    expect(syncObjectsShort(runOf([ACCOUNT], { readCap: 100, cutAtReadCap: ['Account'] }))).toBe(1);
  });
});

describe('SyncRunOutcome', () => {
  it('opens on the sentence, then what the target refused by reason, the next steps, the objects and the totals', () => {
    // What was refused was under each object, below the removal, the check
    // and the rewind.
    render(
      <SyncRunOutcome
        result={runOf(
          [
            ACCOUNT,
            {
              ...ACCOUNT,
              objectApiName: 'Contact',
              success: 97,
              failed: 3,
              refusalsDropped: 1,
              errors: ['DUPLICATE_VALUE: Email', 'DUPLICATE_VALUE: Email'],
            },
          ],
          { status: 'partial' },
        )}
        org="UAT"
        testId="sync-result"
        next={<button type="button">Delete what this run created</button>}
      >
        <p data-testid="objects">Account, Contact</p>
      </SyncRunOutcome>,
    );

    const refusals = screen.getByTestId('sync-result-refusals');
    expect(within(refusals).getByText('Contact')).toBeDefined();
    expect(within(refusals).queryByText('Account')).toBeNull();
    expect(within(refusals).getByTestId('sync-result-error-group-Contact-0').textContent).toContain(
      '2 × DUPLICATE_VALUE',
    );
    expect(within(refusals).getByTestId('sync-result-errors-listed-Contact')).toBeDefined();

    const inOrder = [
      screen.getByRole('heading', {
        name: 'Synced 197 of 200 records into UAT. 3 records failed.',
      }),
      refusals,
      screen.getByTestId('sync-result-next'),
      screen.getByTestId('objects'),
      screen.getByTestId('sync-result-summary'),
    ];
    for (const [index, part] of inOrder.slice(1).entries()) {
      expect(
        inOrder[index]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('says in the language of the panel the note of a run listed with what its object was refused', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <SyncRunOutcome
          result={runOf([
            {
              ...ACCOUNT,
              success: 99,
              failed: 1,
              errors: [
                'DUPLICATE_VALUE: Email',
                'The watermark could not be saved, so the next run reads from the previous one: ' +
                  'ENOSPC: no space left on device, write',
              ],
            },
          ])}
          org="UAT"
          testId="sync-result"
        >
          <p />
        </SyncRunOutcome>,
      );
      await screen.findAllByText(/Le repère n'a pas pu être enregistré/);
      const refusals = screen.getByTestId('sync-result-refusals').textContent;
      expect(refusals).toContain('ENOSPC: no space left on device, write');
      expect(refusals).not.toContain('could not be saved');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('never draws in the success colour a run whose status is a success and that left something out', () => {
    const { rerender } = render(
      <SyncRunOutcome result={runOf([ACCOUNT])} org="UAT" testId="sync-result">
        <p />
      </SyncRunOutcome>,
    );
    expect(screen.getByTestId('sync-result-header').dataset.tone).toBe('done');
    expect(screen.queryByTestId('sync-result-short')).toBeNull();
    expect(screen.queryByTestId('sync-result-next')).toBeNull();

    rerender(
      <SyncRunOutcome
        result={runOf([{ ...ACCOUNT, encryptedLeftOut: ['SSN__c'] }])}
        org="UAT"
        testId="sync-result"
      >
        <p />
      </SyncRunOutcome>,
    );
    expect(screen.getByTestId('sync-result-header').dataset.tone).toBe('short');
    expect(screen.getByTestId('sync-result-short').textContent).toContain(
      '1 object is not whole in the target',
    );
  });

  it.each<[string, SyncExecutionResult, string, string]>([
    [
      'its file stopped, with why and what it never reached',
      runOf([ACCOUNT], {
        status: 'partial',
        stoppedByFile: true,
        error: 'The disk is full, and the run stopped there. Stopped before Contact, Case.',
      }),
      'sync-result-why',
      'The disk is full, and the run stopped there. Stopped before Contact, Case.',
    ],
    [
      'whose file could not keep all it created',
      runOf([ACCOUNT], { status: 'partial', error: 'What it created could not all be kept.' }),
      'sync-result-why',
      'What it created could not all be kept.',
    ],
    [
      "that could not carry the source's deletions",
      runOf(
        [
          ACCOUNT,
          {
            ...ACCOUNT,
            objectApiName: 'Contact',
            delta: { ...delta(0), deletionError: 'The recycle bin could not be read.' },
          },
        ],
        { status: 'partial' },
      ),
      'sync-result-deletions',
      'What the source deleted was not all deleted in UAT: Contact. The notes of each object say why.',
    ],
    [
      'whose status alone says it is short of something',
      runOf([ACCOUNT], { status: 'partial' }),
      'sync-result-status',
      'Partially complete',
    ],
  ])('says under the sentence of a run %s', (_case, result, line, said) => {
    render(
      <SyncRunOutcome result={result} org="UAT" testId="sync-result">
        <p />
      </SyncRunOutcome>,
    );
    const header = screen.getByTestId('sync-result-header');
    expect(header.dataset.tone).toBe('short');
    // The icon that carries the colour is hidden from a screen reader.
    expect(within(header).getByTestId(line).textContent).toBe(said);
    expect(header.querySelectorAll('p')).toHaveLength(1);
  });

  it('leaves the notes of an object the target refused nothing of out of the refusals', () => {
    // "3 tracked changes left out" was drawn in red, among the records refused.
    const noted = {
      ...ACCOUNT,
      objectApiName: 'FeedItem',
      skipped: 3,
      errors: ['3 tracked changes left out: the platform writes them itself.'],
    };
    render(
      <SyncRunOutcome result={runOf([ACCOUNT, noted])} org="UAT" testId="sync-result">
        <p />
      </SyncRunOutcome>,
    );
    expect(screen.getByTestId('sync-result-header').dataset.tone).toBe('done');
    expect(screen.queryByTestId('sync-result-refusals')).toBeNull();
  });

  it('lists among the refusals an object whose deletes alone were refused', () => {
    render(
      <SyncRunOutcome
        result={runOf(
          [{ ...ACCOUNT, delta: delta(2, 1), errors: ['DELETE_FAILED: held by an order'] }],
          { status: 'partial' },
        )}
        org="UAT"
        testId="sync-result"
      >
        <p />
      </SyncRunOutcome>,
    );
    expect(within(screen.getByTestId('sync-result-refusals')).getByText('Account')).toBeDefined();
  });

  it('names an object left out of the run, which is then short of it', () => {
    // Its records counted as skipped alone, the run read as whole, in green.
    const leftOut: SyncObjectResult = {
      ...nothingDone,
      objectApiName: 'Contact',
      skipped: 200,
      leftOutWhole: true,
      errors: ['Object is not createable on target org.'],
    };
    render(
      <SyncRunOutcome result={runOf([ACCOUNT, leftOut])} org="UAT" testId="sync-result">
        <p />
      </SyncRunOutcome>,
    );
    expect(screen.getByTestId('sync-result-header').dataset.tone).toBe('short');
    expect(screen.getByTestId('sync-result-left-out').textContent).toBe(
      'Left out of the run, as confirmed before it wrote: Contact. The notes of each object say why.',
    );
    expect(screen.queryByTestId('sync-result-refusals')).toBeNull();
  });

  it('names the objects a run the person cancelled had not come to, which its sentence counts none of', () => {
    const cancelledWith = (error: string): React.JSX.Element => (
      <SyncRunOutcome
        result={runOf([ACCOUNT], { status: 'partial', cancelled: true, error })}
        org="UAT"
        testId="sync-result"
      >
        <p />
      </SyncRunOutcome>
    );
    const { rerender } = render(cancelledWith('Cancelled before Case was synced.'));
    expect(screen.getByTestId('sync-result-sentence').textContent).toBe(
      'Stopped after syncing 100 records into UAT.',
    );
    expect(screen.getByTestId('sync-result-why').textContent).toBe(
      'Cancelled before Case was synced.',
    );
    // Said by the sentence whole, it is not said again.
    rerender(cancelledWith('Cancelled.'));
    expect(screen.queryByTestId('sync-result-why')).toBeNull();
  });

  it('counts an object a stop cut out of all the records read of it', () => {
    expect(writtenOfObject({ ...ACCOUNT, processed: 26, success: 25, notSent: 9 })).toBe('25/35');
    expect(writtenOfObject(ACCOUNT)).toBe('100/100');
  });

  it.each<[string, SyncExecutionResult, string]>([
    [
      'refused whole',
      runOf([{ ...ACCOUNT, success: 0, failed: 100 }], { status: 'failure' }),
      'failed',
    ],
    ['with nothing to write', runOf([{ ...nothingDone, delta: delta(0) }]), 'quiet'],
    ['that only deleted', runOf([{ ...nothingDone, delta: delta(3) }]), 'done'],
    ['of an object it deletes', runOf([CASES_DELETED]), 'done'],
    [
      'whose deletes were all refused',
      runOf([{ ...CASES_DELETED, success: 0, failed: 50 }], { status: 'failure' }),
      'failed',
    ],
  ])('draws a run %s as what it is', (_case, result, tone) => {
    render(
      <SyncRunOutcome result={result} org="UAT" testId="sync-result">
        <p />
      </SyncRunOutcome>,
    );
    expect(screen.getByTestId('sync-result-header').dataset.tone).toBe(tone);
  });

  it('draws no refusal of the records a stop left before they were sent again', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';
    const stopped = {
      ...ACCOUNT,
      success: 0,
      failed: 6,
      processed: 6,
      notSentAgain: { records: 6, refusal, runAgain: 'sets' as const },
    };
    render(
      <SyncRunOutcome
        result={runOf([stopped], { status: 'failure', cancelled: true })}
        org="UAT"
        testId="run"
      >
        <SyncWrittenLines result={stopped} testId="lines" />
      </SyncRunOutcome>,
    );
    expect(screen.queryByTestId('run-refusals')).toBeNull();
    expect(screen.getByTestId('run-summary').textContent).toBe(
      'Total processed: 6Total success: 0Not sent again: 6',
    );
    expect(screen.getByTestId('lines-notSentAgain').textContent).toBe(
      '6 records not sent again: the target refused them as first sent, and the run was stopped ' +
        'before it sent them again without what was refused. Run it again: there is nothing to ' +
        `change first. The target's words: ${refusal}`,
    );
  });
});

describe('SyncObjectNotes', () => {
  const NOTE = '3 tracked changes left out: the platform writes them itself.';

  it('says what a run notes of an object, not as a refusal', async () => {
    render(<SyncObjectNotes result={{ ...ACCOUNT, errors: [NOTE] }} testId="notes" />);
    const notes = await screen.findByTestId('notes');
    expect(notes.textContent).toBe(NOTE);
    expect(notes.querySelector('.text-status-error')).toBeNull();
  });

  it('says a note in the language of the panel, an org in its own words', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <SyncObjectNotes
          result={{
            ...ACCOUNT,
            errors: [
              "The target's automation hit Too many SOQL queries: 101 on a call of 116: sent 58 " +
                'at a time, 3 calls more.',
              'The watermark could not be saved, so the next run reads from the previous one: ' +
                'ENOSPC: no space left on device, write',
              'INVALID_FIELD: No such column',
            ],
          }}
          testId="notes"
        />,
      );
      expect(
        within(await screen.findByTestId('notes')).getAllByRole('listitem')[0].textContent,
      ).toBe(
        "Un déclencheur ou un Flow de l'org a dépassé Too many SOQL queries: 101 sur un appel de " +
          '116 : les enregistrements ont été envoyés par 58 à la fois, 3 appels de plus.',
      );
      expect(screen.getByTestId('notes').textContent).toContain(
        "Le repère n'a pas pu être enregistré, donc la prochaine exécution lit à partir du " +
          'précédent : ENOSPC: no space left on device, write',
      );
      expect(screen.getByTestId('notes').textContent).toContain('INVALID_FIELD: No such column');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('explains a note whose code the panel knows', async () => {
    render(
      <SyncObjectNotes
        result={{
          ...ACCOUNT,
          errors: ['1 file could not be copied: STORAGE_LIMIT_EXCEEDED: storage limit exceeded'],
        }}
        testId="notes"
      />,
    );
    expect(within(await screen.findByTestId('notes')).getByTestId('error-hint')).toBeDefined();
  });

  it.each<[string, Partial<SyncObjectResult>]>([
    ['with nothing to note', {}],
    ['with refusals, listed above', { failed: 1, errors: ['DUPLICATE_VALUE: Email'] }],
    ['with deletes refused, listed above', { delta: delta(0, 1), errors: ['DELETE_FAILED: x'] }],
  ])('draws nothing for an object %s', (_case, more) => {
    const { container } = render(
      <SyncObjectNotes result={{ ...ACCOUNT, ...more }} testId="notes" />,
    );
    expect(container.textContent).toBe('');
    expect(syncNotesOf({ ...ACCOUNT, ...more })).toEqual([]);
  });
});
