import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { neverChangedLines, notAllowedLines } from './neverChangedLines';

describe('neverChangedLines', () => {
  const lines = (...objects: Parameters<typeof neverChangedLines>[1]) =>
    neverChangedLines(i18n.t, objects);

  it('counts the emails sent or received, and says what is left to do of them', () => {
    const [counted, ...ways] = lines({ objectApiName: 'EmailMessage', neverChanged: 1200 });
    expect(counted).toContain('Not masked: 1,200 EmailMessage');
    expect(ways).toHaveLength(1);
    expect(ways[0]).toContain('delete the emails of the org, all of them');
    expect(ways[0]).toContain('in the Emptying tab');
  });

  it('gives the relations of the emails the way out of the emails, which they go with', () => {
    const [counted, ...ways] = lines(
      { objectApiName: 'EmailMessageRelation', neverChanged: 3 },
      { objectApiName: 'Contact' },
    );
    expect(counted).toContain('3 EmailMessageRelation');
    expect(ways).toEqual([expect.stringContaining('(EmailMessage, in the Emptying tab)')]);
  });

  it('says of the records of another object the code the org gave and their Ids, never of its others', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const codes = ['INVALID_OPERATION'];
    expect(
      notAllowedLines(i18n.t, [
        { objectApiName: 'Contact' },
        { objectApiName: 'Task', notAllowed: { records: 1, codes, ids: ['a'] } },
        { objectApiName: 'FeedItem', notAllowed: { records: 1200, codes, ids } },
      ]),
    ).toEqual([
      'The org refused 1 Task under INVALID_OPERATION (a): they keep what they hold, and a resume would be refused the same way. To mask them, edit or delete those records, or make the copy again, anonymized.',
      expect.stringContaining('1,200 FeedItem under INVALID_OPERATION (a, b, c, d, e…)'),
    ]);
  });

  it('says nothing where every record may be changed', () => {
    expect(lines({ objectApiName: 'Contact', neverChanged: 0 })).toEqual([]);
  });
});
