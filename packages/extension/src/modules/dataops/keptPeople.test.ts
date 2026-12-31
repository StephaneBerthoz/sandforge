import { describe, expect, it } from 'vitest';

import { KeptPeople, keptPeople } from './keptPeople.js';

const CONTACT = '003000000000001AAA';
const OTHER = '003000000000002AAA';
const CASE = '500000000000001AAA';

const NAMES = ['FirstName', 'LastName'];

/** The people of a masking of contacts, each of an id, a first and a last name. */
function people(...contacts: ReadonlyArray<readonly [string, string, string]>): KeptPeople {
  const held = new KeptPeople();
  for (const [Id, FirstName, LastName] of contacts) {
    held.takeFrom('Contact', { Id, FirstName, LastName }, NAMES);
  }
  return held;
}

describe('KeptPeople.heldIn', () => {
  it('finds a full name in any record, in either order, whatever its accents, its hyphen and its case', () => {
    const held = people([CONTACT, 'Jean-Pierre', 'Lefèvre']);
    for (const text of [
      'Vu avec Jean-Pierre Lefèvre',
      'LEFEVRE Jean Pierre, devis',
      'jean pierre lefèvre',
      'JEAN-PIERRE LEFEVRE',
      'Lefèvre, Jean-Pierre',
    ]) {
      expect(held.heldIn(text, { Id: CASE }), text).toBe(true);
    }
    for (const text of ['Vu avec Jean Lefèvre', 'Rue Lefèvre', 'Pierre Lefèvre-Roy', '']) {
      expect(held.heldIn(text, { Id: CASE }), text).toBe(false);
    }
  });

  it('finds a first name alone in the records of its person and those that point at them', () => {
    const held = people([CONTACT, 'Rémi', 'Roy'], [OTHER, 'Dean', 'Martinez']);
    for (const record of [{ Id: CONTACT }, { Id: CASE, ContactId: CONTACT }]) {
      expect(held.heldIn('Rémi a appelé', record)).toBe(true);
      // Someone else of the masking, whom this record is not about.
      expect(held.heldIn('Dean called', record)).toBe(false);
    }
    expect(held.heldIn('Rémi a appelé', { Id: CASE, ContactId: null })).toBe(false);
    // On his own record, a word any sentence says is no name.
    expect(held.heldIn('Dean of Students', { Id: CASE, ContactId: OTHER })).toBe(false);
    expect(held.heldIn('Dean called', { Id: CASE, ContactId: OTHER })).toBe(true);
  });

  it('finds a name alone in the comment of a case, of a masking that reads whom that case points at', () => {
    const commentOn = { Id: '00a000000000001AAA', ParentId: CASE };
    const described = { fields: [{ name: 'ParentId', referenceTo: ['Case'] }] };
    const held = (everyForm: boolean): KeptPeople => {
      const names = new KeptPeople(undefined, everyForm);
      const contact = { Id: CONTACT, FirstName: 'Astrid', LastName: 'Lindqvist' };
      names.takeFrom('Contact', contact, NAMES);
      names.tie([{ Id: CASE, ContactId: CONTACT }]);
      return names;
    };
    for (const text of ['Astrid injoignable', 'Le dossier Lindqvist avance']) {
      expect(held(true).heldIn(text, commentOn), text).toBe(true);
      expect(held(true).heldIn(text, { ...commentOn, ParentId: OTHER }), text).toBe(false);
      // A masking of chosen fields reads the lookups of the record alone.
      expect(held(false).heldIn(text, commentOn), text).toBe(false);
    }
    expect(held(true).lookupsOf(described)).toEqual(['ParentId']);
    expect(held(false).lookupsOf(described)).toEqual([]);
  });

  it('finds a last name alone in the records of its person and those that point at them, and after a civility in any', () => {
    const held = people([CONTACT, 'Astrid', 'Lindqvist'], [OTHER, 'Peter', 'Long']);
    for (const record of [{ Id: CONTACT }, { Id: CASE, ContactId: CONTACT }]) {
      expect(held.heldIn('Colis perdu, rappeler Lindqvist', record)).toBe(true);
      expect(held.heldIn('lindqvist a rappelé', record)).toBe(true);
    }
    for (const record of [{ Id: OTHER }, { Id: CASE, ContactId: null }]) {
      expect(held.heldIn('Vu avec Mme Lindqvist', record)).toBe(true);
      expect(held.heldIn('Colis perdu, rue Lindqvist', record)).toBe(false);
    }
    // On his own record, a word any sentence says is no name.
    expect(held.heldIn('A long call', { Id: CASE, ContactId: OTHER })).toBe(false);
    expect(held.heldIn('Called Mr Long', { Id: CASE, ContactId: OTHER })).toBe(true);
  });

  it('finds the last name of a person whose first name is empty, or was not masked', () => {
    const held = new KeptPeople();
    held.takeFrom('Contact', { Id: CONTACT, FirstName: null, LastName: 'Lindqvist' }, NAMES);
    held.takeFrom('Lead', { Id: OTHER, LastName: 'Sandberg' }, ['LastName']);
    expect(held.heldIn('Rappeler Lindqvist', { Id: CASE, ContactId: CONTACT })).toBe(true);
    expect(held.heldIn('Rappeler Sandberg', { Id: CASE, Met__c: OTHER })).toBe(true);
    expect([held.holds('Contact'), held.holds('Lead')]).toEqual([true, true]);
  });

  it('finds half a full name in a text the masking wrote, and gives apart one it may have written', () => {
    const held = people([CONTACT, 'Isaure', 'Quillfeather'], [OTHER, 'Robin', 'Ferrancourt']);
    held.readBack('Contact', { Id: CONTACT, FirstName: 'Noor', LastName: 'Vance' }, NAMES, {
      FirstName: 'Isaure',
      LastName: 'Quillfeather',
    });
    const about = { Id: CASE, ContactId: null };
    const said = (text: string, before: string, record: Record<string, unknown> = about) => {
      const found = held.foundIn(text, record, { before });
      return found ? [held.isLeft(found), held.mayBeLeft(found)] : undefined;
    };
    const mail = '<p>Bonjour Isaure Quillfeather,</p>';
    expect(said('<p>Bonjour Isaure Vance,</p>', mail)).toEqual([true, false]);
    expect(said('<p>Bonjour Isaure,</p>', mail)).toEqual([true, false]);
    expect(said('<p>Bonjour Noor Vance,</p>', mail)).toBeUndefined();
    // Drawn by a masking too, which this one may have written there.
    expect(said('Vu avec Robin Hale', 'Vu avec Robin Ferrancourt')).toEqual([false, true]);
    // The first name the record itself holds now, and a text the masking kept no value of.
    expect(said('Bonjour Isaure', mail, { ...about, FirstName: 'Isaure' })).toBeUndefined();
    expect(held.foundIn('Bonjour Isaure Vance', about)).toBeUndefined();
  });

  it('sets aside the last name written on a person, and gives apart one that may be theirs or one left', () => {
    // A sandbox masked before: Mrs Roy is now a Hale, and the Hale of before a Park.
    const held = people([CONTACT, 'Jeanne', 'Roy'], [OTHER, 'Robin', 'Hale']);
    const was = (LastName: string) => ({ FirstName: 'Ana', LastName });
    held.readBack('Contact', { Id: CONTACT, ...was('Hale') }, NAMES, { ...was('Roy') });
    held.readBack('Contact', { Id: OTHER, ...was('Park') }, NAMES, { ...was('Hale') });
    const about = { Id: CASE, ContactId: null };
    expect(held.heldIn('Mme Hale a appelé', about, { before: 'Mme Roy a appelé' })).toBe(false);
    expect(held.heldIn('Mme Hale a appelé', about, { before: 'Mme Hale a appelé' })).toBe(true);

    const both = held.foundIn('Mme Hale avec M. Park', about, {
      before: 'Mme Roy avec M. Hale',
    })!;
    expect([held.isLeft(both), held.mayBeLeft(both)]).toEqual([false, true]);
    const same = held.foundIn('Mme Roy avec M. Hale', about, { before: 'Mme Roy avec M. Hale' })!;
    expect([held.isLeft(same), held.mayBeLeft(same)]).toEqual([true, false]);
  });

  it('finds another first name of a person too, the one they prefer', () => {
    const held = new KeptPeople();
    held.takeFrom(
      'Contact',
      { Id: CONTACT, FirstName: 'William', LastName: 'Roy', Preferred_First_Name__c: 'Liam' },
      [...NAMES, 'Preferred_First_Name__c'],
    );
    expect(held.heldIn('Liam Roy called', { Id: CASE })).toBe(true);
    expect(held.heldIn('Call Liam', { Id: CASE, ContactId: CONTACT })).toBe(true);
  });

  it('sets aside the names a record holds now, drawn from those a masking writes, and those its rules wrote as they were', () => {
    const held = people([CONTACT, 'Robin', 'Hale'], [OTHER, 'Jeanne', 'Martinez']);
    const now = { Id: OTHER, FirstName: 'Robin', LastName: 'Hale' };
    expect(held.heldIn('Robin Hale called', now)).toBe(false);
    expect(held.heldIn('Robin Hale, for Jeanne Martinez', now)).toBe(true);
    const own = { Id: OTHER, FirstName: 'Avery', LastName: 'Lane' };
    expect(held.heldIn('Jeanne Martinez, or Jeanne', own)).toBe(true);
    const asWritten = { first: 'Jeanne', last: 'Martinez' };
    expect(held.heldIn('Jeanne Martinez, or Jeanne', own, { asWritten })).toBe(false);
    // By the first name they prefer too.
    const preferred = { ...now, FirstName: 'Sam', Preferred_First_Name__c: 'Robin' };
    expect(held.heldIn('Robin Hale called', preferred)).toBe(false);
  });

  it('sets aside the name written on whoever a record is about, unless its text held it before', () => {
    // A sandbox masked twice: the second masking gave a contact the made-up name of the other.
    const held = people([CONTACT, 'Robin', 'Hale'], [OTHER, 'Avery', 'Lane']);
    const ofOther = { Id: CASE, ContactId: OTHER };
    expect(held.heldIn('Robin Hale called', ofOther)).toBe(true);
    held.readBack('Contact', { Id: OTHER, FirstName: 'Robin', LastName: 'Hale' }, NAMES);

    expect(held.heldIn('Robin Hale called', ofOther)).toBe(false);
    expect(held.heldIn('Robin Hale called', ofOther, { before: 'Avery Lane called' })).toBe(false);
    // There before the masking, it is the other contact's, left.
    const before = 'Avery Lane called Robin Hale';
    expect(held.heldIn('Robin Hale called Robin Hale', ofOther, { before })).toBe(true);
    // Nor one on a record about nobody of that name.
    expect(held.heldIn('Robin Hale called', { Id: CASE, ContactId: CONTACT })).toBe(true);
    expect(held.heldIn('Robin Hale, for Avery Lane', ofOther)).toBe(true);
  });

  it('sets aside a name the masking wrote into a text that did not hold it, whoever has it now', () => {
    const held = people([CONTACT, 'Robin', 'Hale'], [OTHER, 'Avery', 'Lane']);
    held.readBack('Contact', { Id: OTHER, FirstName: 'Robin', LastName: 'Hale' }, NAMES);
    const about = { Id: CASE };
    expect(held.heldIn('Seen with Robin Hale', about, { before: 'Seen with Avery Lane' })).toBe(
      false,
    );
    expect(held.heldIn('Seen with Robin Hale', about, { before: 'Seen with Robin Hale' })).toBe(
      true,
    );
    // A text the masking did not write, and a name nobody read back has now.
    expect(held.heldIn('Seen with Robin Hale', about)).toBe(true);
    expect(held.heldIn('Seen with Avery Lane', about, { before: 'Seen with someone' })).toBe(true);
  });

  it('sets aside the whole name written in a field, as in that field, and no name left as it was', () => {
    const held = people([CONTACT, 'Robin', 'Hale']);
    const wrote = { Id: CASE, SuppliedName: 'Robin Hale' };
    const before = { before: 'Jeanne Martinez' };
    expect(held.heldIn('Robin Hale', wrote, before)).toBe(true);
    held.readBack('Case', wrote, ['SuppliedName']);
    expect(held.heldIn('Robin Hale', wrote, before)).toBe(false);

    // A contact whose name the masking left has it still: no name written.
    const left = people([CONTACT, 'Robin', 'Hale']);
    left.readBack('Contact', { Id: CONTACT, FirstName: 'Robin', LastName: 'Hale' }, ['Phone']);
    expect(left.heldIn('Robin called', { Id: CASE, ContactId: CONTACT })).toBe(true);
  });

  it('reads no name in an address nor in a link, looked for as such', () => {
    const held = people([CONTACT, 'Jeanne', 'Martinez']);
    for (const text of [
      'JEANNE.MARTINEZ@corp-sample.test',
      'https://www.example.com/Jeanne/Martinez',
      'Site : www.martinez-plomberie.example',
      '<a href="https://social.example/in/martinez">profil</a>',
    ]) {
      expect(held.heldIn(text, { Id: CONTACT }), text).toBe(false);
    }
    expect(held.heldIn('Martinez, www.example.com', { Id: CONTACT })).toBe(true);
  });

  it('reads the full name a link holds where the masking read it there, and no last name alone', () => {
    const held = new KeptPeople(undefined, true);
    held.takeFrom('Contact', { Id: CONTACT, FirstName: 'Jeanne', LastName: 'Martinez' }, NAMES);
    for (const [text, isLeft] of [
      ['https://www.example.com/in/jeanne-martinez', true],
      ['https://www.example.com/?of=Jeanne%20Martinez', true],
      ['JeanneMartinez', true],
      ['Site : www.martinez-plomberie.example', false],
      ['JEANNE.MARTINEZ@corp-sample.test', false],
    ] as const) {
      expect(held.heldIn(text, { Id: CONTACT }), text).toBe(isLeft);
    }
  });

  it('looks past its bound for a first and a last name in that order alone', () => {
    const held = new KeptPeople(1);
    held.takeFrom('Contact', { Id: CONTACT, FirstName: 'Paul', LastName: 'Okafor' }, NAMES);
    held.takeFrom('Contact', { Id: OTHER, FirstName: 'Jeanne', LastName: 'Martinez' }, NAMES);
    expect(held.heldIn('OKAFOR Paul', { Id: CASE })).toBe(true);
    expect(held.heldIn('Jeanne Martinez', { Id: CASE })).toBe(true);
    expect(held.heldIn('MARTINEZ Jeanne', { Id: CASE })).toBe(false);
  });
});

describe('KeptPeople.doubtsIn', () => {
  /** Whether a text holds words that may be a name left there. */
  function mayHold(held: KeptPeople, ...read: Parameters<KeptPeople['doubtsIn']>): boolean {
    const found = held.doubtsIn(...read);
    return found !== undefined && held.isLeft(found);
  }

  it('finds the words that may be a name, and no name for sure, "please mark stone"', () => {
    const held = people([CONTACT, 'Mark', 'Stone'], [OTHER, 'Rémi', 'Roy']);
    const text = 'please mark stone as delivered';
    expect(held.heldIn(text, { Id: CASE })).toBe(false);
    expect(mayHold(held, text, { Id: CASE })).toBe(true);
    // A first name alone, on a record about its person.
    expect(mayHold(held, 'saw rémi yesterday', { Id: CASE, ContactId: OTHER })).toBe(true);
    expect(mayHold(held, 'saw rémi yesterday', { Id: CASE })).toBe(false);
    for (const none of ['Mark Stone called', 'the stone is marked', 'mark.stone@corp.test']) {
      expect(mayHold(held, none, { Id: CASE }), none).toBe(false);
    }
  });

  it('finds the name a link holds, for someone to read, and none in an address', () => {
    const held = people([CONTACT, 'Jeanne', 'Martinez']);
    const link = 'Site : www.martinez-plomberie.example';
    expect(mayHold(held, link, { Id: CASE, ContactId: CONTACT })).toBe(true);
    // Held before too, it was left; written over since, there is none.
    expect(mayHold(held, link, { Id: CONTACT }, { before: link })).toBe(true);
    expect(mayHold(held, 'Site : www.lane-plomberie.example', { Id: CONTACT })).toBe(false);
    // Of someone the record is not about, by both names alone.
    expect(mayHold(held, link, { Id: CASE })).toBe(false);
    const profile = 'https://social.example/in/jeanne-martinez';
    expect(mayHold(held, profile, { Id: CASE })).toBe(true);
    expect(mayHold(held, 'jeanne.martinez@corp-sample.test', { Id: CONTACT })).toBe(false);
  });

  it('sets aside those a record holds now, and those the masking wrote where it wrote the text', () => {
    const held = people([CONTACT, 'Mark', 'Stone'], [OTHER, 'Robin', 'Hale']);
    held.readBack('Contact', { Id: OTHER, FirstName: 'Mark', LastName: 'Stone' }, NAMES);
    const text = 'please mark stone as delivered';
    expect(mayHold(held, text, { Id: OTHER, FirstName: 'Mark', LastName: 'Stone' })).toBe(false);
    expect(mayHold(held, text, { Id: CASE, ContactId: OTHER })).toBe(false);
    expect(mayHold(held, text, { Id: CASE }, { before: 'please see Robin Hale' })).toBe(false);
    // Held before the masking, it was left there, whoever has the name now.
    expect(mayHold(held, text, { Id: CASE }, { before: text })).toBe(true);
  });

  it('sets aside the first name of a name the masking wrote, called by it in the same text', () => {
    const held = people([CONTACT, 'Avery', 'Lane'], [OTHER, 'Paul', 'Okafor']);
    held.readBack('Contact', { Id: OTHER, FirstName: 'Avery', LastName: 'Lane' }, NAMES);
    const wrote = { before: 'Paul Okafor called, Paul is late' };
    expect(held.heldIn('Avery Lane called, Avery is late', { Id: CASE }, wrote)).toBe(false);
    expect(
      held.heldIn('Avery Lane called, Avery is late', { Id: CASE }, { before: 'Avery Lane' }),
    ).toBe(true);
  });
});

describe('KeptPeople.takeFrom', () => {
  it('takes a full name when both its names are masked, and each name whole', () => {
    const held = new KeptPeople();
    held.takeFrom(
      'Case',
      {
        Id: CASE,
        firstname: 'Jeanne',
        LastName: 'Martinez',
        SuppliedName: 'Ama Mensah',
        Title: 'Ana Ruiz',
      },
      ['FirstName', 'LastName', 'SuppliedName'],
    );
    for (const name of ['Jeanne Martinez', 'Ama Mensah']) {
      expect(held.heldIn(name, { Id: OTHER }), name).toBe(true);
    }
    // A field the masking did not anonymize gives no name, nor a first name alone.
    expect(held.heldIn('Ana Ruiz', { Id: OTHER })).toBe(false);
    const alone = new KeptPeople();
    alone.takeFrom('Contact', { Id: CONTACT, FirstName: 'Jeanne', LastName: 'M' }, ['FirstName']);
    expect(alone.empty).toBe(true);
  });

  it("takes each whole name the product recognizes, an admin's among them, and no company's", () => {
    const held = new KeptPeople();
    held.takeFrom(
      'Contact',
      {
        Id: CONTACT,
        Spouse_Name__c: 'Ama Mensah',
        Nom_du_garant__c: 'Paul Okafor',
        Employer_Name__c: 'Vale Marine',
      },
      ['Spouse_Name__c', 'Nom_du_garant__c', 'Employer_Name__c'],
    );
    held.takeFrom('MessagingEndUser', { Id: OTHER, Name: 'Robin Hale' }, ['Name']);
    held.takeFrom('Quote', { Id: CASE, BillingName: 'Quenneville Marine' }, ['BillingName']);
    for (const name of ['Ama Mensah', 'Paul Okafor', 'Robin Hale']) {
      expect(held.heldIn(`With ${name}`, { Id: CASE }), name).toBe(true);
    }
    expect(held.heldIn('Vale Marine, Quenneville Marine', { Id: CASE })).toBe(false);
  });
});

describe('the Name of an object whose own fields say its records are people', () => {
  const PATIENT = 'a01000000000001AAA';
  const taken = (everyForm: boolean, object = 'Patient__c'): KeptPeople => {
    const held = new KeptPeople(undefined, everyForm);
    held.takeFrom(object, { Id: PATIENT, Name: 'Astrid Lindqvist', DOB__c: '1984-02-09' }, [
      'Name',
      'DOB__c',
    ]);
    return held;
  };

  it('is a person’s in a masking of the recognized personal fields, and no name in another', () => {
    const about = { Id: CASE, Patient__c: PATIENT };
    expect(taken(true).heldIn('Vu avec Astrid Lindqvist', { Id: CASE })).toBe(true);
    expect(taken(true).heldIn('Rappeler Lindqvist', about)).toBe(true);
    expect(taken(true).holds('Patient__c')).toBe(true);
    for (const none of [taken(false), taken(true, 'Pet__c')]) {
      expect(none.heldIn('Vu avec Astrid Lindqvist', about)).toBe(false);
    }
  });

  it('is set aside as the masking wrote it', () => {
    const held = taken(true);
    const other = 'a01000000000002AAA';
    held.takeFrom('Patient__c', { Id: other, Name: 'Robin Hale', DOB__c: '1990-01-01' }, [
      'Name',
      'DOB__c',
    ]);
    const now = { Id: PATIENT, Name: 'Robin Hale', DOB__c: null };
    held.readBack('Patient__c', now, ['Name', 'DOB__c'], {
      Name: 'Astrid Lindqvist',
      DOB__c: '1984-02-09',
    });
    const about = { Id: CASE, Patient__c: PATIENT };
    expect(held.heldIn('Hale called', about, { before: 'Lindqvist called' })).toBe(false);
    expect(held.heldIn('Lindqvist called', about, { before: 'Lindqvist called' })).toBe(true);
  });
});

describe('the first and the last name an admin’s object holds in its own fields', () => {
  const PATIENT = 'a0P000000000001AAA';
  const BEFORE = { Name: 'P-0001', First_Name__c: 'Octavia', Last_Name__c: 'Pemberwick' };
  const NAMES = ['First_Name__c', 'Last_Name__c'];
  const about = { Id: CASE, Patient__c: PATIENT };

  it('are a person’s, on the records that name that person alone where one stands by itself', () => {
    const held = new KeptPeople(undefined, true);
    held.takeFrom('Patient__c', { Id: PATIENT, ...BEFORE }, NAMES);
    expect(held.heldIn('Octavia Pemberwick called', { Id: CASE })).toBe(true);
    expect(held.heldIn('Rappeler Pemberwick', about)).toBe(true);
    // The number of the record is nobody's name.
    expect(held.heldIn('File P-0001 closed', about)).toBe(false);

    const other = new KeptPeople(undefined, false);
    other.takeFrom('Patient__c', { Id: PATIENT, ...BEFORE }, NAMES);
    expect(other.heldIn('Octavia Pemberwick called', about)).toBe(false);
  });

  it('are set aside as the masking wrote them', () => {
    const held = new KeptPeople(undefined, true);
    held.takeFrom('Patient__c', { Id: PATIENT, ...BEFORE }, NAMES);
    held.readBack(
      'Patient__c',
      { Id: PATIENT, First_Name__c: 'Robin', Last_Name__c: 'Hale' },
      NAMES,
      BEFORE,
    );
    expect(held.heldIn('Hale called', about, { before: 'Pemberwick called' })).toBe(false);
    expect(held.heldIn('Pemberwick called', about, { before: 'Pemberwick called' })).toBe(true);
  });
});

describe('a masking of rules someone wrote', () => {
  it('is read as those rules read a text: two names run together are one word, and what a hyphen joins to them a name', () => {
    const held = people([CONTACT, 'Zelmirande', 'Quorvath']);
    expect(held.heldIn('ZelmirandeQuorvath-Quorvath called', { Id: CONTACT })).toBe(true);
    expect(held.heldIn('ZelmirandeQuorvath called', { Id: CONTACT })).toBe(false);
  });
});

describe('KeptPeople.lookupsOf', () => {
  it('names the lookups of an object at the people it holds, and no other', () => {
    const described = {
      fields: [
        { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
        { name: 'WhoId', type: 'reference', referenceTo: ['Lead', 'Contact'] },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        { name: 'Subject', type: 'string', referenceTo: [] },
        { name: 'Bare', type: 'string' },
      ],
    };
    const held = people([CONTACT, 'Rémi', 'Roy']);
    expect(held.lookupsOf(described)).toEqual(['ContactId', 'WhoId']);
    expect(held.lookupsOf(null)).toEqual([]);
    expect(new KeptPeople().lookupsOf(described)).toEqual([]);
  });
});

describe('keptPeople', () => {
  it('reads the names of every part the masking kept, an object no rule names by its kept columns', async () => {
    const kept: Record<string, Array<Record<string, unknown>>> = {
      'snap-contact': [
        { Id: CONTACT, FirstName: 'Jeanne', LastName: 'Martinez' },
        { Id: OTHER, FirstName: 'Paul', LastName: 'Okafor' },
      ],
      'snap-case': [{ Id: CASE, SuppliedName: 'Ama Mensah' }],
    };
    const asked: number[] = [];
    const held = await keptPeople(
      async (snapshotId, _object, size) => {
        asked.push(size);
        const rows = kept[snapshotId];
        if (!rows) return null;
        return {
          async *[Symbol.asyncIterator]() {
            for (let at = 0; at < rows.length; at += 1) yield rows.slice(at, at + 1);
          },
        };
      },
      [
        { objectApiName: 'Contact', snapshotId: 'snap-contact' },
        { objectApiName: 'Case', snapshotId: 'snap-case' },
        { objectApiName: 'Lead', snapshotId: 'snap-gone' },
      ],
      (object) => (object === 'Contact' ? NAMES : []),
    );
    for (const name of ['Paul Okafor', 'Ama Mensah', 'Jeanne Martinez']) {
      expect(held.heldIn(`${name} wrote`, {}), name).toBe(true);
    }
    expect(asked).toEqual([200, 200, 200]);
  });
});
