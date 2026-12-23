import { describe, it, expect } from 'vitest';

import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { leftToTakeUp, targetLostLine } from './cloneTakeUp.js';
import { typedWord } from './invocation.js';

describe('how a clone whose rows were not all sent goes on', () => {
  const journal = '/runs/my clones/run-1.ndjson';

  const lost = (loss: ForgeTargetLostError['loss']) =>
    new ForgeTargetLostError(new Error('no'), loss);
  const happened =
    'The target could no longer be written to (no), and the run stopped there: what it wrote is ' +
    'kept, and nothing after it was sent.';
  const takeUp = `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`;

  it.each([
    [
      'session',
      'The session of TGT is over: "sf org login web --alias TGT" signs in again, with ' +
        '"--instance-url https://test.salesforce.com" added for a sandbox or a scratch org.',
    ],
    ['unreached', 'No call reaches TGT: wait until it answers.'],
    [
      'requests',
      'TGT gives no more API requests until its last 24 hours hold fewer: wait until it does.',
    ],
  ] as const)(
    'names what to do first, and the line that takes up a run its target left (%s)',
    (loss, first) => {
      expect(targetLostLine(lost(loss), 'TGT', journal)).toBe(`${happened} ${first} ${takeUp}`);
    },
  );

  it('has a run that wrote nothing run again, which kept no journal', () => {
    expect(targetLostLine(lost('session'), 'TGT', undefined)).toMatch(
      /signs in again, with .* a scratch org\. Then run the clone again\.$/,
    );
  });

  const again = `The same line with --resume ${typedWord(journal)}`;
  const orders = {
    objectApiName: 'Order',
    stage: 'insert' as const,
    failedCount: 2,
    attemptedCount: 5,
    samples: [],
  };

  it('names the objects of a run that ended without some of their records', () => {
    expect(leftToTakeUp({ cutShort: ['Contact', 'Case'], errors: [] }, 'TGT', journal)).toEqual([
      'Contact, Case: a call to TGT failed, and the records after it were never sent. ' +
        `${again} sends them, and nothing twice.`,
    ]);
  });

  it('says of a file whose answer was lost that the target may hold it, and not that it never went', () => {
    expect(
      leftToTakeUp({ cutShort: ['ContentDocument', 'Attachment'], errors: [] }, 'TGT', journal),
    ).toEqual([
      'ContentDocument, Attachment: TGT never answered the call of a file, which it may hold. ' +
        `${again} looks for it there, and sends it only when it is not.`,
    ]);
  });

  it('names the orders and contracts left as drafts, and what gives them their status back', () => {
    const errors = [
      { ...orders, leftDraft: true },
      { ...orders, objectApiName: 'Contract', failedCount: 1, leftDraft: true },
    ];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([
      `Order: 2, Contract: 1 still in Draft in TGT. ${again} gives them their status back, once ` +
        'TGT takes it.',
    ]);
  });

  it('says apart those whose status it never had the answer for, which may not be drafts', () => {
    const errors = [
      { ...orders, failedCount: 5, leftDraft: true, perhapsDraft: 3 },
      { ...orders, objectApiName: 'Contract', failedCount: 1, leftDraft: true, perhapsDraft: 1 },
    ];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([
      `Order: 2 still in Draft in TGT. ${again} gives them their status back, once TGT takes it.`,
      'Order: 3, Contract: 1 with their status, or still in Draft: TGT did not say. ' +
        `${again} looks at each in TGT, and gives it to those still in Draft alone.`,
    ]);
  });

  it('leaves nothing to a run whose drafts stay so as it was asked, or that was refused records', () => {
    const errors = [{ ...orders, leftDraftAsAsked: true }, orders];
    expect(leftToTakeUp({ errors }, 'TGT', journal)).toEqual([]);
  });
});
