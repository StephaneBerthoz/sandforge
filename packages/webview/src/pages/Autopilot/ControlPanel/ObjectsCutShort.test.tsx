import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../../i18n';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { ObjectsCutShort, type ObjectsCutShortProps } from './ObjectsCutShort';

const LIMIT = 'LIMIT_EXCEEDED: too many requests';

/** The lines it says of `objects`, in an org of the graph's records. */
function linesOf(props: Omit<ObjectsCutShortProps, 'org'>): Array<string | null> {
  const { unmount } = render(<ObjectsCutShort org="DEV" {...props} />);
  const lines = [...screen.getByTestId('control-objects-cut-short').querySelectorAll('p')].map(
    (line) => line.textContent,
  );
  unmount();
  return lines;
}

/** A graph of these objects, with the records each has in the target. */
function wrote(counts: Record<string, number>): void {
  useAutopilotStore.setState({
    graph: {
      nodes: Object.entries(counts).map(([objectApiName, successCount]) => ({
        objectApiName,
        successCount,
      })),
    } as never,
  });
}

afterEach(() => useAutopilotStore.getState().reset());

describe('<ObjectsCutShort>', () => {
  it('says why each object was cut short, what is in the target of every object, and what was not written', () => {
    wrote({ Account: 1200, Task: 0, EmailMessage: 2 });

    expect(
      linesOf({
        objects: [
          { objectApiName: 'Task', reason: LIMIT, notSent: 3 },
          { objectApiName: 'EmailMessage', reason: LIMIT, notSent: 1 },
        ],
      }),
    ).toEqual([
      `The copy of Task was cut short: ${LIMIT}`,
      `The copy of EmailMessage was cut short: ${LIMIT}`,
      'Written to DEV, and still there: Account (1,200) and EmailMessage (2).',
      'Not written: Task (3) and EmailMessage (1).',
    ]);
  });

  it('says apart the records of a call no answer came for, never as records that stayed out', () => {
    wrote({ Account: 0 });

    expect(
      linesOf({ objects: [{ objectApiName: 'Account', reason: 'ETIMEDOUT', unanswered: 3 }] }),
    ).toEqual([
      'The copy of Account was cut short: ETIMEDOUT',
      'The org never answered a call with records of Account: what it wrote of them is not known.',
    ]);
  });

  it('leaves to the lines of a run stopped, or that died, what those say already', () => {
    wrote({ Account: 4 });
    const objects = [{ objectApiName: 'Contact', reason: LIMIT, notSent: 2, unanswered: 1 }];

    expect(linesOf({ objects, saidOfTheRun: 'stopped' })).toEqual([
      `The copy of Contact was cut short: ${LIMIT}`,
      'Written to DEV, and still there: Account (4).',
      'Not written: Contact (2).',
    ]);
    expect(linesOf({ objects, saidOfTheRun: 'died' })).toEqual([
      `The copy of Contact was cut short: ${LIMIT}`,
      'Not written: Contact (2).',
    ]);
  });
});
