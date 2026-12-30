import { describe, expect, it } from 'vitest';
import { filtersInJson } from './filtersInJson.js';

describe('filtersInJson', () => {
  it('says each filter without the values it compares with, at any depth, and leaves the rest as it is', () => {
    const answer = {
      posted: [
        {
          type: 'dataops:backup:response',
          payload: {
            totalRecords: 2,
            objects: [{ objectApiName: 'Contact', where: "LastName = 'Quorvath'" }],
            wheres: { Contact: "Email = 'ilse@quorvath.example'", Lead: 'Email != null' },
          },
        },
      ],
      config: { objects: [{ query: "SELECT Id FROM Contact WHERE LastName = 'Quorvath'" }] },
      query: 'Quorvath',
      dryRun: false,
      refused: null,
    };

    expect(filtersInJson(answer)).toEqual({
      posted: [
        {
          type: 'dataops:backup:response',
          payload: {
            totalRecords: 2,
            objects: [{ objectApiName: 'Contact', where: "LastName = '…'" }],
            wheres: { Contact: "Email = '…'", Lead: 'Email != null' },
          },
        },
      ],
      config: { objects: [{ query: "SELECT Id FROM Contact WHERE LastName = '…'" }] },
      query: 'Quorvath',
      dryRun: false,
      refused: null,
    });
  });

  it('keeps whole the filter a stopped masking is carried on with, refused under any other', () => {
    const waiting = {
      where: "LastName = 'Quorvath'",
      resume: { objects: ['Contact'], where: "LastName = 'Quorvath'" },
    };

    expect(filtersInJson({ waiting: [waiting] })).toEqual({
      waiting: [{ where: "LastName = '…'", resume: waiting.resume }],
    });
  });

  it('hides the filters a clone was asked with, whichever key of its configuration holds them', () => {
    expect(
      filtersInJson({
        config: {
          inputMode: 'soql',
          soqlQuery: "SELECT Id FROM Contact WHERE LastName = 'Quorvath' LIMIT 20",
          objectSoqlFilters: { Case: "SuppliedName = 'Quorvath'" },
          sampling: { rootWhere: { Lead: "Name = 'Ilse Quorvath'" } },
        },
      }),
    ).toEqual({
      config: {
        inputMode: 'soql',
        soqlQuery: "SELECT Id FROM Contact WHERE LastName = '…' LIMIT 20",
        objectSoqlFilters: { Case: "SuppliedName = '…'" },
        sampling: { rootWhere: { Lead: "Name = '…'" } },
      },
    });
  });

  it('leaves the word that says where a flow tests its bypass, which is no condition', () => {
    const answer = {
      bypasses: [{ permission: 'Bypass_Flows', bypass: false, where: 'decision' }],
      switches: [{ reference: '$User.Bypass__c', where: 'start', bypass: true }],
    };

    expect(filtersInJson(answer)).toEqual(answer);
  });
});
