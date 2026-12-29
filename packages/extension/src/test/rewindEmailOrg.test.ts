import { describe, expect, it } from 'vitest';
import {
  EMAIL,
  EmailOrg,
  RELATION,
  anEmail,
  email,
  kase,
  relationsOf,
  task,
  tasksOf,
} from './rewindEmailOrg.js';
import { contact, opportunity } from './rewindTestOrg.js';

const withAnEmail = (on?: string): EmailOrg => {
  const org = new EmailOrg();
  anEmail(org, { ...(on ? { on } : {}) });
  return org;
};

/** A new email, to one address, on `on`. */
const sent = (on: string, more: Record<string, unknown> = {}) => ({
  Subject: 'Another request',
  ToAddress: 'one@example.com',
  RelatedToId: on,
  ...(on.startsWith('500') ? { ParentId: on } : {}),
  ...more,
});

const tied = (made: string, address: string, to: string | null) => ({
  EmailMessageId: made,
  RelationType: 'ToAddress',
  RelationAddress: address,
  RelationId: to,
});

type Answers = Array<{ id?: string; success: boolean; errors?: Array<{ statusCode?: string }> }>;

describe('the org of the emails of a rewind, which writes as Salesforce does', () => {
  it('writes a relation to each address of an email, and refuses one by address alone', async () => {
    const org = new EmailOrg();
    const [made] = (await org.create(EMAIL, [sent(kase(1))])) as Answers;

    expect(relationsOf(org)).toEqual([['one@example.com', null]]);
    const [refused] = (await org.create(RELATION, [
      tied(String(made.id), 'one@example.com', null),
    ])) as Answers;
    expect(refused).toMatchObject({
      success: false,
      errors: [{ statusCode: 'INVALID_OPERATION' }],
    });
  });

  it('refuses every relation of a call for one of an address its email does not list', async () => {
    const org = withAnEmail();

    const answers = (await org.create(RELATION, [
      tied(email(1), 'desk@example.com', contact(1)),
      tied(email(1), 'else@example.com', contact(2)),
    ])) as Answers;

    const refused = { success: false, errors: [{ statusCode: 'INVALID_OPERATION' }] };
    expect(answers).toMatchObject([refused, refused]);
    expect(relationsOf(org)).toContainEqual(['desk@example.com', null]);
  });

  it('adds a relation beside the one of its address that is somebody’s, and lists it once', async () => {
    const org = withAnEmail();

    const answers = (await org.create(RELATION, [
      tied(email(1), 'desk@example.com', contact(1)),
      tied(email(1), 'desk@example.com', contact(2)),
    ])) as Answers;

    expect(answers).toMatchObject([{ success: true }, { success: true }]);
    expect(relationsOf(org)).toEqual([
      ['desk@example.com', contact(1)],
      ['desk@example.com', contact(2)],
      ['one@example.com', contact(1)],
      ['two@example.com', contact(2)],
    ]);
  });

  it('gives an email on no case its task, and takes none from a copy', async () => {
    const org = new EmailOrg();
    const [made, refused] = (await org.create(EMAIL, [
      sent(opportunity(1)),
      sent(opportunity(1), { ActivityId: task(9) }),
    ])) as Answers;

    expect(refused).toMatchObject({
      success: false,
      errors: [{ statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY' }],
    });
    expect(org.all('Task').map(({ Id }) => Id)).toEqual([
      org.all(EMAIL).find(({ Id }) => Id === made.id)?.ActivityId,
    ]);
  });

  it('deletes the task an email names as it is tied, and writes one a contact', async () => {
    const org = withAnEmail();
    const before = org.all(RELATION).length;

    await org.create(RELATION, [
      tied(email(1), 'one@example.com', contact(1)),
      tied(email(1), 'two@example.com', contact(2)),
    ]);

    expect(org.lost).toEqual([task(1)]);
    expect(org.all(RELATION)).toHaveLength(before);
    // The second contact's stands beside the one it had.
    expect(tasksOf(org).map(([who]) => who)).toEqual([contact(1), contact(2), contact(2)]);
  });

  it('deletes with an email the task it names, and leaves the other contact’s', async () => {
    const org = withAnEmail();

    await org.destroy(EMAIL, [email(1)]);

    expect(org.all('Task').map(({ Id }) => Id)).toEqual([task(2)]);
  });
});
