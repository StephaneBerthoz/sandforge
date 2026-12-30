import { describe, expect, it } from 'vitest';

import { emailListsLeftOut, relationsOfLists } from './cloneEmailRelations.js';

const LISTS = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'];
const fields = (closed: readonly string[] = [], hidden: readonly string[] = []) =>
  ['Subject', ...LISTS]
    .filter((name) => !hidden.includes(name))
    .map((name) => ({ name, type: 'textarea', createable: !closed.includes(name) }));

describe('emailListsLeftOut', () => {
  it('names the lists the emails go in without, whichever org leaves them out', () => {
    expect(emailListsLeftOut(fields(), fields())).toEqual([]);
    expect(emailListsLeftOut(fields([], ['CcAddress']), fields())).toEqual(['CcAddress']);
    expect(emailListsLeftOut(fields(), fields(['ToAddress'], ['BccAddress']))).toEqual([
      'ToAddress',
      'BccAddress',
    ]);
  });

  it('names none where the source only lets its user read them, as a copy reads them', () => {
    expect(emailListsLeftOut(fields(LISTS), fields())).toEqual([]);
  });

  it('names none of a target that does not say what it takes', () => {
    expect(emailListsLeftOut(fields(), [])).toEqual([]);
  });
});

describe('relationsOfLists', () => {
  it('is the condition of their relations, or of the others', () => {
    expect(relationsOfLists(['ToAddress', 'CcAddress'])).toBe(
      "RelationType IN ('ToAddress', 'CcAddress')",
    );
    expect(relationsOfLists(['ToAddress'], true)).toBe("RelationType NOT IN ('ToAddress')");
  });
});
