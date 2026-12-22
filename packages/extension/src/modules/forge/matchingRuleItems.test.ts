import { describe, it, expect, vi } from 'vitest';
import { MATCHING_RULE_ITEMS_SOQL, MatchingRuleItems } from './matchingRuleItems.js';

describe('MatchingRuleItems', () => {
  it("reads each rule's fields once per org, by its name whatever the case", async () => {
    const query = vi.fn(async () => [
      { MatchingRule: { DeveloperName: 'Contact_By_Name' }, Field: 'LastName' },
      { MatchingRule: { DeveloperName: 'Contact_By_Name' }, Field: 'FirstName' },
      { MatchingRule: { DeveloperName: 'Contact_By_Name' }, Field: 'LastName' },
      { MatchingRule: { DeveloperName: 'Lead_By_Email' }, Field: 'Email' },
      { MatchingRule: null, Field: 'Email' },
    ]);
    const items = new MatchingRuleItems(query);

    await Promise.all([items.load('tgt'), items.load('tgt')]);
    await items.load('tgt');

    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith('tgt', MATCHING_RULE_ITEMS_SOQL);
    expect(items.itemsOf('tgt', 'contact_by_name')).toEqual(['LastName', 'FirstName']);
    expect(items.itemsOf('tgt', 'Lead_By_Email')).toEqual(['Email']);
    // A standard rule has no items: unknown, as is an org not read.
    expect(items.itemsOf('tgt', 'Standard_Contact_Match_Rule_v1_1')).toBeUndefined();
    expect(items.itemsOf('other', 'Contact_By_Name')).toBeUndefined();
  });

  it('knows no rule when the read fails or there is no query, and never throws', async () => {
    const failing = new MatchingRuleItems(async () => {
      throw new Error('INSUFFICIENT_ACCESS');
    });
    const without = new MatchingRuleItems(undefined);

    await expect(failing.load('tgt')).resolves.toBeUndefined();
    await expect(without.load('tgt')).resolves.toBeUndefined();

    expect(failing.itemsOf('tgt', 'Contact_By_Name')).toBeUndefined();
    expect(without.itemsOf('tgt', 'Contact_By_Name')).toBeUndefined();
  });
});
