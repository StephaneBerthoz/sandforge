import { describe, expect, it } from 'vitest';
import { FORGE_ROOTS_MAX } from '@sandforge/shared';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { IdRemapper } from '../IdRemapper.js';
import { rootsResultOf, type ChosenRoots, type RootsRun } from './rootsResult.js';

const source = (n: number, prefix = '001'): string => `${prefix}S${String(n).padStart(11, '0')}AAA`;
const copy = (n: number, prefix = '001'): string => `${prefix}T${String(n).padStart(11, '0')}AAA`;

function chosen(ids: readonly string[], over: Partial<ChosenRoots> = {}): ChosenRoots {
  return {
    objectApiName: 'Account',
    from: 'query',
    query: { where: "Industry = 'Energy'" },
    cap: 200,
    ids: new Set(ids),
    sha256: 'a'.repeat(64),
    readAt: '2026-12-14T09:00:00.000Z',
    fromTheJournal: false,
    readTotal: 1_000,
    readingBound: 500,
    ...over,
  };
}

function ranWith(
  remapper: IdRemapper,
  read: readonly string[],
  over: Partial<RootsRun> = {},
): RootsRun {
  return {
    remapper,
    idsRead: new Set(read),
    errors: [],
    simulated: null,
    preread: new Map(),
    contactsOnTheirOwn: new Set(),
    ...over,
  };
}

describe('what a clone from records did of its roots', () => {
  it('tells those written, linked, refused and gone, each written or linked one with its copy', () => {
    const remapper = new IdRemapper();
    remapper.add(source(1), copy(1), 'Account');
    remapper.addUpdated(source(2), copy(2), 'Account');
    remapper.addExisting(source(3), copy(3), 'Account');
    const ids = [1, 2, 3, 4, 5].map((n) => source(n));
    const result = rootsResultOf(
      ranWith(remapper, ids.slice(0, 4), {
        errors: [
          { objectApiName: 'Contact', samples: [{ messages: ['of another object'] }] },
          { objectApiName: 'Account', samples: [{ messages: ['REQUIRED_FIELD_MISSING: Region'] }] },
        ],
      }),
      chosen(ids),
      [],
    );

    expect(result).toMatchObject({
      asked: 5,
      read: 4,
      written: 2,
      linked: 1,
      gone: [source(5)],
      failed: [{ id: source(4), reason: 'REQUIRED_FIELD_MISSING: Region' }],
      ids: [
        { source: source(1), target: copy(1) },
        { source: source(2), target: copy(2) },
        { source: source(3), target: copy(3), how: 'linked' },
        { source: source(4) },
        { source: source(5) },
      ],
    });
    expect(result.writtenEarlier).toBeUndefined();
    expect(result.failed[0]?.unanswered).toBeUndefined();
  });

  it('counts what an earlier part of the run created or wrote over as written by it, and what it linked to as linked', () => {
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    first.beginPart(new Date());
    first.setMapping('created', source(1), copy(1), 'Account');
    first.setMapping('updated', source(2), copy(2), 'Account');
    first.setMapping('existing', source(3), copy(3), 'Account');
    first.flush();
    const second = ForgeRunStore.open(memoryRunFile(file.text()));
    second.beginPart(new Date());
    const remapper = new IdRemapper(second);
    remapper.add(source(4), copy(4), 'Account');
    const ids = [1, 2, 3, 4].map((n) => source(n));

    expect(rootsResultOf(ranWith(remapper, ids), chosen(ids), [])).toMatchObject({
      read: 4,
      written: 3,
      writtenEarlier: 2,
      linked: 1,
      failed: [],
      ids: [
        { source: source(1), target: copy(1), how: 'earlierPart' },
        { source: source(2), target: copy(2), how: 'earlierPart' },
        { source: source(3), target: copy(3), how: 'linked' },
        { source: source(4), target: copy(4) },
      ],
    });
  });

  it('counts gone, not refused, a root an earlier part read and the source no longer holds', () => {
    const remapper = new IdRemapper();
    remapper.add(source(1), copy(1), 'Account');
    remapper.add(source(2), copy(2), 'Account');
    const ids = [1, 2, 3].map((n) => source(n));

    // The second was written before it went: it is in the target.
    const result = rootsResultOf(
      ranWith(remapper, ids),
      chosen(ids, { goneSince: new Set([source(2), source(3)]) }),
      [],
    );

    expect(result).toMatchObject({ written: 2, gone: [source(3)], failed: [] });
  });

  it('says a root nothing refused is not written, and names no copy on a dry run', () => {
    const remapper = new IdRemapper();
    remapper.add(source(1), copy(1), 'Account');
    const ids = [source(1), source(2)];
    expect(rootsResultOf(ranWith(remapper, ids, { simulated: {} }), chosen(ids), [])).toMatchObject(
      {
        written: 1,
        failed: [{ id: source(2), reason: 'not written', unanswered: true }],
        ids: [{ source: source(1) }, { source: source(2) }],
      },
    );
  });

  it('names the roots no run writes apart, refused by nothing and of no copy', () => {
    const remapper = new IdRemapper();
    remapper.add(source(1), copy(1), 'Event');
    const ids = [source(1), source(2), source(3)];
    const notCloned = [
      { id: source(2), why: 'copy' as const },
      { id: source(3), why: 'series' as const },
    ];

    const result = rootsResultOf(
      ranWith(remapper, ids, {
        errors: [{ objectApiName: 'Event', samples: [{ messages: ['of another event'] }] }],
      }),
      chosen(ids, { objectApiName: 'Event', notCloned }),
      [],
    );

    expect(result).toMatchObject({ read: 3, written: 1, failed: [], notCloned });
    expect(result.ids).toEqual([
      { source: source(1), target: copy(1) },
      { source: source(2) },
      { source: source(3) },
    ]);
  });

  it("counts a person account's contact with its account, once it ran and on a dry run that holds it", () => {
    const contact = source(1, '003');
    const remapper = new IdRemapper();
    remapper.add(source(1), copy(1), 'Account');
    const roots = chosen([contact], { objectApiName: 'Contact' });
    const row = { Id: contact, AccountId: source(1), IsPersonAccount: true };

    expect(
      rootsResultOf(
        ranWith(remapper, [contact], {
          simulated: {},
          preread: new Map([['Contact', { records: [row] }]]),
        }),
        roots,
        [],
      ),
    ).toMatchObject({ written: 1, withTheirAccount: 1, failed: [] });

    remapper.addExisting(contact, copy(1, '003'), 'Contact');
    expect(rootsResultOf(ranWith(remapper, [contact]), roots, [contact])).toMatchObject({
      written: 1,
      withTheirAccount: 1,
      linked: 0,
      ids: [{ source: contact, target: copy(1, '003') }],
    });
  });

  it('names at most the roots a run takes, and says how many it leaves out', () => {
    const ids = Array.from({ length: FORGE_ROOTS_MAX + 3 }, (_, n) => source(n));
    const result = rootsResultOf(ranWith(new IdRemapper(), []), chosen(ids), []);
    expect(result.ids).toHaveLength(FORGE_ROOTS_MAX);
    expect(result.idsLeftOut).toBe(3);
    expect(result.gone).toHaveLength(FORGE_ROOTS_MAX + 3);
  });
});
