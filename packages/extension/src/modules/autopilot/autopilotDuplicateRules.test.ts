import { describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation } from '@sandforge/shared';

import {
  duplicateRuleLines,
  duplicateRulesFor,
  duplicateRulesOnWritten,
  duplicateRulesReadIn,
  readDuplicateRules,
} from './autopilotDuplicateRules.js';

const RULES = {
  objects: [
    { objectApiName: 'Account', rules: ['Standard Account Rule'] },
    { objectApiName: 'Contact', rules: ['Same email', 'Standard Contact Rule'] },
  ],
};

/** What the target runs, as the automation reader answers it. */
function automation(unread: ForgeTargetAutomation['unread'] = []): ForgeTargetAutomation {
  const rule = (name: string) => ({ name, developerName: name.replace(/ /g, '_') });
  return {
    objectsRead: ['Contact', 'Account', 'Case'],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [],
        triggers: [],
        duplicateRules: [rule('Same email'), rule('Standard Contact Rule')],
      },
      {
        objectApiName: 'Account',
        flows: [],
        triggers: [],
        duplicateRules: [rule('Standard Account Rule')],
      },
      { objectApiName: 'Case', flows: [], triggers: [], duplicateRules: [] },
    ],
    unread,
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 6,
  };
}

describe('duplicateRulesReadIn', () => {
  it('names the rules of the plan’s objects, in its order, out of a read already made', () => {
    expect(duplicateRulesReadIn(automation(), ['Account', 'Case', 'Contact'])).toEqual(RULES);
    expect(duplicateRulesReadIn(automation(), ['Case'])).toEqual({ objects: [] });
  });

  it('says why they were not read: that part refused, or the whole read', () => {
    const refused = automation([{ part: 'duplicateRules', reason: 'INSUFFICIENT_ACCESS' }]);
    expect(duplicateRulesReadIn(refused, ['Account'])).toEqual({
      objects: [],
      unread: 'INSUFFICIENT_ACCESS',
    });
    expect(duplicateRulesReadIn({ unread: 'timed out' }, ['Account'])).toEqual({
      objects: [],
      unread: 'timed out',
    });
    const flows = automation([{ part: 'flows', reason: 'INSUFFICIENT_ACCESS' }]);
    expect(duplicateRulesReadIn(flows, ['Account'])).not.toHaveProperty('unread');
  });
});

describe('readDuplicateRules', () => {
  it('asks the target once, whatever the objects', async () => {
    const query = vi.fn(async () => ({
      records: [
        { DeveloperName: 'B', MasterLabel: 'Standard Contact Rule', SobjectType: 'Contact' },
        { DeveloperName: 'Same_email', MasterLabel: 'Same email', SobjectType: 'Contact' },
        { DeveloperName: 'Standard Account Rule', MasterLabel: null, SobjectType: 'Account' },
        { DeveloperName: 'L', MasterLabel: 'Leads', SobjectType: 'Lead' },
      ],
    }));

    expect(await readDuplicateRules({ query }, ['Account', 'Contact', 'Case'])).toEqual(RULES);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM DuplicateRule WHERE IsActive = true'),
    );
  });

  it('says what the target answered when it would not list them', async () => {
    const query = async () => {
      throw new Error('INVALID_TYPE: DuplicateRule');
    };
    expect(await readDuplicateRules({ query }, ['Account'])).toEqual({
      objects: [],
      unread: 'INVALID_TYPE: DuplicateRule',
    });
  });
});

describe('duplicateRulesFor and duplicateRulesOnWritten', () => {
  it('hold the rules to the objects of a fitted plan', () => {
    expect(duplicateRulesFor(RULES, ['Contact', 'Case'])).toEqual({ objects: [RULES.objects[1]] });
  });

  it('hold them to what the run wrote records of', () => {
    expect(
      duplicateRulesOnWritten(RULES, { Account: { written: 0 }, Contact: { written: 2 } }),
    ).toEqual({ objects: [RULES.objects[1]] });
    expect(duplicateRulesOnWritten(RULES, { Account: { written: 0 } })).toBeUndefined();
    expect(duplicateRulesOnWritten(RULES, { Case: { written: 3 } })).toBeUndefined();
    expect(duplicateRulesOnWritten(RULES)).toBeUndefined();
    expect(duplicateRulesOnWritten(undefined, { Case: { written: 3 } })).toBeUndefined();
  });

  it('keep saying they were not read, once records were written', () => {
    const unread = { objects: [], unread: 'timed out' };
    expect(duplicateRulesOnWritten(unread, { Case: { written: 1 } })).toEqual(unread);
    expect(duplicateRulesOnWritten(unread, { Case: { written: 0 } })).toBeUndefined();
  });
});

describe('duplicateRuleLines', () => {
  it('names the rules per object, and the sets that outlive the records', () => {
    expect(duplicateRuleLines(RULES, 'TGT')).toEqual([
      'duplicate rules: those of TGT active on what the plan writes',
      '  Account: Standard Account Rule',
      '  Contact: Same email, Standard Contact Rule',
      '  a record a rule only alerts on is written, one a rule blocks is refused; what a rule ' +
        'reports, a duplicate record set, stays in TGT, empty, once its records are deleted by ' +
        'hand: a rewind to a checkpoint taken first (--checkpoint-first) deletes it with them',
    ]);
    expect(duplicateRuleLines(RULES, 'TGT', 'run')[0]).toBe(
      'duplicate rules: those of TGT active on what the run wrote',
    );
  });

  it('says they could not be read, and nothing where none watches', () => {
    expect(duplicateRuleLines({ objects: [], unread: 'timed out' }, 'TGT')).toEqual([
      'duplicate rules: those of TGT could not be read (timed out): one that blocks may refuse a ' +
        'record, one that reports leaves duplicate record sets',
    ]);
    expect(duplicateRuleLines({ objects: [] }, 'TGT')).toEqual([]);
    expect(duplicateRuleLines(undefined, 'TGT')).toEqual([]);
  });
});
