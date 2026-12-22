import { describe, expect, it, vi } from 'vitest';
import { objectNamesRead, withArgsSpelled, type ObjectsNamed } from './objectNames.js';

const line = (over: Partial<ObjectsNamed> = {}): ObjectsNamed => ({
  tables: undefined,
  excludedObjects: [],
  objectSoqlFilters: {},
  fieldMappings: {},
  ...over,
});

describe('withArgsSpelled', () => {
  it('names the tables, the query’s object and every choice as the source spells them', () => {
    expect(
      withArgsSpelled(
        line({
          tables: [{ objectApiName: 'account', where: "Name = 'a'" }, { objectApiName: 'Nope__c' }],
          roots: {
            query: { soql: 'SELECT Id FROM contact', objectApiName: 'contact', roots: {} },
            cap: 200,
          },
          excludedObjects: ['case'],
          objectSoqlFilters: { CONTACT: 'x' },
          fieldMappings: { account: { A__c: 'B__c' } },
        }),
        ['Account', 'Contact', 'Case'],
      ),
    ).toEqual({
      tables: [{ objectApiName: 'Account', where: "Name = 'a'" }, { objectApiName: 'Nope__c' }],
      roots: {
        query: { soql: 'SELECT Id FROM contact', objectApiName: 'Contact', roots: {} },
        cap: 200,
      },
      excludedObjects: ['Case'],
      objectSoqlFilters: { Contact: 'x' },
      fieldMappings: { Account: { A__c: 'B__c' } },
    });
  });

  it('gives a line that names nothing back as it was', () => {
    expect(withArgsSpelled(line(), ['Account'])).toEqual(line());
  });
});

describe('objectNamesRead', () => {
  const read = (
    over: Partial<ObjectsNamed>,
    list: () => Promise<Array<{ name: string }>> = async () =>
      ['Account', 'Contact', 'Pricebook2'].map((name) => ({ name })),
    choicesFrom?: { flag: '--config' | '--template'; path: string },
  ) => objectNamesRead({ ...line(over), choicesFrom }, ['Account', 'Contact'], list);

  it('takes the objects discovery reached in any case, and asks the source for none', async () => {
    const list = vi.fn();
    const { args, refused } = await read(
      { excludedObjects: ['contact'], objectSoqlFilters: { ACCOUNT: 'x' } },
      list,
    );

    expect(args).toMatchObject({
      excludedObjects: ['Contact'],
      objectSoqlFilters: { Account: 'x' },
    });
    expect(refused).toBeUndefined();
    expect(list).not.toHaveBeenCalled();
  });

  it('takes an object of the source discovery did not reach, as the source spells it', async () => {
    const { args, refused } = await read({ excludedObjects: ['pricebook2'] });

    expect(args.excludedObjects).toEqual(['Pricebook2']);
    expect(refused).toBeUndefined();
  });

  it('refuses names that are no object of the source, each with the one nearest it and where to change it', async () => {
    const { refused } = await read(
      {
        excludedObjects: ['Contacts'],
        objectSoqlFilters: { Acount: 'x' },
        fieldMappings: { Zzz__c: { A__c: 'B__c' } },
      },
      undefined,
      { flag: '--config', path: 'choices.json' },
    );

    expect(refused).toEqual({
      code: 'OBJECT_NAME_UNMATCHED',
      message:
        '--exclude-object Contacts: the source has no object Contacts (Contact?); ' +
        '--filter Acount=…: the source has no object Acount (Account?); ' +
        '--map Zzz__c.…: the source has no object Zzz__c: they would change nothing, and the run ' +
        'would copy every record they were to leave out or change. Name each object by its API ' +
        'name, whatever its case, or take them out of the line, or of --config choices.json.',
    });
  });

  it('refuses nothing when the source’s objects cannot be listed', async () => {
    const { args, refused } = await read({ excludedObjects: ['Contacts'] }, async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    });

    expect(args.excludedObjects).toEqual(['Contacts']);
    expect(refused).toBeUndefined();
  });
});
