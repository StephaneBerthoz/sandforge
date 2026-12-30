import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  MAX_CHECKPOINT_REFUSED,
  MaskingCheckpointStore,
  maskingFingerprint,
  resumeSaidOf,
  sentValuesDigest,
} from './MaskingCheckpointStore.js';
import type { MaskingCheckpoint, MaskingWritingMark } from './MaskingCheckpointStore.js';
import { askedOfMasking, maskingLineOf } from './maskingLine.js';
import { PersonaRegistry } from '../autopilot/SmartAnonymizer.js';

const RULES: AnonymizationTemplateRule[] = [
  { fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash the email' },
  { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: '', config: { maskKeepLast: 4 } },
];

/** An id shaped as the org gives one, numbered. */
function recordId(n: number): string {
  return `003${String(n).padStart(12, '0')}`;
}

function checkpoint(overrides: Partial<MaskingCheckpoint> = {}): MaskingCheckpoint {
  return {
    id: 'run-1',
    orgId: 'org-1',
    templateId: 'tpl-1',
    fingerprint: maskingFingerprint(RULES, ['Contact']),
    savedAt: '2026-10-09T10:00:00.000Z',
    objects: [
      { objectApiName: 'Contact', done: false, afterId: recordId(2000), refused: [recordId(7)] },
    ],
    ...overrides,
  };
}

describe('maskingFingerprint', () => {
  it('is the same for the same rules and objects', () => {
    expect(maskingFingerprint(RULES, ['Contact'])).toBe(
      maskingFingerprint(
        RULES.map((r) => ({ ...r })),
        ['Contact'],
      ),
    );
  });

  it('changes with a rule’s method, its setting, or the objects, and not with its description', () => {
    const base = maskingFingerprint(RULES, ['Contact']);
    expect(maskingFingerprint([{ ...RULES[0], ruleType: 'fake' }, RULES[1]], ['Contact'])).not.toBe(
      base,
    );
    expect(
      maskingFingerprint([RULES[0], { ...RULES[1], config: { maskKeepLast: 2 } }], ['Contact']),
    ).not.toBe(base);
    expect(maskingFingerprint(RULES, ['Contact', 'Lead'])).not.toBe(base);
    expect(
      maskingFingerprint([{ ...RULES[0], description: 'Other words' }, RULES[1]], ['Contact']),
    ).toBe(base);
  });

  it('changes with the filter a run held its rows to', () => {
    const where = "AccountId = '001000000000001'";
    const base = maskingFingerprint(RULES, ['Contact']);
    expect(maskingFingerprint(RULES, ['Contact'], where)).not.toBe(base);
    expect(maskingFingerprint(RULES, ['Contact'], where)).not.toBe(
      maskingFingerprint(RULES, ['Contact'], "AccountId = '001000000000002'"),
    );
    expect(maskingFingerprint(RULES, ['Contact'], `  ${where} `)).toBe(
      maskingFingerprint(RULES, ['Contact'], where),
    );
  });

  it('stays the one a checkpoint kept before filters has, for a run with none or a blank one', () => {
    const before = createHash('sha256')
      .update(
        JSON.stringify({
          rules: RULES.map((r) => [r.fieldPattern, r.ruleType, r.config ?? null]),
          objects: ['Contact'],
        }),
      )
      .digest('hex');
    expect(maskingFingerprint(RULES, ['Contact'])).toBe(before);
    expect(maskingFingerprint(RULES, ['Contact'], '   ')).toBe(before);
  });
});

describe('sentValuesDigest', () => {
  const sent = { Id: recordId(1), FirstName: 'Ana', Email: 'a1b2@example.invalid' };

  it('is the same for a row read back holding what was sent, whatever the order of the fields', () => {
    const readBack = { Email: 'a1b2@example.invalid', FirstName: 'Ana', Id: recordId(1) };
    expect(sentValuesDigest(readBack, ['Email', 'FirstName'])).toBe(
      sentValuesDigest(sent, ['FirstName', 'Email']),
    );
  });

  it('reads text without its edge spaces, which the org may trim, and a number as text', () => {
    expect(sentValuesDigest({ FirstName: 'Ana ' }, ['FirstName'])).toBe(
      sentValuesDigest({ FirstName: 'Ana' }, ['FirstName']),
    );
    expect(sentValuesDigest({ Age: 41 }, ['Age'])).toBe(sentValuesDigest({ Age: '41' }, ['Age']));
  });

  it('differs for a row that holds another value, or none', () => {
    const digest = sentValuesDigest(sent, ['FirstName', 'Email']);
    expect(sentValuesDigest({ ...sent, FirstName: 'Person 1' }, ['FirstName', 'Email'])).not.toBe(
      digest,
    );
    expect(sentValuesDigest({ ...sent, Email: null }, ['FirstName', 'Email'])).not.toBe(digest);
  });
});

describe('MaskingCheckpointStore', () => {
  let configStore: ConfigStore;
  let checkpoints: MaskingCheckpointStore;

  beforeEach(() => {
    configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    checkpoints = new MaskingCheckpointStore(configStore);
  });

  it('gives back the checkpoint saved for an org and a template whose rules are unchanged', () => {
    checkpoints.save(checkpoint());
    expect(checkpoints.load('org-1', 'tpl-1', maskingFingerprint(RULES, ['Contact']))).toEqual(
      checkpoint(),
    );
  });

  it('keeps the rules of a run of the automatic template, and gives them back whatever its fingerprint', () => {
    checkpoints.save(checkpoint({ templateId: 'tpl-auto-personal', rules: RULES }));
    expect(checkpoints.keptRules('org-1', 'tpl-auto-personal')).toEqual(RULES);
    expect(checkpoints.keptRules('org-2', 'tpl-auto-personal')).toBeUndefined();
    checkpoints.save(checkpoint());
    expect(checkpoints.keptRules('org-1', 'tpl-1')).toBeUndefined();
  });

  it('gives back nothing for another org, another template, or rules changed since', () => {
    checkpoints.save(checkpoint());
    const fingerprint = maskingFingerprint(RULES, ['Contact']);
    expect(checkpoints.load('org-2', 'tpl-1', fingerprint)).toBeUndefined();
    expect(checkpoints.load('org-1', 'tpl-2', fingerprint)).toBeUndefined();
    expect(
      checkpoints.load('org-1', 'tpl-1', maskingFingerprint([RULES[0]], ['Contact'])),
    ).toBeUndefined();
  });

  it('keeps one checkpoint per org and template, the last saved', () => {
    checkpoints.save(checkpoint());
    checkpoints.save(checkpoint({ id: 'run-2' }));
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)?.id).toBe('run-2');
  });

  it('names the templates whose masking of an org can be carried on, the last stopped first', () => {
    expect(checkpoints.stoppedShortOn('org-1')).toEqual([]);
    checkpoints.save(checkpoint());
    checkpoints.save(checkpoint({ templateId: 'tpl-2', savedAt: '2026-10-09T11:00:00.000Z' }));
    checkpoints.save(checkpoint({ orgId: 'org-2', templateId: 'tpl-3' }));
    const [first, second] = [
      { templateId: 'tpl-2', savedAt: '2026-10-09T11:00:00.000Z' },
      { templateId: 'tpl-1', savedAt: checkpoint().savedAt },
    ];
    expect(checkpoints.stoppedShortOn('org-1')).toEqual([first, second]);

    checkpoints.clear('org-1', 'tpl-2');
    expect(checkpoints.stoppedShortOn('org-1')).toEqual([second]);
  });

  it('names a template by the last of its maskings that stopped, whatever their objects and filters', () => {
    const under = (where: string, savedAt: string, templateId = 'tpl-1'): MaskingCheckpoint =>
      checkpoint({
        templateId,
        savedAt,
        asked: askedOfMasking({ objects: ['Contact'], where }, ['Contact']),
      });
    checkpoints.save(under("LastName = 'A'", '2026-10-09T09:00:00.000Z'));
    checkpoints.save(under("LastName = 'A'", '2026-10-09T10:00:00.000Z', 'tpl-2'));
    const named = (): string[] =>
      checkpoints.stoppedShortOn('org-1').map(({ templateId }) => templateId);
    expect(named()).toEqual(['tpl-2', 'tpl-1']);

    checkpoints.save(under("LastName = 'B'", '2026-10-09T11:00:00.000Z'));
    expect(named()).toEqual(['tpl-1', 'tpl-2']);
    expect(checkpoints.stoppedShortOn('org-1')[0].savedAt).toBe('2026-10-09T11:00:00.000Z');
  });

  it('forgets a checkpoint once cleared', () => {
    checkpoints.save(checkpoint());
    checkpoints.clear('org-1', 'tpl-1');
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)).toBeUndefined();
  });

  it('keeps the rows of an update whose answer never came, with the digest of what it sent', () => {
    const unconfirmed = [
      {
        id: recordId(2001),
        fields: ['Email'],
        digest: sentValuesDigest({ Email: 'x@example.invalid' }, ['Email']),
      },
    ];
    const kept = checkpoint({
      objects: [
        {
          objectApiName: 'Contact',
          done: false,
          afterId: recordId(2200),
          refused: [],
          unconfirmed,
        },
      ],
    });
    checkpoints.save(kept);
    expect(checkpoints.load('org-1', 'tpl-1', kept.fingerprint)?.objects[0]?.unconfirmed).toEqual(
      unconfirmed,
    );
  });

  it('reads an entry whose unanswered rows carry no digest as none', () => {
    configStore.set('anonymization:checkpoint:org-1:tpl-1', {
      ...checkpoint(),
      objects: [
        {
          objectApiName: 'Contact',
          done: false,
          refused: [],
          unconfirmed: [{ id: recordId(1), fields: ['Email'], digest: 'masked@example.invalid' }],
        },
      ],
    });
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)).toBeUndefined();
  });

  it('keeps the names a run made up, counted, for a resume to carry on from', () => {
    const registry = new PersonaRegistry('key-a');
    for (let n = 0; n < 300; n++) registry.getPersona(recordId(n));
    const kept = checkpoint({ namesGiven: registry.namesGiven() });

    checkpoints.save(kept);

    expect(checkpoints.load('org-1', 'tpl-1', kept.fingerprint)?.namesGiven).toBe(kept.namesGiven);
  });

  it('still reads a checkpoint kept before the names were', () => {
    // Saved by the version before: no `namesGiven`, and still resumable.
    configStore.set('anonymization:checkpoint:org-1:tpl-1', checkpoint());
    const loaded = checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint);
    expect(loaded?.id).toBe('run-1');
    expect(loaded?.namesGiven).toBeUndefined();
  });

  it('reads an entry whose names are not what a run writes as none', () => {
    configStore.set('anonymization:checkpoint:org-1:tpl-1', {
      ...checkpoint(),
      namesGiven: 'Ada Lovelace, Grace Hopper',
    });
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)).toBeUndefined();
  });

  it('reads an entry that is no checkpoint as none', () => {
    configStore.set('anonymization:checkpoint:org-1:tpl-1', {
      ...checkpoint(),
      objects: [{ objectApiName: 'Contact', done: false, afterId: "x' OR Id != '", refused: [] }],
    });
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)).toBeUndefined();
  });

  it('refuses to keep more refused records than a resume would retry', () => {
    const refused = Array.from({ length: MAX_CHECKPOINT_REFUSED + 1 }, (_, i) => recordId(i));
    expect(() =>
      checkpoints.save(
        checkpoint({ objects: [{ objectApiName: 'Contact', done: true, refused }] }),
      ),
    ).toThrow(`at most ${MAX_CHECKPOINT_REFUSED} refused records`);
    expect(checkpoints.load('org-1', 'tpl-1', checkpoint().fingerprint)).toBeUndefined();
  });
});

describe('MaskingCheckpointStore — a run in slices', () => {
  it('keeps the fingerprint of a run without slices as it was, and tells a run in slices apart by their size', () => {
    const plain = maskingFingerprint(RULES, ['Contact'], "LastName LIKE 'S%'");
    // As written before slices were: the rules, the objects, the filter.
    expect(plain).toBe(
      createHash('sha256')
        .update(
          JSON.stringify({
            rules: RULES.map((r) => [r.fieldPattern, r.ruleType, r.config ?? null]),
            objects: ['Contact'],
            where: "LastName LIKE 'S%'",
          }),
        )
        .digest('hex'),
    );
    expect(maskingFingerprint(RULES, ['Contact'], "LastName LIKE 'S%'", 1000)).not.toBe(plain);
    expect(maskingFingerprint(RULES, ['Contact'], undefined, 1000)).not.toBe(
      maskingFingerprint(RULES, ['Contact'], undefined, 500),
    );
  });

  it('keeps the set of a run in slices and the slice an object was masking, and reads them back', () => {
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    const checkpoints = new MaskingCheckpointStore(config);
    const fingerprint = maskingFingerprint(RULES, ['Contact'], undefined, 1000);
    const kept: MaskingCheckpoint = {
      id: 'run-2',
      orgId: 'org-1',
      templateId: 'tpl-1',
      fingerprint,
      savedAt: '2026-11-14T10:00:00.000Z',
      setId: 'run-1',
      objects: [
        {
          objectApiName: 'Contact',
          done: false,
          afterId: '003000000000300AAA',
          refused: [],
          slice: { setId: 'run-1', index: 2 },
        },
      ],
    };

    checkpoints.save(kept);

    expect(checkpoints.load('org-1', 'tpl-1', fingerprint)).toEqual(kept);
    // A run without slices finds none of it.
    expect(
      checkpoints.load('org-1', 'tpl-1', maskingFingerprint(RULES, ['Contact'])),
    ).toBeUndefined();
  });
});

describe('resumeSaidOf', () => {
  it('says per object what a resume reads back and how many of those hold what the call sent, as the org answered', async () => {
    const sent = [recordId(1), recordId(2)].map((id) => ({
      id,
      fields: ['Email'],
      digest: sentValuesDigest({ Email: `${id}@example.invalid` }, ['Email']),
    }));
    const held: Array<{ objectApiName: string; ids: string[] }> = [];
    const said = await resumeSaidOf(
      checkpoint({
        objects: [
          {
            objectApiName: 'Contact',
            done: false,
            afterId: recordId(2),
            refused: [],
            unconfirmed: sent,
          },
          {
            objectApiName: 'Lead',
            done: true,
            refused: [recordId(9)],
            keepsAValue: {
              records: 3,
              fields: [
                {
                  field: 'Email',
                  method: 'mask',
                  by: 'rule',
                  kept: 3,
                  methods: [],
                  ids: [recordId(7)],
                },
              ],
            },
          },
          {
            objectApiName: 'Event',
            done: true,
            refused: [],
            copies: { records: 2, ids: [recordId(4)] },
          },
        ],
      }),
      async () => 40,
      async (objectApiName, rows) => {
        held.push({ objectApiName, ids: rows.map((row) => row.id) });
        return 1;
      },
    );
    expect(said.objects).toEqual([
      {
        objectApiName: 'Contact',
        done: false,
        toReadBack: 2,
        alreadyMasked: 1,
        toRetry: 0,
        toRead: 40,
      },
      { objectApiName: 'Lead', done: true, toReadBack: 0, toRetry: 1, keepAValue: 3 },
      { objectApiName: 'Event', done: true, toReadBack: 0, toRetry: 0, copiesLeft: 2 },
    ]);
    // Asked of the object with rows to read back alone.
    expect(held).toEqual([{ objectApiName: 'Contact', ids: [recordId(1), recordId(2)] }]);
  });

  it('says of a run in slices what is on the lists of its slices, and an object read to its end only once they are empty', async () => {
    const slice = {
      index: 1,
      rows: 100,
      snapshotId: 'set-1-s0001',
      state: 'masked' as const,
      masked: 88,
      refused: 12,
      putBack: 9,
      deletedSince: 0,
      nothingToMask: 0,
      sizeUsed: 100,
    };
    const said = await resumeSaidOf(
      checkpoint({
        setId: 'set-1',
        objects: [
          { objectApiName: 'Contact', done: true, refused: [] },
          { objectApiName: 'Lead', done: true, refused: [] },
        ],
      }),
      async () => 40,
      undefined,
      {
        objects: [
          { objectApiName: 'Contact', done: true, slices: [slice] },
          { objectApiName: 'Lead', done: true, slices: [{ ...slice, lateLeft: 2 }] },
        ],
      },
    );
    expect(said.objects).toEqual([
      { objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 3, putBack: 9 },
      { objectApiName: 'Lead', done: false, toReadBack: 0, toRetry: 3, putBack: 9 },
    ]);
  });

  it('says how many of the rows a resume tries again the org would refuse again, never more than it tries', async () => {
    const said = await resumeSaidOf(
      checkpoint({
        objects: [
          {
            objectApiName: 'Contact',
            done: true,
            refused: [recordId(1), recordId(2)],
            refusedToStay: 1,
          },
          // Kept when more were refused: what is left counts.
          { objectApiName: 'Lead', done: true, refused: [recordId(9)], refusedToStay: 4 },
          { objectApiName: 'Case', done: true, refused: [], refusedToStay: 2 },
        ],
      }),
      async () => 0,
    );
    expect(said.objects).toEqual([
      { objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 2, refusedToStay: 1 },
      { objectApiName: 'Lead', done: true, toReadBack: 0, toRetry: 1, refusedToStay: 1 },
      { objectApiName: 'Case', done: true, toReadBack: 0, toRetry: 0 },
    ]);
  });

  it('says of one stopped as it deleted the field history that it was, and of one the org would not read it for that it was not', async () => {
    const history = {
      purge: true as const,
      pending: [{ objectApiName: 'Contact', ids: [recordId(1)] }],
    };
    const objects = [{ objectApiName: 'Contact', done: true, refused: [] }];
    const said = (more: { wentThrough?: true }) =>
      resumeSaidOf(checkpoint({ objects, history: { ...history, ...more } }), async () => 0);

    expect(await said({})).toMatchObject({ historyStopped: true, objects: [{ historyOf: 1 }] });
    expect(await said({ wentThrough: true })).not.toHaveProperty('historyStopped');
    expect(await said({ wentThrough: true })).toMatchObject({ objects: [{ historyOf: 1 }] });
  });

  it('says no count of rows that hold what the call sent when no one reads them', async () => {
    const said = await resumeSaidOf(
      checkpoint({
        objects: [
          {
            objectApiName: 'Contact',
            done: true,
            refused: [],
            unconfirmed: [{ id: recordId(1), fields: ['Email'], digest: 'a'.repeat(64) }],
          },
        ],
      }),
      async () => 0,
    );
    expect(said.objects).toEqual([
      { objectApiName: 'Contact', done: true, toReadBack: 1, toRetry: 0 },
    ]);
  });
});

describe('the notes the runs of whole objects leave as they begin writing, and the last run that said where it got', () => {
  let config: ConfigStore;

  beforeEach(() => {
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
  });

  /** The note of run `runId` on org-1 with tpl-1, by a process long gone. */
  function mark(runId: string) {
    return {
      runId,
      orgId: 'org-1',
      templateId: 'tpl-1',
      startedAt: '2026-12-13T10:00:00.000Z',
      writer: { pid: 1717, hostStartedAt: '2000-01-01T00:00:00.000Z' },
      journal: 'kept' as const,
    };
  }

  it('keeps one note per run, read back as noted, each taken back by its own run alone', () => {
    const store = new MaskingCheckpointStore(config);
    store.markWriting(mark('run-1'));
    store.markWriting(mark('run-2'));
    expect(store.writingMarks('org-1', 'tpl-1')).toEqual({
      marks: [mark('run-1'), mark('run-2')],
      unread: false,
      unreadRuns: [],
    });
    expect(store.writingMarks('org-1', 'tpl-2')).toEqual({
      marks: [],
      unread: false,
      unreadRuns: [],
    });
    expect(store.markOf('org-1', 'tpl-1', 'run-2')).toEqual(mark('run-2'));

    store.unmark('org-1', 'tpl-1', 'run-1');
    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([mark('run-2')]);
  });

  it('keeps, by name, the run that said where it got and the run it took the place of, and takes back its own note after', () => {
    new MaskingCheckpointStore(config).markWriting(mark('run-1'));
    new MaskingCheckpointStore(config).markWriting(mark('run-2'));

    new MaskingCheckpointStore(config).of('run-1').save(checkpoint({ id: 'run-1' }));
    expect(new MaskingCheckpointStore(config).lastSettled('org-1', 'tpl-1')).toEqual({
      runId: 'run-1',
      superseded: [],
    });
    new MaskingCheckpointStore(config).of('run-2').clear('org-1', 'tpl-1');

    const store = new MaskingCheckpointStore(config);
    expect(store.lastSettled('org-1', 'tpl-1')).toEqual({ runId: 'run-2', superseded: ['run-1'] });
    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
    // A store of no run keeps nothing of who spoke.
    store.save(checkpoint());
    expect(store.lastSettled('org-1', 'tpl-1')).toEqual({ runId: 'run-2', superseded: ['run-1'] });
  });

  it('keeps who spoke before it takes back its note: a store that refuses between the two leaves the note', () => {
    new MaskingCheckpointStore(config).markWriting(mark('run-2'));
    const set = config.set.bind(config);
    config.set = ((key: string, value: unknown, category?: string) => {
      if (key.startsWith('anonymization:settled:')) throw new Error('disk full');
      set(key, value, category);
    }) as typeof config.set;

    expect(() => new MaskingCheckpointStore(config).of('run-2').clear('org-1', 'tpl-1')).toThrow(
      'disk full',
    );
    expect(new MaskingCheckpointStore(config).markOf('org-1', 'tpl-1', 'run-2')).toEqual(
      mark('run-2'),
    );
  });

  it('takes back, for a whole run, the notes of the runs it is told died writing, and names them', () => {
    const store = new MaskingCheckpointStore(config);
    store.markWriting(mark('run-1'));
    store.markWriting(mark('run-3'));

    store.of('run-2', (marks) => marks.filter((m) => m.runId === 'run-1')).clear('org-1', 'tpl-1');

    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([mark('run-3')]);
    expect(store.lastSettled('org-1', 'tpl-1')).toEqual({ runId: 'run-2', superseded: ['run-1'] });
  });

  it('keeps the note of a run whose save failed: where it got was not kept', () => {
    new MaskingCheckpointStore(config).markWriting(mark('run-2'));
    const bound = new MaskingCheckpointStore(config).of('run-2');
    const refused = Array.from({ length: MAX_CHECKPOINT_REFUSED + 1 }, (_, i) => recordId(i + 1));

    expect(() =>
      bound.save(checkpoint({ objects: [{ objectApiName: 'Contact', done: true, refused }] })),
    ).toThrow(/keeps at most/);
    expect(bound.markOf('org-1', 'tpl-1', 'run-2')).toEqual(mark('run-2'));
    expect(bound.lastSettled('org-1', 'tpl-1')).toBeUndefined();
  });

  it('reads a kept entry that is no note, or no settled run, as unread, never as none', () => {
    config.set(
      'anonymization:writing:org-1:tpl-1:run-2',
      { runId: 'run-2' },
      'anonymizationCheckpoints',
    );
    config.set('anonymization:settled:org-1:tpl-1', { runId: 7 }, 'anonymizationCheckpoints');
    const store = new MaskingCheckpointStore(config);
    expect(store.writingMarks('org-1', 'tpl-1')).toEqual({
      marks: [],
      unread: true,
      unreadRuns: ['run-2'],
    });
    expect(store.lastSettled('org-1', 'tpl-1')).toBe('unread');
    // Its key names the template a restore is to tell of what it puts back.
    expect(store.templatesOf('org-1')).toEqual(['tpl-1']);
  });

  it('keeps a place made again in place of the notes of the runs that stopped, but one still writing, and says who it takes the place of', () => {
    const store = new MaskingCheckpointStore(config);
    store.markWriting(mark('run-1'));
    store.markWriting(mark('run-9'));
    // Kept under another run's number, and one that does not read.
    config.set('anonymization:writing:org-1:tpl-1:run-0', mark('run-3'), 'checkpoints');
    config.set('anonymization:writing:org-1:tpl-1:run-2', { v: 2 }, 'checkpoints');
    config.set('anonymization:settled:org-1:tpl-1', { runId: 7 }, 'checkpoints');

    store.remake(
      { orgId: 'org-1', templateId: 'tpl-1', runId: 'run-1' },
      checkpoint({ id: 'run-1', rebuilt: true }),
      ({ runId }) => runId === 'run-9',
    );

    expect(store.stopped('org-1', 'tpl-1')).toMatchObject({ id: 'run-1', rebuilt: true });
    expect(store.writingMarks('org-1', 'tpl-1')).toEqual({
      marks: [mark('run-9')],
      unread: false,
      unreadRuns: [],
    });
    expect(store.lastSettled('org-1', 'tpl-1')).toEqual({
      runId: 'run-1',
      superseded: ['run-3', 'run-2'],
    });
  });

  it('makes a place again in one turn of the store, so that no other command reads it half made', () => {
    config.set('anonymization:writing:org-1:tpl-1:run-1', mark('run-1'), 'checkpoints');
    const store = new MaskingCheckpointStore(config);
    const change = config.exclusively.bind(config);
    let turns = 0;
    let within = false;
    vi.spyOn(config, 'exclusively').mockImplementation((made) => {
      if (within) return change(made);
      turns++;
      within = true;
      try {
        return change(made);
      } finally {
        within = false;
      }
    });

    store.remake(
      { orgId: 'org-1', templateId: 'tpl-1', runId: 'run-1' },
      checkpoint({ rebuilt: true }),
      () => false,
    );

    expect(turns).toBe(1);
    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
  });

  it('says of a checkpoint made again that it was, and nothing of one a run kept', async () => {
    const count = async (): Promise<number> => 0;
    expect(await resumeSaidOf(checkpoint({ rebuilt: true }), count)).toMatchObject({
      rebuilt: true,
    });
    expect(await resumeSaidOf(checkpoint(), count)).not.toHaveProperty('rebuilt');
  });

  it('takes a note filed under another run’s number for the run it names, which takes it back, and leaves that number’s own run none', () => {
    const key = (org: string, run: string): string => `anonymization:writing:${org}:tpl-1:${run}`;
    config.set(key('org-1', 'run-9'), mark('run-1'), 'anonymizationCheckpoints');
    // Filed under another org too: its key says nothing of where the run writes.
    config.set(key('org-2', 'run-2'), mark('run-2'), 'anonymizationCheckpoints');
    const store = new MaskingCheckpointStore(config);

    expect(store.writingMarks('org-1', 'tpl-1')).toEqual({
      marks: [mark('run-1'), mark('run-2')],
      unread: false,
      unreadRuns: [],
    });
    expect(store.writingMarks('org-2', 'tpl-1').marks).toEqual([]);
    expect(store.templatesOf('org-1')).toEqual(['tpl-1']);
    expect(store.templatesOf('org-2')).toEqual([]);
    expect(store.markOf('org-1', 'tpl-1', 'run-1')).toEqual(mark('run-1'));
    expect(store.markOf('org-1', 'tpl-1', 'run-9')).toBeUndefined();

    // Not run-9’s to take back.
    store.unmark('org-1', 'tpl-1', 'run-9');
    expect(config.has(key('org-1', 'run-9'))).toBe(true);
    store.of('run-1').clear('org-1', 'tpl-1');
    store.unmark('org-1', 'tpl-1', 'run-2');
    expect(config.getKeysByPrefix('anonymization:writing:')).toEqual([]);
  });

  it('reads one note of a run kept twice, the one under its own number, and takes both back', () => {
    const dated = { ...mark('run-1'), lastWriteAt: '2026-12-13T11:00:00.000Z' };
    config.set(
      'anonymization:writing:org-1:tpl-1:run-0',
      mark('run-1'),
      'anonymizationCheckpoints',
    );
    const store = new MaskingCheckpointStore(config);
    store.markWriting(dated);

    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([dated]);
    store.unmark('org-1', 'tpl-1', 'run-1');
    expect(config.getKeysByPrefix('anonymization:writing:')).toEqual([]);
  });

  it('refuses to note what does not read as a note', () => {
    expect(() =>
      new MaskingCheckpointStore(config).markWriting({ ...mark('run-2'), runId: '' }),
    ).toThrow();
  });
});

describe('where several maskings of a template on an org stopped, side by side', () => {
  const FP = 'b'.repeat(64);
  const FILTER_A = "LastName = 'A'";
  let config: ConfigStore;
  let store: MaskingCheckpointStore;

  beforeEach(() => {
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    store = new MaskingCheckpointStore(config);
  });

  /** Where run `id` over an object stopped, as this version keeps it. */
  const over = (
    id: string,
    object: string,
    where?: string,
    more: Partial<MaskingCheckpoint> = {},
  ): MaskingCheckpoint =>
    checkpoint({
      id,
      fingerprint: maskingFingerprint(RULES, [object], where),
      asked: askedOfMasking({ objects: [object], where }, [object]),
      objects: [{ objectApiName: object, done: false, refused: [recordId(1)] }],
      ...more,
    });

  /** The same, as an earlier version kept it: under the org and the template alone. */
  const before = (point: MaskingCheckpoint): MaskingCheckpoint => {
    const kept = { ...point };
    delete kept.asked;
    return kept;
  };

  /** What a snapshot kept says of the filter its run was held to. */
  const snapshotOf = (runId: string, object: string, where?: string): void =>
    config.set(
      `backup:${runId}-snapshot`,
      { objects: [{ objectApiName: object, ...(where ? { where } : {}) }] },
      'backups',
    );

  const ids = (): string[] => store.points('org-1', 'tpl-1').map((p) => p.checkpoint.id);
  const lineOf = (object: string, where?: string) => ({
    line: maskingLineOf([object], where),
    fingerprint: maskingFingerprint(RULES, [object], where),
  });

  it('keeps each, and a run that ends forgets its own alone', () => {
    store.save(over('run-1', 'Contact', FILTER_A));
    store.save(over('run-2', 'Contact', undefined, { savedAt: '2026-10-09T11:00:00.000Z' }));
    store.save(over('run-3', 'Lead', undefined, { savedAt: '2026-10-09T12:00:00.000Z' }));
    expect(ids()).toEqual(['run-1', 'run-2', 'run-3']);

    store.of('run-4', undefined, lineOf('Contact')).clear('org-1', 'tpl-1');

    expect(ids()).toEqual(['run-1', 'run-3']);
    const { fingerprint } = lineOf('Contact', FILTER_A);
    expect(store.load('org-1', 'tpl-1', fingerprint)?.id).toBe('run-1');
    expect(store.load('org-1', 'tpl-1', fingerprint, 'run-3')).toBeUndefined();
  });

  it('keeps the last alone of the same objects and filter, its rules changed since or not', () => {
    store.save(over('run-1', 'Contact', FILTER_A));
    store.save(over('run-2', 'Contact', FILTER_A, { fingerprint: FP }));
    expect(ids()).toEqual(['run-2']);
  });

  it('reads one an earlier version kept as it is, beside those of this one, and ends it with its own line', () => {
    snapshotOf('run-0', 'Contact', FILTER_A);
    config.set(
      'anonymization:checkpoint:org-1:tpl-1',
      before(over('run-0', 'Contact', FILTER_A)),
      'anonymizationCheckpoints',
    );
    store.save(over('run-2', 'Contact', undefined, { savedAt: '2026-10-09T11:00:00.000Z' }));
    store.of('run-3', undefined, lineOf('Lead')).clear('org-1', 'tpl-1');
    expect(ids()).toEqual(['run-0', 'run-2']);

    store.of('run-4', undefined, lineOf('Contact', FILTER_A)).clear('org-1', 'tpl-1');

    expect(ids()).toEqual(['run-2']);
  });

  it('ends one an earlier version kept with no filter known, by its rules, its objects and its filter', () => {
    // Its snapshot gone, or never taken: nothing says the filter but its fingerprint.
    config.set(
      'anonymization:checkpoint:org-1:tpl-1',
      before(over('run-0', 'Contact', FILTER_A)),
      'anonymizationCheckpoints',
    );
    store.of('run-1', undefined, lineOf('Contact')).clear('org-1', 'tpl-1');
    expect(ids()).toEqual(['run-0']);
    store.of('run-2', undefined, lineOf('Contact', FILTER_A)).clear('org-1', 'tpl-1');
    expect(ids()).toEqual([]);
  });

  it('loses nothing to an earlier version that writes its own key meanwhile, and nothing of what that one keeps', () => {
    store.save(over('run-1', 'Contact', FILTER_A));
    // A window of the earlier version keeps where its leads stopped, then ends another run.
    const old = before(over('run-0', 'Lead', undefined, { savedAt: '2026-10-09T11:00:00.000Z' }));
    config.set('anonymization:checkpoint:org-1:tpl-1', old, 'anonymizationCheckpoints');
    expect(ids()).toEqual(['run-1', 'run-0']);
    // Where a run of this version stops next leaves it there.
    store.save(over('run-2', 'Contact', FILTER_A, { savedAt: '2026-10-09T12:00:00.000Z' }));
    expect(ids()).toEqual(['run-0', 'run-2']);

    config.delete('anonymization:checkpoint:org-1:tpl-1');
    expect(ids()).toEqual(['run-2']);
  });

  it('leaves to an earlier version, which takes back every note of the template it finds, none of a run that notes its line', () => {
    const mark: MaskingWritingMark = {
      runId: 'run-1',
      orgId: 'org-1',
      templateId: 'tpl-1',
      startedAt: '2026-10-09T10:00:00.000Z',
      writer: { pid: 1, hostStartedAt: '2026-10-09T09:00:00.000Z' },
      journal: 'none',
      run: {
        fingerprint: FP,
        objects: ['Contact'],
        snapshot: true,
        asked: askedOfMasking({ objects: ['Contact'] }, ['Contact']),
      },
    };
    store.markWriting(mark);
    store.markWriting({ ...mark, runId: 'run-0', run: undefined });
    // As that version ends a run: every entry under the prefix it knows.
    for (const key of config.getKeysByPrefix('anonymization:writing:')) config.delete(key);

    expect(store.writingMarks('org-1', 'tpl-1').marks.map((m) => m.runId)).toEqual(['run-1']);
    expect(store.templatesOf('org-1')).toEqual(['tpl-1']);
    expect(store.lineOfRun('org-1', 'tpl-1', 'run-1')).toBe(lineOf('Contact').line);
    store.unmark('org-1', 'tpl-1', 'run-1');
    expect(store.writingMarks('org-1', 'tpl-1').marks).toEqual([]);
  });

  it('forgets of records put back the places past them, each on its own', () => {
    const read = { objectApiName: 'Contact', done: true, refused: [] };
    store.save(over('run-1', 'Contact', FILTER_A, { objects: [read] }));
    store.save(over('run-2', 'Contact', undefined, { savedAt: '2026-10-09T11:00:00.000Z' }));

    expect(store.forgetPutBack('org-1', 'tpl-1', 'Contact', [recordId(1)])).toBe(true);

    expect(ids()).toEqual(['run-2']);
  });

  it('forgets of a set given up where its own runs were, and nothing else', () => {
    store.save(over('run-1', 'Contact', FILTER_A, { setId: 'set-1' }));
    store.save(over('run-2', 'Contact'));
    store.clearSet({ orgId: 'org-1', templateId: 'tpl-1', setId: 'set-1' });
    expect(ids()).toEqual(['run-2']);
  });
});
