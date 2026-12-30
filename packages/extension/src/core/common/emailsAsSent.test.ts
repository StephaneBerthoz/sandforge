import { describe, expect, it, vi } from 'vitest';

import { emailRelationUntied, settleEmailRelations } from './emailRelations.js';
import { EmailsAsSent } from './emailsAsSent.js';
import type { SoqlQuery } from './platformRecords.js';

const EMAIL = '02sSIM000000001AAA';
const KIM = '003SIM000000002AAA';
const LEE = '003SIM000000003AAA';

const relation = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  EmailMessageId: EMAIL,
  RelationId: KIM,
  RelationType: 'ToAddress',
  RelationAddress: 'kim@example.com',
  ...over,
});

/** A dry run that would create one email, to Kim, and two contacts. */
const dryRun = (email: Record<string, unknown> = { ToAddress: 'kim@example.com' }) => {
  const sent = new EmailsAsSent();
  sent.note('EmailMessage', EMAIL, { Subject: 'Re: broken', ...email });
  sent.note('Contact', KIM, { LastName: 'Kim', Email: 'kim@example.com' });
  sent.note('Contact', LEE, { LastName: 'Lee' });
  return sent;
};

/** A target that holds nothing. */
const target = () => vi.fn<SoqlQuery>(async () => []);

describe('EmailsAsSent', () => {
  it('holds the addresses of the emails and the people a dry run would create, and nothing else of them', () => {
    const sent = dryRun({ ToAddress: 'kim@example.com', TextBody: 'Hello' });
    sent.note('Account', '001SIM000000004AAA', { Name: 'Acme', Email: 'acme@example.com' });

    expect(sent.listsOf(EMAIL)).toMatchObject({ ToAddress: 'kim@example.com' });
    expect(sent.listsOf(EMAIL)).not.toHaveProperty('TextBody');
    expect(sent.addressOf(KIM)).toBe('kim@example.com');
    expect(sent.addressOf(LEE)).toBe('');
    expect(sent.addressOf('001SIM000000004AAA')).toBeUndefined();
    expect(sent.listsOf('02sSIM000000009AAA')).toBeUndefined();
  });

  it('knows a record by either length of its id, and tells apart two names a dataset gives', () => {
    const sent = dryRun();
    sent.note('EmailMessage', 'EmailMessage-000001', { ToAddress: 'one@example.com' });
    sent.note('EmailMessage', 'EmailMessage-000002', { ToAddress: 'two@example.com' });

    expect(sent.listsOf(EMAIL.slice(0, 15))).toBe(sent.listsOf(EMAIL));
    expect(sent.listsOf('EmailMessage-000001')).toMatchObject({ ToAddress: 'one@example.com' });
  });
});

describe('the relations of emails a dry run would write', () => {
  it('are those whose address their email goes in with, and the target is asked nothing', async () => {
    const query = target();
    const rows = [
      relation(),
      relation({ RelationId: LEE, RelationType: 'CcAddress', RelationAddress: 'lee@example.com' }),
    ];

    const { held, untied } = await settleEmailRelations(query, rows, dryRun());

    expect([...untied]).toEqual([[1, emailRelationUntied('address')]]);
    expect(held.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('go by the address of whom they name when they give none, and stay out for one without', async () => {
    const query = target();
    const rows = [
      relation({ RelationAddress: undefined }),
      relation({ RelationId: LEE, RelationAddress: undefined }),
    ];

    const { untied } = await settleEmailRelations(query, rows, dryRun());

    expect([...untied.keys()]).toEqual([1]);
    expect(rows[0]['RelationAddress']).toBe('kim@example.com');
    expect(query).not.toHaveBeenCalled();
  });

  it('are found under the address the run would have reach nobody, in an email it wrote before', async () => {
    const before = '02sTGT000000001AAA';
    const query = vi.fn<SoqlQuery>(async (soql) =>
      soql.includes('FROM EmailMessage ')
        ? [{ Id: before, ToAddress: 'kim@example.com.invalid', CcAddress: null }]
        : [],
    );
    const row = relation({ EmailMessageId: before });

    expect((await settleEmailRelations(query, [row], dryRun())).untied.size).toBe(0);
    // The run itself has its address reach nobody before it asks.
    expect(
      (await settleEmailRelations(query, [relation({ EmailMessageId: before })])).untied.size,
    ).toBe(1);
  });

  it('are asked of the target for an email it holds already', async () => {
    const held = '02sTGT000000001AAA';
    const query = vi.fn<SoqlQuery>(async (soql) =>
      soql.includes('FROM EmailMessage ')
        ? [{ Id: held, ToAddress: 'someone@example.com', CcAddress: null }]
        : [],
    );

    const { untied } = await settleEmailRelations(
      query,
      [relation({ EmailMessageId: held }), relation()],
      dryRun(),
    );

    expect([...untied.keys()]).toEqual([0]);
    expect(query.mock.calls.flat().join(' ')).not.toContain(EMAIL);
  });
});
