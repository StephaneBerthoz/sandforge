import { describe, expect, it, vi } from 'vitest';

import {
  fieldsEmptyIn,
  FieldsSeenEmpty,
  RECORDS_LOOKED_AT,
  type FieldsQuery,
} from './fieldsHoldingNothing.js';

const ID = '001000000000001AAA';

describe('fieldsEmptyIn', () => {
  it('names the fields none of the records looked at holds a value in, one request for them all', async () => {
    const query = vi.fn<FieldsQuery>(async () => ({
      records: [
        { Name: 'Harborline', BillingCity: null, Fax: '', Active__c: false },
        { Name: 'Portland Freight', BillingCity: 'Lyon', Fax: null, Active__c: false },
      ],
    }));
    const fields = ['Name', 'BillingCity', 'Fax', 'Active__c'];
    await expect(
      fieldsEmptyIn(query, 'Account', fields, [ID, '001000000000002AAA']),
    ).resolves.toEqual(['Fax', 'Active__c']);
    expect(query.mock.calls).toEqual([
      [
        'SELECT Name, BillingCity, Fax, Active__c FROM Account WHERE Id IN ' +
          "('001000000000001AAA','001000000000002AAA')",
      ],
    ]);
  });

  it('looks at a page of records at most, and at nothing but ids', async () => {
    const query = vi.fn<FieldsQuery>(async () => ({ records: [{ Name: 'One' }] }));
    const ids = Array.from({ length: 200 }, (_, at) => `001${String(at).padStart(12, '0')}AAA`);
    await fieldsEmptyIn(query, 'Account', ['Name'], ["' OR Name != '", ...ids]);
    const [soql] = query.mock.calls[0]!;
    expect(soql.match(/001\d{12}AAA/g)).toHaveLength(RECORDS_LOOKED_AT);
    expect(soql).not.toContain('OR Name');
  });

  it('says it does not know, and throws nothing, of an org that refuses, gives no record or is named none', async () => {
    const refuses: FieldsQuery = async () => Promise.reject(new Error('No such column'));
    await expect(fieldsEmptyIn(refuses, 'Account', ['Name'], [ID])).resolves.toBeUndefined();
    const gone: FieldsQuery = async () => ({ records: [] });
    await expect(fieldsEmptyIn(gone, 'Account', ['Name'], [ID])).resolves.toBeUndefined();
    const never = vi.fn<FieldsQuery>();
    await expect(fieldsEmptyIn(never, 'Account', ['Name'], [])).resolves.toBeUndefined();
    await expect(fieldsEmptyIn(never, 'Account', [], [ID])).resolves.toBeUndefined();
    expect(never).not.toHaveBeenCalled();
  });
});

describe('FieldsSeenEmpty', () => {
  it('names, of the objects it saw rows of, the fields no row held anything in', () => {
    const seen = new FieldsSeenEmpty({
      Account: ['Name', 'BillingCity', 'Website'],
      Contact: ['AssistantName'],
      Lead: ['Company'],
    });
    seen.see('Account', [{ Name: 'Harborline', BillingCity: null }]);
    seen.see('Account', [{ Name: null, BillingCity: 'Lyon' }]);
    seen.see('Lead', [{ Company: 'Portland Freight' }]);
    seen.see('Contact', []);
    seen.see('Case', [{ Subject: 'Late' }]);
    expect(seen.empty()).toEqual({ Account: ['Website'] });
  });
});
