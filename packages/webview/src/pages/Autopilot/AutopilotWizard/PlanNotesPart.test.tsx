import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { PlanNotesPart } from './PlanNotesPart';

describe('PlanNotesPart', () => {
  it('says what the last run left, and the values the target does not take, once its code is in', async () => {
    render(
      <PlanNotesPart
        earlierCopies={{
          startedAt: '2026-12-01T10:00:00.000Z',
          objects: [{ objectApiName: 'Account', count: 3 }],
          asked: true,
          takeBack: 'npx sandforge sync --remove r.ndjson --target QA --preview',
        }}
        runsUnread={{ path: '/runs/old.ndjson', reason: 'EACCES' }}
        picklists={{
          changes: [
            {
              objectApiName: 'Case',
              field: 'Level__c',
              reason: 'not-in-target',
              values: ['Urgent'],
              rows: 3,
            },
          ],
        }}
        target="QA"
      />,
    );

    const left = await screen.findByTestId('step4-earlier-copies');
    expect(left.textContent).toContain('Account (3)');
    expect(left.textContent).toContain('sync --remove r.ndjson --target QA --preview');
    expect(screen.getByTestId('step4-earlier-unread').textContent).toContain(
      'could not be read, in /runs/old.ndjson (EACCES)',
    );
    expect(screen.getByTestId('step4-picklists').textContent).toContain('Case.Level__c');
  });

  it('is nothing for a plan with no note', () => {
    const { container } = render(
      <PlanNotesPart earlierCopies={null} runsUnread={null} picklists={null} target="QA" />,
    );

    expect(container.innerHTML).toBe('');
  });
});
