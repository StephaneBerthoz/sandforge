import { afterEach, describe, expect, it, vi } from 'vitest';

import { PIIDetector } from '../core/precheck/PIIDetector.js';
import { AnonymizationEngine } from '../modules/dataops/AnonymizationEngine.js';
import { prepareErasure, runErasure } from '../modules/dataops/SubjectErasure.js';
import {
  COMPANY,
  COMPANY_FIELDS,
  COMPANY_PREFIXES,
  LEAD_TEXT,
  TEXTS_THAT_STAY,
  TIED_TEXTS,
  companyRecordId,
  companyRecords,
  textSaying,
} from './companyTexts.js';
import { deleteWhatRunsWrote, ENGINES, Org, type World, type Written } from './everyEngine.js';
import {
  asAnEngineWrites,
  TEXTS_LEFT,
  TEXTS_THAT_GO,
  type TextThatGoes,
} from './numbersInTexts.js';

vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * One table of the texts that quote a company, one list of the engines that
 * read them. Each was given the reading of the others one at a time, and the
 * one that was not kept the company: a dataset made to be committed said
 * whose records it held.
 */

const EVERY_OBJECT = Object.keys(COMPANY_FIELDS);
const WORLD: World = {
  fields: COMPANY_FIELDS,
  prefixes: COMPANY_PREFIXES,
  records: companyRecords,
  waves: [
    ['Account', 'Campaign', 'Lead'],
    ['Contact', 'Contract'],
    ['Opportunity', 'Case'],
    ['Quote', 'Task', 'EmailMessage'],
  ],
  // The users, and what ties people to an opportunity, a case and a campaign.
  empty: ['User', 'OpportunityContactRole', 'CaseContactRole', 'CampaignMember'],
};

afterEach(deleteWhatRunsWrote);

type Text = Parameters<typeof textSaying>[0];
const at = ({ object, record }: Pick<Text, 'object' | 'record'>): string =>
  companyRecordId(object, record);
const nameOf = ({ object, record, field }: Text): string => `${object} ${record}, ${field}`;
/** What was written of each text, by the record and the field that hold it. */
const read = (written: Written, texts: readonly Text[]): Record<string, unknown> =>
  Object.fromEntries(texts.map((text) => [nameOf(text), written.get(at(text))?.[text.field]]));
const isLong = ({ object, field }: Text): boolean =>
  COMPANY_FIELDS[object].some(({ name, type }) => name === field && type === 'textarea');

describe.each(ENGINES)('the texts that quote a company, read by $engine', (engine) => {
  const { run, overALongText } = engine;
  /** What each says with a company's name in the place of the real one. */
  const saying = (texts: readonly Text[], name?: string): Record<string, string> =>
    Object.fromEntries(
      texts.map((text) => [
        nameOf(text),
        overALongText !== undefined && isLong(text) ? overALongText : textSaying(text, name),
      ]),
    );

  it('say the name it writes on the account of the company, the rest as it was', async () => {
    const written = await run(new Org(WORLD), EVERY_OBJECT);
    const name = String(written.get(companyRecordId('Account', 1))?.['Name']);

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    expect(read(written, TIED_TEXTS)).toEqual(saying(TIED_TEXTS, name));
    const lead = written.get(at(LEAD_TEXT))!;
    expect(lead['Company']).toMatch(/^(?!.*Quorvath)\S/);
    expect(lead[LEAD_TEXT.field]).toBe(textSaying(LEAD_TEXT, String(lead['Company'])));
    expect(read(written, TEXTS_THAT_STAY)).toEqual(saying(TEXTS_THAT_STAY));
  });

  it('say a made-up name where the run leaves the accounts out', async () => {
    const objects = EVERY_OBJECT.filter((name) => name !== 'Account');
    const written = await run(new Org(WORLD), objects);
    const title = String(written.get(companyRecordId('Contact', 1))?.['Title']);
    const name = title.replace(/^Gérante de /, '');

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    expect(read(written, TIED_TEXTS)).toEqual(saying(TIED_TEXTS, name));
    expect(read(written, TEXTS_THAT_STAY)).toEqual(saying(TEXTS_THAT_STAY));
  });

  // The email of a case names its account, and so does the task of an opportunity.
  it.each([
    ['the cases', ['Case']],
    ['the opportunities', ['Opportunity']],
    ['the accounts and all that leads to them', ['Account', 'Case', 'Opportunity']],
  ])('say the same name where the run leaves %s out', async (_without, left) => {
    const kept = ({ object }: Pick<Text, 'object'>): boolean => !left.includes(object);
    const org = new Org(WORLD);
    const written = await run(
      org,
      EVERY_OBJECT.filter((object) => kept({ object })),
    );
    const account = written.get(companyRecordId('Account', 1))?.['Name'];
    const title = String(written.get(companyRecordId('Contact', 1))?.['Title']);
    const name = title.replace(/^Gérante de /, '');

    expect(name).toMatch(/^(?!.*Quorvath)\S/);
    if (kept({ object: 'Account' })) expect(name).toBe(account);
    const tied = TIED_TEXTS.filter(kept);
    expect(read(written, tied)).toEqual(saying(tied, name));
    const stay = TEXTS_THAT_STAY.filter(kept);
    expect(read(written, stay)).toEqual(saying(stay));
  });
});

/** Each text of the table of numbers on a case of its own, in its subject and in its description. */
const EACH_TEXT: TextThatGoes[] = [
  ...Object.values(TEXTS_THAT_GO).flat(),
  ...Object.values(TEXTS_LEFT)
    .flat()
    .map((says) => ({ says, becomes: says })),
];
const NUMBERED = EACH_TEXT.map(({ says, becomes, inALongText = becomes }, at) => ({
  says,
  becomes: asAnEngineWrites(becomes),
  inALongText: asAnEngineWrites(inALongText),
  id: companyRecordId('Case', at + 100),
}));
const PART = 100;
const PARTS = Array.from({ length: Math.ceil(NUMBERED.length / PART) }, (_each, at) =>
  NUMBERED.slice(at * PART, (at + 1) * PART),
);

describe.each(ENGINES)(
  'the numbers and the addresses of a text, read by $engine',
  ({ run, overALongText }) => {
    // In parts: Autopilot asks for two hundred records at once, and the org here gives no more.
    it.each(PARTS)(
      'are replaced where the text names them, and nothing next door is (%#)',
      async (...part) => {
        const org = new Org(WORLD);
        const isOfOneLine = (says: string): boolean => !says.includes('\n') && says.length <= 255;
        org.rows.Case.push(
          ...part.map(({ id, says }) => ({
            Id: id,
            Subject: isOfOneLine(says) ? says : null,
            Description: says,
            AccountId: null,
            ContactId: null,
          })),
        );
        const written = await run(org, EVERY_OBJECT);
        const said = (id: string, field: string): string =>
          asAnEngineWrites(String(written.get(id)?.[field] ?? ''));

        expect(part.map(({ id }) => said(id, 'Description'))).toEqual(
          part.map(({ inALongText }) => overALongText ?? inALongText),
        );
        const subjects = part.filter(({ says }) => isOfOneLine(says));
        // A frozen dataset and a masking in place read a subject as a long text.
        const wrong = subjects.filter(
          ({ id, becomes, inALongText }) => ![becomes, inALongText].includes(said(id, 'Subject')),
        );
        expect(wrong.map(({ id, says }) => [says, said(id, 'Subject')])).toEqual([]);
      },
    );
  },
);

describe.each(ENGINES)('a text as long as its field, read by $engine', ({ run }) => {
  it('gives nothing of the address its field cut', async () => {
    const org = new Org(WORLD);
    const id = companyRecordId('Case', 90);
    const says = 'the address given at the door is rkessler@halvorsen-l';
    const Subject = `${'a word '.repeat(40)}${says}`.slice(-255);
    org.rows.Case.push({ Id: id, Subject, Description: null, AccountId: null, ContactId: null });
    const written = await run(org, EVERY_OBJECT);

    expect(written.get(id)?.Subject).toBe(Subject.replace(' rkessler@halvorsen-l', ''));
  });
});

describe('what reads those texts another way, and says so on its page', () => {
  it('the erasure of a person, whose company is no person: their record alone is written, its title as it was', async () => {
    const org = new Org(WORLD);
    const update = vi.fn(async (_name: string, records: Array<Record<string, unknown>>) =>
      records.map(({ Id }) => ({ success: true, id: Id })),
    );
    const conn = {
      describe: org.describe,
      describeGlobal: async () => ({ sobjects: [] }),
      query: org.query,
      update,
      destroy: vi.fn(),
    };
    const contact = companyRecordId('Contact', 1);
    const prepared = await prepareErasure(conn as never, new PIIDetector(), 'anonymize', [
      { objectApiName: 'Contact', ids: [contact] },
    ]);
    await runErasure(conn as never, new AnonymizationEngine(undefined, 'k'), prepared);

    expect(update.mock.calls.map(([name]) => name)).toEqual(['Contact']);
    expect(update.mock.calls[0]![1]).toEqual([
      {
        Id: contact,
        FirstName: expect.not.stringContaining('Idalie'),
        LastName: expect.not.stringContaining('Vrel'),
      },
    ]);
    expect(org.rows.Account[0].Name).toBe(COMPANY);
  });
});
