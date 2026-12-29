import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';

import { namesOfWholeTables } from './namesOfWholeTables';

type Review = Parameters<typeof namesOfWholeTables>[0];

const NO_FILES: Review['fileCopy'] = { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false };

/** Review of a run of `config`, its accounts checked and its contacts as said. */
function review(
  config: Partial<ForgeConfig> | null,
  { contacts = true, files = false }: { contacts?: boolean; files?: boolean } = {},
): Review {
  return {
    config: config as Review['config'],
    graph: {
      nodes: [
        { objectApiName: 'Account', included: true },
        { objectApiName: 'Contact', included: contacts },
      ],
    } as ForgeGraph,
    fileCopy: { ...NO_FILES, enabled: files },
  };
}

const TABLES = { inputMode: 'soql', soqlQuery: 'SELECT Id FROM Account' } as const;

describe('namesOfWholeTables', () => {
  it('is true of the whole org and of tables read whole', () => {
    expect(namesOfWholeTables(review({ inputMode: 'org', depth: 'all' }))).toBe(true);
    expect(namesOfWholeTables(review(TABLES))).toBe(true);
  });

  it('is false of a clone of a record, of the records a query chooses, and of tables with their files', () => {
    expect(
      namesOfWholeTables(review({ inputMode: 'record', recordId: '001000000000001AAA' })),
    ).toBe(false);
    expect(namesOfWholeTables(review({ ...TABLES, queryScope: 'records' }))).toBe(false);
    expect(namesOfWholeTables(review(TABLES, { files: true }))).toBe(false);
  });

  it('goes by the objects checked alone, each under its filter', () => {
    const filtered = { ...TABLES, objectSoqlFilters: { Account: "Industry = 'Energy'" } };
    expect(namesOfWholeTables(review(filtered))).toBe(true);
    expect(namesOfWholeTables(review(filtered, { contacts: false }))).toBe(false);
  });

  it('is false with no run or no graph to go by', () => {
    expect(namesOfWholeTables(review(null))).toBe(false);
    expect(namesOfWholeTables({ ...review(TABLES), graph: null })).toBe(false);
  });
});
