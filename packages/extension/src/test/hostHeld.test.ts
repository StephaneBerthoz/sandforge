import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import { field, ID, lookup } from './companyTexts.js';
import { cpuCostOf } from './cpuTime.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';
import { LONG, startReading, textsRead, WORK_MS } from './textsRead.js';

/*
 * How long each engine holds the process as it anonymizes: every extension of
 * the window shares it, and the Cancel of the run is heard in it.
 *
 * The masking in place and the replay are written out by `everyEngine.ts` as
 * their handlers do them; that the handlers do so is held by their own tests,
 * `DataOpsHandler.hostHeld.test.ts` and `FrozenDatasetHandler.replay.test.ts`.
 */

vi.mock('../core/common/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../modules/dataops/textRedaction.js', async (original) =>
  (await import('./textsRead.js')).longText(original),
);
vi.mock('../modules/dataops/shortTextRedaction.js', async (original) =>
  (await import('./textsRead.js')).shortText(original),
);

const CASES = 200;
const PREFIXES: Readonly<Record<string, string>> = { Account: '001', Contact: '003', Case: '500' };
const id = (objectApiName: string, n: number): string =>
  canonicalRecordId(`${PREFIXES[objectApiName]}S${String(n).padStart(11, '0')}`)!;

const world: World = {
  fields: {
    Account: [ID, field('Name', 'string', 255, { nillable: false })],
    Contact: [
      ID,
      field('FirstName', 'string', 40),
      field('LastName', 'string', 80, { nillable: false }),
      lookup('AccountId', 'Account'),
    ],
    Case: [ID, field('Subject'), lookup('ContactId', 'Contact')],
  },
  prefixes: PREFIXES,
  records: () => ({
    Account: [{ Id: id('Account', 1), Name: 'Quorvath Reliures SARL' }],
    Contact: [
      {
        Id: id('Contact', 1),
        FirstName: 'Imogen',
        LastName: 'Tresilian',
        AccountId: id('Account', 1),
      },
    ],
    Case: Array.from({ length: CASES }, (_, at) => ({
      Id: id('Case', at + 1),
      Subject: `${LONG} de Imogen Tresilian, visite ${at + 1}`,
      ContactId: id('Contact', 1),
    })),
  }),
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['Lead', 'User', 'Group', 'CaseContactRole'],
};
const OBJECTS = Object.keys(world.fields);

beforeEach(() => startReading());
afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('the process, as $engine anonymizes', ({ run }) => {
  it('is given back between two records', async () => {
    const org = new Org(world);
    const { result: written, longest } = await cpuCostOf(() => run(org, OBJECTS));

    for (const { Id } of org.rows.Case.slice(0, 20)) {
      expect(written.get(Id)!['Subject']).not.toMatch(/Imogen|Tresilian/);
    }
    expect(textsRead()).toBeGreaterThanOrEqual(CASES);
    // The two hundred in one go are six hundred milliseconds.
    expect(longest).toBeLessThan((CASES * WORK_MS) / 2);
  });
});

// A dataset is frozen in files, no org written to: its extraction has no Cancel.
describe.each(ENGINES.filter(({ engine }) => engine !== 'a frozen dataset'))(
  'the process, as $engine anonymizes',
  ({ run }) => {
    it('hears a cancel before the next records, of which none is sent', async () => {
      const org = new Org(world);
      const stop = new AbortController();
      startReading(10, () => stop.abort());

      // Some engines give what they wrote before the cancel, others refuse.
      await run(org, OBJECTS, stop.signal).catch(() => undefined);

      expect(stop.signal.aborted).toBe(true);
      expect(textsRead()).toBeLessThan(CASES / 2);
      expect(org.sent).not.toContain('Case');
    });
  },
);
