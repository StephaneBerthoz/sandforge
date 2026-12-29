import type { SyncNoteWords } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import { localInstant } from './formatters';
import { refusalSentences } from './refusalSentences';

/** A catalogue that shows what each key was given. */
const t = (key: string, options: Record<string, unknown> = {}): string =>
  `${key}(${Object.entries(options)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')})`;

describe('refusalSentences', () => {
  it('says each sentence in turn, its counts as the language writes them', () => {
    expect(
      refusalSentences(
        [
          { key: 'a.full', params: { number: '12000', max: '1,000' } },
          { key: 'a.way', params: {} },
        ],
        t,
        { box: 'Mask in slices' },
      ),
    ).toBe('a.full(box=Mask in slices,number=12,000,max=1,000) a.way(box=Mask in slices)');
  });

  it('says a list item by item, the brackets of its fields left out', () => {
    expect(
      refusalSentences(
        [
          {
            key: 'a.denied',
            params: {
              denied: [
                { key: 'a.fields', params: { fields: '[Email, Phone]' } },
                { key: 'a.object', params: { apiName: 'Lead' } },
              ],
            },
          },
        ],
        t,
      ),
    ).toBe('a.denied(denied=a.fields(fields=Email, Phone); a.object(apiName=Lead))');
  });

  it('says each call waited for as a sentence, its count, its object and its time as a page does', () => {
    const until = '2026-10-05T10:20:30Z';
    const calls: SyncNoteWords[] = [
      { key: 'c.open', params: { count: 1200, apiName: 'Lead', until } },
      { key: 'c.working', params: { count: 3, apiName: 'Case', job: '750A' } },
    ];
    expect(refusalSentences([{ key: 'a.waits', params: { calls } }], t)).toBe(
      `a.waits(calls=c.open(count=1200,formatted=1,200,object=Lead,until=${localInstant(until, 'medium')}). ` +
        'c.working(job=750A,count=3,formatted=3,object=Case))',
    );
  });

  it('says when something began at the clock of who reads it', () => {
    const said = refusalSentences(
      [{ key: 'a.began', params: { startedAt: '2026-10-05T10:20:30.000Z' } }],
      t,
    );
    expect(said).toMatch(/Oct 5, 2026/);
    expect(said).not.toContain('T10:20');
  });
});
