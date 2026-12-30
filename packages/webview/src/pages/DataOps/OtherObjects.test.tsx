import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AutomaticMaskingPlan } from '@sandforge/shared';
import '../../i18n';
import { OtherObjects } from './OtherObjects';

afterEach(cleanup);

const PLAN: AutomaticMaskingPlan = {
  objects: ['Contact', 'Task'],
  defaultObjects: true,
  rules: [],
  hidden: [],
  unwritable: [],
  unread: [],
  classificationRefused: [],
  toolingRequests: 0,
};

/** What the card says of them; null where it says nothing. */
function saidOf(plan: Partial<AutomaticMaskingPlan>): string | null {
  render(<OtherObjects plan={{ ...PLAN, ...plan }} />);
  const said = screen.queryByTestId('automatic-plan-other-objects');
  return said ? said.textContent : null;
}

describe('OtherObjects', () => {
  it('names them with their records, how many were not looked at, what masks one and what is left to do of the emails', () => {
    const said = saidOf({
      otherObjects: [
        { objectApiName: 'EmailMessage', records: 2140, neverChanged: true },
        { objectApiName: 'Invoice__c', records: 1204 },
      ],
      otherObjectsNotRead: 12,
    });
    expect(said).toContain('by its own figures: EmailMessage (2,140), Invoice__c (1,204).');
    expect(said).toContain('12 other objects hold records: their fields were not looked at.');
    expect(said).toContain(
      'sandforge dataops anonymize --org <alias> --object <ApiName> --anonymize-everything',
    );
    expect(said).toContain('Salesforce lets no one change an email sent or received');
  });

  it('gives no line for objects whose records no one changes', () => {
    const said = saidOf({
      otherObjects: [{ objectApiName: 'EmailMessage', records: 3, neverChanged: true }],
    });
    expect(said).not.toContain('sandforge dataops anonymize');
    expect(said).toContain('Emptying tab');
  });

  it('says they were not looked for, and why', () => {
    expect(saidOf({ otherObjectsUnread: 'MAX_REQUESTS' })).toBe(
      'The other objects of this org that hold personal fields were not looked for (the bound of ' +
        'requests came first): none of them is masked.',
    );
    cleanup();
    expect(saidOf({ otherObjectsUnread: 'API_DISABLED_FOR_ORG' })).toContain(
      '(API_DISABLED_FOR_ORG)',
    );
    cleanup();
    expect(saidOf({ otherObjectsUnread: 'NO_FIGURES' })).toContain(
      '(the org gave no figure of its records)',
    );
  });

  it('says how many users no masking writes, and what their addresses hold', () => {
    expect(saidOf({ users: 1204 })).toBe(
      'Not masked either: the 1,204 users of this org, whom no masking writes: a made-up ' +
        'Username or Email would keep them out. Their names stay as they are; their addresses ' +
        'hold what a refresh left of them, under .invalid in a copy of production.',
    );
    cleanup();
    expect(saidOf({ users: 1 })).toContain('the 1 user of this org');
  });

  it('says nothing where there is none', () => {
    expect(saidOf({})).toBeNull();
  });
});
