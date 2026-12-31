import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { cpuCostOf } from '../../test/cpuTime.js';
import { lookupField, textField, textsOrg } from '../../test/textsOrg.js';
import { LONG, startReading, textsRead, WORK_MS } from '../../test/textsRead.js';
import { AnonymizationEngine } from './AnonymizationEngine.js';
import { ErasedTexts } from './erasedTexts.js';
import { peopleErased, prepareErasure, runErasure } from './SubjectErasure.js';

/*
 * How long an erasure holds the process as it reads the texts that name the
 * person, and as it writes over them: every extension of the window shares it,
 * and a stop is heard in it.
 */

vi.mock('./textRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).longText(original),
);
vi.mock('./shortTextRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).shortText(original),
);

const KEY = 'the key of these tests';
const RECORDS = 200;
/** What the texts of every record in one go would hold the process, halved. */
const HALF_OF_THEM_MS = (RECORDS * WORK_MS) / 2;
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const numbers = Array.from({ length: RECORDS }, (_, at) => at + 1);

/** One person who has {@link RECORDS} contacts of long texts, or as many cases that hang from one. */
const orgOf = (texts: 'their own' | 'of what hangs') =>
  textsOrg({
    Contact: {
      fields: [
        lookupField('Id'),
        textField('FirstName', 'string', { length: 40 }),
        textField('LastName', 'string', { length: 80, nillable: false }),
        textField('Description', 'textarea', { length: 32_000 }),
      ],
      rows: (texts === 'their own' ? numbers : [1]).map((n) => ({
        Id: id('003', n),
        FirstName: 'Robert',
        LastName: 'Kessler',
        Description: texts === 'their own' ? `${LONG} de Robert Kessler, visite ${n}` : null,
      })),
      children: [{ childSObject: 'Case', field: 'ContactId' }],
    },
    Case: {
      fields: [
        lookupField('Id'),
        lookupField('ContactId'),
        textField('Description', 'textarea', { length: 32_000 }),
      ],
      rows: (texts === 'of what hangs' ? numbers : []).map((n) => ({
        Id: id('500', n),
        ContactId: id('003', 1),
        Description: `${LONG} de Robert Kessler, visite ${n}`,
      })),
    },
  });

async function prepared(org: ReturnType<typeof orgOf>) {
  const ids = org.rowsOf('Contact').map(({ Id }) => String(Id));
  const objects = await prepareErasure(org, new PIIDetector(), 'anonymize', [
    { objectApiName: 'Contact', ids },
  ]);
  const read = () => ErasedTexts.read(org, objects, peopleErased(objects, KEY), { replaces: true });
  const erase = (texts: ErasedTexts, signal?: AbortSignal) =>
    runErasure(
      org,
      new AnonymizationEngine(undefined, KEY),
      objects,
      undefined,
      signal,
      KEY,
      undefined,
      texts,
    );
  return { read, erase };
}

beforeEach(() => startReading());
afterEach(() => startReading());

describe.each(['their own', 'of what hangs'] as const)(
  'an erasure in place whose texts are %s',
  (whose) => {
    const name = whose === 'their own' ? 'Contact' : 'Case';

    it('gives the process back between two records it reads for its review', async () => {
      const { read } = await prepared(orgOf(whose));
      const { result: texts, longest } = await cpuCostOf(read);

      expect(textsRead()).toBeGreaterThanOrEqual(RECORDS);
      expect(texts.planned()?.replaced).toContainEqual(
        expect.objectContaining({ objectApiName: name, records: RECORDS }),
      );
      expect(longest).toBeLessThan(HALF_OF_THEM_MS);
    });

    it('gives it back between two records it writes over', async () => {
      const org = orgOf(whose);
      const { read, erase } = await prepared(org);
      const texts = await read();
      startReading();
      const { longest } = await cpuCostOf(() => erase(texts));

      expect(textsRead()).toBeGreaterThanOrEqual(RECORDS);
      expect(JSON.stringify(org.rowsOf(name))).not.toMatch(/Robert|Kessler/);
      expect(longest).toBeLessThan(HALF_OF_THEM_MS);
    });

    it('hears a stop there, and writes none of the records it was reading', async () => {
      const org = orgOf(whose);
      const { read, erase } = await prepared(org);
      const texts = await read();
      const stop = new AbortController();
      startReading(10, () => stop.abort());
      await erase(texts, stop.signal);

      expect(stop.signal.aborted).toBe(true);
      expect(textsRead()).toBeLessThan(RECORDS / 2);
      expect(org.updates).toEqual([]);
      expect(texts.outcome(true)).toMatchObject({
        replaced: [],
        left: [{ objectApiName: name, records: RECORDS, why: 'notReached' }],
      });
    });
  },
);
