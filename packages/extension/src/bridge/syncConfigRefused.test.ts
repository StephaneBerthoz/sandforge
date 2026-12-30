import { describe, expect, it } from 'vitest';
import { schemaIssueWords, syncConfigKeyIssues } from '@sandforge/shared';
import {
  SYNC_CONFIG_UNDONE,
  syncConfigRefusedAs,
  syncConfigSentFor,
  syncFileKeysRefused,
} from './syncConfigRefused.js';
import { syncConfigPayloadSchema } from './validatePayload.js';

const ACCOUNT = {
  objectApiName: 'Account',
  operation: 'upsert',
  externalIdField: 'Ref__c',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
};

/** A configuration a run takes, with what a test breaks of it. */
function config(broken: Record<string, unknown>, object: Record<string, unknown> = {}): unknown {
  return {
    name: 'Accounts',
    sourceOrgId: 'org-a',
    targetOrgId: 'org-b',
    direction: 'source_to_target',
    mode: 'full',
    objects: [{ ...ACCOUNT, ...object }],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    ...broken,
  };
}

/** Matched on fields, so by no External ID. */
const matchedOn = (matchKey: string[], more: Record<string, unknown> = {}) => ({
  externalIdField: undefined,
  matchKey,
  ...more,
});

const deleting = { mode: 'delta', propagateDeletes: true };

/** Every configuration the schema refuses in a sentence of its own. */
const REFUSED: ReadonlyArray<[string, unknown]> = [
  ['a file object', config({}, { objectApiName: 'ContentVersion' })],
  ['an object no copy writes', config({}, { objectApiName: 'User' })],
  ['a manual review', config({ conflictStrategy: 'manual' })],
  ['a strategy of another tool', config({ conflictStrategy: 'last_wins' })],
  ['an upsert on Id', config({}, { externalIdField: 'Id' })],
  ['an Apex script', config({ postScript: 'System.debug(1);' })],
  ['a dry run', config({ dryRun: true })],
  ['the other way', config({ direction: 'target_to_source' })],
  ['an object listed twice', config({ objects: [ACCOUNT, ACCOUNT] })],
  [
    'an object written and matched',
    config({ matched: [{ objectApiName: 'Account', matchKey: ['Name'] }] }),
  ],
  ['another mode', config({ mode: 'incremental' })],
  ['a delta that inserts', config({ mode: 'delta' }, { operation: 'insert' })],
  ['a delta that deletes what it reads', config({ mode: 'delta' }, { operation: 'delete' })],
  ['deletions of a run in full', config({ propagateDeletes: true })],
  ['deletions of an object matched on fields', config(deleting, matchedOn(['Name']))],
  [
    'deletions of an object whose key an add-on writes',
    config(deleting, {
      addOnFields: [{ fieldApiName: 'Ref__c', value: 'x', overwriteExisting: true }],
    }),
  ],
  [
    'deletions of an object whose key no field is carried onto',
    config(deleting, {
      fieldMappings: [{ sourceField: 'Name', targetField: 'Name', type: 'direct' }],
      excludedFields: ['Ref__c'],
    }),
  ],
  ['a key of an insert', config({}, matchedOn(['Name'], { operation: 'insert' }))],
  ['a key of a deletion', config({}, matchedOn(['Name'], { operation: 'delete' }))],
  ['two keys', config({}, { matchKey: ['Name'] })],
  [
    'a key too long',
    config({}, matchedOn(['A1__c', 'A2__c', 'A3__c', 'A4__c', 'A5__c', 'A6__c', 'A7__c'])),
  ],
  ['a key that is no field', config({}, matchedOn(['Name = 1']))],
  ['a field twice in a key', config({}, matchedOn(['Name', 'name']))],
  ['a key on Id', config({}, matchedOn(['Id']))],
  ['a key of a run both ways', config({ direction: 'bidirectional' }, matchedOn(['Name']))],
  [
    'a key every record would share',
    config(
      {},
      matchedOn(['Region__c'], {
        addOnFields: [{ fieldApiName: 'Region__c', value: 'West', overwriteExisting: true }],
      }),
    ),
  ],
];

function refusalOf(payload: unknown) {
  const { error } = syncConfigPayloadSchema.safeParse(payload);
  expect(error, 'the schema takes this configuration').toBeDefined();
  return error!;
}

describe('syncConfigRefusedAs', () => {
  it('holds a configuration that is taken, so what each case breaks is what is refused', () => {
    expect(syncConfigPayloadSchema.safeParse(config({})).error).toBeUndefined();
  });

  it.each(REFUSED)('says %s without a sync nobody asked for', (_, sent) => {
    const error = refusalOf(sent);
    for (const asked of ['import', 'save', 'simulation', 'run'] as const) {
      const said = syncConfigRefusedAs(asked)(error);
      expect(said.endsWith(SYNC_CONFIG_UNDONE[asked])).toBe(true);
      expect(said.match(/not started/g) ?? []).toHaveLength(asked === 'run' ? 1 : 0);
    }
    // The page says each of them in its language, from the same issues.
    for (const { message } of error.issues)
      expect(schemaIssueWords(message), message).toBeDefined();
  });

  it('says of a file that it was not imported, once, after its reasons', () => {
    expect(syncConfigRefusedAs('import')(refusalOf(config(deleting, matchedOn(['Name']))))).toBe(
      'objects.0: Account is matched on fields, and deletions are not carried for an object ' +
        'matched on fields: a deleted source record is not read again to find its key. Turn ' +
        'deletions off, or write it by upsert on an External ID. The file was not imported.',
    );
  });

  it('closes as a sentence a reason of the kind of value, which is none', () => {
    expect(syncConfigRefusedAs('save')(refusalOf(config({ name: 3 })))).toMatch(
      /^name: .*[^.]\. The configuration was not saved\.$/,
    );
  });

  it('says the first three reasons of a configuration that fails on more', () => {
    const said = syncConfigRefusedAs('import')(
      refusalOf(
        config({
          objects: ['User', 'ContentVersion', 'Profile', 'Group'].map((objectApiName) => ({
            ...ACCOUNT,
            objectApiName,
          })),
        }),
      ),
    );
    expect(said.match(/objects\.\d/g)).toHaveLength(3);
  });
});

describe('syncConfigSentFor', () => {
  it('tells a file imported from a configuration saved, whatever came', () => {
    expect(syncConfigSentFor({ payload: { config: {}, file: {} } })).toBe('import');
    expect(syncConfigSentFor({ payload: { config: {} } })).toBe('save');
    expect(syncConfigSentFor({ payload: null })).toBe('save');
    expect(syncConfigSentFor({})).toBe('save');
  });
});

describe('syncFileKeysRefused', () => {
  it('names each key no run reads with what to write instead', () => {
    const file = config({ dryrun: false }, { externalId: 'Ref__c' });
    const said = syncFileKeysRefused(syncConfigKeyIssues(file));
    expect(said).toContain('"externalId" is not a key');
    expect(said).toContain('Write externalIdField in its place');
    expect(said).toMatch(/The file was not imported\.$/);
  });
});
