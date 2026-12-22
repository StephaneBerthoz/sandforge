import { describe, it, expect } from 'vitest';

import { draftsLeftByAStop, type StatusOwed } from './DraftStatuses.js';

const owedTo = (count: number, objectApiName = 'Order'): StatusOwed[] =>
  Array.from({ length: count }, (_, i) => ({
    objectApiName,
    id: `${objectApiName}-${String(i + 1)}`,
    status: 'Activated',
  }));

describe('draftsLeftByAStop', () => {
  it('counts every record left a draft and names three of them with the status owed', () => {
    const report = draftsLeftByAStop('Order', 12, owedTo(12));

    expect(report).toMatchObject({ failedCount: 12, attemptedCount: 12, leftDraft: true });
    expect(report.samples.map(({ recordSummary }) => recordSummary)).toEqual([
      'Order Order-1 Status=Activated',
      'Order Order-2 Status=Activated',
      'Order Order-3 Status=Activated',
    ]);
  });
});
