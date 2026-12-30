import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { AutomaticMaskingPlan } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { AnonymizePanel } from './AnonymizePanel';

const AUTOMATIC = {
  id: 'tpl-auto-personal',
  name: 'Recognized personal fields (automatic)',
  description: '',
  complianceFramework: 'custom' as const,
  rules: [],
  automatic: true as const,
};

const TODAY: AutomaticMaskingPlan = {
  objects: ['Contact', 'Lead'],
  defaultObjects: true,
  rules: [
    { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
    { fieldPattern: 'Contact.Title', ruleType: 'redact' },
  ],
  hidden: [],
  unwritable: [],
  unread: [],
  classificationRefused: [],
  toolingRequests: 1,
};

/** What the run that stopped began with: a field the org classified then and no longer does. */
const KEPT: AutomaticMaskingPlan = {
  ...TODAY,
  objects: ['Contact'],
  rules: [
    { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
    { fieldPattern: 'Contact.Badge__c', ruleType: 'hash' },
  ],
  frozen: true,
};

const COVERAGE = {
  templateId: AUTOMATIC.id,
  objects: [{ objectApiName: 'Contact', count: 12, backedUp: 12, truncated: false }],
  automatic: TODAY,
  checkpoint: {
    id: 'run-1',
    savedAt: '2026-12-01T10:00:00.000Z',
    automatic: KEPT,
    recognizedSince: ['Contact.Title'],
  },
};

function shown(given: Partial<ComponentProps<typeof AnonymizePanel>> = {}): void {
  render(
    <AnonymizePanel
      orgName="dev1"
      templates={[AUTOMATIC]}
      selectedTemplateId={AUTOMATIC.id}
      coverage={COVERAGE}
      onApply={vi.fn()}
      onResume={vi.fn()}
      {...given}
    />,
  );
}

describe('the records a resume tries again', () => {
  const refused = (
    objects: Array<{
      toRetry: number;
      refusedToStay?: number;
      keepAValue?: number;
      copiesLeft?: number;
    }>,
  ) => ({
    ...COVERAGE,
    checkpoint: {
      ...COVERAGE.checkpoint,
      objects: objects.map((object, index) => ({
        objectApiName: `Object${index}`,
        done: true,
        toReadBack: 0,
        ...object,
      })),
    },
  });

  it('says how many the org would refuse again, and what lets it take them', () => {
    shown({
      coverage: refused([{ toRetry: 3, refusedToStay: 2 }, { toRetry: 1 }]),
    });

    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      'The org refused 2 of the records it left for what they hold or what a rule writes, and would refuse them again: change in the org what refuses them first, or mask them with a rule the org takes.',
    );
  });

  it('says nothing of it when each may be taken this time', () => {
    shown({ coverage: refused([{ toRetry: 3 }]) });

    expect(screen.getByTestId('resume-hint')).not.toHaveTextContent('would refuse');
    expect(screen.getByTestId('resume-hint')).not.toHaveTextContent('but for a field');
  });

  it('says how many the run masked but for a field, which Resume leaves and names', () => {
    shown({ coverage: refused([{ toRetry: 0, keepAValue: 1 }]) });

    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      'It masked 1 record but for a field the org takes no other value in: Resume does not mask it again, and names it as it ends.',
    );
  });

  it('says both of a run that just stopped, before the org is read again', () => {
    shown({
      coverage: null,
      stopped: {
        templateId: AUTOMATIC.id,
        org: 'dev1',
        cause: 'network',
        masked: 200,
        nothingToMask: 0,
        left: [{ objectApiName: 'Contact', records: 5 }],
        resume: {
          ...COVERAGE.checkpoint,
          objects: [{ objectApiName: 'Contact', refusedToStay: 2, keepAValue: 1 }],
        },
      },
    });

    const hint = screen.getByTestId('resume-hint');
    expect(hint).toHaveTextContent('The org refused 2 of the records it left');
    expect(hint).toHaveTextContent('It masked 1 record but for a field');
  });

  it('says how many copies of events the run could not tell masked, which Resume leaves and names', () => {
    shown({ coverage: refused([{ toRetry: 0, copiesLeft: 2 }]) });

    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      'It read 2 copies of events in invitees’ calendars it could not tell masked: Resume does not read them again, and names them as it ends.',
    );
  });
});

describe('the field history and the posts a resume deletes', () => {
  const left = { objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 0, historyOf: 240 };

  it('are said where Resume is confirmed, and not where Apply is', () => {
    shown({
      coverage: { ...COVERAGE, checkpoint: { ...COVERAGE.checkpoint, objects: [left] } },
    });
    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      'masked every record, and left the field history and the feed of 240 to delete',
    );

    fireEvent.click(screen.getByTestId('resume-btn'));
    expect(screen.getByTestId('confirm-resume-history')).toHaveTextContent(
      'It deletes for good what the field history and the feed still hold of 240 records',
    );
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    fireEvent.click(screen.getByTestId('apply-btn'));
    expect(screen.queryByTestId('confirm-resume-history')).toBeNull();
  });
});

describe('the rules a resume of the automatic template masks with', () => {
  it('lists those of the run that stopped beside Resume, and those of the day for Apply', () => {
    shown();

    expect(screen.getByTestId('automatic-plan')).toHaveTextContent(
      '2 rules read from this org, on Contact, Lead',
    );
    expect(screen.getByTestId('automatic-plan')).not.toHaveTextContent('Contact.Badge__c');
    const kept = screen.getByTestId('resume-rules');
    expect(kept).toHaveTextContent(
      '2 rules of the run that stopped, kept with where it stopped, on Contact: only its resume masks with them',
    );
    expect(kept).toHaveTextContent('Contact.Badge__c: Hash');
    expect(kept).not.toHaveTextContent('Contact.Title');
  });

  it('confirms each act over the fields it overwrites', () => {
    shown();

    fireEvent.click(screen.getByTestId('resume-btn'));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Overwrites these fields in the records the stopped run left: Contact.LastName (Fake), Contact.Badge__c (Hash).',
    );
    expect(screen.getByTestId('confirm-resume-rules')).toHaveTextContent(
      '2 rules of the run that stopped',
    );
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));

    fireEvent.click(screen.getByTestId('apply-btn'));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Overwrites these fields wherever a record holds a value: Contact.LastName (Fake), Contact.Title (Redact).',
    );
    expect(screen.queryByTestId('confirm-resume-rules')).toBeNull();
  });

  it('confirms Apply with where its rules come from while the org has not given them', () => {
    shown({ coverage: null });

    fireEvent.click(screen.getByTestId('apply-btn'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Its rules are read from this org');
    expect(dialog).not.toHaveTextContent('Overwrites these fields');
  });

  it('lists them once for a run in slices left open, until Preview reads those of the day', () => {
    const open = {
      ...COVERAGE,
      automatic: KEPT,
      sliceSet: {
        setId: 'set-1',
        state: 'open' as const,
        done: 1,
        total: 3,
        size: 50,
        savedAt: '2026-12-01T10:00:00.000Z',
      },
    };
    const panel = (preview: ComponentProps<typeof AnonymizePanel>['preview']) => (
      <AnonymizePanel
        orgName="dev1"
        templates={[AUTOMATIC]}
        selectedTemplateId={AUTOMATIC.id}
        coverage={open}
        onApply={vi.fn()}
        onResume={vi.fn()}
        preview={preview}
      />
    );
    const { rerender } = render(panel(null));
    expect(screen.getByTestId('automatic-plan')).toHaveTextContent('Contact.Badge__c: Hash');
    expect(screen.queryByTestId('resume-rules')).toBeNull();

    rerender(
      panel({ templateId: AUTOMATIC.id, objects: [], fieldsNotFound: [], automatic: TODAY }),
    );
    expect(screen.getByTestId('automatic-plan')).not.toHaveTextContent('Contact.Badge__c');
    expect(screen.getByTestId('resume-rules')).toHaveTextContent('Contact.Badge__c: Hash');
  });

  it('shows the rules read last, those of a coverage asked after the preview too', () => {
    const at = (readAt: string, rules = TODAY.rules): AutomaticMaskingPlan => ({
      ...TODAY,
      rules,
      readAt,
    });
    const preview = {
      templateId: AUTOMATIC.id,
      objects: [],
      fieldsNotFound: [],
      automatic: at('2026-12-01T10:00:00.000Z', TODAY.rules.slice(0, 1)),
    };
    shown({ coverage: { ...COVERAGE, automatic: at('2026-12-01T11:30:00.000Z') }, preview });
    expect(screen.getByTestId('automatic-plan')).toHaveTextContent('Contact.Title: Redact');
    cleanup();
    shown({ coverage: { ...COVERAGE, automatic: at('2026-12-01T09:30:00.000Z') }, preview });
    expect(screen.getByTestId('automatic-plan')).not.toHaveTextContent('Contact.Title');
  });

  it('says nothing of kept rules without a run to resume', () => {
    shown({ coverage: { ...COVERAGE, checkpoint: undefined } });
    expect(screen.queryByTestId('resume-rules')).toBeNull();
  });
});
