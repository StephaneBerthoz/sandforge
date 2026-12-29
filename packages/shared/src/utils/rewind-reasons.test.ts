import { describe, expect, it } from 'vitest';
import { removalReasonWords } from './removal-reasons.js';
import { joinedReasons, REWIND_REASONS } from './rewind-reasons.js';

const LEFT =
  'Kept: records of Order this rewind leaves as they are hang from it: its deletion would ' +
  'delete them too, or Salesforce refuses it while they are there.';

describe('the reasons a rewind gives', () => {
  it('are among those of every delete, each under a key of its own', () => {
    const keys = REWIND_REASONS.map(([key]) => key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => key.startsWith('removalReasons.rewind.'))).toBe(true);
    expect(removalReasonWords('The checkpoint holds no values of it.')).toEqual({
      key: 'removalReasons.rewind.noValues',
      params: {},
    });
  });

  it('hold the object to add, when the rewind knows it', () => {
    const key = 'removalReasons.rewind.unpicked.left';
    expect(removalReasonWords(`${LEFT} Rewind Order with it to put it back.`)).toEqual({
      key,
      params: { of: 'Order', needs: 'Order' },
    });
    expect(
      removalReasonWords(LEFT.replace('Order', 'an object this rewind was not limited to')),
    ).toEqual({ key, params: { of: 'an object this rewind was not limited to', needs: '' } });
  });

  it('hold what the org runs as a record is made', () => {
    expect(
      removalReasonWords(
        'Kept as it is: Salesforce answered it is no longer in the recycle bin, and making it ' +
          "again runs what Maple UAT runs as it is created or given its status back (Order: 'Set " +
          "(new)', Order: 'Price'), which this rewind did not ask about. Rewind again: its preview " +
          'counts it to make again, and asks.',
      ),
    ).toEqual({
      key: 'removalReasons.rewind.notAskedStatus',
      params: { org: 'Maple UAT', runs: "Order: 'Set (new)', Order: 'Price'" },
    });
  });
});

describe('joinedReasons', () => {
  it('parts what the org refused from the wait it was refused after', () => {
    const next =
      'Contact: given back once the Case records hanging from it that the rewind deletes were ' +
      'gone, as those records held some of its values in place';
    expect(joinedReasons(`FIELD_INTEGRITY_EXCEPTION: no — not now — ${next}`)).toEqual({
      first: 'FIELD_INTEGRITY_EXCEPTION: no — not now',
      joint: ' — ',
      next,
    });
  });

  it('parts what became of records sent again from the org’s words for those refused', () => {
    const first =
      'Refused at first, sent again once the rest had gone: 1 deleted, 2 refused again.';
    expect(joinedReasons(`${first} DELETE_FAILED: a Case. Still there.`)).toEqual({
      first,
      joint: ' ',
      next: 'DELETE_FAILED: a Case. Still there.',
    });
  });

  it('leaves whole a text that gives one reason', () => {
    for (const said of [
      'Refused at first, sent again once the rest had gone: 2 refused again.',
      'DELETE_FAILED: a Case — still names it',
      LEFT,
    ]) {
      expect(joinedReasons(said)).toBeUndefined();
    }
  });
});
