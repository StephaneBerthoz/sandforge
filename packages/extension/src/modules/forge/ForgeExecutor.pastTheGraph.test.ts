import { describe, it, expect, vi } from 'vitest';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo } from './ForgeExecutor.js';
import type { ChildRelationship } from './GraphDiscoveryService.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What goes with a record of the clone and was not read under it: the order
 * in Draft whose lines stayed in the source passed for whole, "OrderItem 2
 * done" being the lines of the order beside it.
 */

const required = { nillable: false };

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, textField('Name')],
  Contact: [idField, textField('LastName'), lookupField('AccountId', 'Account')],
  Opportunity: [idField, textField('Name'), lookupField('AccountId', 'Account')],
  Order: [
    idField,
    textField('Name'),
    lookupField('AccountId', 'Account', required),
    textField('Status', required),
  ],
  OrderItem: [idField, textField('Description'), lookupField('OrderId', 'Order', required)],
  OpportunityLineItem: [
    idField,
    textField('Description'),
    lookupField('OpportunityId', 'Opportunity', required),
  ],
  OpportunityContactRole: [
    idField,
    textField('Role'),
    lookupField('OpportunityId', 'Opportunity', required),
    lookupField('ContactId', 'Contact', required),
  ],
};

const child = (childSObject: string, field: string): ChildRelationship => ({
  childSObject,
  field,
  relationshipName: '',
  isCascadeDelete: true,
});

const CHILDREN: Record<string, ChildRelationship[]> = {
  Account: [child('Order', 'AccountId')],
  Contact: [child('OpportunityContactRole', 'ContactId')],
  Order: [child('OrderItem', 'OrderId')],
  Opportunity: [
    child('OpportunityLineItem', 'OpportunityId'),
    child('OpportunityContactRole', 'OpportunityId'),
  ],
};

const ACCOUNT = '001000000000001AAA';
const DRAFT = '801000000000001AAA';
const ACTIVATED = '801000000000002AAA';
const CONTACT = '003000000000001AAA';
const OTHER_CONTACT = '003000000000002AAA';
const DEAL = '006000000000001AAA';
const OTHER_DEAL = '006000000000002AAA';
const OTHER_ACCOUNT = '001000000000002AAA';

/**
 * The rows of the source: an account with two orders of two lines each, and a
 * contact with a role on its deal, of one line, and on the deal of another
 * account, of three.
 */
const ROWS: Record<string, FakeRow[]> = {
  Account: [
    { Id: ACCOUNT, Name: 'Acme' },
    { Id: OTHER_ACCOUNT, Name: 'Other' },
  ],
  Contact: [
    { Id: CONTACT, LastName: 'One', AccountId: ACCOUNT },
    { Id: OTHER_CONTACT, LastName: 'Two', AccountId: OTHER_ACCOUNT },
  ],
  Opportunity: [
    { Id: DEAL, Name: 'Deal', AccountId: ACCOUNT },
    { Id: OTHER_DEAL, Name: 'Other deal', AccountId: OTHER_ACCOUNT },
  ],
  Order: [
    { Id: DRAFT, Name: 'In draft', AccountId: ACCOUNT, Status: 'Draft' },
    { Id: ACTIVATED, Name: 'Activated', AccountId: ACCOUNT, Status: 'Activated' },
  ],
  OrderItem: [
    { Id: '802000000000001AAA', Description: 'draft 1', OrderId: DRAFT },
    { Id: '802000000000002AAA', Description: 'draft 2', OrderId: DRAFT },
    { Id: '802000000000003AAA', Description: 'activated 1', OrderId: ACTIVATED },
    { Id: '802000000000004AAA', Description: 'activated 2', OrderId: ACTIVATED },
  ],
  OpportunityLineItem: ['1', '2', '3', '4'].map((n) => ({
    Id: `00k00000000000${n}AAA`,
    Description: `line ${n}`,
    OpportunityId: n === '1' ? DEAL : OTHER_DEAL,
  })),
  OpportunityContactRole: [
    { Id: '00K000000000001AAA', Role: 'Own', OpportunityId: DEAL, ContactId: CONTACT },
    { Id: '00K000000000002AAA', Role: 'Guest', OpportunityId: OTHER_DEAL, ContactId: CONTACT },
    { Id: '00K000000000003AAA', Role: 'Host', OpportunityId: OTHER_DEAL, ContactId: OTHER_CONTACT },
  ],
};

/** The graph of `levels`, the objects of each, and an edge per lookup between two of them. */
function graph(...levels: string[][]) {
  const objects = levels.flat();
  return graphOf(
    levels.flatMap((names, level) => names.map((name) => graphNode(name, level))),
    objects.flatMap((name) =>
      FIELDS[name].flatMap(({ referenceTo = [], nillable }) =>
        referenceTo
          .filter((parent) => objects.includes(parent))
          .map((parent) => graphEdge(parent, name, nillable === false)),
      ),
    ),
  );
}

async function clone(of: ReturnType<typeof graph>, options: ExecuteOptions, rows = ROWS) {
  const org = keptTargetOrg(FIELDS, rows);
  const summary = await new ForgeExecutor({
    ...org.deps,
    childrenOf: async (_org, object) => CHILDREN[object] ?? [],
    // The reader of the fake org takes no statement without a WHERE.
    countRecords: async (_org, soql) =>
      soql.includes(' WHERE ')
        ? selectRows(rows, soql).length
        : (rows[soql.slice(soql.indexOf(' FROM ') + 6)]?.length ?? 0),
  }).execute(of, 'src', 'tgt', () => undefined, options);
  const names = (object: string) =>
    org.rowsOf(object).map((row) => row['Description'] ?? row['Role'] ?? row['Name']);
  const notes = summary.errors.flatMap(({ objectApiName, samples }) =>
    samples.flatMap(({ messages }) => messages.map((said) => `${objectApiName}: ${said}`)),
  );
  return { summary, names, notes, org };
}

const FROM_THE_ACCOUNT: ExecuteOptions = {
  rootRecordId: ACCOUNT,
  rootObjectApiName: 'Account',
};
const FROM_THE_CONTACT: ExecuteOptions = {
  rootRecordId: CONTACT,
  rootObjectApiName: 'Contact',
};

/** What the run says of the draft order's lines. */
const LINES_OF_THE_DRAFT =
  'OrderItem: 2 OrderItem records of the Order records cloned were left out: the graph of this ' +
  'clone stops before OrderItem, and the clone added only those of the Order records past ' +
  'Draft, which need them to get their status back. A clone 2 levels deep brings them.';

describe('ForgeExecutor, the lines of an order in Draft the graph stops before', () => {
  it('are counted and said, beside those of the activated order, which come', async () => {
    const { names, notes, summary, org } = await clone(
      graph(['Account'], ['Order']),
      FROM_THE_ACCOUNT,
    );

    expect(names('Order')).toEqual(['In draft', 'Activated']);
    expect(org.rowsOf('Order').map((row) => row['Status'])).toEqual(['Draft', 'Activated']);
    expect(names('OrderItem')).toEqual(['activated 1', 'activated 2']);
    expect(notes).toEqual([LINES_OF_THE_DRAFT]);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('are said the same before the run, by its dry run', async () => {
    const { names, notes } = await clone(graph(['Account'], ['Order']), {
      ...FROM_THE_ACCOUNT,
      dryRun: true,
    });

    expect(names('Order')).toEqual([]);
    expect(notes).toEqual([LINES_OF_THE_DRAFT]);
  });

  it('are said of a clone of whole tables too', async () => {
    const { names, notes } = await clone(graph(['Account'], ['Order']), {});

    expect(names('OrderItem')).toEqual(['activated 1', 'activated 2']);
    expect(notes).toEqual([LINES_OF_THE_DRAFT]);
  });

  it('come, and nothing is said, with the graph the note names', async () => {
    const { names, notes } = await clone(
      graph(['Account'], ['Order'], ['OrderItem']),
      FROM_THE_ACCOUNT,
    );

    expect(names('OrderItem')).toHaveLength(4);
    expect(notes).toEqual([]);
  });

  it('are nothing to say when the order in Draft has none, or the user left them out', async () => {
    const rows = { ...ROWS, OrderItem: ROWS['OrderItem'].slice(2) };

    expect((await clone(graph(['Account'], ['Order']), FROM_THE_ACCOUNT, rows)).notes).toEqual([]);
    const { notes } = await clone(graph(['Account'], ['Order']), {
      ...FROM_THE_ACCOUNT,
      excludedObjects: ['OrderItem'],
    });
    expect(notes.join()).not.toContain('in Draft');
    expect(notes.join()).not.toContain('left out: the graph');
  });
});

describe('ForgeExecutor, what goes with a record read by its id for the row that names it', () => {
  const GRAPH = () =>
    graph(
      ['Contact'],
      ['Account', 'OpportunityContactRole'],
      ['Opportunity'],
      ['OpportunityLineItem'],
    );

  it('is counted and said, by object, though the graph holds the object', async () => {
    const { names, notes, summary } = await clone(GRAPH(), FROM_THE_CONTACT);

    // The other deal comes for the role of the contact cloned, and brings nothing.
    expect(names('OpportunityContactRole')).toEqual(['Own', 'Guest']);
    expect(names('Opportunity')).toEqual(['Deal', 'Other deal']);
    expect(names('OpportunityLineItem')).toEqual(['line 1']);
    expect(notes).toEqual([
      'OpportunityLineItem: 3 OpportunityLineItem records of the Opportunity records cloned were ' +
        'left out: the clone did not go down to OpportunityLineItem from the Opportunity records ' +
        'they go with. A clone that starts from those Opportunity records brings them.',
      // The role of the contact cloned is held, and is not one of those left.
      'OpportunityContactRole: 1 OpportunityContactRole record of the Opportunity records cloned ' +
        'was left out: the clone did not go down to OpportunityContactRole from the Opportunity ' +
        'record it goes with. A clone that starts from those Opportunity records brings it.',
      'Opportunity: Written with the lookup empty: the Account record it points at is not in the clone.',
    ]);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('is said the same by the dry run', async () => {
    const real = await clone(GRAPH(), FROM_THE_CONTACT);
    const dry = await clone(GRAPH(), { ...FROM_THE_CONTACT, dryRun: true });

    expect(dry.notes).toEqual(real.notes);
  });

  it('comes with a clone that starts from the record the note names', async () => {
    const { names, notes } = await clone(
      graph(['Opportunity'], ['OpportunityContactRole', 'OpportunityLineItem'], ['Contact']),
      { rootRecordId: OTHER_DEAL, rootObjectApiName: 'Opportunity' },
    );

    expect(names('OpportunityLineItem')).toEqual(['line 2', 'line 3', 'line 4']);
    expect(names('OpportunityContactRole')).toEqual(['Guest', 'Host']);
    expect(notes.join(' ')).not.toContain('did not go down');
  });
});

describe('ForgeExecutor, what the filter on an object keeps out', () => {
  const filtered = { objectSoqlFilters: { Order: "Status = 'Draft'" } };
  const LEFT =
    'Order: 1 Order record under the records cloned was left out by the filter on Order. A clone ' +
    'without that filter reads it.';
  const GRAPH = () => graph(['Account'], ['Order'], ['OrderItem']);

  it('is counted and said, by the run and by its dry run', async () => {
    const { names, notes, summary } = await clone(GRAPH(), { ...FROM_THE_ACCOUNT, ...filtered });
    const dry = await clone(GRAPH(), { ...FROM_THE_ACCOUNT, ...filtered, dryRun: true });

    expect(names('Order')).toEqual(['In draft']);
    expect(notes).toEqual([LEFT]);
    expect(finishedRunStatus(summary)).toBe('success');
    expect(dry.notes).toEqual([LEFT]);
  });

  it('is counted of a clone of whole tables too', async () => {
    const { notes } = await clone(GRAPH(), filtered);

    expect(notes).toContain(
      'Order: 1 Order record was left out by the filter on Order. A clone without that filter ' +
        'reads it.',
    );
  });
});
