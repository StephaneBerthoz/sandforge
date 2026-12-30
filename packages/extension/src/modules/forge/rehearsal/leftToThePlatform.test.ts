import { describe, it, expect } from 'vitest';
import { leftToThePlatform, type NotWrittenWith } from './leftToThePlatform.js';
import type { RehearsedRow } from './RehearsalWriter.js';

const row = (seq: number, objectApiName: string): RehearsedRow => ({
  seq,
  objectApiName,
  fields: {},
  placeholderId: `row${seq}`,
});
const [KIM, LEE, EMAIL, RELATION] = [
  'Contact',
  'Contact',
  'EmailMessage',
  'EmailMessageRelation',
].map((objectApiName, seq) => row(seq, objectApiName));
const RECORDS: Record<string, { objectApiName: string; rows: RehearsedRow[] }> = {
  relationOfKim: { objectApiName: 'AccountContactRelation', rows: [KIM] },
  relationOfLee: { objectApiName: 'AccountContactRelation', rows: [LEE] },
  taskOfTheEmail: { objectApiName: 'Task', rows: [EMAIL, RELATION] },
  copiedLine: { objectApiName: 'QuoteLineItem', rows: [KIM] },
};
const TABLE = {
  '003A': 'row0',
  '003B': 'row1',
  '07kA': 'relationOfKim',
  '07kB': 'relationOfLee',
  '00TA': 'taskOfTheEmail',
};
const COUNTED = [
  { objectApiName: 'AccountContactRelation', rows: 2 },
  { objectApiName: 'Task', rows: 1 },
];

const left = (
  reasons: ReadonlyMap<RehearsedRow, NotWrittenWith>,
  table: Record<string, string> = TABLE,
) =>
  leftToThePlatform(
    COUNTED,
    table,
    (id) => RECORDS[id],
    (each) => reasons.get(each),
  );

describe('the rows a run leaves to the platform, once the target has answered', () => {
  it('stay the platform’s when the target creates the records they go with', () => {
    expect(left(new Map())).toEqual({ writtenByThePlatform: COUNTED, notJudged: [] });
  });

  it('are not judged when the record they go with is linked, and the others stay the platform’s', () => {
    expect(left(new Map([[KIM, 'record_linked']]))).toEqual({
      writtenByThePlatform: [
        { objectApiName: 'AccountContactRelation', rows: 1 },
        { objectApiName: 'Task', rows: 1 },
      ],
      notJudged: [{ objectApiName: 'AccountContactRelation', reason: 'record_linked' }],
    });
  });

  it('are said under the refusal, of two records they go with, one linked and one refused', () => {
    const reasons = new Map<RehearsedRow, NotWrittenWith>([
      [EMAIL, 'record_linked'],
      [RELATION, 'parent_refused'],
    ]);
    expect(left(reasons)).toEqual({
      writtenByThePlatform: [{ objectApiName: 'AccountContactRelation', rows: 2 }],
      notJudged: [{ objectApiName: 'Task', reason: 'parent_refused' }],
    });
  });

  it('are not judged either when the run counts them as created, the copied lines of a quote', () => {
    const { writtenByThePlatform, notJudged } = left(new Map([[KIM, 'record_linked']]), {
      '0QLA': 'copiedLine',
    });
    expect(writtenByThePlatform).toEqual(COUNTED);
    expect(notJudged).toEqual([{ objectApiName: 'QuoteLineItem', reason: 'record_linked' }]);
  });
});
