import { describe, expect, it } from 'vitest';
import {
  isAWordOfNobody,
  isNamedByTheirAddress,
  madeUpSender,
  nameOfAddressRule,
  nameOfTheirRecord,
} from './senderNames.js';
import { RunNames } from './runNames.js';
import { AddressBook } from '../../core/common/contactPointLists.js';

const named = (name: string, address: unknown): boolean => {
  const [first, last] = name.split(' / ').map((part) => part.split(' '));
  return isNamedByTheirAddress(first, last, address);
};

describe('isNamedByTheirAddress', () => {
  it.each([
    ['zoe / bell', 'zoe.bell@acme.example'],
    ['zoe / bell', 'Bell_Zoe@acme.example'],
    ['zoe / bell', 'ZOÉ.BELL@acme.example'],
    ['zoe / bell', 'zoebell@acme.example'],
    ['zoe / bell', 'bellzoe42@acme.example'],
    ['zoe / bell', 'zoe.bell2+news@acme.example'],
    ['jean pierre / martin', 'jean-pierre.martin@acme.example'],
    ['jean pierre / martin', 'jeanpierre.martin@acme.example'],
    ['anna / van der berg', 'anna.vanderberg@acme.example'],
    // Words of any sentence, and someone's name.
    ['rose / waters', 'rose.waters@acme.example'],
  ])('is their name where the address says both of its parts: %s, %s', (name, address) => {
    expect(named(name, address)).toBe(true);
  });

  it.each([
    // One part alone, or an initial.
    ['zoe / bell', 'zbell@acme.example'],
    ['zoe / bell', 'zoe@acme.example'],
    ['zoe / bell', 'bell.family@acme.example'],
    ['j / bell', 'j.bell@acme.example'],
    ['li / an', 'lianne.smith@acme.example'],
    // Someone else's.
    ['zoe / bell', 'rose.martin@acme.example'],
    // A tool.
    ['microsoft / teams', 'noreply@teams.example'],
    ['microsoft / teams', 'microsoft.teams@tools.example'],
    ['azure / devops', 'azuredevops@tools.example'],
    ['power / bi', 'no-reply-powerbi@tools.example'],
    // A shared box.
    ['help / desk', 'help.desk@acme.example'],
    ['accounts / payable', 'accounts.payable@acme.example'],
    ['front / desk', 'frontdesk@acme.example'],
    ['service / client', 'service.client@acme.example'],
    ['buchhaltung / nord', 'buchhaltung.nord@acme.example'],
    ['zoe / bell', 'zoe.bell.support@acme.example'],
    // An office named after its company.
    ['acme / paris', 'acme.paris@acme.example'],
    ['zoe / bell', 'zoe.bell@zoebell.example'],
    // No address.
    ['zoe / bell', 'zoe.bell'],
    ['zoe / bell', 'Zoe Bell <zoe.bell@acme.example>'],
    ['zoe / bell', ''],
    ['zoe / bell', null],
    ['zoe / bell', undefined],
  ])('is not, where it does not or a box or a tool is called so: %s, %s', (name, address) => {
    expect(named(name, address)).toBe(false);
  });
});

describe('isAWordOfNobody', () => {
  it('knows what a box, a service or a tool is called by', () => {
    for (const word of ['support', 'teams', 'microsoft', 'vertrieb', 'atencion']) {
      expect(isAWordOfNobody(word), word).toBe(true);
    }
    for (const word of ['lindqvist', 'zoe', 'young']) expect(isAWordOfNobody(word)).toBe(false);
  });
});

describe('madeUpSender', () => {
  const book = new AddressBook('run-key');

  it('is one name for an address, however it is written, whoever else the run met before', () => {
    const name = madeUpSender('zoe.bell@mail.example', book);
    expect(name).toMatch(/^fake_[0-9a-f]{8}$/);
    book.own('zoe.bell@mail.example', '003000000000001AAA', 'casey.ashford.1a2b@example.invalid');
    for (const written of ['Zoe.Bell@Mail.example', 'Zoe <zoe.bell@mail.example>']) {
      expect(madeUpSender(written, book)).toBe(name);
    }
    expect(madeUpSender('zoe.bell@other.example', book)).not.toBe(name);
    expect(madeUpSender('zoe.bell@mail.example', new AddressBook('next-key'))).not.toBe(name);
  });

  it.each([null, undefined, '', 'Zoe Bell', 12])('is none where no address was given: %s', (no) => {
    expect(madeUpSender(no, book)).toBeUndefined();
  });
});

describe('nameOfAddressRule', () => {
  it('names the address beside the name of whoever wrote in, and of no one else', () => {
    expect(nameOfAddressRule('FromName')).toEqual({ nameOfAddress: 'FromAddress' });
    expect(nameOfAddressRule('SuppliedName')).toEqual({ nameOfAddress: 'SuppliedEmail' });
    for (const name of ['LastName', 'AssistantName', 'FromAddress']) {
      expect(nameOfAddressRule(name)).toEqual({});
    }
  });
});

describe('nameOfTheirRecord', () => {
  const CONTACT = '003000000000001AAA';
  const names = (): RunNames => {
    const run = new RunNames();
    run.addPerson({ id: CONTACT, first: 'Isaure', last: 'Quillfeather' }, () => ({
      first: 'Jules',
      last: 'Zimmermann',
    }));
    return run;
  };
  const ofACase = names().around({ Id: '500000000000001AAA', ContactId: CONTACT });

  it.each([
    ['Isaure Quillfeather', 'Jules Zimmermann'],
    [' QUILLFEATHER, Isaure ', 'Zimmermann, Jules'],
    ['Quillfeather', 'Zimmermann'],
    ['Isaure', 'Jules'],
  ])('is what the contact of the case is written as: %s', (typed, written) => {
    expect(nameOfTheirRecord('SuppliedName', typed, ofACase)).toBe(written);
    expect(nameOfTheirRecord('FromName', typed, ofACase)).toBe(written);
    expect(nameOfTheirRecord('AssistantName', typed, ofACase)).toBe(written);
    expect(nameOfTheirRecord('Manager_Name__c', typed, ofACase)).toBe(written);
  });

  it('is nothing for a name that is more than theirs, for someone else, or in another field', () => {
    for (const typed of ['Isaure Quillfeather (Acme)', 'Jean Martin', '', null]) {
      expect(nameOfTheirRecord('SuppliedName', typed, ofACase)).toBeUndefined();
    }
    expect(nameOfTheirRecord('Title', 'Isaure Quillfeather', ofACase)).toBeUndefined();
    expect(nameOfTheirRecord(undefined, 'Isaure Quillfeather', ofACase)).toBeUndefined();
    expect(nameOfTheirRecord('SuppliedName', 'Isaure Quillfeather', undefined)).toBeUndefined();
    // Of another case, a last name alone may be anyone's.
    const another = names().around({ Id: '500000000000002AAA' });
    expect(nameOfTheirRecord('SuppliedName', 'Quillfeather', another)).toBeUndefined();
  });
});
