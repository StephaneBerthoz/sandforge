import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { answerAll, answerOnceAsked, discoverFromQuery, openModule } from './helpers/refusalStates';

/*
 * A field deployed in the target and hidden from the user the clone writes as
 * by field-level security was said "Deploy it to the target" on Review's
 * Metadata row, as a field the target lacks; and a source read by a user
 * without View All Data was counted and cloned as if whole, without a word.
 * The extension tells them from the target's FieldDefinition and from the
 * source's UserPermissionAccess; this is what the panel draws of its answer.
 */

/** Two fields of Account the target's describe leaves out, as the comparison tells them. */
const DIFFS = [
  {
    objectApiName: 'Account',
    fieldApiName: 'Region__c',
    issue: 'hidden',
    severity: 'warning',
    details: 'English of the host',
  },
  {
    objectApiName: 'Account',
    fieldApiName: 'Legacy__c',
    issue: 'missing',
    severity: 'error',
    details: 'English of the host',
  },
  {
    objectApiName: 'Account',
    fieldApiName: 'CurrencyIsoCode',
    issue: 'missing',
    severity: 'error',
    details: 'English of the host',
  },
];

/** Open Review on a discovery, the comparison answered with `readAs`, every other read with nothing. */
async function openReview(page: Page, readAs: object): Promise<void> {
  const bridge = new MockBridge();
  await openModule(bridge, page, 'forge');
  await discoverFromQuery(page);
  await page.getByTestId('forge-execute-btn').click();
  await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
  await bridge.waitForMessage('forge:metadata-diff:request', { timeout: 10_000 });
  await answerAll(page, 'forge:metadata-diff:request', 'forge:metadata-diff:response', {
    diffs: DIFFS,
    readAs,
  });
  await answerOnceAsked(page, 'forge:automation:request', 'forge:automation:response', {
    automation: {
      objectsRead: ['Account', 'Contact', 'Opportunity', 'Case'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
      bypassGrants: [],
    },
  });
  await answerOnceAsked(page, 'forge:gaps:request', 'forge:gaps:response', {
    gaps: { gaps: [], unread: [], requests: 5 },
  });
}

test.describe('Forge Review: the fields the target does not show, and how the source is read', () => {
  test('asks Edit on a field the target hides and a deploy only of a custom one it lacks', async ({
    page,
  }) => {
    await openReview(page, { viewAllData: true });
    await page.getByTestId('tab-metadata').click();

    const hidden = page.getByTestId('diff-0');
    await expect(hidden).toContainText(
      'Region__c is in the target, but field-level security hides it from the user the clone ' +
        'writes as: Execute writes the rows without it. Have that user given Edit on it in the ' +
        'target, or leave it out.',
    );
    await expect(hidden).not.toContainText('Deploy');
    await expect(page.getByTestId('diff-1')).toContainText('Deploy it to the target');
    await expect(page.getByTestId('diff-2')).toContainText(
      'the feature that gives it is off there',
    );
    await expect(page.getByTestId('diff-2')).not.toContainText('Deploy');
    // A user who sees every record: nothing to say of the read.
    await expect(page.getByTestId('review-read-as')).toHaveCount(0);
  });

  test('says under what discovery counted that the source is read as a user without View All Data', async ({
    page,
  }) => {
    await openReview(page, { viewAllData: false });

    const note = page.getByTestId('review-read-as');
    await expect(note).toHaveAttribute('role', 'note');
    await expect(note).toHaveText(
      /^The user SandForge reads .+ as has no View All Data: what that user cannot see is neither counted nor copied\.$/,
    );
  });
});
