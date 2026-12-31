import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { PlanNotesPart } from './PlanNotesPart';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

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
        rowsLeftOut={{ withoutAddress: 2 }}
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
    expect(screen.getByTestId('step4-email-relations-left-out').textContent).toMatch(
      /^Email relations not written, .*: 2\./,
    );
  });

  it('says the email relations left out of a plan with no other note', async () => {
    render(
      <PlanNotesPart
        earlierCopies={null}
        runsUnread={null}
        picklists={null}
        rowsLeftOut={{ untied: 3, mayBeUntied: 7 }}
        target="QA"
      />,
    );

    expect((await screen.findByTestId('step4-email-relations-untied')).textContent).toMatch(
      /^Email relations not sent, no match .* in the target .*: 3\./,
    );
    expect(screen.getByTestId('step4-email-relations-may-be-untied').textContent).toMatch(
      /^Of the email relations counted, .*: 7 at most\./,
    );
    expect(screen.queryByTestId('step4-email-relations-left-out')).toBeNull();
  });

  it('says, by object, the records the run reads and leaves to the platform', async () => {
    render(
      <PlanNotesPart
        earlierCopies={null}
        runsUnread={null}
        picklists={null}
        rowsLeftOut={{
          leftToThePlatform: [
            { objectApiName: 'FeedItem', rows: 1200 },
            { objectApiName: 'FeedComment', rows: 2 },
          ],
        }}
        target="QA"
      />,
    );

    expect((await screen.findByTestId('step4-left-to-the-platform')).textContent).toMatch(
      /^Read and not counted, as the run does not send them: FeedItem \(1.200\).*FeedComment \(2\)\. /,
    );
    expect(screen.queryByTestId('step4-email-relations-untied')).toBeNull();
  });

  it('says in the interface language why the runs before it could not be read', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <PlanNotesPart
        earlierCopies={null}
        runsUnread={{
          path: '/runs',
          reason: '2 files, old.ndjson the first: it does not read as the file of a run',
        }}
        picklists={null}
        rowsLeftOut={null}
        target="QA"
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('step4-earlier-unread').textContent).toContain(
        "dans /runs (fichiers : 2, old.ndjson le premier : il ne se lit pas comme le fichier d'une exécution)",
      ),
    );
  });

  it('is nothing for a plan with no note', () => {
    const { container } = render(
      <PlanNotesPart
        earlierCopies={null}
        runsUnread={null}
        picklists={null}
        rowsLeftOut={null}
        target="QA"
      />,
    );

    expect(container.innerHTML).toBe('');
  });
});
