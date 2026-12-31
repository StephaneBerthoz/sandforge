import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalRecordId } from '../core/common/existingRecordMatch.js';
import type { RedactionOptions } from '../modules/dataops/textRedaction.js';
import { field, ID, lookup } from './companyTexts.js';
import { cpuCostOf } from './cpuTime.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World } from './everyEngine.js';

/*
 * How long each engine holds the process as it anonymizes: every extension of
 * the window shares it, and the Cancel of the run is heard in it.
 *
 * What reads a text is made to work a few milliseconds more on each, as the
 * body of an email does, and to say how many it read.
 */

vi.mock('../core/common/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const WORK_MS = 3;
const readings = vi.hoisted(() => ({ of: 0, atTheTenth: (): void => undefined }));

/** Work the processor for the time a text of some length takes, and count the text. */
function workOn(text: string): void {
  if (!text.startsWith('Rappel')) return;
  const until = performance.now() + WORK_MS;
  while (performance.now() < until);
  readings.of++;
  if (readings.of === 10) readings.atTheTenth();
}

vi.mock('../modules/dataops/textRedaction.js', async (original) => {
  const actual = await original<typeof import('../modules/dataops/textRedaction.js')>();
  const redactText = (text: string, options: RedactionOptions): string => {
    workOn(text);
    return actual.redactText(text, options);
  };
  return { ...actual, redactText };
});
vi.mock('../modules/dataops/shortTextRedaction.js', async (original) => {
  const actual = await original<typeof import('../modules/dataops/shortTextRedaction.js')>();
  const redactShortText: typeof actual.redactShortText = (text, options) => {
    workOn(text);
    return actual.redactShortText(text, options);
  };
  return { ...actual, redactShortText };
});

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
      Subject: `Rappel de Imogen Tresilian, visite ${at + 1}`,
      ContactId: id('Contact', 1),
    })),
  }),
  waves: [['Account'], ['Contact'], ['Case']],
  empty: ['Lead', 'User', 'Group', 'CaseContactRole'],
};
const OBJECTS = Object.keys(world.fields);

beforeEach(() => {
  readings.of = 0;
  readings.atTheTenth = () => undefined;
});
afterEach(deleteWhatRunsWrote);

describe.each(ENGINES)('the process, as $engine anonymizes', ({ run }) => {
  it('is given back between two records', async () => {
    const org = new Org(world);
    const { result: written, longest } = await cpuCostOf(() => run(org, OBJECTS));

    for (const { Id } of org.rows.Case.slice(0, 20)) {
      expect(written.get(Id)!['Subject']).not.toMatch(/Imogen|Tresilian/);
    }
    expect(readings.of).toBeGreaterThanOrEqual(CASES);
    // The two hundred in one go are six hundred milliseconds.
    expect(longest).toBeLessThan((CASES * WORK_MS) / 2);
  });

  it('hears a cancel before the next records, of which none is sent', async () => {
    const org = new Org(world);
    const stop = new AbortController();
    readings.atTheTenth = () => void setImmediate(() => stop.abort());

    // Some engines give what they wrote before the cancel, others refuse.
    await run(org, OBJECTS, stop.signal).catch(() => undefined);

    expect(stop.signal.aborted).toBe(true);
    expect(readings.of).toBeLessThan(CASES / 2);
    expect(org.sent).not.toContain('Case');
  });
});
