import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { EmptyPreview, type EmptyPreviewProps } from './EmptyPreview';
import { NO_BOXES } from './emptyFacts';
import { previewAnswer } from './testing/emptyAnswers';

function renderPreview(props: Partial<EmptyPreviewProps> = {}) {
  const handlers = {
    onBoxChange: vi.fn(),
    onMuteChange: vi.fn(),
    onReadAgain: vi.fn(),
    onEmpty: vi.fn(),
    onResume: vi.fn(),
    onUndoOpen: vi.fn(),
  };
  render(
    <EmptyPreview
      orgId="org-1"
      orgName="dev"
      answer={previewAnswer()}
      boxes={NO_BOXES}
      muted={false}
      reading={false}
      stale={false}
      busy={false}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('EmptyPreview', () => {
  it('says each object in the order the run takes it, what goes along, refuses and blocks', () => {
    renderPreview();
    expect(screen.getByTestId('empty-preview-summary')).toHaveTextContent(
      '670 records of 3 objects are deleted: they go to the recycle bin.',
    );
    expect(screen.getByTestId('empty-preview-pass-Contact')).toHaveTextContent('340251 call');
    expect(screen.getByTestId('empty-preview-along-Opportunity')).toHaveTextContent(
      '210 Opportunity, by AccountId → Account',
    );
    expect(screen.getByTestId('empty-preview-likely-activatedOrder')).toHaveTextContent(
      '3 Order past Draft: set back to Draft first',
    );
    expect(screen.getByTestId('empty-preview-blocker-Case')).toHaveTextContent(
      'pick Case too, or leave Account out.',
    );
    expect(screen.getByTestId('empty-preview-cost-requests')).toHaveTextContent(
      'About 31 API requests, 99,000 of 100,000 left today.',
    );
  });

  it('agrees in French with one record, and says its figures as French writes them', async () => {
    // It read "1 enregistrement de 1 objet sont supprimés", "1 Pricebook2 …
    // jamais supprimés", "Environ 42s." and "Compté à 12 nov. 2026".
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const answer = previewAnswer();
      renderPreview({
        answer: {
          ...answer,
          preview: {
            ...answer.preview,
            total: { ...answer.preview.total, records: 1, objects: 1 },
            refusals: [
              { code: 'standardPriceBook', objectApiName: 'Pricebook2', records: { records: 1 } },
            ],
            cost: { ...answer.preview.cost, seconds: 42, binRecords: 1 },
          },
        },
      });
      const said = (testId: string): string =>
        screen.getByTestId(testId).textContent.replace(/\s/g, ' ');
      expect(said('empty-preview-summary')).toMatch(
        /^1 enregistrement de 1 objet est supprimé : il va dans la corbeille\. Compté le \d/,
      );
      expect(said('empty-preview-likely-standardPriceBook')).toBe(
        '1 Pricebook2 dans le catalogue de prix standard : jamais supprimé',
      );
      expect(said('empty-preview-cost-time')).toBe('Environ 42 s.');
      expect(said('empty-preview-cost-bin')).toBe('1 enregistrement va dans la corbeille.');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says the relations of contacts to other accounts Undo would not bring back', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          undoLost: [
            {
              objectApiName: 'AccountContactRelation',
              field: 'AccountId',
              parent: 'Account',
              reason: 'relatedToOtherAccounts',
              records: { records: 3, atLeast: true },
            },
          ],
        },
      },
    });
    expect(screen.getByTestId('empty-preview-undo-lost')).toHaveTextContent(
      "at least 3 indirect AccountContactRelation: Salesforce doesn't bring them back once they " +
        'were deleted on their own, or once their contact and the account they lead to are both deleted',
    );
  });

  it('says the relations of contacts to other accounts go before the accounts they would keep', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          refusals: [
            {
              code: 'relatedToOtherAccounts',
              objectApiName: 'AccountContactRelation',
              records: { records: 3 },
            },
          ],
        },
      },
    });
    expect(screen.getByTestId('empty-preview-likely-relatedToOtherAccounts')).toHaveTextContent(
      '3 AccountContactRelation of contacts to other accounts: deleted first, as Salesforce ' +
        'refuses an account while one of its contacts is related to another',
    );
  });

  it('says in words why what the org runs on the deletes was not read, never by the statement', () => {
    renderPreview({
      answer: previewAnswer({
        automation: {
          ...previewAnswer().automation,
          automation: undefined,
          automationUnread:
            "INVALID_FIELD: \nSELECT Id, TriggerType FROM FlowDefinitionView\n           ^\nERROR at Row:1:Column:12\nNo such column 'TriggerType' on entity 'FlowDefinitionView'.",
        },
      }),
    });
    expect(screen.getByTestId('empty-automation-error')).toHaveTextContent(
      'What dev runs as these records are deleted could not be read: The user SandForge connects ' +
        'to this org as does not see the field TriggerType of FlowDefinitionView (INVALID_FIELD).',
    );
  });

  it('draws the button that empties under it all, saying the act and its size', () => {
    const { onEmpty } = renderPreview();
    const button = screen.getByTestId('empty-preview-empty');
    expect(button).toHaveTextContent('Delete 670 records from 3 objects…');
    fireEvent.click(button);
    expect(onEmpty).toHaveBeenCalledTimes(1);
  });

  it('holds the button while a refusal no box lifts stands, and says the refusal', () => {
    renderPreview({
      answer: previewAnswer({
        refusals: [{ code: 'API_BUDGET', message: 'dev has 12 API requests left today.' }],
      }),
    });
    expect(screen.getByRole('alert')).toHaveTextContent('dev has 12 API requests left today.');
    expect(screen.getByTestId('empty-preview-empty')).toBeDisabled();
  });

  it('names each person at work and when they last changed a record, beside the box that lets their work go', () => {
    const answer = previewAnswer({
      peopleActive: {
        people: 2,
        atLeast: true,
        who: [
          {
            userId: '005000000000077',
            name: 'Ada Example',
            records: 4,
            lastChangedAt: '2026-11-12T13:40:00.000Z',
          },
          { userId: '005000000000078', records: 1, lastChangedAt: '2026-11-12T13:55:00.000Z' },
        ],
      },
      refusals: [{ code: 'PEOPLE_ACTIVE', message: '2 people other than the user…' }],
    });
    const { onBoxChange } = renderPreview({ answer });

    expect(screen.getByTestId('empty-preview-people')).toHaveTextContent(
      'Changed records of these objects in dev in the hour before the read:',
    );
    expect(screen.getByTestId('empty-preview-person-005000000000077')).toHaveTextContent(
      /^Ada Example: 4 records, last changed .*2026/,
    );
    // No name read: the user Id stands for it.
    expect(screen.getByTestId('empty-preview-person-005000000000078')).toHaveTextContent(
      /^005000000000078: 1 record, last changed/,
    );
    expect(screen.getByTestId('empty-preview-people')).toHaveTextContent('There may be more');
    expect(screen.getByTestId('empty-preview-empty')).toBeDisabled();
    fireEvent.click(screen.getByTestId('empty-preview-accept-people-active'));
    expect(onBoxChange).toHaveBeenCalledWith('acceptPeopleActive', true);
  });

  it('offers no box for the people at work when no refusal names them', () => {
    renderPreview({ answer: previewAnswer({ peopleActive: { people: 0 } }) });
    expect(screen.queryByTestId('empty-preview-people')).toBeNull();
    expect(screen.queryByTestId('empty-preview-accept-people-active')).toBeNull();
  });

  it('offers the box that accepts what Undo leaves, and lifts its refusal once ticked', () => {
    const answer = previewAnswer({
      refusals: [{ code: 'NO_UNDO', message: 'Undo cannot bring 4 records back.' }],
    });
    const { onBoxChange } = renderPreview({ answer });
    expect(screen.getByTestId('empty-preview-empty')).toBeDisabled();
    fireEvent.click(screen.getByTestId('empty-preview-accept-no-undo'));
    expect(onBoxChange).toHaveBeenCalledWith('acceptNoUndo', true);
  });

  it('says each loss to Undo by why: before a record named, custom prices before their product, an object Salesforce does not bring back', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          undoLost: [
            {
              objectApiName: 'Entitlement',
              field: 'AccountId',
              parent: 'Account',
              reason: 'restricted',
              records: { records: 1 },
            },
            {
              objectApiName: 'PricebookEntry',
              field: 'Product2Id',
              parent: 'Product2',
              reason: 'restricted',
              records: { records: 2 },
            },
            {
              objectApiName: 'PricebookEntry',
              reason: 'notRestorable',
              records: { records: 34 },
            },
          ],
        },
      },
    });
    const lost = screen.getByTestId('empty-preview-undo-lost');
    expect(lost).toHaveTextContent('1 Entitlement: deleted before Account');
    expect(lost).toHaveTextContent('2 PricebookEntry: deleted before Product2');
    expect(lost).toHaveTextContent(
      "34 PricebookEntry: sent on their own, which Salesforce doesn't bring back",
    );
    expect(lost).not.toHaveTextContent('undefined');
  });

  it('lets what the boxes ticked lift their refusals', () => {
    renderPreview({
      answer: previewAnswer({
        refusals: [{ code: 'NO_UNDO', message: 'Undo cannot bring 4 records back.' }],
      }),
      boxes: { acceptNoUndo: true, acceptEmails: false, acceptPeopleActive: false },
    });
    expect(screen.queryByTestId('empty-preview-holding')).toBeNull();
    expect(screen.getByTestId('empty-preview-empty')).toBeEnabled();
  });

  it('holds the button once the options changed since the read, and says so', () => {
    renderPreview({ stale: true });
    expect(screen.getByTestId('empty-preview-stale')).toBeInTheDocument();
    expect(screen.getByTestId('empty-preview-empty')).toBeDisabled();
  });

  it('says a delete for good leaves no Undo, the bin left alone', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: { ...answer, preview: { ...answer.preview, deleteMode: 'hard', undo: false } },
    });
    expect(screen.getByTestId('empty-preview-hard')).toHaveTextContent(
      'Undo will not be possible.',
    );
    expect(screen.getByTestId('empty-preview-summary')).toHaveTextContent('deleted for good');
    expect(screen.getByTestId('empty-preview-cost-bin')).toHaveTextContent(
      'Nothing goes to the recycle bin.',
    );
  });

  it('offers to take up or undo the last emptying left open', () => {
    const { onResume, onUndoOpen } = renderPreview({
      answer: previewAnswer({
        openRun: { runId: 'em-20261112-100000-abcd', startedAt: '2026-11-12T10:00:00.000Z' },
      }),
    });
    fireEvent.click(screen.getByTestId('empty-preview-resume'));
    expect(onResume).toHaveBeenCalledWith('em-20261112-100000-abcd');
    fireEvent.click(screen.getByTestId('empty-preview-undo-open'));
    expect(onUndoOpen).toHaveBeenCalledWith('em-20261112-100000-abcd');
  });

  it('says the emptying before can no longer be undone once this one has run', () => {
    renderPreview({ answer: previewAnswer() });
    expect(screen.queryByTestId('empty-preview-ends-undo')).toBeNull();
    cleanup();
    renderPreview({
      answer: previewAnswer({
        endsUndoOf: { runId: 'em-20261112-100000-abcd', startedAt: '2026-11-12T10:00:00.000Z' },
      }),
    });
    expect(screen.getByTestId('empty-preview-ends-undo')).toHaveTextContent(
      /em-20261112-100000-abcd.*Undo/,
    );
  });

  it('draws no button when the org holds nothing to delete', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: { ...answer.preview, total: { records: 0, objects: 0, uncounted: [] } },
      },
    });
    expect(screen.queryByTestId('empty-preview-empty')).toBeNull();
    expect(screen.getByTestId('empty-preview-summary')).toHaveTextContent(
      'dev holds nothing these objects would delete.',
    );
  });

  it('says a count cut short, about where it may count more too, the routes not read, and the size at least', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          along: [
            {
              objectApiName: 'Task',
              records: { records: 1, atMost: true, atLeast: true },
              via: [
                { field: 'WhoId', parent: 'Contact', emptied: 'Contact', records: { records: 1 } },
                { field: 'WhoId', parent: 'Contact', emptied: 'Account', records: { records: 1 } },
              ],
              routesNotRead: ['AssetWarranty', 'MaintenanceAsset'],
            },
          ],
          total: { records: 461, objects: 3, uncounted: [], atLeast: true },
        },
      },
    });
    expect(screen.getByTestId('empty-preview-along-Task')).toHaveTextContent(
      'about 1 Task, by WhoId → Contact',
    );
    expect(screen.getByTestId('empty-preview-along-not-read-Task')).toHaveTextContent(
      'Routes through AssetWarranty, MaintenanceAsset were not read: there may be more.',
    );
    expect(screen.getByTestId('empty-preview-empty')).toHaveTextContent('at least 461');
  });

  it('says of an object with no creation date that its records changed since are left too, and why one nothing dates is left out', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          passes: answer.preview.passes.map((pass) =>
            pass.objectApiName === 'Account' ? { ...pass, datedBy: 'SystemModstamp' } : pass,
          ),
          leftOut: [{ objectApiName: 'Undated__c', reason: 'undated' }],
        },
      },
    });
    const changed = 'Its records have no creation date: those changed after the count are left too';
    expect(screen.getByTestId('empty-preview-pass-Account')).toHaveTextContent(changed);
    expect(screen.getByTestId('empty-preview-pass-Contact')).not.toHaveTextContent(changed);
    expect(screen.getByTestId('empty-preview-left-out')).toHaveTextContent(
      'Nothing dates its records: those made since the simulation could not be told apart and left',
    );
  });

  it('says what blocks stays, what it keeps of an emptied object, and those going along that block', () => {
    const answer = previewAnswer();
    renderPreview({
      answer: {
        ...answer,
        preview: {
          ...answer.preview,
          passes: answer.preview.passes.map((pass) =>
            pass.objectApiName === 'Account' ? { ...pass, blocked: { records: 2 } } : pass,
          ),
          along: answer.preview.along.map((object) => ({
            ...object,
            blocking: { records: 1 },
            mayRefuse: true as const,
          })),
          blockers: [
            {
              objectApiName: 'Opportunity',
              field: 'AccountId',
              parent: 'Account',
              records: { records: 1 },
              keeps: { records: 1 },
            },
          ],
        },
      },
    });
    expect(screen.getByTestId('empty-preview-blocked-Account')).toHaveTextContent(
      'kept by what blocks them, and staying: 2',
    );
    expect(screen.getByTestId('empty-preview-along-Opportunity')).toHaveTextContent(
      'More of them that block the delete and stay: 1.',
    );
    expect(screen.getByTestId('empty-preview-along-may-refuse-Opportunity')).toHaveTextContent(
      'The org may refuse to delete the records they hang from rather than delete these with them: ' +
        'empty Opportunity too, and they go first.',
    );
    expect(screen.getByTestId('empty-preview-blockers')).toHaveTextContent(
      'What blocks stays, and so do the records it names',
    );
    expect(screen.getByTestId('empty-preview-blocker-Opportunity')).toHaveTextContent(
      'That keeps 1 Account, which stays too.',
    );
  });

  it('says what a user without View All Data does not see, object by object', () => {
    renderPreview({
      answer: previewAnswer({
        access: {
          kind: 'perObject',
          viewAllData: false,
          modifyAllData: false,
          unseen: [{ objectApiName: 'Task', reason: 'activities' }],
        },
      }),
    });
    expect(screen.getByTestId('empty-preview-unseen')).toHaveTextContent(
      'Task · Salesforce has no View All for activities',
    );
  });
});
