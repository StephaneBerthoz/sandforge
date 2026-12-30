import { describe, expect, it } from 'vitest';
import {
  failedRead,
  leftOut,
  notReadYet,
  objectNotRead,
  readsUnfinished,
  unfinishedWords,
} from './sweepReads.js';

const cut = Object.assign(new Error('request failed, reason: socket hang up'), {
  code: 'ECONNRESET',
});

describe('a read of a sweep that failed', () => {
  it.each([
    ['a connection cut', cut],
    ['an org unavailable for a while', new Error('SERVER_UNAVAILABLE: try again')],
    ['the requests of the day spent', new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests')],
  ])('may be answered the next time after %s', (_, err) => {
    expect(failedRead(err)).toEqual({ reason: expect.any(String), mayPass: true });
  });

  it('is refused for good otherwise, in the org’s words', () => {
    const failed = failedRead(new Error('INSUFFICIENT_ACCESS: Note'));
    expect(failed).toEqual({ reason: 'INSUFFICIENT_ACCESS: Note' });
    expect(objectNotRead(failed)).toEqual({ reason: 'INSUFFICIENT_ACCESS: Note' });
  });

  it('says the network’s word, which names no org, for a page to put in its sentence', () => {
    const err = new Error('request to https://org.invalid/x failed, reason: socket hang up');
    expect(objectNotRead(failedRead(err))).toMatchObject({
      code: 'notAnswered',
      said: 'socket hang up',
      mayPass: true,
    });
    expect(leftOut('Contact', 'childrenUnread', failedRead(err))).toMatchObject({
      objectApiName: 'Contact',
      reason: expect.stringMatching(/^Which objects hang from its records could not be read/),
      said: 'socket hang up',
      mayPass: true,
    });
  });
});

describe('a sweep left unfinished by its reads', () => {
  const unread = [
    { objectApiName: 'ContentDocumentLink', reason: 'keeps no creator' },
    { objectApiName: 'Note', reason: 'socket hang up', mayPass: true as const },
    { objectApiName: 'Note', reason: 'its lookups', mayPass: true as const },
  ];

  it('is told by what another read may tell, never by what the org always refuses', () => {
    expect(readsUnfinished({ unread })).toBe(true);
    expect(readsUnfinished({ unread: unread.slice(0, 1) })).toBe(false);
    expect(
      readsUnfinished({ unread: [], automationGaps: { flowsNotRead: 1, triggers: 0 } as never }),
    ).toBe(false);
  });

  it('names each object once, and the target’s automation', () => {
    expect(notReadYet({ unread, automationGaps: { mayPass: true } })).toEqual([
      'Note',
      "the target's automation",
    ]);
  });

  it('says to run the command again, but where the sweep was refused', () => {
    expect(unfinishedWords({ unread })).toMatch(/run the same command again once the org answers/);
    expect(unfinishedWords({ unread, refusal: 'no.' })).toBeUndefined();
    expect(unfinishedWords({ unread: [] })).toBeUndefined();
  });
});
