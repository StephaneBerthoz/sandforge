import { describe, expect, it } from 'vitest';

import { archivedAsked } from '../modules/dataops/archivedActivities.js';
import { plainRead } from './plainRead.js';

describe('plainRead', () => {
  it.each([
    'SELECT COUNT() FROM Task',
    "SELECT Id, Subject FROM Task WHERE WhoId IN ('a', 'b')",
    "SELECT Id FROM Event WHERE CreatedById = 'a' AND Id > 'b' ORDER BY Id LIMIT 5",
  ])('gives back the statement a read of the archived ones was made from: %s', (statement) => {
    const { soql, options } = archivedAsked(statement);
    expect(options).toEqual({ scanAll: true });
    expect(plainRead(soql, options)).toEqual({ soql: statement });
  });

  it('leaves a plain query, and a read of the bin, as they are', () => {
    const plain = "SELECT Id FROM Contact WHERE Id = 'a'";
    expect(plainRead(plain)).toEqual({ soql: plain });
    const bin = "SELECT Id FROM Task WHERE Id IN ('a') AND IsDeleted = true";
    expect(plainRead(bin, { scanAll: true })).toEqual({ soql: bin, options: { scanAll: true } });
  });
});
