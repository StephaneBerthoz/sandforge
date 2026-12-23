import { describe, expect, it } from 'vitest';

import { setAsideNames } from './setAsideNames.js';

const contact = {
  objectApiName: 'Contact',
  fields: ['Id', 'LastName', 'Email', 'Description', 'LastModifiedDate'],
};

describe('setAsideNames', () => {
  it('names, whatever the case they were given in, the fields of an object its owner stopped comparing, as the checkpoint does', () => {
    expect([...setAsideNames(contact, ['contact.DESCRIPTION', 'Lead.Email'])]).toEqual([
      ['contact.description', 'Contact.Description'],
    ]);
  });

  it('names no field that is still compared, nor a stamp, which holds nothing of a person', () => {
    expect([...setAsideNames(contact, [])]).toEqual([]);
    expect([...setAsideNames(contact, ['Contact.LastModifiedDate', 'Contact.Gone__c'])]).toEqual(
      [],
    );
  });

  it('answers the total price of a product by its unit price, which a masking of either changed', () => {
    const product = { objectApiName: 'OpportunityLineItem', fields: ['UnitPrice', 'TotalPrice'] };

    expect([
      ...setAsideNames(product, [
        'OpportunityLineItem.UnitPrice',
        'OpportunityLineItem.TotalPrice',
      ]),
    ]).toEqual([
      ['opportunitylineitem.unitprice', 'OpportunityLineItem.UnitPrice'],
      ['opportunitylineitem.totalprice', 'OpportunityLineItem.UnitPrice'],
    ]);
  });
});
