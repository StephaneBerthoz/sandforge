/**
 * The fields of standard objects a describe closes to every user without
 * saying so: neither createable nor updateable, not calculated, and
 * `permissionable`, as a business field the user has no edit access to is
 * described. Salesforce writes them itself.
 *
 * The describes of `describes/` keep the type and the flags of a field and
 * not its `permissionable`, and the fake org of the restores took every
 * read-only field for one no permission opens: a backup of cases, of
 * opportunities and of campaigns, which no restore took on a real org, went
 * back in every test.
 *
 * Those of the case, the opportunity and the campaign are the ones a restore
 * was refused for, live, as an administrator. Those of the others are every
 * read-only field of the catalogue but the audit fields, the numbers Salesforce
 * gives and the compound addresses: one more than the org closes tests no less.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { realDescribe } from './realDescribes.js';

/** Per object, the fields: see the module's comment. */
export const CLOSED_TO_ALL: Readonly<Record<string, readonly string[]>> = {
  Case: ['ClosedDate'],
  Opportunity: ['ExpectedRevenue'],
  Campaign: [
    'AmountAllOpportunities',
    'AmountWonOpportunities',
    'NumberOfContacts',
    'NumberOfConvertedLeads',
    'NumberOfLeads',
    'NumberOfOpportunities',
    'NumberOfResponses',
    'NumberOfWonOpportunities',
  ],
  Order: ['TotalAmount'],
  Contract: ['EndDate', 'LastApprovedDate', 'StatusCode'],
  Asset: [
    'AssetLevel',
    'CurrentAmount',
    'CurrentLifecycleEndDate',
    'CurrentMrr',
    'CurrentQuantity',
    'HasLifecycleManagement',
    'LifecycleEndDate',
    'LifecycleStartDate',
    'ProductCode',
    'RootAssetId',
    'StockKeepingUnit',
    'TotalLifecycleAmount',
  ],
  Quote: [
    'AccountId',
    'Discount',
    'GrandTotal',
    'IsSyncing',
    'LineItemCount',
    'Subtotal',
    'TotalPrice',
  ],
  Entitlement: ['Status'],
};

/** A field as a real org describes it, as far as who writes it goes. */
export interface AccessDescribe {
  name: string;
  type: string;
  createable: boolean;
  updateable: boolean;
  permissionable: boolean;
}

/** Fields of a standard object as a real org describes them; every one it has when none is named. */
export function describedAccess(object: string, names?: readonly string[]): AccessDescribe[] {
  const described = realDescribe(object);
  if (!described) throw new Error(`${object} is not in the describes.`);
  const closed = CLOSED_TO_ALL[object] ?? [];
  return (names ?? Object.keys(described.fields)).map((name) => {
    const [type, ...flags] = described.fields[name] ?? [];
    if (type === undefined) throw new Error(`${object}.${name} is not in the describes.`);
    const createable = flags.includes('create');
    const updateable = flags.includes('update');
    const permissionable = createable || updateable || closed.includes(name);
    return { name, type, createable, updateable, permissionable };
  });
}
