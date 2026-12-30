import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { ListedAnonymizationTemplate, MaskingHistoryObject } from '@sandforge/shared';
import '../../i18n';
import { AnonymizePanel } from './AnonymizePanel';

/**
 * Field history on the Masking tab: what the history keeps of the fields the
 * template masks, said beside the template and where Apply is confirmed, with
 * the box that deletes it once written; and what the run deleted.
 */

const templates: ListedAnonymizationTemplate[] = [
  {
    id: 'tpl-1',
    name: 'GDPR Template',
    description: '',
    complianceFramework: 'gdpr',
    rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
  },
];

const tracked: MaskingHistoryObject = {
  objectApiName: 'Contact',
  historyObject: 'ContactHistory',
  trackedFields: ['Email'],
  rows: 3,
  deletable: true,
};

function coverageWith(history: MaskingHistoryObject[]) {
  return {
    templateId: 'tpl-1',
    objects: [{ objectApiName: 'Contact', count: 3, backedUp: 0, truncated: false }],
    history,
  };
}

function confirmApply(): void {
  fireEvent.click(screen.getByTestId('apply-btn'));
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
}

describe('AnonymizePanel — field history', () => {
  it('says beside the template what the history keeps of the fields it masks', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        coverage={coverageWith([tracked])}
      />,
    );
    expect(screen.getByTestId('anonymize-history-Contact').textContent).toContain(
      'its field history (ContactHistory) keeps Email',
    );
  });

  it('deletes the history only once its box is ticked in the confirmation, and never by default', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        coverage={coverageWith([tracked])}
        onApply={onApply}
      />,
    );
    confirmApply();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenLastCalledWith('tpl-1', { snapshot: true });

    confirmApply();
    const confirmation = screen.getByTestId('confirm-history');
    const box = within(confirmation).getByTestId('confirm-history-purge') as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenLastCalledWith('tpl-1', { snapshot: true, purgeHistory: true });

    // Asked again at the next confirmation.
    confirmApply();
    expect((screen.getByTestId('confirm-history-purge') as HTMLInputElement).checked).toBe(false);
  });

  it('deletes the posts of the feed with the history, and those people commented on only by their own box', () => {
    const onApply = vi.fn();
    const posts: MaskingHistoryObject = {
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
      ...{ trackedFields: ['LastName'], rows: 2, commented: 1, deletable: true },
    };
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        coverage={coverageWith([posts])}
        onApply={onApply}
      />,
    );
    expect(screen.getByTestId('anonymize-history-Contact-feed').textContent).toContain('2 posts');
    confirmApply();
    fireEvent.click(screen.getByTestId('confirm-history-purge'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenLastCalledWith('tpl-1', { snapshot: true, purgeHistory: true });

    confirmApply();
    fireEvent.click(screen.getByTestId('confirm-history-purge'));
    fireEvent.click(screen.getByTestId('confirm-history-purge-commented'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenLastCalledWith('tpl-1', {
      ...{ snapshot: true, purgeHistory: true, purgeCommentedPosts: true },
    });
  });

  it('offers no box where the user may not delete the lines, and says the two gestures in Setup', () => {
    const onApply = vi.fn();
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        coverage={coverageWith([{ ...tracked, deletable: false }])}
        onApply={onApply}
      />,
    );
    confirmApply();
    expect(screen.queryByTestId('confirm-history-purge')).toBeNull();
    expect(screen.getByTestId('confirm-history-not-deletable').textContent).toContain(
      'Enable Delete from Field History',
    );
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onApply).toHaveBeenCalledWith('tpl-1', { snapshot: true });
  });

  it('says what the last run deleted of the history', () => {
    render(
      <AnonymizePanel
        orgName="dev1"
        templates={templates}
        selectedTemplateId="tpl-1"
        historyRun={{
          purge: true,
          objects: [
            {
              objectApiName: 'Contact',
              historyObject: 'ContactHistory',
              trackedFields: ['Email'],
              deleted: 6,
              refused: 0,
              left: 0,
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('anonymize-history-result-Contact').textContent).toBe(
      'ContactHistory: 6 deleted, 0 refused by the org, 0 left holding a value',
    );
  });
});
