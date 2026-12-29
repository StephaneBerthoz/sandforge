import { describe, expect, it } from 'vitest';
import type { AutopilotAnonymizationRule } from '@sandforge/shared';

import { contactPointsOfRun, type RunContactPoints } from './keptContactPoints.js';

const rule = (
  objectApiName: string,
  fieldApiName: string,
  fieldType: string,
): AutopilotAnonymizationRule => ({
  objectApiName,
  fieldApiName,
  fieldType,
  method: 'fake',
  piiCategory: 'PII',
  aiConfidence: 0.9,
  userOverridden: false,
});

const RULES = [
  rule('Contact', 'LastName', 'string'),
  rule('Contact', 'Email', 'email'),
  rule('Contact', 'SMS_Number__c', 'string'),
  rule('Lead', 'Phone', 'phone'),
];

const outcome = (written: number, failed = 0) => ({ written, linked: 0, failed, refusals: [] });

const KEPT: RunContactPoints = {
  totalSuccess: 3,
  objectOutcomes: { Contact: outcome(3), Lead: outcome(0, 2) },
};

describe('contactPointsOfRun', () => {
  it('gives the executor’s report of a run that neutralized them', () => {
    const contactPoints = { neutralized: true, fields: [], values: 0 };
    expect(contactPointsOfRun({ ...KEPT, contactPoints }, RULES)).toBe(contactPoints);
  });

  it('names the emails and phones a framework replaced on the objects a run that kept them wrote', () => {
    expect(contactPointsOfRun(KEPT, RULES)).toEqual({
      neutralized: false,
      fields: [],
      values: 0,
      replacedByFramework: [
        { objectApiName: 'Contact', field: 'Email' },
        { objectApiName: 'Contact', field: 'SMS_Number__c' },
      ],
    });
  });

  it('says a run without a framework kept them, and names no field', () => {
    expect(contactPointsOfRun(KEPT, [])).toEqual({ neutralized: false, fields: [], values: 0 });
  });

  it('says nothing of a run that wrote no record, unless a call lost its answer', () => {
    const none = { totalSuccess: 0, objectOutcomes: { Contact: outcome(0, 5) } };
    expect(contactPointsOfRun(none, RULES)).toBeUndefined();
    // The call that broke counts no record of its object, neither written nor
    // refused; the leads were refused, and the target holds none of them.
    const lost = {
      totalSuccess: 0,
      mayHaveWritten: true as const,
      objectOutcomes: {
        Contact: { ...outcome(0), mayHaveWritten: true as const },
        Lead: outcome(0, 5),
      },
    };
    expect(contactPointsOfRun(lost, RULES)).toEqual({
      neutralized: false,
      fields: [],
      values: 0,
      replacedByFramework: [
        { objectApiName: 'Contact', field: 'Email' },
        { objectApiName: 'Contact', field: 'SMS_Number__c' },
      ],
    });
  });
});
