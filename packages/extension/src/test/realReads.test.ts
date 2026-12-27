import { beforeEach, describe, expect, it } from 'vitest';
import { forgetSurvey, surveyed } from './realDescribes.js';
import { readAsTheOrg, readsNamedIn } from './realReads.js';

const REFUSE = { mode: 'refuse' } as const;
const ASKED = { fake: 'mine' };

beforeEach(() => forgetSurvey());

describe('the fields a statement names', () => {
  it('are named clause by clause, an alias, a direction and a value left out', () => {
    expect(
      readsNamedIn(
        "SELECT Industry kind, COUNT(Id) n FROM Account WHERE (Name = 'Order BY LIMIT' OR NOT Site LIKE '%a\\'b%') " +
          "AND CreatedDate >= 2026-10-15T08:00:00Z AND LastModifiedDate = LAST_N_DAYS:7 AND Id NOT IN ('a', 'b') " +
          'GROUP BY Industry HAVING COUNT(Id) > 1 ORDER BY Industry DESC NULLS LAST, COUNT(Id) LIMIT 5 OFFSET 2',
      ),
    ).toEqual([
      {
        object: 'Account',
        select: ['Industry', 'Id'],
        where: ['Name', 'Site', 'CreatedDate', 'LastModifiedDate', 'Id'],
        groupBy: ['Industry'],
        orderBy: ['Industry', 'Id'],
      },
    ]);
  });

  it('are those of a semi-join too, as a read of its own, and never those of the children of a SELECT list', () => {
    const reads = readsNamedIn(
      'SELECT Id, (SELECT LastName FROM Contacts WHERE Email != null), Parent.Name FROM Account ' +
        "WHERE Id IN (SELECT AccountId FROM Contact WHERE Title = 'CFO' ORDER BY Email LIMIT 1) AND Site = null",
    );

    expect(
      reads.map(({ object, select, where, orderBy }) => ({ object, select, where, orderBy })),
    ).toEqual([
      { object: 'Account', select: ['Id', 'Parent.Name'], where: ['Id', 'Site'], orderBy: [] },
      { object: 'Contact', select: ['AccountId'], where: ['Title'], orderBy: ['Email'] },
    ]);
  });

  it('are none of a count, of every field asked, and of a text that is no statement', () => {
    expect(readsNamedIn('SELECT COUNT() FROM Task').map(({ select }) => select)).toEqual([[]]);
    expect(
      readsNamedIn('SELECT FIELDS(ALL) FROM Task LIMIT 200').map(({ select }) => select),
    ).toEqual([[]]);
    expect(readsNamedIn('DELETE FROM Task')).toEqual([]);
    expect(readsNamedIn('')).toEqual([]);
  });

  it('are those a date function reads', () => {
    expect(
      readsNamedIn(
        'SELECT CALENDAR_YEAR(CreatedDate) y FROM Case WHERE CALENDAR_YEAR(ClosedDate) = 2026 GROUP BY CALENDAR_YEAR(CreatedDate)',
      ),
    ).toEqual([
      {
        object: 'Case',
        select: ['CreatedDate'],
        where: ['ClosedDate'],
        groupBy: ['CreatedDate'],
        orderBy: [],
      },
    ]);
  });
});

describe('a statement asked of the real describes', () => {
  it('is refused for a column its object lacks, in any clause, its semi-join’s too', () => {
    for (const soql of [
      'SELECT Id, LastModifiedById FROM FeedItem',
      "SELECT Id FROM Task WHERE Name LIKE 'a%'",
      'SELECT Id FROM Account WHERE Id IN (SELECT LinkedEntityId FROM ContentDocumentLink WHERE CreatedDate = TODAY)',
    ]) {
      expect(readAsTheOrg(soql, REFUSE, ASKED)).toMatchObject({ errorCode: 'INVALID_FIELD' });
    }
    expect(readAsTheOrg('SELECT Id, Name__c FROM Task', REFUSE, ASKED)).toBeUndefined();
  });

  it('is answered, and counted, by a fake org told to survey', () => {
    const survey = { mode: 'survey' } as const;

    expect(readAsTheOrg('SELECT Name FROM Task', survey, ASKED)).toBeUndefined();

    expect(surveyed().map(({ fake, object, fields }) => [fake, object, fields])).toEqual([
      ['mine', 'Task', ['Name']],
    ]);
  });
});
