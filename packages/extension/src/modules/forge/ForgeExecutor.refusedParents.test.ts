import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { FieldInfo, ForgeExecutorDeps, InsertResult } from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Whole tables copied into a sandbox that shares its ids with the source: the
 * target holds a record of its own under the id of one it refused from the
 * run. A lookup at one object goes empty; one that can point at several, a
 * task's `WhatId`, went as read, and the copy stood under the target's record.
 */

const REFUSED = '001SRC000000001AAA';
const WRITTEN = '001SRC000000002AAA';
/** An account the run does not read: its table was filtered. */
const NOT_READ = '001SRC000000003AAA';
/** A record of an object the run does not copy. */
const CAMPAIGN = '701SRC000000001AAA';

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
});
const lookup = (name: string, targets: string[]): FieldInfo => ({
  ...text(name),
  isReference: true,
  referenceTo: targets,
  nillable: true,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name')],
  Contact: [idField, text('LastName'), lookup('AccountId', ['Account'])],
  Task: [idField, text('Subject'), lookup('WhatId', ['Account', 'Campaign'])],
};

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
  objectApiName,
  recordCount: 1,
  fieldCount: 3,
  status: 'idle',
  progress: 0,
  included: true,
  piiFields: [],
  anonymizeFields: [],
  level,
  successCount: 0,
  failureCount: 0,
  errors: [],
  createableFieldCount: 2,
  estimatedSizeMB: 0,
  estimatedApiCalls: 1,
  batchStrategy: 'rest',
});
const edge = (parent: string, child: string): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName: `${parent}To${child}`,
  type: 'lookup',
});
const graph: ForgeGraph = {
  nodes: [node('Account', 0), node('Contact', 1), node('Task', 1)],
  edges: [edge('Account', 'Contact'), edge('Account', 'Task')],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const source: Record<string, FakeRow[]> = {
  Account: [
    { Id: REFUSED, Name: 'Closed' },
    { Id: WRITTEN, Name: 'Open' },
    { Id: '001SRC000000004AAA', Name: 'Third' },
  ],
  Contact: [
    { Id: '003SRC000000001AAA', LastName: 'Roe', AccountId: REFUSED },
    { Id: '003SRC000000002AAA', LastName: 'Poe', AccountId: WRITTEN },
  ],
  Task: [
    { Id: '00TSRC000000001AAA', Subject: 'Under the refused', WhatId: REFUSED },
    { Id: '00TSRC000000002AAA', Subject: 'Under the written', WhatId: WRITTEN },
    { Id: '00TSRC000000003AAA', Subject: 'Under one not read', WhatId: NOT_READ },
    { Id: '00TSRC000000004AAA', Subject: 'Under a campaign', WhatId: CAMPAIGN },
  ],
};

/** The run of whole tables into a target that holds each of these ids and refuses one account. */
async function run() {
  const held: Record<string, FakeRow[]> = {
    Account: [REFUSED, WRITTEN, NOT_READ].map((Id) => ({ Id })),
    Campaign: [{ Id: CAMPAIGN }],
  };
  const sent: Record<string, Array<Record<string, unknown>>> = {};
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      const tables = org === 'src' ? source : held;
      const whole = /^SELECT .+? FROM (\w+)(?: (?:ORDER|LIMIT)\b.*)?$/.exec(soql);
      return whole ? (tables[whole[1]] ?? []).map((row) => ({ ...row })) : selectRows(tables, soql);
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) => {
      (sent[object] ??= []).push(...rows.map((row) => ({ ...row })));
      return rows.map((row): InsertResult =>
        row['Name'] === 'Closed'
          ? {
              id: '',
              success: false,
              errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: No closed account'],
            }
          : {
              id: `new ${String(row['Name'] ?? row['LastName'] ?? row['Subject'])}`,
              success: true,
              errors: [],
            },
      );
    }),
    updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    ),
  } satisfies ForgeExecutorDeps;
  const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
    referenceFallback: 'keep',
  });
  const whatOf = (subject: string): unknown =>
    sent['Task'].find((row) => row['Subject'] === subject)?.['WhatId'] ?? null;
  return { sent, summary, whatOf, updated: deps.updateRecords.mock.calls };
}

describe('a run of whole tables whose target refused a parent', () => {
  it('writes a task of a refused account without it, never under the record the target holds by that id', async () => {
    const { whatOf, sent, summary, updated } = await run();

    expect(whatOf('Under the refused')).toBeNull();
    expect(whatOf('Under the written')).toBe('new Open');
    // As a lookup at one object always went.
    expect(sent['Contact'][0]['AccountId'] ?? null).toBeNull();
    expect(JSON.stringify(updated)).not.toContain(REFUSED);
    // Both are named as the lookups the run could not fill in.
    const said = summary.errors.flatMap(({ samples }) => samples.map((each) => each.recordSummary));
    expect(said).toContainEqual(expect.stringMatching(/^Contact .* AccountId=/));
    expect(said).toContainEqual(expect.stringMatching(/^Task .* WhatId=/));
  });

  it('still carries as read the id of a record the run did not read, which the target holds', async () => {
    const { whatOf } = await run();

    expect(whatOf('Under one not read')).toBe(NOT_READ);
    expect(whatOf('Under a campaign')).toBe(CAMPAIGN);
  });
});
