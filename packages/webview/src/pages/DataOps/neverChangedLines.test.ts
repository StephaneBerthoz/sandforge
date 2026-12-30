import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { neverChangedLines } from './neverChangedLines';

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

  it('names apart another object whose records the org said no one may change', () => {
    const [counted, ...ways] = lines(
      { objectApiName: 'EmailMessage', neverChanged: 2 },
      { objectApiName: 'FeedItem', neverChanged: 3 },
      { objectApiName: 'Contact' },
    );
    expect(counted).toContain('2 EmailMessage, 3 FeedItem');
    expect(ways).toHaveLength(2);
    expect(ways[1]).toContain('Of FeedItem, the org answered that no one may change');
  });

  it('says nothing where every record may be changed', () => {
    expect(lines({ objectApiName: 'Contact', neverChanged: 0 })).toEqual([]);
  });
});
