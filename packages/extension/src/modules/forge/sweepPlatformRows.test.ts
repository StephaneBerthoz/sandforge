import { describe, expect, it } from 'vitest';

import { platformLinksReached, platformWritten, type PlatformRow } from './sweepPlatformRows.js';

/** A row read, its lookups by key. */
const row = (
  id: string,
  references: Array<[string, string]> = [],
  flags: Partial<PlatformRow> = {},
): PlatformRow => ({
  id,
  references: references.map(([field, key]) => ({ field, key })),
  ...flags,
});

describe('platformWritten', () => {
  it('tells a person account’s contact and the post of a creation from the rest', () => {
    expect(platformWritten({ personContact: true })).toBe(true);
    expect(platformWritten({ recordCreatedPost: true })).toBe(true);
    expect(platformWritten({})).toBe(false);
  });
});

describe('platformLinksReached', () => {
  it('names the platform’s rows a row it may take reaches through them alone, and none of the others', () => {
    const contact = row('003000000000001AAA', [['AccountId', '001000000000001']], {
      personContact: true,
    });
    const post = row('0D5000000000001AAA', [['ParentId', '003000000000001']], {
      recordCreatedPost: true,
    });
    const alone = row('003000000000002AAA', [['AccountId', '001000000000002']], {
      personContact: true,
    });
    // A flow's comment on the post of the contact's creation: two links down.
    const comment = row('0D7000000000001AAA', [['FeedItemId', '0D5000000000001']]);

    const reached = platformLinksReached(
      new Map([
        ['Contact', [contact, alone]],
        ['FeedItem', [post]],
        ['FeedComment', [comment]],
      ]),
    );

    expect([...reached].sort()).toEqual(['003000000000001', '0D5000000000001']);
  });

  it('reaches nothing when nothing of the platform’s was found, and ends on a cycle', () => {
    expect(platformLinksReached(new Map([['Task', [row('00T000000000001AAA')]]])).size).toBe(0);
    const a = row('0D5000000000001AAA', [['ParentId', '0D5000000000002']], {
      recordCreatedPost: true,
    });
    const b = row('0D5000000000002AAA', [['ParentId', '0D5000000000001']], {
      recordCreatedPost: true,
    });
    const task = row('00T000000000001AAA', [['WhatId', '0D5000000000001']]);

    expect(platformLinksReached(new Map([['X', [a, b, task]]])).size).toBe(2);
  });
});
