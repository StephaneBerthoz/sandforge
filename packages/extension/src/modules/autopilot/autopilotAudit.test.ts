import { describe, expect, it } from 'vitest';

import { autopilotAuditObjects } from './autopilotAudit.js';

describe('autopilotAuditObjects', () => {
  it('counts what a run created, had refused and never sent of each object, those it never reached among them', () => {
    expect(
      autopilotAuditObjects(
        new Map([
          ['Account', ['1', '2']],
          ['Contact', ['3']],
        ]),
        {
          Account: { failed: 0 },
          Contact: { failed: 1, notSent: 4 },
          Case: { failed: 0, notSent: 5 },
          Lead: { failed: 0, notSent: 0 },
        },
      ),
    ).toEqual([
      { objectApiName: 'Account', created: 2, updated: 0, deleted: 0, failed: 0 },
      { objectApiName: 'Contact', created: 1, updated: 0, deleted: 0, failed: 1, notSent: 4 },
      { objectApiName: 'Case', created: 0, updated: 0, deleted: 0, failed: 0, notSent: 5 },
    ]);
  });

  it('counts what it created when no outcome was kept', () => {
    expect(autopilotAuditObjects(new Map([['Account', ['1']]]))).toEqual([
      { objectApiName: 'Account', created: 1, updated: 0, deleted: 0, failed: 0 },
    ]);
  });
});
