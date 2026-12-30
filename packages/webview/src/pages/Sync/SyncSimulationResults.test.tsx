import { beforeAll, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { RunDeliverability, SyncSimulationResult } from '@sandforge/shared';
import { SyncSimulationResults } from './SyncSimulationResults';
import { useAppStore } from '../../stores/useAppStore';
import { loadHintWords } from '../../hooks/useHintWords';

function simulation(overrides: Partial<SyncSimulationResult> = {}): SyncSimulationResult {
  return {
    configId: 'cfg',
    operationId: 'wv-sim',
    direction: 'source_to_target',
    conflictStrategy: 'source_wins',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'upsert',
        read: 12,
        insert: 4,
        update: 7,
        delete: 0,
        skipped: 0,
        refused: 1,
        conflicts: 0,
        conflictFields: [],
        notes: ['1 record(s) carry no value in Ext_Id__c: an upsert matches on it.'],
      },
      {
        objectApiName: 'Contact',
        operation: 'insert',
        read: 3,
        insert: 3,
        update: 0,
        delete: 0,
        skipped: 0,
        refused: 0,
        conflicts: 0,
        conflictFields: [],
        notes: [],
      },
    ],
    duration: 10,
    timestamp: '2026-10-06T00:00:00.000Z',
    ...overrides,
  };
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('SyncSimulationResults', () => {
  it('says the notes of each object in the language of the panel', async () => {
    // The page was in French, and what a run would refuse in English.
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      const [account, contact] = simulation().objects;
      render(
        <SyncSimulationResults
          targetOrg="TGT-DEV"
          simulation={simulation({
            objects: [
              {
                ...account,
                notes: [
                  '1 record(s) carry no Id: an update finds its record by Id, and the target ' +
                    'refuses one without it.',
                  'A note of a later version.',
                ],
              },
              contact,
            ],
          })}
          onRun={vi.fn()}
        />,
      );

      const card = within(screen.getByTestId('sync-simulation-object-Account'));
      expect(
        card.getByText(
          "1 enregistrement n'a pas d'Id : une mise à jour retrouve son enregistrement par " +
            "l'Id, et la cible refuse celui qui n'en a pas.",
        ),
      ).toBeDefined();
      expect(card.getByText('A note of a later version.')).toBeDefined();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says what it found of an object a run matches and never writes', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          matched: [
            {
              objectApiName: 'Pricebook2',
              matchKey: ['Name'],
              named: 3,
              found: 2,
              notFound: 1,
              ambiguous: 0,
              empty: 0,
            },
          ],
          related: [{ objectApiName: 'Contact', records: 3 }],
        })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-matched-only-Pricebook2').textContent).toContain(
      'Of 3 records the lookups name, 2 found in the target.',
    );
    expect(screen.getByTestId('sync-simulation-related-Contact').textContent).toContain('3 found');
  });

  it('says what the checkpoint asked first would hold and cost, and the refusal a run would meet', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          checkpoint: {
            state: 'planned',
            estimate: {
              records: 7_588,
              apiRequests: 43,
              apiRequestsLeft: 14_000,
              seconds: 22,
              bytes: 2_200_000,
            },
            objects: ['Account', 'Contact'],
            added: [{ objectApiName: 'Task', reason: "The target's flow creates Task records." }],
            notHeld: [{ objectApiName: 'FeedItem', reason: 'Chatter posts are never held.' }],
            keepDays: 7,
            refusal: { code: 'DISK', message: 'No room on this machine.' },
          },
        })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-checkpoint-cost').textContent).toContain(
      'A real run would take a checkpoint first: records of Account and Contact, about 7,588, 43 API requests',
    );
    expect(screen.getByTestId('sync-simulation-checkpoint-added-Task')).toBeDefined();
    expect(screen.getByTestId('sync-simulation-checkpoint-not-held-FeedItem')).toBeDefined();
    expect(screen.getByTestId('sync-simulation-checkpoint-refusal').textContent).toBe(
      "A real run would be refused for its checkpoint. This machine's disk has too little room for it.",
    );
  });

  it('says the bound each object is read to, and beside an object whose read it cut that a run copies part of it', () => {
    // The bound was said on a toast as the reads went: the results counted
    // 50 000 accounts read as though the source held no more.
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ readCap: 12, cutAtReadCap: ['Account'] })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-read-cap').textContent).toBe(
      'Each object is read from the source up to 12 records, as ' +
        'sandforge.sync.maxRecordsPerObject sets it (50,000 at most): one holding more is copied ' +
        'in part, and the run says so. To copy part of a larger org that fits the target, use ' +
        'Forge with Depth ALL and Records per object set to A sample that fits the target.',
    );
    expect(screen.getByTestId('sync-simulation-read-cut-Account').textContent).toBe(
      'The read stopped at 12 records, the bound: a run copies part of this object. To copy ' +
        'the rest, raise sandforge.sync.maxRecordsPerObject (50,000 at most), or read it in ' +
        'slices with a filter on CreatedDate, one range per run.',
    );
    expect(screen.queryByTestId('sync-simulation-read-cut-Contact')).toBeNull();
  });

  it('offers no raise of a bound already at the most a run holds', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ readCap: 50_000, cutAtReadCap: ['Contact'] })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-read-cut-Contact').textContent).toBe(
      'The read stopped at 50,000 records, the most a run holds of an object: a run copies ' +
        'part of it. To copy the rest, read it in slices with a filter on CreatedDate, one range ' +
        'per run.',
    );
  });

  it('says what the mute asked with it would assign and lift, nothing assigned', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          mutedAutomation: {
            state: 'planned',
            permissions: ['Skip_Flows'],
            assigned: [],
            held: [],
            silenced: [],
            stillRan: [],
            alsoLifted: [
              {
                objectApiName: 'Account',
                kind: 'validationRule',
                name: 'Email_Format',
                permission: 'Skip_Rules',
                permissionSet: 'Data_Load',
              },
            ],
          },
        })}
        onRun={vi.fn()}
      />,
    );
    const muted = screen.getByTestId('sync-simulation-muted');
    expect(muted.textContent).toContain('Skip_Flows');
    expect(muted.textContent).toContain('Email_Format');
    expect(screen.queryByTestId('sync-simulation-mute-refused')).toBeNull();
  });

  it('says why a run asked to mute would be refused, and that it simulated one that does not', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ muteRefused: 'The user cannot assign permission sets.' })}
        onRun={vi.fn()}
      />,
    );
    expect(screen.getByTestId('sync-simulation-mute-refused').textContent).toBe(
      "The target's automation cannot be muted: a run with it muted would be refused, nothing written, and this simulation is of a run without it. The user cannot assign permission sets.",
    );
    expect(screen.queryByTestId('sync-simulation-muted')).toBeNull();
  });

  it('says nothing of a bound a simulation did not carry', () => {
    render(<SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={vi.fn()} />);

    expect(screen.queryByTestId('sync-simulation-read-cap')).toBeNull();
    expect(screen.queryByTestId('sync-simulation-read-cut-Account')).toBeNull();
  });

  it('says nothing of a checkpoint a simulation was not asked about', () => {
    render(<SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={vi.fn()} />);
    expect(screen.queryByTestId('sync-simulation-checkpoint')).toBeNull();
  });

  it('says what a run would meet before its first write, and what an earlier run copied', () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          objects: [{ ...base.objects[1], read: 5, skipped: 2, alreadyCopied: 2 }],
          writeOrder: { objects: ['Contact'], moved: [], cycles: [] },
          writeCheck: {
            objects: [{ objectApiName: 'Contact', rows: 3 }],
            total: 3,
            alreadyCopied: 2,
            storage: { verdict: 'exceeds', estimateMB: 0.01, maxMB: 5, remainingMB: 0 },
            emails: [],
            verdict: 'refused',
          },
        }}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
      'The run is refused before it writes anything.',
    );
    expect(screen.getByTestId('sync-simulation-copied-Contact').textContent).toBe(
      '2 already copied by an earlier run of this configuration, left as they are.',
    );
  });

  it('opens Compare on the pair it simulated, for an object the target has not', () => {
    useAppStore.setState({ currentRoute: 'sync', navigationIntent: null });
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        pair={{ sourceOrgId: 'org-src', targetOrgId: 'org-tgt' }}
        simulation={{
          ...base,
          writeCheck: {
            objects: [],
            total: 0,
            alreadyCopied: 0,
            storage: { verdict: 'fits', estimateMB: 0, maxMB: 5, remainingMB: 5 },
            emails: [],
            verdict: 'writes',
            unwritable: [{ objectApiName: 'Invoice__c', rows: 8, why: 'notInTarget' }],
          },
        }}
        onRun={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('sync-write-check-open-compare'));

    expect(useAppStore.getState().navigationIntent).toMatchObject({
      route: 'compare',
      compareSourceOrgId: 'org-src',
      compareTargetOrgId: 'org-tgt',
    });
  });

  it('says linked, apart from what an earlier run copied, what it linked to records the target held', () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          anonymization: { fields: {}, saltFingerprint: 'abc', saltSource: 'secretStorage' },
          objects: [
            { ...base.objects[1], read: 5, skipped: 3, alreadyCopied: 2, alreadyLinked: 1 },
          ],
        }}
        onRun={vi.fn()}
      />,
    );

    // A run that anonymizes would leave them with what they hold, and says so.
    expect(screen.getByTestId('sync-simulation-copied-Contact').textContent).toContain(
      '2 already copied by an earlier run of this configuration, left as they are. ' +
        "This run doesn't anonymize them",
    );
    expect(screen.getByTestId('sync-simulation-linked-Contact').textContent).toBe(
      '1 already linked by an earlier run of this configuration to a record the target holds, left as it is.',
    );
  });

  it('names beside an object the encrypted fields a run would leave out, read masked from the source', () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          objects: [{ ...base.objects[1], encryptedLeftOut: ['Tax_Id__c'] }, base.objects[0]],
        }}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-encrypted-Contact').textContent).toContain(
      'Tax_Id__c: encrypted fields the user SandForge reads the source org as sees masked',
    );
    expect(screen.queryByTestId('sync-simulation-encrypted-Account')).toBeNull();
  });

  it('says beside an object why a run would leave them out when the org would not tell whether the source user views them', () => {
    const base = simulation();
    const contact = {
      ...base.objects[1]!,
      encryptedLeftOut: ['Tax_Id__c'],
      encryptedUnread: 'ECONNRESET',
    };
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{ ...base, objects: [contact] }}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-encrypted-Contact').textContent).toBe(
      'Tax_Id__c: encrypted fields. Whether the user SandForge reads the source org as has View Encrypted Data could not be read (ECONNRESET): left out of every record written, as they may be masks. Run it again once the org answers.',
    );
  });

  it('says beside an object the record type the target would give the records a run would create without one, and nothing of an object whose records carry theirs', () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          objects: [
            base.objects[0]!,
            {
              ...base.objects[1]!,
              objectApiName: 'Opportunity',
              recordTypeGiven: {
                objectApiName: 'Opportunity',
                rows: 1,
                why: { masterInSource: 1 },
                predicted: {
                  developerName: 'SFX_Retail',
                  label: 'SFX Retail',
                  basis: 'onlyOneOpen',
                },
              },
            },
          ],
        }}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-record-type-Opportunity').textContent).toBe(
      '1 Opportunity record to create without a record type, on Master in the source: the ' +
        'target org would give it SFX_Retail (SFX Retail), the only other Opportunity record ' +
        "type open to the user SandForge writes as — its describe names Master that user's " +
        'default, yet a record written without one gets this one.',
    );
    expect(screen.queryByTestId('sync-simulation-record-type-Account')).toBeNull();
  });

  it("lists beside an object the target's validation rules, which a simulation cannot evaluate", () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          objects: [
            {
              ...base.objects[0],
              validationRules: [
                { name: 'Type_By_Profile', message: 'One account type for this profile' },
                { name: 'Siret_Format', message: 'SIRET: 14 digits', field: 'Siret__c' },
              ],
            },
            base.objects[1],
          ],
        }}
        onRun={vi.fn()}
      />,
    );

    const rules = screen.getByTestId('sync-simulation-rules-Account');
    expect(rules.textContent).toContain('2 active validation rules of the target');
    expect(rules.textContent).toContain('Type_By_Profile — One account type for this profile');
    expect(rules.textContent).toContain('Siret_Format (Siret__c) — SIRET: 14 digits');
    expect(screen.queryByTestId('sync-simulation-rules-Contact')).toBeNull();
    expect(screen.queryByTestId('sync-simulation-rule-unreachable-Siret_Format')).toBeNull();
  });

  it('says beside a rule that reads an email or a phone the run writes unreachable what the run does if it refuses', () => {
    const base = simulation();
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={{
          ...base,
          objects: [
            {
              ...base.objects[0],
              validationRules: [
                {
                  name: 'Email_Format',
                  message: 'Bad address',
                  field: 'Email__c',
                  readsUnreachable: ['Email__c'],
                },
              ],
            },
            base.objects[1],
          ],
        }}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-rule-unreachable-Email_Format').textContent).toBe(
      'Reads Email__c, which the run writes unreachable: refused, a record goes again with an ' +
        'address under .test or the phone number in another layout of the same fictional ' +
        'number, then without the field, unless the target org requires it.',
    );
  });

  it("says when the target's validation rules could not be listed", () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ validationRulesUnread: 'INSUFFICIENT_ACCESS' })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-rules-unread').textContent).toContain(
      'could not be listed (INSUFFICIENT_ACCESS)',
    );
  });

  it('adds up what the run would do and says that nothing was written', () => {
    render(<SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={vi.fn()} />);

    const summary = screen.getByTestId('sync-simulation-summary');
    expect(summary.textContent).toContain('Simulation — nothing written');
    expect(summary.textContent).toContain('Would insert: 7');
    expect(summary.textContent).toContain('Would update: 7');
    expect(summary.textContent).toContain('Would be refused: 1');
    // A one-way run does not compare, so it has no conflicts to count.
    expect(summary.textContent).not.toContain('In conflict');
    expect(screen.getByText(/Nothing was written/)).toBeDefined();
    // What it really leaves unchecked: since it predicts a required field
    // left empty, it no longer says it does not check required fields.
    const notChecked = screen.getByText(/does not run its validation rules/).textContent ?? '';
    expect(notChecked).toContain('predicts what the target');
    expect(notChecked).toContain('a required field left empty');
    expect(notChecked).toContain('triggers or flows');
    expect(notChecked).toContain('sharing');
    expect(notChecked).not.toMatch(/does not run[^:]*required fields/);
  });

  it('gives each object its own line, with the reasons the counts leave unsaid', () => {
    render(<SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={vi.fn()} />);

    const account = screen.getByTestId('sync-simulation-object-Account');
    expect(account.textContent).toContain('Upsert — 12 records read');
    expect(account.textContent).toContain('Would update: 7');
    expect(within(account).getByText(/carry no value in Ext_Id__c/)).toBeDefined();
    const contact = screen.getByTestId('sync-simulation-object-Contact');
    expect(contact.textContent).toContain('Would insert: 3');
    expect(contact.textContent).not.toContain('Would update');
  });

  it('says another run of the configuration is going on, whose records the counts may miss', () => {
    const { rerender } = render(
      <SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={vi.fn()} />,
    );
    expect(screen.queryByTestId('sync-simulation-running-now')).toBeNull();

    rerender(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          runningNow: { startedAt: '2026-10-06T09:30:00.000Z', from: 'commandLine' },
        })}
        onRun={vi.fn()}
      />,
    );
    expect(screen.getByTestId('sync-simulation-running-now').textContent).toMatch(
      /going on, started on 2026-10-0\d \d\d:\d\d from the command line\. .+ is refused\.$/,
    );
  });

  it('names the conflicts of a bidirectional run and the strategy that settles them', () => {
    const bidirectional = simulation({
      direction: 'bidirectional',
      conflictStrategy: 'target_wins',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          read: 5,
          insert: 0,
          update: 5,
          delete: 0,
          skipped: 0,
          refused: 0,
          conflicts: 2,
          conflictFields: ['Phone', 'Name'],
          notes: [],
        },
      ],
    });

    render(
      <SyncSimulationResults targetOrg="TGT-DEV" simulation={bidirectional} onRun={vi.fn()} />,
    );

    expect(screen.getByTestId('sync-simulation-summary').textContent).toContain('In conflict: 2');
    const account = screen.getByTestId('sync-simulation-object-Account');
    expect(account.textContent).toContain(
      // In the words the first step asks it in.
      "2 records differ from the target on a field the run writes: “Keep the target's values” decides which value is written.",
    );
    expect(account.textContent).toContain('Fields that differ: Phone, Name.');
    expect(screen.queryByTestId('sync-simulation-conflicts-anonymized-Account')).toBeNull();
  });

  it.each([
    ['target_wins', true],
    ['merge', false],
  ] as const)(
    'says when conflicts may come from a changed anonymization, and %s may keep what was in clear: %s',
    (conflictStrategy, said) => {
      render(
        <SyncSimulationResults
          targetOrg="TGT-DEV"
          simulation={simulation({
            direction: 'bidirectional',
            conflictStrategy,
            objects: [
              {
                objectApiName: 'Contact',
                operation: 'upsert',
                read: 5,
                insert: 0,
                update: 5,
                delete: 0,
                skipped: 0,
                refused: 0,
                conflicts: 2,
                conflictFields: ['Codes__c'],
                notes: [],
                delta: {
                  read: 'full',
                  reason: 'anonymization_rule_changed',
                  changed: 5,
                  deleted: 0,
                  deleteFailed: 0,
                  deletionsChecked: false,
                },
              },
            ],
          })}
          onRun={vi.fn()}
        />,
      );

      const line = screen.queryByTestId('sync-simulation-conflicts-anonymized-Contact');
      expect(line !== null).toBe(said);
      if (said) {
        expect(line?.textContent).toContain('personal data perhaps included');
        expect(line?.textContent).toContain("“Overwrite it with the source's values”");
      }
    },
  );

  it('says where a simulation stopped, and that a run would stop there too', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ objects: [], error: 'INVALID_TYPE', failedObject: 'Case' })}
        onRun={vi.fn()}
      />,
    );

    const error = screen.getByTestId('sync-simulation-error');
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toBe(
      'The simulation stopped at Case: INVALID_TYPE. A run would stop there too.',
    );
  });

  it('says a stopped simulation counted nothing, rather than that there is nothing to do', () => {
    // "To insert: 0, To update: 0" above the error read as an org up to date.
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ objects: [], error: 'Nothing was written.' })}
        onRun={vi.fn()}
      />,
    );

    const summary = screen.getByTestId('sync-simulation-summary').textContent;
    expect(summary).toContain('Would insert: not counted');
    expect(summary).toContain('Would update: not counted');
    expect(summary).not.toMatch(/\d/);
    // It names no object when none stopped it, and ends the org's sentence once.
    expect(screen.getByTestId('sync-simulation-error').textContent).toBe(
      'The simulation stopped: Nothing was written. A run would stop there too.',
    );
  });

  it('names the objects a stopped simulation had counted, whose figures are not the whole', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ error: 'INVALID_TYPE', failedObject: 'Case' })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-counted').textContent).toBe(
      'Counted before the simulation stopped: Account, Contact. No other object is in these figures.',
    );
    expect(screen.getByTestId('sync-simulation-summary').textContent).not.toContain('not counted');
  });

  it('says a simulation its button stopped was stopped', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ cancelled: true })}
        onRun={vi.fn()}
      />,
    );

    // In the word of the button that stopped it.
    expect(screen.getByTestId('sync-simulation-summary').textContent).toContain(
      'The simulation was stopped',
    );
  });

  it('says the records a run would update that would keep a value of the target', () => {
    const [account, contact] = simulation().objects;
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          objects: [
            {
              ...account,
              createOnlyKept: { records: 5, fields: ['Master__c'] },
              listPricesLeftOut: 2,
              pricesAtStandard: 2,
            },
            contact,
          ],
        })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-list-prices-Account').textContent).toContain(
      '2 order products go in without the list price that was read',
    );
    expect(
      screen.getByTestId('sync-simulation-list-prices-Account-standard').textContent,
    ).toContain(
      '2 prices that use the standard price go in at the amount the target org holds that one at',
    );

    expect(screen.getByTestId('sync-simulation-create-only-Account').textContent).toContain(
      "5 updated records keep the target org's own value of Master__c",
    );
    expect(screen.queryByTestId('sync-simulation-create-only-Contact')).toBeNull();
  });

  it('runs the sync for real from the findings', () => {
    const onRun = vi.fn();
    render(<SyncSimulationResults targetOrg="TGT-DEV" simulation={simulation()} onRun={onRun} />);

    fireEvent.click(screen.getByTestId('sync-run-after-simulation'));

    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it('says how a delta run would read each object, and counts the deletions it would carry', () => {
    const [account] = simulation().objects;
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          objects: [
            {
              ...account,
              delete: 2,
              delta: {
                read: 'delta',
                since: '2026-10-13T09:00:00.000Z',
                changed: 12,
                deletionsChecked: true,
                deleted: 2,
                deleteFailed: 0,
              },
            },
          ],
        })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-delta-Account').textContent).toMatch(
      /^Delta since 2026-10-13 .* · 12 changed · 2 would be deleted$/,
    );
    expect(screen.getByTestId('sync-simulation-summary').textContent).toContain('Would delete: 2');
    const card = screen.getByTestId('sync-simulation-object-Account');
    expect(within(card).getByText('Would delete:')).toBeDefined();
  });

  it('says the integrations of a sandbox that still name production, which what runs may call', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-UAT"
        simulation={simulation({
          writeCheck: {
            objects: [{ objectApiName: 'Contact', rows: 3 }],
            total: 3,
            alreadyCopied: 0,
            storage: { verdict: 'fits', estimateMB: 0.01, maxMB: 5, remainingMB: 4 },
            emails: [],
            verdict: 'writes',
            endpoints: {
              productionHosts: ['acme.my.salesforce.com', 'login.salesforce.com'],
              found: [
                {
                  source: 'remoteSite',
                  name: 'Prod',
                  url: 'https://acme.my.salesforce.com/',
                  host: 'acme.my.salesforce.com',
                  why: 'myDomain',
                },
              ],
            },
          },
        })}
        onRun={vi.fn()}
      />,
    );

    const line = screen.getByTestId('sync-simulation-endpoints');
    expect(line.textContent).toContain(
      '1 integration of TGT-UAT still names production: what runs as the run writes may call it.',
    );
    expect(line.textContent).toContain(
      "Remote Site Prod: https://acme.my.salesforce.com/ (production's My Domain)",
    );
    // A line of information: the run asks nothing more for it.
    expect(screen.getByTestId('sync-write-check-verdict').textContent).not.toBe(
      'The run asks you before it writes.',
    );
  });

  describe('the emails of what still runs', () => {
    const SENDS: RunDeliverability = {
      reading: { level: 'all' },
      senders: [{ objectApiName: 'Contact', kind: 'flow', name: 'Welcome email', why: 'email' }],
    };
    const simulated = (deliverability?: RunDeliverability): void => {
      render(
        <SyncSimulationResults
          targetOrg="TGT-DEV"
          simulation={simulation({
            writeCheck: {
              objects: [{ objectApiName: 'Contact', rows: 3 }],
              total: 3,
              alreadyCopied: 0,
              storage: { verdict: 'fits', estimateMB: 0.01, maxMB: 5, remainingMB: 4 },
              emails: [],
              verdict: deliverability ? 'asks' : 'writes',
              ...(deliverability ? { deliverability } : {}),
            },
          })}
          onRun={vi.fn()}
        />,
      );
    };

    it('says the target delivers them, who sends, and that the run reads it again', () => {
      simulated(SENDS);

      expect(screen.getByTestId('sync-simulation-deliverability-reading').textContent).toBe(
        'TGT-DEV delivers every email its automation sends (Setup > Deliverability: All email), and what still runs as the run writes may send some: Flow “Welcome email” on Contact.',
      );
      expect(screen.getByTestId('sync-simulation-deliverability-read-again')).toBeDefined();
      expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
        'The run asks you before it writes.',
      );
    });

    it('says an org that withholds them lets nothing out', () => {
      simulated({ ...SENDS, reading: { level: 'withheld' } });

      expect(screen.getByTestId('sync-simulation-deliverability-reading').textContent).toContain(
        'TGT-DEV delivers none of the emails',
      );
      expect(screen.queryByTestId('sync-simulation-deliverability-addresses')).toBeNull();
    });

    it('says why the org would not say, and what of the automation could not be read', () => {
      simulated({
        reading: { unread: 'the read was refused' },
        senders: [],
        sendersUnread: "the target's flows: refused",
      });

      const said = screen.getByTestId('sync-simulation-deliverability-reading').textContent;
      expect(said).toContain('could not be read (the read was refused)');
      expect(said).toContain('may send some: what of its automation could not be read.');
    });

    it('says nothing of them when nothing sends', () => {
      simulated();

      expect(screen.queryByTestId('sync-simulation-deliverability')).toBeNull();
    });
  });
  it('says under a refusal a real run would meet what it means and what to do, by its code', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({
          objects: [],
          error: 'An earlier run of this configuration into this org stopped part way.',
          errorCode: 'SYNC_EARLIER_RUN_OPEN',
        })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.getByTestId('sync-simulation-error-hint').textContent).toContain(
      'with “Sweep first” ticked',
    );
  });

  it('says nothing more under an error that came with no code', () => {
    render(
      <SyncSimulationResults
        targetOrg="TGT-DEV"
        simulation={simulation({ objects: [], error: 'The read of Account failed.' })}
        onRun={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('sync-simulation-error-hint')).toBeNull();
  });
});
