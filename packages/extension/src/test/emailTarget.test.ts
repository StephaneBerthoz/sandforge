import { describe, expect, it } from 'vitest';

import { EmailTarget, OWN_SENDER, RestrictedLists } from './emailTarget.js';

type Row = Record<string, unknown>;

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

  it('writes the sender of an email in the picklist of its senders, in its list or not', () => {
    const target = new EmailTarget();

    target.insert('EmailMessage', [
      { FromAddress: 'kim@example.com' },
      { FromAddress: OWN_SENDER, ValidatedFromAddress: 'Help@example.com' },
      { Subject: 'A draft' },
    ]);

    expect(
      target.tables['EmailMessage'].map(({ ValidatedFromAddress }) => ValidatedFromAddress),
    ).toEqual(['kim@example.com', OWN_SENDER, undefined]);
  });

  it('refuses an email sent another sender in that picklist', () => {
    const target = new EmailTarget();
    const FromAddress = 'help@example.com.invalid';

    const results = target.insert('EmailMessage', [
      { FromAddress, ValidatedFromAddress: OWN_SENDER },
      { FromAddress, ValidatedFromAddress: 'kim@example.com' },
    ]);

    expect(results.map(({ errors }) => errors)).toEqual([
      ["UNKNOWN_EXCEPTION: An email can't have more than 1 sender."],
      [
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: ' +
          'kim@example.com',
      ],
    ]);
    expect(target.tables['EmailMessage']).toEqual([]);
  });

  it('refuses a read that asks for an address its user is not shown, the others with it', () => {
    const { target, email } = sent();
    target.hidden = ['BccAddress'];
    const read = (fields: string) =>
      target.query(`SELECT ${fields} FROM EmailMessage WHERE Id IN ('${email}')`);

    expect(() => read('Id, ToAddress, BccAddress')).toThrow(
      "No such column 'BccAddress' on entity 'EmailMessage'",
    );
    expect(read('Id, ToAddress')).toHaveLength(1);
  });

  describe('of a relation by an address the email does not hold', () => {
    /** The answers to such relations, each sent beside one the target takes sent on its own. */
    function answersTo(target: EmailTarget, sound: Row, others: readonly Row[]): string[][] {
      return others.map((other) => {
        const answers = target.insert('EmailMessageRelation', [sound, other]);
        expect(answers.map(({ success }) => success)).toEqual([false, false]);
        expect(answers[1].errors).toEqual(answers[0].errors);
        return answers[0].errors;
      });
    }

    it('refuses every relation of the call, whether the address is given, and whether the record has one', () => {
      const { target, contact, email } = sent();
      const [lee] = target.insert('Contact', [{ LastName: 'Lee', Email: 'elsewhere@example.com' }]);
      const relation = { EmailMessageId: email, RelationType: 'ToAddress' };
      const sound = { ...relation, RelationId: contact, RelationAddress: 'kim@example.com' };
      const given = {
        ...relation,
        RelationId: lee.id,
        RelationAddress: 'elsewhere@example.com',
      };

      expect(
        answersTo(target, sound, [
          given,
          { ...relation, RelationId: lee.id },
          // The email holds it, as another recipient.
          { ...sound, RelationType: 'CcAddress' },
          { ...relation, RelationId: contact },
        ]),
      ).toEqual([
        ['INVALID_OPERATION: operation is not allowed'],
        ['INVALID_OPERATION: operation is not allowed'],
        ['INVALID_OPERATION: operation is not allowed'],
        ['INVALID_EMAIL_ADDRESS: Kim does not have an accessible email address. [ToAddress]'],
      ]);
      target.refusesWith = 'draft';
      expect(answersTo(target, sound, [given])).toEqual([
        ['INSUFFICIENT_ACCESS_OR_READONLY: Can only be updated in the draft state [ToAddress]'],
      ]);

      expect(target.tied()).toEqual([]);
      expect(target.insert('EmailMessageRelation', [sound])[0].success).toBe(true);
      expect(target.tied()).toEqual([`ToAddress ${contact}`]);
    });
  });

  it('ties the relation of the address given, and adds one for a second record of the same address', () => {
    const { target, contact, email } = sent();
    const [twin, third] = target.insert('Contact', [{ LastName: 'Twin' }, { LastName: 'Third' }]);
    const relation = {
      EmailMessageId: email,
      RelationType: 'ToAddress',
      RelationAddress: 'Kim@example.com',
    };

    const results = [
      [
        { ...relation, RelationId: contact },
        { ...relation, RelationId: twin.id },
      ],
      [{ ...relation, RelationId: third.id }],
    ].flatMap((call) => target.insert('EmailMessageRelation', call));

    expect(results.map(({ success }) => success)).toEqual([true, true, true]);
    expect(target.tied()).toEqual(
      [contact, twin.id, third.id].map((id) => `ToAddress ${id}`).sort(),
    );
    expect(target.tables['EmailMessageRelation']).toHaveLength(5);
    expect(target.tables['EmailMessage'][0]['ToAddress']).toBe('kim@example.com; lee@example.com');
  });

  it('takes the relation that gives no address by that of the record it names, where the email holds it', () => {
    const { target, contact, email } = sent();
    const [kim, lee] = target.insert('Contact', [
      { LastName: 'Kim', Email: 'KIM@example.com' },
      { LastName: 'Lee', Email: 'lee@example.com' },
    ]);
    const relation = { EmailMessageId: email, RelationType: 'ToAddress' };
    target.insert('EmailMessageRelation', [
      { ...relation, RelationId: contact, RelationAddress: 'kim@example.com' },
    ]);

    const results = target.insert('EmailMessageRelation', [
      { ...relation, RelationId: kim.id },
      { ...relation, RelationId: lee.id },
    ]);

    expect(results.map(({ success }) => success)).toEqual([true, true]);
    // A second one of an address tied already, then the one the platform wrote.
    expect(target.tables['EmailMessageRelation']).toHaveLength(4);
    expect(target.tied()).toEqual([contact, kim.id, lee.id].map((id) => `ToAddress ${id}`).sort());
  });

  it('refuses a relation that names nobody, somebody or an email it does not hold', () => {
    const { target, contact, email } = sent();

    const results = target.insert('EmailMessageRelation', [
      { EmailMessageId: email, RelationType: 'ToAddress', RelationAddress: 'kim@example.com' },
      { EmailMessageId: email, RelationType: 'ToAddress', RelationId: '003SRC000000001AAA' },
      { EmailMessageId: '02sNONE', RelationType: 'ToAddress', RelationId: contact },
    ]);

    expect(results.map(({ success }) => success)).toEqual([false, false, false]);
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
      {
        Subject: 'Hi',
        ParentId: '500TGT000000009AAA',
        ActivityId: mine.id,
        ToAddress: 'kim@example.com',
        CcAddress: 'lee@example.com',
        BccAddress: 'lee@example.com',
      },
    ]);
    const tie = (RelationId: string, RelationType: string, RelationAddress: string) => ({
      EmailMessageId: email.id,
      RelationId,
      RelationType,
      RelationAddress,
    });

    target.insert('EmailMessageRelation', [
      tie(contact, 'ToAddress', 'kim@example.com'),
      tie(lee.id, 'CcAddress', 'lee@example.com'),
      tie(lee.id, 'BccAddress', 'lee@example.com'),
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

describe('RestrictedLists', () => {
  it('refuses a value its list does not hold, one field at a time, and a record without a required one', () => {
    const target = new RestrictedLists(
      { 'EmailMessage.ValidatedFromAddress': ['us@example.com'], 'EmailMessage.Kind__c': [] },
      ['Case.Level__c'],
    );
    const codes = (object: string, row: Record<string, unknown>) =>
      target
        .insert(object, [row])
        .map(({ success, errorDetails }) => (success ? 'in' : errorDetails?.[0]));

    expect(codes('EmailMessage', { ValidatedFromAddress: 'us@example.com' })).toEqual(['in']);
    expect(
      codes('EmailMessage', { ValidatedFromAddress: 'old@example.com', Kind__c: 'x' }),
    ).toMatchObject([
      {
        statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        fields: ['ValidatedFromAddress'],
      },
    ]);
    expect(codes('Case', { Subject: 'x' })).toMatchObject([
      { statusCode: 'REQUIRED_FIELD_MISSING', fields: ['Level__c'] },
    ]);
  });
});
