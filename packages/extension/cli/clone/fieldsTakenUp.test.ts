import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import type { ForgeRunResumeHead } from '../../src/modules/forge/ForgeRunJournal.js';
import type { ForgeRunStore, StoredMapping } from '../../src/modules/forge/ForgeRunStore.js';
import { forgeRunFingerprint } from '../../src/modules/forge/runFingerprint.js';
import type { CloneAnonymization } from '../anonymizationWords.js';
import { commandOf } from '../invocation.js';
import {
  anonymizedOtherwiseWords,
  asDiscoveredThen,
  copiedAsReadBefore,
  copiedBefore,
  copiedBeforeJson,
  copiedBeforeLines,
  copiedBeforeSaid,
  differsUnnamedWords,
  takesUpItsSetup,
  withFieldsBegun,
} from './fieldsTakenUp.js';

/*
 * A clone taken up from its journal, begun by a version that anonymized fewer
 * fields than this one: whether it is the same run, and what is said of the
 * fields its first part copied.
 */

const node = (
  objectApiName: string,
  piiFields: string[],
  anonymizeFields = piiFields,
  more: Partial<ForgeGraphNode> = {},
): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 5,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [...piiFields],
  anonymizeFields: [...anonymizeFields],
  level: 0,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 4,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'auto',
  ...more,
});

const graphOf = (...nodes: ForgeGraphNode[]): ForgeGraph => ({
  nodes,
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
});

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: true,
  batchSize: 'auto',
};

/** The list of the template that version held the run to. */
const LIST = [
  { objectApiName: 'Account', fieldNames: [] },
  { objectApiName: 'Contact', fieldNames: ['Email'] },
];
const SETUP = { record: '001000000000001AAA', anonymizeFields: null };

/** What this version finds, and what the first part was held to. */
const NOW = graphOf(node('Account', ['Name']), node('Contact', ['Email', 'LastName']));
const THEN = graphOf(
  node('Account', ['Name'], []),
  node('Contact', ['Email', 'LastName'], ['Email']),
);

const headOf = (
  graph: ForgeGraph,
  setup: unknown = { ...SETUP, anonymizeFields: LIST },
  config: ForgeConfig = CONFIG,
): Pick<ForgeRunResumeHead, 'fingerprint' | 'startedWith'> => ({
  fingerprint: forgeRunFingerprint(graph, setup),
  startedWith: { graph, config } as ForgeRunResumeHead['startedWith'],
});

const storeOf = (
  mappings: Array<Pick<StoredMapping, 'kind' | 'objectApiName'>>,
  partCount = 1,
): Pick<ForgeRunStore, 'mappings' | 'partCount'> => ({
  partCount,
  *mappings() {
    for (const [i, one] of mappings.entries())
      yield { sourceId: `s${i}`, targetId: `t${i}`, earlier: true, ...one };
  },
});

describe('takesUpItsSetup', () => {
  it('takes up a run held to the list of its template, which this one sets aside', () => {
    expect(takesUpItsSetup(headOf(THEN), NOW, SETUP, { fields: LIST })).toBe(true);
    // Not said to be set aside, the list is another choice of the line.
    expect(takesUpItsSetup(headOf(THEN), NOW, SETUP)).toBe(false);
  });

  it('takes up a run that named fewer personal fields with the same choices', () => {
    expect(takesUpItsSetup(headOf(THEN, SETUP), NOW, SETUP)).toBe(true);
    expect(takesUpItsSetup(headOf(NOW, SETUP), NOW, SETUP)).toBe(true);
  });

  it('refuses one set up otherwise, that anonymized a field this one copies, or whose fields were read for it', () => {
    expect(takesUpItsSetup(headOf(THEN, SETUP), NOW, { ...SETUP, record: 'other' })).toBe(false);
    const more = graphOf(node('Account', ['Name', 'Site']), node('Contact', ['Email']));
    expect(takesUpItsSetup(headOf(more, SETUP), NOW, SETUP)).toBe(false);
    expect(takesUpItsSetup(headOf({ ...THEN, leftAsChosen: true }, SETUP), NOW, SETUP)).toBe(false);
  });

  it('refuses one that anonymized nothing, or whose journal does not say what it selected', () => {
    const real = { ...CONFIG, anonymizePII: false };
    expect(takesUpItsSetup(headOf(THEN, SETUP, real), NOW, SETUP)).toBe(false);
    const { fingerprint } = headOf(THEN, SETUP);
    expect(takesUpItsSetup({ fingerprint }, NOW, SETUP)).toBe(false);
  });
});

describe('takesUpItsSetup of a run whose source moved since', () => {
  /** A run of this version, begun with these objects and the link between them. */
  const begun: ForgeGraph = {
    ...graphOf(node('Account', ['Name']), node('Contact', ['Email']), node('Task', [])),
    leftAsChosen: true,
    edges: [
      { sourceObject: 'Account', targetObject: 'Task', relationshipName: '', type: 'lookup' },
    ],
  };

  it('takes it up without the objects, the links and the fields its journal alone knows', () => {
    const [account, contact] = begun.nodes as [ForgeGraphNode, ForgeGraphNode];
    expect(takesUpItsSetup(headOf(begun, SETUP), graphOf(account, contact), SETUP)).toBe(true);
    const more = { ...begun, nodes: [...begun.nodes, node('Lead', ['Email'])] };
    expect(takesUpItsSetup(headOf(begun, SETUP), more, SETUP)).toBe(true);
  });

  it('takes it up with a personal field its graph never named, and refuses one it named and left', () => {
    const added = graphOf(node('Account', ['Name', 'Fax']), node('Contact', ['Email']));
    expect(takesUpItsSetup(headOf(begun, SETUP), added, SETUP)).toBe(true);
    const left = graphOf(node('Account', ['Name', 'Fax'], ['Name']), node('Contact', ['Email']));
    const head = headOf({ ...left, leftAsChosen: true }, SETUP);
    expect(takesUpItsSetup(head, added, SETUP)).toBe(false);
  });

  it('refuses another option whatever moved, and holds a journal without a graph to the one of today', () => {
    expect(takesUpItsSetup(headOf(begun, SETUP), begun, { ...SETUP, upsert: true })).toBe(false);
    const { fingerprint } = headOf(begun, SETUP);
    expect(takesUpItsSetup({ fingerprint }, begun, SETUP)).toBe(true);
    expect(takesUpItsSetup({ fingerprint }, graphOf(node('Account', ['Name'])), SETUP)).toBe(false);
  });
});

describe('withFieldsBegun', () => {
  it('keeps anonymized a field the run began so and nothing names now', () => {
    const begun = graphOf(node('Account', ['Name', 'Site']), node('Lead', ['Email']));
    const { nodes } = withFieldsBegun(NOW, begun);
    expect(nodes.map(({ anonymizeFields }) => anonymizeFields)).toEqual([
      ['Name', 'Site'],
      ['Email', 'LastName'],
    ]);
    expect(nodes[0]?.piiFields).toEqual(['Name', 'Site']);
  });

  it('leaves as read one that is named now and chosen to stay, and changes nothing of a run of its own', () => {
    const left = graphOf(node('Account', ['Name', 'Site'], ['Name']));
    expect(withFieldsBegun(left, graphOf(node('Account', ['Name', 'Site'])))).toEqual(left);
    expect(withFieldsBegun(NOW, undefined)).toBe(NOW);
    expect(withFieldsBegun(NOW, NOW)).toEqual(NOW);
  });
});

describe('asDiscoveredThen', () => {
  it('gives the fields of the run as discovery named them, without those its org alone classified', () => {
    const begun = graphOf(
      node('Account', ['Name', 'Segment__c'], undefined, {
        piiFieldFacts: { Name: {} },
        orgClassified: { Segment__c: { compliance: ['PII'] }, Name: { compliance: ['PII'] } },
      } as unknown as Partial<ForgeGraphNode>),
    );
    expect(asDiscoveredThen(begun)?.nodes.map(({ piiFields }) => piiFields)).toEqual([['Name']]);
    expect(asDiscoveredThen(undefined)).toBeUndefined();
  });
});

describe('differsUnnamedWords', () => {
  it('names the options a journal does not keep, only when it keeps what else could differ', () => {
    const kept = differsUnnamedWords(headOf(NOW, SETUP));
    expect(kept).toContain('--upsert');
    expect(kept).not.toContain('emptied');

    const none = differsUnnamedWords({});
    expect(none).toContain('says neither the options nor the objects it began with');
    expect(none).not.toContain('--upsert');

    const unread = differsUnnamedWords({ setupUnread: 'graph.nodes[2].level: expected number' });
    expect(unread).toContain('(graph.nodes[2].level: expected number)');
  });
});

describe('anonymizedOtherwiseWords', () => {
  it('names the fields one of the two runs alone anonymizes, on the objects both take', () => {
    const then = graphOf(
      node('Account', ['Site', 'Name'], ['Site']),
      node('Contact', ['Email', 'LastName'], ['Email']),
      node('Lead', ['Email']),
    );
    const now = { graph: NOW, config: CONFIG };
    expect(anonymizedOtherwiseWords(headOf({ ...then, leftAsChosen: true }, SETUP), now)).toEqual([
      'it anonymized Account.Site, which this one copies as read',
      'this one anonymizes Account.Name, Contact.LastName, which it copied as read',
    ]);
    // Begun before 1.96.0, those it left are no reason to refuse it.
    expect(anonymizedOtherwiseWords(headOf(then, SETUP), now)).toEqual([
      'it anonymized Account.Site, which this one copies as read',
    ]);
    expect(anonymizedOtherwiseWords(headOf(NOW, SETUP), now)).toEqual([]);
    const asRead = { ...CONFIG, anonymizePII: false };
    expect(anonymizedOtherwiseWords(headOf(then, SETUP, asRead), now)).toEqual([]);
  });
});

describe('copiedAsReadBefore', () => {
  const wrote = storeOf([
    { kind: 'created', objectApiName: 'Account' },
    { kind: 'existing', objectApiName: 'Contact' },
  ]);

  it('names, of the objects it wrote records of, the fields it did not anonymize and this one does', () => {
    expect(copiedAsReadBefore(headOf(THEN), wrote, NOW)).toEqual({
      objects: [{ objectApiName: 'Account', fields: ['Name'] }],
    });
    const both = storeOf([
      { kind: 'updated', objectApiName: 'Contact' },
      { kind: 'created', objectApiName: 'Account' },
    ]);
    expect(copiedAsReadBefore(headOf(THEN), both, NOW)?.objects).toEqual([
      { objectApiName: 'Account', fields: ['Name'] },
      { objectApiName: 'Contact', fields: ['LastName'] },
    ]);
  });

  it('is not sure of them once a later part wrote, which may have anonymized them', () => {
    const later = { ...wrote, partCount: 2 };
    expect(copiedAsReadBefore(headOf(THEN), later, NOW)).toMatchObject({ unsure: true });
  });

  it('leaves out a field the run writes nothing of, a computed one, and an object named as it was written', () => {
    const { nodes } = NOW;
    const computed = graphOf(
      { ...nodes[0]!, piiFieldFacts: { Name: { type: 'string', computed: true } } },
      nodes[1]!,
    );
    expect(copiedAsReadBefore(headOf(THEN), wrote, computed)).toBeUndefined();
    expect(
      copiedAsReadBefore(headOf(THEN), wrote, NOW, { fieldExclusions: { Account: ['Name'] } }),
    ).toBeUndefined();
    const unread = graphOf(node('Account', [], [], { fieldCount: 0 }), node('Contact', ['Email']));
    expect(copiedAsReadBefore(headOf(unread), wrote, NOW)).toBeUndefined();
  });

  it('says a field its graph never named may have been copied, and none it named and left', () => {
    const begun = {
      ...graphOf(node('Account', ['Site'], []), node('Contact', ['Email'])),
      leftAsChosen: true as const,
    };
    const now = graphOf(node('Account', ['Name', 'Site']), node('Contact', ['Email']));
    expect(copiedAsReadBefore(headOf(begun), wrote, now)).toEqual({
      objects: [{ objectApiName: 'Account', fields: ['Name'] }],
      unsure: true,
    });
  });

  it('says nothing of a run whose fields were read for it, or that copied none of them', () => {
    expect(copiedAsReadBefore(headOf({ ...THEN, leftAsChosen: true }), wrote, NOW)).toBeUndefined();
    expect(copiedAsReadBefore(headOf(NOW), wrote, NOW)).toBeUndefined();
    expect(copiedAsReadBefore(headOf(THEN), storeOf([]), NOW)).toBeUndefined();
  });

  it('is read of the journal of the run, which it lets go', async () => {
    const close = vi.fn();
    const journals = {
      headAt: async () => ({ resume: headOf(THEN) }),
      openAt: () => ({ ...wrote, close }),
    } as unknown as Parameters<typeof copiedBefore>[0];

    expect(await copiedBefore(journals, 'run-1.ndjson', NOW, CONFIG)).toMatchObject({
      objects: [{ objectApiName: 'Account' }],
    });
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('the fields the source holds nothing in', () => {
  it('are looked for on the records that part wrote, kept beside the list, and named after the others', async () => {
    const then = graphOf(node('Account', []));
    const now = graphOf(node('Account', ['BillingCity', 'Name', 'Phone']));
    const journals = {
      headAt: async () => ({ resume: headOf(then) }),
      openAt: () => ({
        mappings: () => [
          { kind: 'existing', objectApiName: 'Account', sourceId: '001000000000009AAA' },
          { kind: 'created', objectApiName: 'Account', sourceId: '001000000000001AAA' },
        ],
        close: () => {},
      }),
    } as unknown as Parameters<typeof copiedBefore>[0];
    const query = vi.fn(async () => ({ records: [{ Name: 'Harborline', BillingCity: 'Lyon' }] }));

    const copied = await copiedBefore(journals, 'run-1.ndjson', now, CONFIG, query);

    expect(query.mock.calls).toEqual([
      ["SELECT BillingCity, Name, Phone FROM Account WHERE Id IN ('001000000000001AAA')"],
    ]);
    expect(copied?.objects).toEqual([
      { objectApiName: 'Account', fields: ['BillingCity', 'Name', 'Phone'], empty: ['Phone'] },
    ]);
    const lines = copiedBeforeLines(copied!, { source: 'SRC', target: 'TGT' }, 'run-1.ndjson');
    expect(lines).toContain('  Account: Name, BillingCity, Phone');
  });
});

describe('what a clone says of them', () => {
  const copied = { objects: [{ objectApiName: 'Account', fields: ['Name', 'Site'] }] };
  const run = { source: 'SRC', target: 'TGT' };

  it('names the object, its fields, and both ways to put those records right', () => {
    expect(copiedBeforeLines(copied, run, 'run-1.ndjson')).toEqual([
      'the records this run has already written to TGT hold these personal fields as SRC holds ' +
        'them; it anonymizes them in what it has left to write:',
      '  Account: Name, Site',
      `to put those records right: ${commandOf('clone')} --remove run-1.ndjson --target TGT ` +
        'deletes what the run created, then run the clone again; or mask them in place, in DataOps',
    ]);
    expect(copiedBeforeLines({ ...copied, unsure: true }, run, 'run-1.ndjson')[0]).toContain(
      'already written to TGT may hold these personal fields',
    );
  });

  it('is kept for its JSON as its lines are read, and nothing is read for a clone that anonymizes nothing', async () => {
    const headAt = vi.fn(async () => ({ resume: headOf(THEN) }));
    const journals = {
      headAt,
      openAt: () => ({
        ...storeOf([{ kind: 'created', objectApiName: 'Account' }]),
        close: () => {},
      }),
    } as unknown as Parameters<typeof copiedBeforeSaid>[0]['journals'];
    const taking = { journals, journal: 'run-1.ndjson', graph: NOW, config: CONFIG, run };
    const anonymization: CloneAnonymization = { mode: 'everything', copied: {} };

    expect(await copiedBeforeSaid(taking, undefined)).toEqual([]);
    expect(headAt).not.toHaveBeenCalled();
    expect(await copiedBeforeSaid(taking, anonymization)).toContain('  Account: Name');
    expect(anonymization.copiedAsReadBefore?.objects).toEqual([
      { objectApiName: 'Account', fields: ['Name'] },
    ]);
  });

  it('is in its JSON only when there is some', () => {
    const anonymization = { mode: 'everything' as const, copied: {} };
    expect(copiedBeforeJson({ ...anonymization, copiedAsReadBefore: copied })).toEqual({
      copiedAsReadBefore: copied,
    });
    expect(copiedBeforeJson(anonymization)).toEqual({});
    expect(copiedBeforeJson(undefined)).toEqual({});
  });
});
