import { describe, it, expect } from 'vitest';
import type { MutedAutomationAlsoLifted } from '@sandforge/shared';
import { secondPassRulesOf } from './secondPassRules.js';

describe('the rules a dry run judges its second pass by', () => {
  it('leaves out those the mute lifts, as it is planned when they are asked', async () => {
    const mute: { lifted?: MutedAutomationAlsoLifted[] } = {};
    const rules = secondPassRulesOf(
      {
        secondPassRules: async () => ({
          rules: [
            { name: 'Boss_Required', message: 'Name a manager.', formula: 'ISBLANK(ReportsToId)' },
            { name: 'Title_Required', message: 'Give a title.' },
          ],
          permissions: new Set(['data_load']),
        }),
      },
      () => mute.lifted,
    );
    const names = async (object: string): Promise<string[]> =>
      (await rules('00D000000000002EAA', object)).rules.map((rule) => rule.name);
    expect(await names('Contact')).toEqual(['Boss_Required', 'Title_Required']);
    mute.lifted = [
      {
        kind: 'validationRule',
        name: 'Boss_Required',
        objectApiName: 'Contact',
        permission: 'Off',
        permissionSet: 'Off_Set',
      },
    ];
    expect(await names('Contact')).toEqual(['Title_Required']);
    expect(await names('Lead')).toEqual(['Boss_Required', 'Title_Required']);
    expect((await rules('00D000000000002EAA', 'Contact')).permissions).toEqual(
      new Set(['data_load']),
    );
  });
});
