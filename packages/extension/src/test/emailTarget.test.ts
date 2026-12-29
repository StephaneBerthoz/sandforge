import { describe, expect, it } from 'vitest';

import { EmailTarget } from './emailTarget.js';

/** A target holding a contact, and an email sent to it and copied to somebody. */
function sent() {
  const target = new EmailTarget();
  const [contact] = target.insert('Contact', [{ LastName: 'Kim' }]);
  const [email] = target.insert('EmailMessage', [
    { FromAddress: 'us@example.com', ToAddress: 'kim@example.com; lee@example.com' },
  ]);
  return { target, contact: contact.id, email: email.id };
}

describe('EmailTarget', () => {
  it('writes a relation to each address of an email, tied to nobody', () => {
    const { target, email } = sent();

    expect(
      target
        .query(
          `SELECT Id, RelationType, RelationAddress FROM EmailMessageRelation WHERE EmailMessageId IN ('${email}')`,
        )
        .map((row) => `${row['RelationType']} ${row['RelationAddress']}`),
    ).toEqual([
      'FromAddress us@example.com',
      'ToAddress kim@example.com',
      'ToAddress lee@example.com',
    ]);
    expect(target.tied()).toEqual([]);
  });

  it('refuses every relation of a call for one that names a record without an address, and gives none', () => {
    const { target, contact, email } = sent();
    const [lee] = target.insert('Contact', [{ LastName: 'Lee', Email: 'lee@example.com' }]);
    const relation = { EmailMessageId: email, RelationType: 'ToAddress' };
    const withAddress = { ...relation, RelationId: contact, RelationAddress: 'kim@example.com' };

    const together = target.insert('EmailMessageRelation', [
      { ...relation, RelationId: lee.id },
      { ...relation, RelationId: contact },
    ]);

    expect(together.map(({ errors }) => errors)).toEqual([
      ['INVALID_EMAIL_ADDRESS: Kim does not have an accessible email address. [ToAddress]'],
      ['INVALID_EMAIL_ADDRESS: Kim does not have an accessible email address. [ToAddress]'],
    ]);
    expect(target.tied()).toEqual([]);
    // One that gives the address the email holds takes nobody with it.
    const apart = target.insert('EmailMessageRelation', [
      { ...relation, RelationId: lee.id },
      withAddress,
    ]);
    expect(apart.map(({ success }) => success)).toEqual([true, true]);
  });

  it('ties the relation of the address given, and adds one when none is given', () => {
    const { target, contact, email } = sent();
    Object.assign(target.tables['Contact'][0], { Email: 'kim@example.com' });
    const relation = { EmailMessageId: email, RelationId: contact };

    const results = target.insert('EmailMessageRelation', [
      { ...relation, RelationType: 'ToAddress', RelationAddress: 'Kim@example.com' },
      { ...relation, RelationType: 'CcAddress' },
    ]);

    expect(results.map(({ success }) => success)).toEqual([true, true]);
    expect(target.tied()).toEqual([`CcAddress ${contact}`, `ToAddress ${contact}`]);
    expect(target.tables['EmailMessageRelation']).toHaveLength(4);
  });

  it('refuses a relation that names nobody, somebody it does not hold, or an address the email does not carry', () => {
    const { target, contact, email } = sent();
    Object.assign(target.tables['Contact'][0], { Email: 'kim@example.com' });

    const results = target.insert('EmailMessageRelation', [
      { EmailMessageId: email, RelationType: 'ToAddress', RelationAddress: 'kim@example.com' },
      { EmailMessageId: email, RelationType: 'ToAddress', RelationId: '003SRC000000001AAA' },
      {
        EmailMessageId: email,
        RelationType: 'ToAddress',
        RelationId: contact,
        RelationAddress: 'else@example.com',
      },
      { EmailMessageId: '02sNONE', RelationType: 'ToAddress', RelationId: contact },
    ]);

    expect(results.map(({ success }) => success)).toEqual([false, false, false, false]);
    expect(target.tied()).toEqual([]);
  });

  it('writes the task of an email on another record than a case itself, and takes none with it', () => {
    const target = new EmailTarget();
    const offer = { Subject: 'Offer', RelatedToId: '001TGT000000009AAA' };

    const [taken, refused] = target.insert('EmailMessage', [
      offer,
      { ...offer, ActivityId: '00TTGT000000009AAA' },
    ]);
    target.insert('EmailMessage', [{ Subject: 'Ack', ParentId: '500TGT000000009AAA' }]);

    expect(target.tasks()).toEqual(['Email: Offer nobody']);
    expect(target.tables['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
    expect(taken.success).toBe(true);
    expect(refused.errors).toEqual([
      'INSUFFICIENT_ACCESS_OR_READONLY: you cannot modify this field',
    ]);
  });

  it('deletes the task an email names as it is tied to contacts, and writes one a contact', () => {
    const { target, contact } = sent();
    Object.assign(target.tables['Contact'][0], { Email: 'kim@example.com' });
    const [lee] = target.insert('Contact', [{ LastName: 'Lee', Email: 'lee@example.com' }]);
    const [mine] = target.insert('Task', [{ Subject: 'Mine', WhoId: contact }]);
    const [email] = target.insert('EmailMessage', [
      { Subject: 'Hi', ParentId: '500TGT000000009AAA', ActivityId: mine.id },
    ]);

    target.insert('EmailMessageRelation', [
      { EmailMessageId: email.id, RelationId: contact, RelationType: 'ToAddress' },
      { EmailMessageId: email.id, RelationId: lee.id, RelationType: 'CcAddress' },
      { EmailMessageId: email.id, RelationId: lee.id, RelationType: 'BccAddress' },
    ]);

    expect(target.deleted.map((task) => task['Subject'])).toEqual(['Mine']);
    expect(target.tasks()).toEqual([`Email: Hi ${contact}`, `Email: Hi ${lee.id}`]);
    const named = target.tables['EmailMessage'].at(-1)?.['ActivityId'];
    expect(named).toBe(target.tables['Task'][0]['Id']);
  });

  it('updates what it holds, but what only an insert sets', () => {
    const target = new EmailTarget();
    const [task] = target.insert('Task', [{ Subject: 'Hi' }]);

    const answers = [
      { Id: task.id, Subject: 'Bye' },
      { Id: task.id, TaskSubtype: 'Email' },
      { Id: '00TNONE', Subject: 'Bye' },
    ].flatMap((row) => target.update('Task', [row]));

    expect(answers.map(({ success }) => success)).toEqual([true, false, false]);
    expect(answers[1].errorDetails?.[0].fields).toEqual(['TaskSubtype']);
    expect(target.tables['Task'][0]['Subject']).toBe('Bye');
  });
});
