import { describe, expect, it } from 'vitest';
import type { ForgeAutomationWrite } from '@sandforge/shared';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import { writePlanOf } from './ForgeRunGate.js';
import { writesOfTheRows } from './writesOfTheRows.js';

/** What the graph says a run writes before a row is read: every insert, and the updates of its second pass. */
const ofTheGraph =
  (updated: readonly string[] = []) =>
  (objectApiName: string, write: ForgeAutomationWrite): boolean =>
    write === 'insert' || (write === 'update' && updated.includes(objectApiName));

const rows = (count: number): Record<string, unknown>[] =>
  Array.from({ length: count }, (_, at) => ({ Name: `row ${at}` }));

describe('the writes a Forge run makes once its rows are read', () => {
  it('keeps the writes of the objects its rows go to, and drops those of the objects of the graph it holds no row of', () => {
    // Run for real into a client's sandbox, three records to write of an
    // account, a contact and their relation: the mute assigned a set for a
    // flow of an object of the graph with no row, which lifted twenty
    // validation rules of the records written, and the checkpoint took eleven
    // objects for the automation of objects with no row.
    const objects: ForgeWriteBoundary['objects'] = [
      { objectApiName: 'Account', rows: rows(1) },
      { objectApiName: 'Contact', rows: rows(1) },
      { objectApiName: 'AccountContactRelation', rows: rows(1) },
      { objectApiName: 'Case', rows: [] },
      { objectApiName: 'Order_Form__c', rows: [] },
    ];

    const writes = writesOfTheRows(objects, writePlanOf(objects), ofTheGraph());

    expect(writes('Account', 'insert')).toBe(true);
    expect(writes('Contact', 'insert')).toBe(true);
    expect(writes('AccountContactRelation', 'insert')).toBe(true);
    expect(writes('Case', 'insert')).toBe(false);
    expect(writes('Order_Form__c', 'insert')).toBe(false);
    // An object the run reads nothing of, out of its scope, writes nothing.
    expect(writes('Opportunity', 'insert')).toBe(false);
  });

  it('keeps what the graph says it writes a second time — statuses, lookups — of the objects its rows go to, and nothing the graph does not', () => {
    const objects: ForgeWriteBoundary['objects'] = [
      { objectApiName: 'Order', rows: rows(2) },
      { objectApiName: 'Contract', rows: [] },
      { objectApiName: 'Account', rows: rows(1) },
    ];

    const writes = writesOfTheRows(
      objects,
      writePlanOf(objects),
      ofTheGraph(['Order', 'Contract']),
    );

    expect(writes('Order', 'update')).toBe(true);
    expect(writes('Contract', 'update')).toBe(false);
    expect(writes('Account', 'update')).toBe(false);
    expect(writes('Order', 'delete')).toBe(false);
  });

  it('keeps the updates of the records a run it takes up wrote, which its second pass fills in, and the inserts the platform makes with its records', () => {
    const objects: ForgeWriteBoundary['objects'] = [
      // Every account written by the part before: its lookups are filled in now.
      { objectApiName: 'Account', rows: [], leftOut: { writtenBefore: 4 } },
      // The person accounts' contacts, which the platform writes with them.
      { objectApiName: 'Contact', rows: [], leftOut: { byThePlatform: 3 } },
      // Sent, and refused naming the target's own record.
      {
        objectApiName: 'Lead',
        rows: [],
        leftOut: { linkedByValue: { rows: 1, fields: ['Key__c'] } },
      },
      // Held back whole for a record type closed to the user: none of it goes.
      { objectApiName: 'Case', rows: [], leftOut: { heldBack: 6 } },
    ];

    const writes = writesOfTheRows(objects, writePlanOf(objects), ofTheGraph(['Account', 'Case']));

    expect(writes('Account', 'update')).toBe(true);
    expect(writes('Account', 'insert')).toBe(false);
    expect(writes('Contact', 'insert')).toBe(true);
    expect(writes('Lead', 'insert')).toBe(true);
    expect(writes('Case', 'insert')).toBe(false);
    expect(writes('Case', 'update')).toBe(false);
  });

  it('counts in the parents the write of its rows may copy past the gate', () => {
    const objects: ForgeWriteBoundary['objects'] = [
      { objectApiName: 'Account', rows: [] },
      { objectApiName: 'Contact', rows: rows(2), mayFetch: ['Account'] },
    ];

    const writes = writesOfTheRows(objects, writePlanOf(objects), ofTheGraph());

    expect([writes('Account', 'insert'), writes('Account', 'update')]).toEqual([true, false]);
    expect(writes('Case', 'insert')).toBe(false);
  });

  it('takes the counts of a run read page by page, and names objects whatever their case', () => {
    const objects: ForgeWriteBoundary['objects'] = [
      { objectApiName: 'Invoice__c', rows: [], counted: { rows: 25_000 } },
      { objectApiName: 'Payment__c', rows: [], counted: { rows: 0 } },
    ];

    const writes = writesOfTheRows(objects, writePlanOf(objects), ofTheGraph());

    expect(writes('invoice__c', 'insert')).toBe(true);
    expect(writes('Payment__c', 'insert')).toBe(false);
  });
});
