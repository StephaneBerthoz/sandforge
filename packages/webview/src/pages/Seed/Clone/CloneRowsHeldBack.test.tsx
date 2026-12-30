import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type {
  CloneExecutionResult,
  CloneObjectResult,
  CloneUnwrittenParent,
} from '@sandforge/shared';
import '../../../i18n';
import { CloneRowsHeldBack } from './CloneRowsHeldBack';

const ACME = '001Fk00000AcMeAIAV';
const GLOBEX = '001Fk00000GlObXIAV';
const DEAL = '006Fk00000DeAlAIAV';

const objectOf = (
  objectApiName: string,
  errors: CloneObjectResult['errors'],
): CloneObjectResult => ({
  objectApiName,
  sourceCount: errors.length,
  insertedCount: 0,
  failedCount: errors.length,
  idMappings: [],
  errors,
});

const underAccount = (
  why: CloneUnwrittenParent['why'] = 'refused',
  sourceId = ACME,
): CloneUnwrittenParent => ({ objectApiName: 'Account', field: 'AccountId', sourceId, why });

const heldRow = (sourceId: string, parent: CloneUnwrittenParent) => ({
  sourceId,
  message: `PARENT_REFUSED: its ${parent.field}`,
  parent,
});

/** The section of the last object of `objectResults`. */
function shown(...objectResults: CloneObjectResult[]): void {
  const result: CloneExecutionResult = {
    status: 'failure',
    objectResults,
    totalSourceRecords: 0,
    totalInserted: 0,
    totalFailed: 0,
    durationMs: 1,
  };
  render(
    <CloneRowsHeldBack result={result} objectResult={objectResults[objectResults.length - 1]} />,
  );
}

describe('CloneRowsHeldBack', () => {
  const ACCOUNTS = objectOf('Account', [
    { sourceId: ACME, message: 'DUPLICATES_DETECTED: Use one of these records?' },
    { sourceId: GLOBEX, message: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: No Globex here' },
  ]);

  it('counts the records held back, says whose they were and the way out', () => {
    shown(
      ACCOUNTS,
      objectOf('Contact', [heldRow('c1', underAccount()), heldRow('c2', underAccount())]),
    );

    const held = screen.getByTestId('clone-result-held-Contact');
    expect(held.textContent).toContain(
      '2 records not sent: the Account each belongs to (AccountId) was refused, above.',
    );
    expect(held.textContent).toContain(
      'click “Delete what this run created”, then preview and run the clone again.',
    );
  });

  it('holds, one click away, what the target said of the records refused, and of no other', () => {
    shown(
      ACCOUNTS,
      objectOf('Contact', [heldRow('c1', underAccount()), heldRow('c2', underAccount())]),
    );

    const why = screen.getByTestId('clone-result-held-why-Contact-Account');
    expect(why.hasAttribute('open')).toBe(false);
    expect(why.textContent).toContain('What refused the Account');
    expect(why.textContent).toContain('DUPLICATES_DETECTED: Use one of these records?');
    expect(why.textContent).not.toContain('No Globex here');
  });

  it('goes up to the first record refused when the one named was held back in its turn', () => {
    shown(
      ACCOUNTS,
      objectOf('Opportunity', [heldRow(DEAL, underAccount())]),
      objectOf('OpportunityContactRole', [
        heldRow('r1', {
          objectApiName: 'Opportunity',
          field: 'OpportunityId',
          sourceId: DEAL,
          why: 'refused',
        }),
      ]),
    );

    const why = screen.getByTestId('clone-result-held-why-OpportunityContactRole-Account');
    expect(why.textContent).toContain('DUPLICATES_DETECTED: Use one of these records?');
  });

  it('says a record outside the clone as that, with what to select, and has no refusal to show', () => {
    shown(objectOf('Contact', [heldRow('c1', underAccount('outside'))]));

    const held = screen.getByTestId('clone-result-held-Contact');
    expect(held.textContent).toContain(
      '1 record not sent: the Account it belongs to (AccountId) is not among the records cloned, and the target org holds none under the same Id.',
    );
    expect(held.textContent).toContain('Select Account too');
    expect(held.querySelector('details')).toBeNull();
  });

  it('shows why an object could not be read, which is said of it once', () => {
    shown(
      objectOf('Account', [{ sourceId: '', message: 'QUERY_TIMEOUT: too long' }]),
      objectOf('Contact', [heldRow('c1', underAccount('unread'))]),
    );

    expect(screen.getByTestId('clone-result-held-Contact').textContent).toContain(
      'could not be read',
    );
    expect(screen.getByTestId('clone-result-held-why-Contact-Account').textContent).toContain(
      'QUERY_TIMEOUT: too long',
    );
  });

  it.each(['waiting', 'leftToThePlatform'] as const)(
    'shows the refusal of no other record of its object for one not written: %s',
    (why) => {
      shown(
        ACCOUNTS,
        objectOf('Contact', [heldRow('c1', underAccount(why, '001Fk00000OtHeRIAV'))]),
      );

      const held = screen.getByTestId('clone-result-held-Contact');
      expect(held.textContent).toContain('1 record not sent');
      expect(held.querySelector('details')).toBeNull();
    },
  );

  it('shows nothing for an object no record of which was held back', () => {
    shown(ACCOUNTS);
    expect(screen.queryByTestId('clone-result-held-Account')).toBeNull();
  });
});
