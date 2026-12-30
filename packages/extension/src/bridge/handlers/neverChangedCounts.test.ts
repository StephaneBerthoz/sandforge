import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import type { MaskingTally } from '../../modules/dataops/maskingTally.js';
import {
  countedOf,
  countNeverChanged,
  neverChangedCounts,
  nothingToChange,
  saidWhereOf,
} from './neverChangedCounts.js';

const template = {
  rules: ['Contact.LastName', 'EmailMessage.FromName'].map(
    (fieldPattern): AnonymizationTemplateRule => ({
      fieldPattern: fieldPattern as AnonymizationTemplateRule['fieldPattern'],
      ruleType: 'fake',
      description: '',
    }),
  ),
};
const WHERE = { onPage: false, alias: 'DEV' };

describe('the records no one may change of what a masking is asked for', () => {
  it('are counted of the emails alone, under its filter, and said when there are some', async () => {
    const count = vi.fn(async (_where: string) => 2);
    const asked = { objects: ['EmailMessage'], where: "Subject LIKE 'A%'" };

    await expect(countNeverChanged(asked, template, 'EmailMessage', count)).resolves.toEqual({
      neverChanged: 2,
    });
    expect(count.mock.calls).toEqual([["(Subject LIKE 'A%') AND Status != '5'"]]);
    await expect(countNeverChanged({}, template, 'Contact', count)).resolves.toEqual({});
    expect(count).toHaveBeenCalledOnce();
    await expect(countNeverChanged({}, template, 'EmailMessage', async () => 0)).resolves.toEqual(
      {},
    );
    expect(neverChangedCounts({}, template, ['Contact', 'EmailMessage'])).toBe(1);
  });

  it('stop a run of nothing else, and none that has a record to mask or one not counted', () => {
    const emails = { objectApiName: 'EmailMessage', count: 0, neverChanged: 2 };
    const contacts = (count: number | null) => ({ objectApiName: 'Contact', count });

    expect(nothingToChange([emails, contacts(0)], WHERE)).toMatchObject({
      code: 'RECORDS_NEVER_CHANGED',
      message: expect.stringContaining('2 EmailMessage'),
    });
    for (const count of [1, null]) {
      expect(nothingToChange([emails, contacts(count)], WHERE)).toBeUndefined();
    }
    expect(nothingToChange([contacts(0)], WHERE)).toBeUndefined();
    expect(nothingToChange([], WHERE)).toBeUndefined();
  });

  it('are read of a run by its tally, and said where the run was asked from', () => {
    const tally: MaskingTally = {
      objectApiName: 'EmailMessage',
      total: 1,
      masked: 0,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: false,
      neverChanged: 2,
    };
    expect(countedOf({ tally })).toEqual({
      objectApiName: 'EmailMessage',
      count: 1,
      neverChanged: 2,
    });
    expect(saidWhereOf('page', false, 'org-1')).toEqual({ onPage: true });
    expect(saidWhereOf(undefined, true, 'DEV')).toEqual({ onPage: false, alias: 'DEV' });
  });
});
