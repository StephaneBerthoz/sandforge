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

/**
 * Open Review on a discovery, the comparison answered with `readAs` and what
 * it sent each org — or failed, `readAs` coming with its error —, every
 * other read with nothing.
 */
async function openReview(page: Page, readAs: object, failed?: string): Promise<void> {
  const bridge = new MockBridge();
  await openModule(bridge, page, 'forge');
  await discoverFromQuery(page);
  await page.getByTestId('forge-execute-btn').click();
  await page.getByTestId('forge-review').waitFor({ timeout: 10_000 });
  await bridge.waitForMessage('forge:metadata-diff:request', { timeout: 10_000 });
  await answerAll(
    page,
    'forge:metadata-diff:request',
    failed !== undefined ? 'forge:metadata-diff:error' : 'forge:metadata-diff:response',
    failed !== undefined
      ? {
          message: failed,
          code: 'TIMEOUT',
          retryable: true,
          readAs,
          requests: { source: 1, target: 3 },
        }
      : { diffs: DIFFS, readAs, requests: { source: 1, target: 1 } },
  );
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
    // What the comparison sent beside the describes, as Gaps and Automation say theirs.
    await expect(page.getByTestId('metadata-requests')).toHaveText(
      'Sent 2 requests beside the describes: 1 to the target org, for the fields its describe ' +
        'leaves out (FieldDefinition) and who may create an object the user the clone writes as ' +
        'may not (EntityDefinition), and 1 to the source org, for View All Data.',
    );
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

  test('says how the source is read, and what the comparison sent, when it fails', async ({
    page,
  }) => {
    // Sent with the comparison's answer alone, the note was lost to a
    // comparison whose time ran out on a large graph, and nothing said the
    // composites it had sent.
    await openReview(page, { viewAllData: false }, 'forge:metadata-diff timed out after 60000ms');

    await expect(page.getByTestId('review-read-as')).toHaveText(
      /^The user SandForge reads .+ as has no View All Data/,
    );
    await page.getByTestId('tab-metadata').click();
    await expect(page.getByTestId('metadata-error')).toContainText('timed out');
    await expect(page.getByTestId('metadata-requests')).toHaveText(
      /^Sent 4 requests beside the describes: 3 to the target org, /,
    );
  });
});
