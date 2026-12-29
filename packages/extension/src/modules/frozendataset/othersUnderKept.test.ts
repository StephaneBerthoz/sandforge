import { describe, expect, it } from 'vitest';
import { OthersUnderKept, othersUnderKeptLines } from './othersUnderKept.js';

const OF_A_LOAD = '003000000000001';
const DEACTIVATED = '003000000000002';
const BY_HAND = '003000000000003';

/** What is said of these contacts, each `[key, active]`, under a sas naming one deactivated. */
function said(contacts: Array<[string, boolean]>, whole = true) {
  const others = new OthersUnderKept((key) => key === OF_A_LOAD, {
    keys: new Set([DEACTIVATED]),
    whole,
  });
  for (const [key, active] of contacts) others.see({ objectApiName: 'Contact', key, active });
  return others.said();
}

describe('OthersUnderKept', () => {
  it('says nothing of the records of a load, nor of those a reload deactivated', () => {
    expect(
      said([
        [OF_A_LOAD, true],
        [OF_A_LOAD, false],
        [DEACTIVATED, false],
      ]),
    ).toBeUndefined();
  });

  it('says nothing of a record the platform wrote with the one it hangs from, read under another first or after', () => {
    // A contact's direct relation hangs from the contact it was written with
    // and from the contact's account.
    const relation = { objectApiName: 'AccountContactRelation', key: BY_HAND, active: true };
    for (const order of [
      [relation, { ...relation, ofItsParent: true as const }],
      [{ ...relation, ofItsParent: true as const }, relation],
    ]) {
      const others = new OthersUnderKept(() => false, { keys: new Set(), whole: true });
      for (const record of order) others.see(record);
      expect(others.said()).toBeUndefined();
    }
  });

  it('counts as someone’s an inactive record no reload deactivated', () => {
    expect(said([[BY_HAND, false]])).toEqual({ someones: { Contact: 1 }, untold: {} });
  });

  it('counts as someone’s a record a reload deactivated and someone activated again', () => {
    expect(said([[DEACTIVATED, true]])).toEqual({ someones: { Contact: 1 }, untold: {} });
  });

  it('does not tell whose an inactive record is when the sas may not name them all', () => {
    expect(
      said(
        [
          [BY_HAND, false],
          ['003000000000004', true],
        ],
        false,
      ),
    ).toEqual({ someones: { Contact: 1 }, untold: { Contact: 1 } });
  });

  it('counts once a record read under two of the records kept', () => {
    expect(
      said([
        [BY_HAND, false],
        [BY_HAND, false],
      ]),
    ).toEqual({ someones: { Contact: 1 }, untold: {} });
  });
});

describe('othersUnderKeptLines', () => {
  it('gives no line without any', () => {
    expect(othersUnderKeptLines(undefined)).toEqual([]);
  });

  it('gives a line to someone’s, and one to those it cannot tell', () => {
    expect(
      othersUnderKeptLines({ someones: { Contact: 1, Lead: 2 }, untold: { Contact: 3 } }),
    ).toEqual([
      "of what hangs from them, written by no load of the sas, someone's: Contact (1), Lead (2)",
      'of what hangs from them, inactive and written by no load the sas still names: Contact (3) ' +
        '— an earlier reload deactivated them, or someone did: the sas holds loads from before ' +
        'it was recorded',
    ]);
  });
});
