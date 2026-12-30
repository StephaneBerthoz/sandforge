import { describe, expect, it } from 'vitest';

import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { heldLines, heldRecords, refusedLines } from './cleanupHolders.js';

/** A made-up record Id. */
const idOf = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;

const CONTACT = idOf('003', 1);
const CASE = idOf('500', 1);

/** An org whose contacts are kept there by their cases. */
function org(): MemoryRemovalOrg {
  const target = new MemoryRemovalOrg({
    Contact: [{ childSObject: 'Case', field: 'ContactId', restrictedDelete: true }],
    Case: [],
  });
  target.add('Contact', { Id: CONTACT });
  target.add('Case', { Id: CASE, ContactId: CONTACT });
  return target;
}

describe('heldRecords', () => {
  it('names the case that keeps a contact, and not one the same cleanup deletes before it', async () => {
    const target = org();
    expect(await heldRecords(target, new Map([['Contact', [CONTACT]]]))).toEqual(
      new Map([
        [
          'Contact',
          {
            blocking: [
              {
                objectApiName: 'Case',
                label: 'Case',
                records: 1,
                how: 'refused',
                holds: 1,
                ids: [CASE],
              },
            ],
            heldBack: 1,
          },
        ],
      ]),
    );
    const inOrder = new Map([
      ['Case', [CASE]],
      ['Contact', [CONTACT]],
    ]);
    expect(await heldRecords(target, inOrder)).toEqual(new Map());
  });

  it('says of an object the org would not describe that what holds it back was not read, and reads the others', async () => {
    const target = org();
    const described = target.describe.bind(target);
    target.describe = async (name: string) => {
      if (name === 'Asset') throw new Error('INSUFFICIENT_ACCESS: no access');
      return described(name);
    };
    const held = await heldRecords(
      target,
      new Map([
        ['Asset', [idOf('02i', 1)]],
        ['Contact', [CONTACT]],
      ]),
    );
    expect(held.get('Asset')).toEqual({ blockingUnread: 'INSUFFICIENT_ACCESS: no access' });
    expect(held.get('Contact')?.heldBack).toBe(1);
    expect(heldLines('Asset', held.get('Asset') ?? {}, 'DEV')).toEqual([
      '      what may keep some of them from being deleted could not be read: INSUFFICIENT_ACCESS: no access',
    ]);
  });
});

describe('heldLines', () => {
  const blocker = (
    objectApiName: string,
    how: 'refused' | 'activated' | 'portalUser' | 'maybe',
  ) => ({
    objectApiName,
    label: objectApiName,
    records: 2,
    how,
  });

  it('says what is sure apart from what may be, each with a way out of its own', () => {
    const lines = heldLines(
      'Account',
      {
        blocking: [{ ...blocker('Order', 'activated'), holds: 1 }, blocker('Contract', 'maybe')],
        heldBack: 1,
        blockingUncounted: ['Policy'],
      },
      'DEV',
    ).map((line) => line.trim());
    expect(lines).toEqual([
      '1 of them DEV refuses to delete while other records depend on them: Order (2 records)',
      'these may keep some of them from being deleted, or go along: Contract (2 records)',
      'delete these first, in Salesforce, or by naming their object before Account in --objects ' +
        'where you created them in the --since window',
      'an activated order is deleted only once its status is back to Draft',
      'not counted, and may keep some of them from being deleted: Policy',
    ]);
  });

  it('sends a contact’s portal user to Salesforce, and gives no number it did not read', () => {
    const lines = heldLines(
      'Contact',
      { blocking: [blocker('User', 'portalUser')], heldBack: 1 },
      'DEV',
    );
    expect(lines[0].trim()).toBe(
      'some of them DEV refuses to delete while other records depend on them: User (2 records)',
    );
    expect(lines[1]).toContain('disable the customer or partner user');
  });
});

describe('refusedLines', () => {
  it('gives each reason once, with the first records it was given for, and what to do about a record that is kept', () => {
    const kept = (at: number) => ({
      id: idOf('001', at),
      code: 'DELETE_FAILED',
      reason: 'associated with the following entitlements',
    });
    expect(refusedLines([1, 2, 3, 4].map(kept), 3)).toEqual([
      `      ${[1, 2, 3].map((at) => idOf('001', at)).join(', ')} and 1 more: associated with the following entitlements`,
      expect.stringContaining('--dry-run names the records that keep them, to delete first'),
    ]);
    expect(refusedLines([{ id: CONTACT, code: 'ENTITY_IS_LOCKED', reason: 'locked' }], 3)).toEqual([
      `      ${CONTACT}: locked`,
    ]);
  });
});
