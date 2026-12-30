import { describe, expect, it } from 'vitest';
import {
  keepsOwnersByName,
  readsNamesOfWholeTables,
  type ForgeNamesRun,
} from './forge-names-read.js';

const TABLES: ForgeNamesRun = {
  fromRecords: false,
  wholeOrg: false,
  files: false,
  objects: ['Account', 'Contact'],
};
const WHOLE_ORG: ForgeNamesRun = { ...TABLES, wholeOrg: true };

describe('readsNamesOfWholeTables', () => {
  it('is true of tables read whole, of one alone among filtered ones, and of the whole org', () => {
    expect(readsNamesOfWholeTables(TABLES, {})).toBe(true);
    expect(readsNamesOfWholeTables(TABLES, { objectSoqlFilters: { Contact: "Email != ''" } })).toBe(
      true,
    );
    expect(readsNamesOfWholeTables(WHOLE_ORG, {})).toBe(true);
    // The whole org is read page by page whatever it holds.
    expect(
      readsNamesOfWholeTables(
        { ...WHOLE_ORG, files: true, objects: ['Contact', 'EmailMessage'] },
        {},
      ),
    ).toBe(true);
  });

  it('is false of a clone of records, whatever it reaches', () => {
    expect(readsNamesOfWholeTables({ ...TABLES, fromRecords: true }, {})).toBe(false);
  });

  it('is false of tables all under a filter, but for those held to a number of records', () => {
    const objectSoqlFilters = { Account: "Industry = 'Energy'", Contact: "Email != ''" };
    expect(readsNamesOfWholeTables(TABLES, { objectSoqlFilters })).toBe(false);
    // Under a cap, the names are those of all the rows the filter takes.
    expect(readsNamesOfWholeTables(TABLES, { objectSoqlFilters, maxRecordsPerObject: 10 })).toBe(
      true,
    );
    expect(readsNamesOfWholeTables(TABLES, { objectSoqlFilters, maxRecordsPerObject: 0 })).toBe(
      false,
    );
  });

  it('is false of tables read before the first write, with their files or their emails', () => {
    expect(readsNamesOfWholeTables({ ...TABLES, files: true }, {})).toBe(false);
    expect(readsNamesOfWholeTables({ ...TABLES, objects: ['Contact', 'EmailMessage'] }, {})).toBe(
      false,
    );
  });

  it('is false of a sample, whose names are those of the records it draws, but for an object asked whole', () => {
    expect(readsNamesOfWholeTables(WHOLE_ORG, { sample: {} })).toBe(false);
    expect(readsNamesOfWholeTables(WHOLE_ORG, { sample: { whole: ['Region__c'] } })).toBe(false);
    expect(readsNamesOfWholeTables(WHOLE_ORG, { sample: { whole: ['Contact'] } })).toBe(true);
  });
});

describe('keepsOwnersByName', () => {
  it('says a clone of whole tables does unless told otherwise, and one of records only when told', () => {
    expect(keepsOwnersByName({ fromRecords: false })).toBe(true);
    expect(keepsOwnersByName({ fromRecords: true })).toBe(false);
    expect(keepsOwnersByName({ fromRecords: false }, 'me')).toBe(false);
    expect(keepsOwnersByName({ fromRecords: true }, 'same')).toBe(true);
  });
});
