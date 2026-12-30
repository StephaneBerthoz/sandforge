import { beforeAll, afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ForgeUndoObjectResult, ForgeUndoResult } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import {
  ForgeRunRemovalMark,
  ForgeRunRemovalPlan,
  ForgeRunRemovalResult,
  removalConfirmLabel,
  setsLeftOf,
} from './ForgeRunRemovalView';
import { loadHintWords } from '../../hooks/useHintWords';

/** The box of a removal's confirmation that takes what changed since too. */
const INCLUDE_CHANGED =
  'Also delete the records changed since the run, and what was added to them since';

/** One object's outcome, nothing counted but what a test names. */
function outcome(overrides: Partial<ForgeUndoObjectResult>): ForgeUndoObjectResult {
  return {
    objectApiName: 'Contact',
    planned: 0,
    deleted: 0,
    alreadyGone: 0,
    keptChanged: 0,
    keptDependents: 0,
    refused: 0,
    heldBy: [],
    unchecked: [],
    reasons: [],
    ...overrides,
  };
}

function result(overrides: Partial<ForgeUndoResult>): ForgeUndoResult {
  return {
    forgeId: 'forge-1',
    status: 'success',
    includeChanged: false,
    objects: [],
    finishedAt: '2026-09-23T10:00:00.000Z',
    ...overrides,
  };
}

// The words of a hint, fetched by the first one shown, are in.
beforeAll(async () => {
  await loadHintWords();
});

describe('removalConfirmLabel', () => {
  const t = i18n.t.bind(i18n) as Parameters<typeof removalConfirmLabel>[0];
  const contacts = [{ objectApiName: 'Contact', count: 4 }];
  const withFiles = [{ objectApiName: 'ContentDocument', count: 1 }, ...contacts];

  it('says the act and its size, one or several', () => {
    expect(removalConfirmLabel(t, contacts, false)).toBe('Delete 4 records');
    expect(removalConfirmLabel(t, [{ objectApiName: 'Contact', count: 1 }], false)).toBe(
      'Delete 1 record',
    );
  });

  it('counts the plan’s files as files, as the plan names them', () => {
    expect(removalConfirmLabel(t, withFiles, false)).toBe('Delete 5 records and files');
  });

  it('says a sweep goes with it: it deletes records the plan does not count', () => {
    expect(removalConfirmLabel(t, contacts, true)).toBe('Delete 4 records and those of the sweep');
    expect(removalConfirmLabel(t, withFiles, true)).toBe(
      'Delete 5 records and files, and those of the sweep',
    );
  });

  it('never says it removes no record: nothing planned is the sweep alone', () => {
    expect(removalConfirmLabel(t, [], true)).toBe('Delete the records of the sweep');
  });

  it('names no size it does not know, and no sweep that is not asked', () => {
    expect(removalConfirmLabel(t, [], false)).toBe('Confirm');
  });
});

describe('setsLeftOf', () => {
  /** A run whose removal took its one account and kept what no plan lists. */
  const removed = {
    forgeId: 'forge-1',
    idRemapTable: { '001000000000001SRC': '001000000000001AAA' },
    idRemapExisting: [],
    idRemapCreated: [{ objectApiName: 'Account', sourceIds: ['001000000000001SRC'] }],
    runUserId: '005000000000007AAA',
    undo: {
      removedAt: '2026-11-13T21:00:00.000Z',
      deleted: 1,
      alreadyGone: 0,
      kept: 1,
      refused: 0,
    },
    removalLeft: [],
  };

  it('holds of a run that kept its user, none of whose records is left, whose last removal kept some', () => {
    expect(setsLeftOf(removed)).toBe(true);
  });

  it('holds of none whose removal took all, kept no user, or still has records of its own left', () => {
    expect(setsLeftOf({ ...removed, undo: { ...removed.undo, kept: 0 } })).toBe(false);
    expect(setsLeftOf({ ...removed, runUserId: undefined })).toBe(false);
    expect(setsLeftOf({ ...removed, removalLeft: ['001000000000001AAA'] })).toBe(false);
  });
});

describe('ForgeRunRemovalPlan', () => {
  it('counts the records of each object, one or several', () => {
    render(
      <ForgeRunRemovalPlan
        plan={[
          { objectApiName: 'Contact', count: 2 },
          { objectApiName: 'Account', count: 1 },
        ]}
        linked={0}
      />,
    );

    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Contact: 2 records', 'Account: 1 record']);
    // No linked record, nothing said about them.
    expect(screen.queryByTestId('forge-removal-linked')).toBeNull();
  });

  it('counts the files a run created as files, one or several, and records as records', () => {
    render(
      <ForgeRunRemovalPlan
        plan={[
          { objectApiName: 'ContentDocument', count: 1 },
          { objectApiName: 'Attachment', count: 2 },
          { objectApiName: 'Account', count: 1 },
        ]}
        linked={0}
      />,
    );

    expect(
      within(screen.getByTestId('forge-removal-plan'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['ContentDocument: 1 file', 'Attachment: 2 files', 'Account: 1 record']);
  });

  it('says the lines the platform copied go too, for a plan with a quote and its lines', () => {
    const { rerender } = render(
      <ForgeRunRemovalPlan
        plan={[
          { objectApiName: 'QuoteLineItem', count: 2 },
          { objectApiName: 'Quote', count: 1 },
        ]}
        linked={0}
      />,
    );
    expect(screen.getByTestId('forge-removal-quote-copies').textContent).toBe(
      'The lines the platform copied between a quote the run synced and its opportunity are deleted too: they are read as the removal begins, and counted apart in its result.',
    );

    rerender(
      <ForgeRunRemovalPlan
        plan={[
          { objectApiName: 'OpportunityLineItem', count: 2 },
          { objectApiName: 'Quote', count: 1 },
        ]}
        linked={0}
      />,
    );
    expect(screen.getByTestId('forge-removal-quote-copies')).toBeDefined();
  });

  it('says nothing of copies for a plan without a quote, or without its lines', () => {
    const { rerender } = render(
      <ForgeRunRemovalPlan plan={[{ objectApiName: 'Quote', count: 1 }]} linked={0} />,
    );
    expect(screen.queryByTestId('forge-removal-quote-copies')).toBeNull();

    rerender(
      <ForgeRunRemovalPlan plan={[{ objectApiName: 'QuoteLineItem', count: 2 }]} linked={0} />,
    );
    expect(screen.queryByTestId('forge-removal-quote-copies')).toBeNull();

    rerender(
      <ForgeRunRemovalPlan
        plan={[
          { objectApiName: 'QuoteLineItem', count: 0 },
          { objectApiName: 'Quote', count: 1 },
        ]}
        linked={0}
      />,
    );
    expect(screen.queryByTestId('forge-removal-quote-copies')).toBeNull();
  });

  it('says the linked records are kept', () => {
    render(<ForgeRunRemovalPlan plan={[{ objectApiName: 'Account', count: 1 }]} linked={3} />);

    expect(screen.getByTestId('forge-removal-linked').textContent).toBe(
      '3 linked records are kept.',
    );
  });

  it('says which removal left the records it names, when one did', () => {
    const { rerender } = render(
      <ForgeRunRemovalPlan plan={[{ objectApiName: 'Order', count: 2 }]} linked={0} />,
    );
    expect(screen.queryByTestId('forge-removal-left-by')).toBeNull();

    rerender(
      <ForgeRunRemovalPlan
        plan={[{ objectApiName: 'Order', count: 2 }]}
        linked={0}
        leftBy="2026-09-29 15:51"
      />,
    );
    expect(screen.getByTestId('forge-removal-left-by').textContent).toBe(
      'The removal of 2026-09-29 15:51 left these records:',
    );
  });
});

describe('ForgeRunRemovalResult', () => {
  // Its sweep looks at 300 objects at most over a window as long as the run:
  // off unless asked, and what it would have taken is said to stay.
  it('says what the removal of a clone of the whole org without its sweep leaves in the org', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'success',
          objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 3 })],
          wholeOrgNotSwept: true,
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-whole-org-not-swept').textContent).toBe(
      'This run cloned the whole org, and its removal ran without Sweep first: what the target’s flows and triggers created during the run’s hours is not among its records, was not looked for, and stays in DEV-SANDBOX.',
    );
  });

  it('says nothing of a sweep not asked of any other run', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'success',
          objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 3 })],
        })}
      />,
    );

    expect(screen.queryByTestId('forge-removal-whole-org-not-swept')).toBeNull();
  });

  describe('a removal its sweep made partial', () => {
    const sweep = {
      status: 'failure' as const,
      objects: [],
      unread: [],
      handWork: [],
    };

    it("says the run's records went, and that the sweep left what it was asked to take", () => {
      render(
        <ForgeRunRemovalResult
          org="DEV-SANDBOX"
          result={result({
            status: 'partial',
            objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 3 })],
            sweep,
          })}
        />,
      );

      const title = screen.getAllByRole('heading')[0];
      expect(title?.textContent).toBe(
        'No record this run created is left in DEV-SANDBOX, but the sweep did not delete all it was asked to, as listed below.',
      );
      expect(title?.className).toContain('text-status-warning');
    });

    it('blames no sweep that took all it was asked to, the removal partial for what it could not give back', () => {
      // A Sync removal whose every record went, its sweep a success, ends
      // partial for a value it could not give back, listed under it: the
      // title said the sweep had left something.
      render(
        <ForgeRunRemovalResult
          org="DEV-SANDBOX"
          result={result({
            status: 'partial',
            objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 3 })],
            sweep: { ...sweep, status: 'success' },
          })}
        />,
      );

      expect(screen.getAllByRole('heading')[0]?.textContent).toBe(
        'Records this run created were deleted from DEV-SANDBOX; the others stay, as listed.',
      );
    });

    it('says a partial removal as ever when records of the run stay too', () => {
      render(
        <ForgeRunRemovalResult
          org="DEV-SANDBOX"
          result={result({
            status: 'partial',
            objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 2, refused: 1 })],
            sweep,
          })}
        />,
      );

      expect(screen.getAllByRole('heading')[0]?.textContent).toBe(
        'Records this run created were deleted from DEV-SANDBOX; the others stay, as listed.',
      );
    });
  });

  it('says, per object, only the counts that are not zero', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({ objectApiName: 'Case', planned: 3, deleted: 2, alreadyGone: 1 }),
            outcome({ objectApiName: 'Contact', planned: 4, keptChanged: 3, refused: 1 }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Case').textContent).toBe(
      'Case: 2 deleted · 1 already gone',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 3 kept, changed since the run · 1 refused',
    );
  });

  it('says of the records the org alone may have dated anew that it cannot tell, never that they were changed', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({ objectApiName: 'Order', planned: 2, keptChanged: 2, keptRedated: 2 }),
            outcome({ objectApiName: 'Account', planned: 2, keptChanged: 2, keptRedated: 1 }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Order').textContent).toBe(
      'Order: 2 kept: the org dated them anew after the run, and whether someone changed them too cannot be told — ' +
        `tick “${INCLUDE_CHANGED}” to delete them`,
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 kept, changed since the run · ' +
        '1 kept: the org dated it anew after the run, and whether someone changed it too cannot be told — ' +
        `tick “${INCLUDE_CHANGED}” to delete it`,
    );
  });

  it('says apart what someone else changed while the run was still writing, and what it reads as the automation’s', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Order',
              planned: 4,
              deleted: 1,
              keptChanged: 3,
              keptChangedDuring: 2,
              redatedByAutomation: { count: 1, users: ['005000000000066AAA'] },
            }),
            outcome({
              objectApiName: 'Task',
              planned: 5,
              deleted: 5,
              redatedByAutomation: {
                count: 5,
                users: ['005000000000066AAA', '005000000000067AAA'],
                afterRun: 2,
              },
            }),
            outcome({ objectApiName: 'Account', planned: 1, keptChanged: 1, keptChangedDuring: 1 }),
          ],
          userNames: { '005000000000066AAA': 'Data Integration' },
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Order').textContent).toContain(
      'Order: 1 deleted · 1 kept, changed since the run · ' +
        '2 kept, changed by someone else while the run was still writing',
    );
    expect(screen.getByTestId('forge-removal-redated-by-automation-Order').textContent).toBe(
      '1 last changed as the run wrote by Data Integration, who changed nearly all it wrote, or ' +
        "nearly all of one object as it wrote it: read as the target's automation, and not kept for it",
    );
    expect(screen.getByTestId('forge-removal-redated-by-automation-Task').textContent).toBe(
      '5 last changed as the run wrote, or within 10 s of being created once it had ended, by ' +
        'Data Integration, 005000000000067AAA, who changed nearly all it wrote, or nearly all of ' +
        "one object as it wrote it: read as the target's automation, and not kept for it",
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 kept, changed by someone else while the run was still writing',
    );
    expect(screen.queryByTestId('forge-removal-redated-by-automation-Account')).toBeNull();
  });

  it('says how many went from under the records of the run’s other part changed since', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'success',
          objects: [
            outcome({
              objectApiName: 'OrderItem',
              planned: 4,
              deleted: 4,
              takenUnderOtherParts: { count: 2, objects: ['Order'] },
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-under-other-parts-OrderItem').textContent).toBe(
      "2 of them hung from records of the run's other part changed since, which stay without them: Order",
    );
  });

  it('says what the removal took from under the records it kept, as the run wrote it', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({ objectApiName: 'OrderItem', planned: 2, deleted: 2 }),
            outcome({
              objectApiName: 'Order',
              planned: 1,
              keptChanged: 1,
              takenUnderKept: { count: 2, objects: ['OrderItem', 'Task'] },
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-under-kept-Order').textContent).toBe(
      'Deleted all the same: 2 records the run wrote under what is kept: OrderItem, Task',
    );
    expect(screen.queryByTestId('forge-removal-under-kept-OrderItem')).toBeNull();
  });

  it.each(['load', 'replay'] as const)(
    'says those counts of a %s as its, never as a run’s',
    (subject) => {
      render(
        <ForgeRunRemovalResult
          org="DEV-SANDBOX"
          subject={subject}
          result={result({
            status: 'partial',
            objects: [
              outcome({
                objectApiName: 'Order',
                planned: 3,
                deleted: 1,
                keptChanged: 2,
                keptChangedDuring: 1,
                redatedByAutomation: { count: 1, users: ['005000000000066AAA'], afterRun: 1 },
                takenUnderKept: { count: 1, objects: ['Task'] },
              }),
            ],
          })}
        />,
      );

      const order = screen.getByTestId('forge-removal-result-Order').textContent ?? '';
      expect(order).toContain(
        `1 kept, changed since the ${subject} · 1 kept, changed by someone else while the ${subject} was still writing`,
      );
      expect(order).toContain(`1 last changed as the ${subject} wrote, or within 10 s`);
      expect(order).toContain(
        `Deleted all the same: 1 record the ${subject} wrote under what is kept: Task`,
      );
      expect(order).not.toMatch(/\bthe run\b/);
    },
  );

  it('says a record found neither in the org nor in its recycle bin is not visible, never gone', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [outcome({ objectApiName: 'Case', planned: 3, deleted: 2, notVisible: 1 })],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Case').textContent).toBe(
      'Case: 2 deleted · 1 not visible to this user (neither found nor in the recycle bin)',
    );
  });

  it('says a record not found is not visible, not out of a recycle bin that could not be read', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Case',
              planned: 3,
              deleted: 2,
              notVisible: 1,
              binUnread: true,
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Case').textContent).toBe(
      'Case: 2 deleted · 1 not visible to this user (not found, and the recycle bin could not be read)',
    );
  });

  it('names, for a removal stopped part way, what it never reached, an object it never got to too', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'cancelled',
          objects: [
            outcome({ objectApiName: 'Contact', planned: 5, deleted: 3, notReached: 2 }),
            outcome({ objectApiName: 'Account', planned: 1, notReached: 1 }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 3 deleted · 2 not reached before the cancel',
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 not reached before the cancel',
    );
  });

  it('names the objects whose records hold a kept record, or says they could not be read', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'failure',
          objects: [
            outcome({ objectApiName: 'Account', keptDependents: 2, heldBy: ['Task', 'Contact'] }),
            outcome({
              objectApiName: 'Opportunity',
              keptDependents: 1,
              reasons: ['OpportunityContactRole: INVALID_FIELD: No such column'],
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 2 kept, records of Task, Contact that stay depend on them',
    );
    const opportunity = screen.getByTestId('forge-removal-result-Opportunity');
    expect(opportunity.textContent).toContain('1 kept: what depends on it could not be read');
    expect(within(opportunity).getByRole('listitem').textContent).toBe(
      'OpportunityContactRole: INVALID_FIELD: No such column',
    );
  });

  it('sends those kept with an order the org refused to that refusal, once for the removal', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'OrderItem',
              keptDependents: 2,
              heldBy: ['Order'],
              heldByRefused: 2,
              refusedHolders: ['Order'],
            }),
            outcome({ objectApiName: 'Order', refused: 1, reasons: ['No order goes back.'] }),
            outcome({
              objectApiName: 'Product2',
              keptDependents: 1,
              heldBy: ['OrderItem'],
              heldByRefused: 1,
              refusedHolders: ['Order'],
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-refused').textContent).toBe(
      '3 records were kept, as they go with records of Order the org refused. Including what ' +
        'changed since would not delete them: settle what is said under Order, then delete again.',
    );
  });

  it('says nothing of a refusal where what stays was added since', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [outcome({ objectApiName: 'Account', keptDependents: 1, heldBy: ['Task'] })],
        })}
      />,
    );

    expect(screen.queryByTestId('forge-removal-held-by-refused')).toBeNull();
  });

  it('counts apart the records a contact holds and those whose dependents could not be read', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Account',
              keptDependents: 200,
              heldBy: ['Contact'],
              heldUnread: 199,
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-result-Account').textContent).toBe(
      'Account: 1 kept, records of Contact that stay depend on it · 199 kept: what depends on ' +
        'them could not be read',
    );
  });

  it('says under the refusal of an activated order that it is activated, and points to why', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Order',
              refused: 2,
              reasons: [
                'ENTITY_IS_LOCKED: Unable to modify activated Order: cannot delete Order, or add or remove Order Products',
                'Not set back to Draft for the delete, and still Activated: the org refused it — ' +
                  'FIELD_CUSTOM_VALIDATION_EXCEPTION: It stays active',
              ],
            }),
            outcome({
              objectApiName: 'Account',
              refused: 1,
              reasons: ['ENTITY_IS_LOCKED: the entity is locked for editing'],
            }),
          ],
        })}
      />,
    );

    const order = screen.getByTestId('forge-removal-result-Order');
    const hints = within(order).getAllByTestId('error-hint');
    expect(hints).toHaveLength(1);
    expect(hints[0].textContent).toContain('The order is activated, and no approval holds it');
    expect(hints[0].textContent).toContain('The note on the order says why');
    const account = screen.getByTestId('forge-removal-result-Account');
    expect(within(account).queryByTestId('error-hint')).toBeNull();
  });

  it('says once which objects it could not check, whichever objects had them', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({ objectApiName: 'Contact', deleted: 1, unchecked: ['ActionableListMember'] }),
            outcome({ objectApiName: 'Account', deleted: 1, unchecked: ['ActionableListMember'] }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-unchecked').textContent).toBe(
      'Not checked: records of ActionableListMember cannot be read by the record they depend on, and are deleted with it.',
    );
  });

  it('says the records of the run a call may have written, which the removal cannot reach', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={{ ...result({ objects: [outcome({ deleted: 1 })] }), mayHaveBeenWritten: 2 }}
      />,
    );

    expect(screen.getByTestId('forge-removal-unreachable').textContent).toBe(
      '2 records a call of the run may have written before its answer was lost may be in DEV-SANDBOX: no id of theirs is known, and the removal cannot reach them.',
    );
  });

  it('says which records of the same values another run may have written, and which run', () => {
    const removed = { ...result({ objects: [outcome({ deleted: 1 })] }), mayHaveBeenWritten: 30 };
    const runs = [
      { action: 'forge_execute', from: '2026-10-20T10:02:00.000Z', to: '2026-10-20T10:04:00.000Z' },
    ];
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={{ ...removed, callsBeside: [{ objectApiName: 'Contact', count: 30, runs }] }}
      />,
    );

    const said = screen.getByTestId('forge-removal-calls-beside-Contact').textContent;
    expect(said).toMatch(
      /^Contact: 30 records in DEV-SANDBOX hold the values of rows the lost call sent, and another run of this machine may have written them: .*, from .* to .*\. They are left, as nothing in DEV-SANDBOX tells whose they are\.$/,
    );

    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" result={removed} />);
    expect(screen.queryByTestId('forge-removal-calls-beside-Contact')).toBeNull();
  });

  it('says nothing of records out of reach when every call of the run was answered', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ objects: [outcome({ deleted: 1 })] })}
      />,
    );

    expect(screen.queryByTestId('forge-removal-unreachable')).toBeNull();
    expect(screen.queryByTestId('forge-removal-not-journaled')).toBeNull();
    expect(screen.queryByTestId('forge-removal-calls-not-looked-for')).toBeNull();
  });

  it('says why some were never looked for: an upsert its journal does not keep, calls left after an earlier removal', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={{
          ...result({ objects: [outcome({ deleted: 1 })] }),
          mayHaveBeenWritten: 3,
          notLookedFor: { notJournaled: 2, callsAfterRemoval: 1 },
        }}
      />,
    );

    expect(screen.getByTestId('forge-removal-not-journaled').textContent).toBe(
      "2 of them went in an upsert, whose calls the run's journal does not keep: they were not looked for in DEV-SANDBOX.",
    );
    expect(screen.getByTestId('forge-removal-calls-not-looked-for').textContent).toBe(
      "1 insert call this run had under way when it stopped was not looked for in DEV-SANDBOX: such calls are looked for before a run's first removal only, and whatever it may have written stays there.",
    );
  });

  it('opens the list that names what a call may have written, and says where to look when no list can', () => {
    const onListCalls = vi.fn();
    const lost = { ...result({ objects: [outcome({ deleted: 1 })] }), mayHaveBeenWritten: 3 };
    const { rerender } = render(
      <ForgeRunRemovalResult org="DEV-SANDBOX" result={lost} onListCalls={onListCalls} />,
    );

    expect(screen.getByTestId('forge-removal-calls-way').textContent).toContain(
      "The list of the sweep names, by Id and name, what this run's user created on those objects " +
        "then and nothing ties to the run: delete in DEV-SANDBOX those that are the run's.",
    );
    fireEvent.click(screen.getByTestId('forge-removal-list-calls'));
    expect(onListCalls).toHaveBeenCalledTimes(1);

    // The plan kept of an older run: no sweep lists for it.
    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" result={lost} />);
    expect(screen.queryByTestId('forge-removal-list-calls')).toBeNull();
    expect(screen.getByTestId('forge-removal-calls-way').textContent).toContain(
      'To find them in DEV-SANDBOX, filter a list view or a report',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ objects: [outcome({ deleted: 1 })] })}
        onListCalls={onListCalls}
      />,
    );
    expect(screen.queryByTestId('forge-removal-calls-way')).toBeNull();
  });

  it('says nothing of checks when every relationship was read', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ objects: [outcome({ deleted: 1 })] })}
      />,
    );

    expect(screen.queryByTestId('forge-removal-unchecked')).toBeNull();
  });

  it('opens with how the removal ended, in the org it removed from', () => {
    const { rerender } = render(
      <ForgeRunRemovalResult org="DEV-SANDBOX" result={result({ status: 'success' })} />,
    );
    expect(screen.getByRole('heading').textContent).toBe(
      'No record this run created is left in DEV-SANDBOX.',
    );

    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" result={result({ status: 'cancelled' })} />);
    expect(screen.getByRole('heading').textContent).toBe(
      'Stopped before the end: what was done by then is listed, and the rest is still in DEV-SANDBOX.',
    );
  });

  it('says, of a run stopped and taken up, that the other part holds what was kept, and how it goes', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Opportunity',
              planned: 1,
              keptDependents: 1,
              heldBy: ['OpportunityLineItem', 'Quote'],
            }),
          ],
          heldByOtherParts: [
            { forgeId: 'forge-resumed', objects: ['OpportunityLineItem', 'Quote'] },
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-other-parts').textContent).toBe(
      'This run went in two parts, the second taking up or retrying the first: records of OpportunityLineItem, Quote ' +
        "the other part wrote hold what was kept. Delete that part's records first, then this one again; " +
        'there is no need to include what changed.',
    );
    expect(screen.queryByTestId('forge-removal-other-parts-left')).toBeNull();
  });

  it('says what an earlier removal of the other part left, which that part takes asked again', () => {
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ otherPartsLeft: [{ forgeId: 'forge-cut', records: 2 }] })}
      />,
    );
    expect(screen.getByTestId('forge-removal-other-parts-left').textContent).toBe(
      'This run went in two parts, the second taking up or retrying the first: an earlier ' +
        'removal of the other part left 2 records in DEV-SANDBOX, which records of this one may ' +
        'have held. Run its removal again to delete them.',
    );
    expect(screen.queryByTestId('forge-removal-held-by-other-parts')).toBeNull();

    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" result={result({})} />);
    expect(screen.queryByTestId('forge-removal-other-parts-left')).toBeNull();
  });

  it('says what the other part still holds, unless what it holds back is said already', () => {
    const otherPartsNotRemoved = [{ forgeId: 'forge-cut', records: 1 }];
    const { rerender } = render(
      <ForgeRunRemovalResult org="DEV-SANDBOX" result={result({ otherPartsNotRemoved })} />,
    );
    expect(screen.getByTestId('forge-removal-other-parts-not-removed').textContent).toBe(
      'This run went in parts, one taking up or retrying another: the others still hold 1 record ' +
        'in DEV-SANDBOX. Delete it from the part that wrote it, on its own line in the history.',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          otherPartsNotRemoved,
          heldByOtherParts: [{ forgeId: 'forge-cut', objects: ['Quote'] }],
        })}
      />,
    );
    expect(screen.queryByTestId('forge-removal-other-parts-not-removed')).toBeNull();
    expect(screen.getByTestId('forge-removal-held-by-other-parts')).toBeDefined();
  });

  it('says a removal of what an earlier one left picked up where that one left off', () => {
    const { rerender } = render(
      <ForgeRunRemovalResult org="DEV-SANDBOX" result={result({ status: 'success' })} />,
    );
    expect(screen.queryByTestId('forge-removal-result-left-by')).toBeNull();

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ status: 'success', leftBy: '2026-09-29T15:51:27.295Z' })}
      />,
    );
    expect(screen.getByTestId('forge-removal-result-left-by').textContent).toMatch(
      /^Picked up where the removal of 2026-09-(?:29|30) \d\d:\d\d left off\.$/,
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({ status: 'success', leftBy: 'not a date' })}
      />,
    );
    expect(screen.getByTestId('forge-removal-result-left-by').textContent).toBe(
      'Picked up where the removal of unknown left off.',
    );
  });
});

describe('ForgeRunRemovalResult in another language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says in French why records stay, the org’s own words as they came', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(
      <ForgeRunRemovalResult
        org="Maple UAT"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Order',
              planned: 3,
              deleted: 1,
              refused: 2,
              reasons: [
                'Refused at first, sent again once the rest had gone: 1 deleted, 2 refused again.',
                'Not set back to Draft for the delete, and still Activated: the org refused it — ' +
                  'FIELD_CUSTOM_VALIDATION_EXCEPTION: It stays active',
                'DELETE_FAILED: a Case still names it in AccountId',
              ],
            }),
          ],
        })}
      />,
    );

    const reasons = within(screen.getByTestId('forge-removal-result-Order')).getAllByRole(
      'listitem',
    );
    expect(reasons.map((reason) => reason.textContent)).toEqual([
      "Refusés d'abord, renvoyés une fois le reste supprimé : 1 supprimé et 2 encore refusés.",
      "Pas repassé à Draft pour la suppression, et toujours Activated : l'org l'a refusé — " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: It stays active',
      'DELETE_FAILED: a Case still names it in AccountId',
    ]);
  });
});

describe('ForgeRunRemovalResult of what the automation made', () => {
  /** A removal that kept an opportunity and two contacts for what hung under them. */
  const HELD = result({
    status: 'partial',
    objects: [
      outcome({
        objectApiName: 'Opportunity',
        keptDependents: 1,
        heldBy: ['Task'],
        heldByAutomation: 1,
        automationHolders: ['Task'],
      }),
      outcome({
        objectApiName: 'Contact',
        keptDependents: 2,
        heldBy: ['Task', 'FeedItem'],
        heldByAutomation: 2,
        automationHolders: ['Task', 'FeedItem'],
      }),
    ],
  });

  it('names what the automation likely made, once each, and how many of the run’s it held', () => {
    render(<ForgeRunRemovalResult result={HELD} org="DEV-SANDBOX" />);

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "3 records of this run were kept for records created under them during the run, as its user, likely by the target's automation: Task, FeedItem.",
    );
  });

  it('says records created after the run’s last write were made by its automation or by hand, as the command line does', () => {
    // A holder the org dated after the run's last write, within a minute of
    // its record, was said created during the run, likely by the automation:
    // the command line has said "by the target's automation or by hand" of it
    // since it told them apart.
    render(
      <ForgeRunRemovalResult
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Contact',
              keptDependents: 2,
              heldBy: ['OpportunityContactRole'],
              heldByAutomation: 2,
              heldByAutomationAfterRun: 2,
              automationHolders: ['OpportunityContactRole'],
            }),
          ],
        })}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "2 records of this run were kept for records created under them as its user after the run's last write, within a minute of them, by the target's automation or by hand: OpportunityContactRole.",
    );
  });

  it('says which of them were held by records created after the run’s last write, when only some were', () => {
    render(
      <ForgeRunRemovalResult
        result={{
          ...HELD,
          objects: HELD.objects.map((object) =>
            object.objectApiName === 'Contact'
              ? { ...object, heldByAutomationAfterRun: 1 }
              : object,
          ),
        }}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "3 records of this run were kept for records created under them as its user during the run or, under 1 of them, after the run's last write, within a minute of them, by the target's automation or by hand: Task, FeedItem.",
    );
  });

  it('says it of a load whose holders came after its last write in a load’s words', () => {
    render(
      <ForgeRunRemovalResult
        result={{
          ...HELD,
          objects: HELD.objects.map((object) => ({
            ...object,
            heldByAutomationAfterRun: object.heldByAutomation,
          })),
        }}
        org="DEV-SANDBOX"
        subject="load"
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "3 records of this load were kept for records created under them as its user after the load's last write, within a minute of them, by the target's automation or by hand: Task, FeedItem.",
    );
  });

  it('proposes the sweep, and says what it leaves that a rewind takes back', () => {
    const onTakeBackMade = vi.fn();
    render(
      <ForgeRunRemovalResult result={HELD} org="DEV-SANDBOX" onTakeBackMade={onTakeBackMade} />,
    );

    const button = screen.getByTestId('forge-removal-take-back-made');
    expect(button.textContent).toBe(
      "Delete what the target's automation made for this run, then retry the removal",
    );
    fireEvent.click(button);
    expect(onTakeBackMade).toHaveBeenCalledOnce();
    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain(
      'only a rewind to a checkpoint undoes that',
    );
  });

  it('names them without a button where no removal can follow', () => {
    render(<ForgeRunRemovalResult result={HELD} org="DEV-SANDBOX" />);

    expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
  });

  it('says nothing of the automation for records held by others, or by nothing it made', () => {
    render(
      <ForgeRunRemovalResult
        result={result({
          status: 'partial',
          objects: [
            outcome({ objectApiName: 'Contact', keptDependents: 1, heldBy: ['Case'] }),
            outcome({ objectApiName: 'Account', deleted: 1, heldByAutomation: 0 }),
          ],
        })}
        org="DEV-SANDBOX"
        onTakeBackMade={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('forge-removal-held-by-automation')).toBeNull();
    expect(screen.queryByTestId('forge-removal-take-back-made')).toBeNull();
  });

  it('says a sweep that was asked left them, and its list says why', () => {
    render(
      <ForgeRunRemovalResult
        result={{
          ...HELD,
          sweep: { status: 'success', objects: [], unread: [], handWork: [] },
        }}
        org="DEV-SANDBOX"
        onTakeBackMade={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-removal-held-sweep-left').textContent).toBe(
      'The sweep left them: its list says why, and what came late can be asked for.',
    );
  });

  it('says it of a load in a load’s words', () => {
    render(
      <ForgeRunRemovalResult
        result={HELD}
        org="DEV-SANDBOX"
        subject="load"
        onTakeBackMade={vi.fn()}
      />,
    );

    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toContain(
      '3 records of this load were kept for records created under them during the load',
    );
    expect(screen.getByTestId('forge-removal-take-back-made').textContent).toBe(
      "Delete what the target's automation made for this load, then retry the removal",
    );
  });

  it('says nothing of it for a rewind, whose records are what was added since a checkpoint', () => {
    render(
      <ForgeRunRemovalResult
        result={HELD}
        org="DEV-SANDBOX"
        subject="rewind"
        onTakeBackMade={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('forge-removal-held-by-automation')).toBeNull();
  });
});

describe('ForgeRunRemovalResult of the lines the platform copied', () => {
  it('names them beside what it deleted: a plan of 2 lines ended in 4 deleted', () => {
    render(
      <ForgeRunRemovalResult
        result={result({
          objects: [
            outcome({
              objectApiName: 'QuoteLineItem',
              planned: 4,
              deleted: 4,
              platformCopies: 2,
            }),
          ],
        })}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-result-QuoteLineItem').textContent).toBe(
      'QuoteLineItem: 4 deleted · 2 the platform copied between the quote the run synced and its opportunity',
    );
  });

  it("names the duplicate record sets the target’s rules made of the run's records as theirs", () => {
    // Live (GC17 D5), two such sets stayed, empty, once the run was taken back.
    render(
      <ForgeRunRemovalResult
        result={result({
          objects: [
            outcome({
              objectApiName: 'DuplicateRecordSet',
              planned: 2,
              deleted: 2,
              platformCopies: 2,
            }),
          ],
        })}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-result-DuplicateRecordSet').textContent).toBe(
      "DuplicateRecordSet: 2 deleted · 2 the target's duplicate rules made of the run's records",
    );
  });

  it('says nothing of copies when there were none', () => {
    render(
      <ForgeRunRemovalResult
        result={result({
          objects: [outcome({ objectApiName: 'QuoteLineItem', planned: 2, deleted: 2 })],
        })}
        org="DEV-SANDBOX"
      />,
    );

    expect(screen.getByTestId('forge-removal-result-QuoteLineItem').textContent).toBe(
      'QuoteLineItem: 2 deleted',
    );
  });
});

describe('ForgeRunRemovalResult of a Frozen load', () => {
  it('says what the load created, and what changed since the load', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="load"
        result={result({
          status: 'partial',
          objects: [outcome({ objectApiName: 'Contact', deleted: 1, keptChanged: 2 })],
        })}
      />,
    );

    expect(screen.getByRole('heading').textContent).toBe(
      'Records this load created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Contact').textContent).toBe(
      'Contact: 1 deleted · 2 kept, changed since the load',
    );
  });

  it('names the files attached to the records it deleted that stay in the org, which the load did not create', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="load"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Order',
              deleted: 2,
              filesLeft: { count: 2, names: ['Confirmation-0001.pdf', 'Confirmation-0002.pdf'] },
            }),
            outcome({ objectApiName: 'Contact', deleted: 1 }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-files-Order').textContent).toBe(
      '2 files attached to them stay in DEV-SANDBOX, as the load did not create them: Confirmation-0001.pdf, Confirmation-0002.pdf',
    );
    expect(screen.queryByTestId('forge-removal-files-Contact')).toBeNull();
  });

  it('says what a removal including changes took along that the load never wrote', () => {
    // Run for real, the contact made by hand under an account of the load
    // went with the account, and the result counted the load's four contacts.
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="load"
        result={result({
          objects: [
            outcome({ objectApiName: 'Contact', deleted: 4 }),
            outcome({
              objectApiName: 'Account',
              deleted: 2,
              tookAlong: { count: 1, objects: ['Contact'] },
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-took-along-Account').textContent).toBe(
      "Also deleted 1 record that was not the load's, added or changed since it: Contact",
    );
    expect(screen.queryByTestId('forge-removal-took-along-Contact')).toBeNull();

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Account',
              deleted: 1,
              tookAlong: { count: 2, objects: ['Contact', 'Task'] },
            }),
          ],
        })}
      />,
    );
    expect(screen.getByTestId('forge-removal-took-along-Account').textContent).toBe(
      "Also deleted 2 records that were not the run's, added or changed since it: Contact, Task",
    );
  });

  it('says what a removal took along that came with the records it took back, written by none of them', () => {
    // Live (GC15 C2), the contact a trigger made with an account of the load
    // went with the account, and only the member added to it since was named.
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="load"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Account',
              deleted: 2,
              tookAlong: { count: 1, objects: ['CampaignMember'] },
              cameAlong: { count: 1, objects: ['Contact'] },
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-came-along-Account').textContent).toBe(
      'Also deleted 1 record the load did not write that came with its records, made as it wrote: Contact',
    );
    expect(screen.getByTestId('forge-removal-took-along-Account').textContent).toContain(
      'CampaignMember',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Contact',
              deleted: 1,
              cameAlong: { count: 2, objects: ['OpportunityContactRole'] },
            }),
          ],
        })}
      />,
    );
    expect(screen.getByTestId('forge-removal-came-along-Contact').textContent).toBe(
      'Also deleted 2 records the run did not write that came with its records, made as it wrote: OpportunityContactRole',
    );
    expect(screen.queryByTestId('forge-removal-took-along-Contact')).toBeNull();
  });

  it('says what the other part of a run wrote under the records it took back, gone with them', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Order',
              deleted: 1,
              tookOfOtherParts: { count: 2, objects: ['OrderItem'] },
            }),
          ],
        })}
      />,
    );

    expect(screen.getByTestId('forge-removal-took-of-other-parts-Order').textContent).toBe(
      'Also deleted 2 records another part of this run wrote under them, which the org deletes only with them: OrderItem',
    );
    expect(screen.queryByTestId('forge-removal-took-along-Order')).toBeNull();
  });
});

describe('ForgeRunRemovalResult of a checkpoint replay', () => {
  // A replay goes through the Frozen load, and its removal through a load's:
  // its result said "this load" of records nobody had loaded.
  it('says what the replay created was removed, or what stays of it, in a replay’s words', () => {
    const { rerender } = render(
      <ForgeRunRemovalResult org="DEV-SANDBOX" subject="replay" result={result({})} />,
    );
    expect(screen.getByRole('heading').textContent).toBe(
      'No record this replay created is left in DEV-SANDBOX.',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="replay"
        result={result({ status: 'failure' })}
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe(
      'No record this replay created was deleted from DEV-SANDBOX.',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="replay"
        result={result({
          status: 'partial',
          objects: [
            outcome({
              objectApiName: 'Account',
              deleted: 2,
              keptChanged: 1,
              tookAlong: { count: 1, objects: ['CampaignMember'] },
              cameAlong: { count: 2, objects: ['Contact'] },
              filesLeft: { count: 1, names: ['Contract.pdf'] },
            }),
          ],
        })}
      />,
    );
    expect(screen.getByRole('heading').textContent).toBe(
      'Records this replay created were deleted from DEV-SANDBOX; the others stay, as listed.',
    );
    expect(screen.getByTestId('forge-removal-result-Account').textContent).toContain(
      'Account: 2 deleted · 1 kept, changed since the replay',
    );
    expect(screen.getByTestId('forge-removal-took-along-Account').textContent).toBe(
      "Also deleted 1 record that was not the replay's, added or changed since it: CampaignMember",
    );
    expect(screen.getByTestId('forge-removal-came-along-Account').textContent).toBe(
      'Also deleted 2 records the replay did not write that came with its records, made as it wrote: Contact',
    );
    expect(screen.getByTestId('forge-removal-files-Account').textContent).toBe(
      '1 file attached to them stays in DEV-SANDBOX, as the replay did not create it: Contract.pdf',
    );
  });

  it('says a removal its sweep alone left partial in a replay’s words', () => {
    render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="replay"
        result={result({
          status: 'partial',
          objects: [outcome({ objectApiName: 'Account', deleted: 2 })],
          sweep: {
            status: 'partial',
            objects: [],
            unread: [{ objectApiName: 'Task', reason: 'refused' }],
            handWork: [],
          },
        })}
      />,
    );
    expect(screen.getAllByRole('heading')[0].textContent).toBe(
      'No record this replay created is left in DEV-SANDBOX, but the sweep did not delete all it was asked to, as listed below.',
    );
  });

  it('names what the other org’s automation held of it, and offers its sweep, as a replay’s', () => {
    const held = (after: number) =>
      result({
        status: 'partial',
        objects: [
          outcome({
            objectApiName: 'Contact',
            keptDependents: 2,
            heldBy: ['Task'],
            heldByAutomation: 2,
            heldByAutomationAfterRun: after,
            automationHolders: ['Task'],
          }),
        ],
      });
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        subject="replay"
        result={held(0)}
        onTakeBackMade={vi.fn()}
      />,
    );
    const said = screen.getByTestId('forge-removal-held-by-automation').textContent;
    expect(said).toContain(
      "2 records of this replay were kept for records created under them during the replay, as its user, likely by the target's automation: Task.",
    );
    expect(said).toContain(
      "It deletes what is tied to this replay's records. What the automation changed on records that were there before stays: only a rewind to a checkpoint undoes that.",
    );
    expect(screen.getByTestId('forge-removal-take-back-made').textContent).toBe(
      "Delete what the target's automation made for this replay, then retry the removal",
    );

    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" subject="replay" result={held(2)} />);
    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "2 records of this replay were kept for records created under them as its user after the replay's last write, within a minute of them, by the target's automation or by hand: Task.",
    );

    rerender(<ForgeRunRemovalResult org="DEV-SANDBOX" subject="replay" result={held(1)} />);
    expect(screen.getByTestId('forge-removal-held-by-automation').textContent).toBe(
      "2 records of this replay were kept for records created under them as its user during the replay or, under 1 of them, after the replay's last write, within a minute of them, by the target's automation or by hand: Task.",
    );
  });
});

describe('ForgeRunRemovalResult of the files a run did not create', () => {
  it('names one file, and says more are left than it names', () => {
    const { rerender } = render(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Case',
              deleted: 1,
              filesLeft: { count: 1, names: ['Photo.png'] },
            }),
          ],
        })}
      />,
    );
    expect(screen.getByTestId('forge-removal-files-Case').textContent).toBe(
      '1 file attached to them stays in DEV-SANDBOX, as the run did not create it: Photo.png',
    );

    rerender(
      <ForgeRunRemovalResult
        org="DEV-SANDBOX"
        result={result({
          objects: [
            outcome({
              objectApiName: 'Case',
              deleted: 7,
              filesLeft: { count: 7, names: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'] },
            }),
          ],
        })}
      />,
    );
    expect(screen.getByTestId('forge-removal-files-Case').textContent).toBe(
      '7 files attached to them stay in DEV-SANDBOX, as the run did not create them: a.png, b.png, c.png, d.png, e.png, …',
    );
  });
});

describe('ForgeRunRemovalMark', () => {
  it('says when the records were removed, and what became of them', () => {
    render(
      <ForgeRunRemovalMark
        date="2026-09-23 12:00"
        mark={{ removedAt: '', deleted: 5, alreadyGone: 1, kept: 0, refused: 2 }}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toBe(
      'Records deleted on 2026-09-23 12:00: 5 deleted · 1 already gone · 2 refused',
    );
  });

  it('says how many records the last removal did not reach, once it was cancelled', () => {
    render(
      <ForgeRunRemovalMark
        date="2026-09-30 09:10"
        mark={{ removedAt: '', deleted: 6, alreadyGone: 0, kept: 0, refused: 0, notReached: 3 }}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toBe(
      'Records deleted on 2026-09-30 09:10: 6 deleted · 3 not reached before the cancel',
    );
  });

  it('says how many records the last removal could not see', () => {
    render(
      <ForgeRunRemovalMark
        date="2026-09-30 09:10"
        mark={{ removedAt: '', deleted: 2, alreadyGone: 0, kept: 0, refused: 0, notVisible: 2 }}
      />,
    );

    expect(screen.getByTestId('forge-removal-mark').textContent).toBe(
      'Records deleted on 2026-09-30 09:10: 2 deleted · 2 not visible to this user (neither found nor in the recycle bin)',
    );
  });
});
