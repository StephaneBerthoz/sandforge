import { describe, expect, it, vi } from 'vitest';

import { AnonymizationEngine } from './AnonymizationEngine.js';
import type { SinceLine } from './keptSince.js';
import { bearsAMark, ValuesSent } from './valuesSent.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const ROW = { Id: idOf(1), MailingCity: 'Springfield', MailingPostalCode: '48213', Fax: null };

/** Lines as a snapshot gives them back, a batch of them at a time. */
const kept = (...lines: Array<SinceLine | undefined>) =>
  vi.fn(async function* () {
    yield lines.filter((line) => line !== undefined) as unknown as Array<Record<string, unknown>>;
  });

describe('what a masking sent', () => {
  it('is told from what it did not, however it is written since', async () => {
    const sent = new ValuesSent({ copied: true });
    sent.noting([ROW]);
    await sent.read();
    for (const copy of ['Springfield', ' SPRINGFIELD ', 'spring-field', '48 213', 48_213, null]) {
      expect(sent.mayBe(copy)).toBe(true);
    }
    for (const typed of ['Lyon', '69002', 'Springfields', 4_821]) {
      expect(sent.mayBe(typed)).toBe(false);
    }
  });

  it('is noted once a value, the first line saying that nothing went before it', () => {
    const sent = new ValuesSent({ copied: true });
    const first = sent.noting([ROW, { ...ROW, Id: idOf(2) }]);
    expect(first).toEqual({ Id: '', made: expect.stringMatching(/^[0-9a-f]{24}$/), whole: true });
    expect(sent.noting([{ ...ROW, Id: idOf(3) }])).toBeUndefined();
    expect(sent.noting([{ Id: idOf(3), MailingCity: 'Riverside' }])).toEqual({
      ...{ Id: '', made: expect.stringMatching(/^[0-9a-f]{8}$/) },
    });
  });

  it('is told by the run that carries another on, which reads its lines once', async () => {
    const before = kept(new ValuesSent({ copied: true }).noting([ROW]), { Id: idOf(1), sent: {} });
    const sent = new ValuesSent({ copied: true, before });
    expect(sent.noting([{ Id: idOf(2), MailingCity: 'Riverside' }])).not.toHaveProperty('whole');
    await sent.read();
    await sent.read();
    expect(before).toHaveBeenCalledTimes(1);
    expect(sent.mayBe('Springfield')).toBe(true);
    expect(sent.mayBe('Riverside')).toBe(true);
    expect(sent.mayBe('Lyon')).toBe(false);
  });

  it('may be any value, when a run before noted nothing of it', async () => {
    const noted = new ValuesSent({ copied: true }).noting([ROW]);
    // Nothing the org runs could copy what that run wrote: it says so, and no more.
    const quiet = new ValuesSent({ copied: false, before: kept(noted) });
    const gap = quiet.noting([{ Id: idOf(2), MailingCity: 'Riverside' }]);
    expect(gap).toEqual({ Id: '', made: '', whole: false });
    expect(quiet.noting([ROW])).toBeUndefined();
    for (const lines of [[], [{ ...noted!, whole: undefined }], [noted, gap], [gap, noted]]) {
      const sent = new ValuesSent({ copied: true, before: kept(...lines) });
      expect(sent.mayBe('Lyon')).toBe(true);
      await sent.read();
      expect(sent.mayBe('Lyon')).toBe(true);
    }
  });

  it('is noted by no run on whose records nothing the org runs writes', () => {
    expect(new ValuesSent({ copied: false }).noting([ROW])).toBeUndefined();
  });

  it('takes few of many others for its own', async () => {
    const sent = new ValuesSent({ copied: true });
    for (let n = 0; n < 200_000; n += 1) sent.noting([{ Id: '', Code__c: `sent ${n}` }]);
    await sent.read();
    expect(sent.mayBe('sent 199999')).toBe(true);
    let taken = 0;
    for (let n = 0; n < 20_000; n += 1) if (sent.mayBe(`typed ${n}`)) taken += 1;
    expect(taken).toBeLessThan(20);
  });
});

describe('the mark of a masking', () => {
  const engine = new AnonymizationEngine(undefined, 'a key');
  const written = (method: string, field: string, value: unknown, config = {}): unknown =>
    engine.applyRule(value, {
      ...{ objectApiName: 'Contact', fieldApiName: field, method: method as 'mask' },
      config: { hashSalt: 'a salt', ...config },
    });

  it.each([
    ['a mask', () => written('mask', 'Phone', '+33 6 11 22 33 46', { maskKeepLast: 2 })],
    ['a digest', () => written('hash', 'External_Id__c', 'A-1042')],
    ['a digest of an address', () => written('hash', 'Email', 'someone@example.com')],
    ['a surname', () => written('fake', 'LastName', 'Martin')],
    ['an address', () => written('fake', 'Email', 'someone@example.com')],
    ['a phone', () => written('fake', 'Phone', '+33 6 11 22 33 46')],
    ['a street', () => written('fake', 'MailingStreet', '12 rue des Lilas')],
    ['a company', () => written('fake', 'Company', 'Dupont SA')],
    ['a value of no known field', () => written('fake', 'Code__c', 'A-1042')],
    ['the shape of a value', () => written('preserve_format', 'Phone', '+33 6 11 22 33 46')],
  ])('is on %s, among other words too', (what, made) => {
    expect(bearsAMark(made())).toBe(true);
    // A shape is told of a whole value alone: words are of any letter.
    if (what !== 'the shape of a value') {
      expect(bearsAMark(`Was: ${String(made()).toUpperCase()}, since May`)).toBe(true);
    }
  });

  it('is on a number kept for fiction, held as a number', () => {
    expect(bearsAMark(33_639_980_012)).toBe(true);
    expect(bearsAMark(639_980_012)).toBe(true);
    expect(bearsAMark(33_611_223_346)).toBe(false);
  });

  it.each([
    ...['Martin', 'Léa Martin', '+33 6 11 22 33 46', '+1 415 555 0132', 'someone@example.com'],
    ...['12 rue des Lilas', '75002', 'Call back on Monday ** urgent **', 'Dupont SA', '', null],
    ...[true, 0, 42, 'www.example.com', 'A-1042'],
  ])('is not on what people type: %s', (typed) => {
    expect(bearsAMark(typed)).toBe(false);
  });
});
