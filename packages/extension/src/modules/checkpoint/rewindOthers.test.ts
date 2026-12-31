import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OthersMeanwhile } from '../forge/changedMeanwhile.js';
import { classFileOf } from './rewindDiff.js';
import { bringingBack, givingBackAmong, signedByIt, TypedMeanwhile } from './rewindOthers.js';
import { printOf } from './valuesAsRead.js';
import { keyToPrintUnder } from '../forge/machinePrintKey.js';

const ID = '001000000000001AAA';
const DATED = '2026-10-05T10:00:00.000+0000';

const read = (found: Partial<ForgeTargetAutomation> = {}): ForgeTargetAutomation => ({
  objectsRead: ['Account', 'Opportunity'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 0,
  requests: 0,
  ...found,
});
const STEPS = { bringBack: ['Opportunity'], giveBack: ['Account'], delete: [] };
const DEAL_TRIGGER = {
  objectApiName: 'Opportunity',
  flows: [],
  triggers: [{ name: 'DealTrigger', events: ['afterUndelete' as const] }],
};
const ACCOUNT = {
  fields: [
    { name: 'Name', type: 'string' },
    { name: 'ParentId', type: 'reference' },
  ],
};

describe('TypedMeanwhile', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-typed-'));
    const file = classFileOf(dir, 'Account', 'giveBack');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      `${JSON.stringify({ Id: ID, fields: ['Name'], prints: [printOf('Renamed', keyToPrintUnder() ?? '')] })}\n`,
    );
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const typing = (asked?: ForgeTargetAutomation) => {
    const addMeanwhile = vi.fn();
    const typed = new TypedMeanwhile(
      { describeOf: async () => ACCOUNT },
      { addMeanwhile },
      asked && { automation: asked, steps: STEPS },
    );
    const holding = (now: Record<string, unknown>, fields = ['Name']) =>
      typed.changedIn(dir)('Account', [
        { id: ID, now: { LastModifiedDate: DATED, ...now }, fields },
      ]);
    return { typed, addMeanwhile, holding };
  };

  it('holds a value the read did not find as someone’s, where nothing of the org runs as the rewind writes', async () => {
    const { typed, addMeanwhile, holding } = typing(read());

    expect(await holding({ Name: 'Renamed' })).toEqual(new Set());
    expect(await holding({ Name: 'Typed since' })).toEqual(new Set([ID]));
    expect(addMeanwhile).toHaveBeenCalledExactlyOnceWith(ID, { at: Date.parse(DATED) });
    expect(typed.notes()).toEqual([]);
  });

  it('takes a lookup for what the platform clears and puts back', async () => {
    const { holding } = typing(read());
    expect(await holding({ Name: 'Renamed', ParentId: null }, ['Name', 'ParentId'])).toEqual(
      new Set(),
    );
  });

  it.each([
    ['may answer the rewind’s writes', read({ objects: [DEAL_TRIGGER] })],
    ['was not read', undefined],
    [
      'could not be read',
      read({ unread: [{ part: 'triggers', reason: 'INSUFFICIENT_ACCESS: no' }] }),
    ],
  ])('leaves it to be given back, and counts it, where the automation %s', async (_said, asked) => {
    const { typed, addMeanwhile, holding } = typing(asked);

    expect(await holding({ Name: 'Typed since' })).toEqual(new Set());
    await holding({ Name: 'Typed since' });

    expect(addMeanwhile).not.toHaveBeenCalled();
    expect(typed.notes()).toEqual([
      expect.stringMatching(/^1 Account record\(s\) no longer held .* or someone in that moment/),
    ]);
  });

  it('holds a record no pass wrote as changed when a field that is not the platform’s differs', async () => {
    const { typed, addMeanwhile } = typing(read());
    expect(await typed.since('Account', ID, ['ParentId'])).toBe(false);
    expect(await typed.since('Account', ID, undefined)).toBe(false);
    expect(addMeanwhile).not.toHaveBeenCalled();
    expect(await typed.since('Account', ID, ['ParentId', 'Name'])).toBe(true);
    expect(addMeanwhile).toHaveBeenCalledOnce();

    expect(
      await typing(read({ objects: [DEAL_TRIGGER] })).typed.since('Account', ID, ['Name']),
    ).toBe(false);
  });
});

describe('signedByIt', () => {
  it('says a record its own user changed last set by the automation, or left when others’ changes were not read', () => {
    expect(signedByIt(undefined, 'Account', ID)).toEqual(['automation', ID, {}]);
    const others = {
      changeOf: () => undefined,
      unreadOf: (name: string) => (name === 'Account' ? 'QUERY_TIMEOUT' : undefined),
    };
    expect(signedByIt(others, 'Contact', ID)).toEqual(['automation', ID, {}]);
    expect(signedByIt(others, 'Account', ID)).toEqual([
      'kept',
      ID,
      { message: expect.stringContaining('(QUERY_TIMEOUT)') },
    ]);
  });
});

describe('givingBackAmong', () => {
  it('asks nothing of a rewind that read nothing of what others change', () => {
    expect(givingBackAmong(undefined, '/plan')).toEqual({});
  });
});

describe('bringingBack', () => {
  it('reads what others changed in what the records that come back hang from', async () => {
    const asked: string[] = [];
    const others = new OthersMeanwhile({
      reads: async (reads) => {
        asked.push(...reads.map(({ objectApiName }) => objectApiName));
        return reads.map(() => ({ rows: [] }));
      },
      describe: async (name) => ({
        fields: [
          { name: 'LastModifiedById', type: 'reference', referenceTo: ['User'] },
          ...(name === 'Contact'
            ? [{ name: 'AccountId', type: 'reference', referenceTo: ['Account'] }]
            : []),
        ],
      }),
      own: ['005000000000001AAA'],
      objects: () => ['Account', 'Contact', 'Campaign'],
      since: 0,
      now: () => 0,
    });
    const send = async (): Promise<string> => `sent, ${asked.join()} read`;

    expect(await bringingBack(undefined, 'Contact', send)).toBe('sent,  read');
    expect(await bringingBack({ read: others }, 'Campaign', send)).toBe('sent,  read');
    expect(await bringingBack({ read: others }, 'Contact', send)).toBe('sent, Account read');
  });
});
