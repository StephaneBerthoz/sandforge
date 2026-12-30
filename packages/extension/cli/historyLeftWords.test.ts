import { describe, expect, it } from 'vitest';

import { historyLeftLines } from './historyLeftWords.js';
import { typedWord } from './invocation.js';

describe('historyLeftLines', () => {
  it('says nothing of a run that left nothing', () => {
    expect(historyLeftLines(undefined, 'UAT')).toEqual([]);
    expect(historyLeftLines([], 'UAT')).toEqual([]);
  });

  it('counts the lines and the posts by object, and gives the line that deletes them, an object a run', () => {
    const lines = historyLeftLines(
      [
        { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 12, atLeast: true },
        {
          ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true, left: 3 },
          commented: 1,
        },
        { objectApiName: 'Lead', historyObject: 'LeadHistory', left: 2 },
      ],
      'my org',
    );
    expect(lines[1]).toContain('Contact: at least 12 line(s) of ContactHistory hold a value');
    expect(lines[2]).toContain('3 post(s) of ContactFeed');
    expect(lines[2]).toContain('people commented on 1 of them');
    const [contact, lead] = lines.slice(-2);
    expect(contact?.split('anonymize --org ')[1]).toBe(
      `${typedWord('my org')} --object Contact --anonymize-everything --purge-history --purge-commented-posts`,
    );
    expect(lead).toMatch(/--object Lead --anonymize-everything --purge-history$/);
  });

  it('says what was not read by its code, and no line to delete what is not known', () => {
    const lines = historyLeftLines(
      [{ objectApiName: 'Contact', feed: true, unread: 'INSUFFICIENT_ACCESS' }],
      'UAT',
    );
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('was not read (INSUFFICIENT_ACCESS)');
  });
});
