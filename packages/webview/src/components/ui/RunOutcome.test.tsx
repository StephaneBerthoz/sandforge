import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import '../../i18n';
import { keyboardOn } from '../../test/keyboardFocus';
import { actStarted } from '../../hooks/useOutcomeFocus';
import {
  RunOutcome,
  runDrawnAsFailed,
  runOutcomeOf,
  type RunOutcomeFacts,
  type RunOutcomeKind,
} from './RunOutcome';

/** A run that wrote what it set out to, with nothing left out. */
const DONE: RunOutcomeFacts = {
  status: 'success',
  stopped: false,
  simulation: false,
  written: 8,
  shortfalls: 0,
};

describe('runOutcomeOf', () => {
  it('calls done a run whose status is a success and that is short of nothing', () => {
    expect(runOutcomeOf(DONE)).toBe('done');
  });

  it('calls short a success that left something out its status does not count', () => {
    // A read stopped at a bound leaves the status a success.
    expect(runOutcomeOf({ ...DONE, shortfalls: 1 })).toBe('short');
  });

  it('calls short a partial or failed run that wrote records, and one a cancel stopped', () => {
    expect(runOutcomeOf({ ...DONE, status: 'partial' })).toBe('short');
    expect(runOutcomeOf({ ...DONE, status: 'failure' })).toBe('short');
    expect(runOutcomeOf({ ...DONE, stopped: true })).toBe('short');
  });

  it('calls nothing a run that wrote no record, whatever its status', () => {
    expect(runOutcomeOf({ ...DONE, written: 0 })).toBe('nothing');
    expect(runOutcomeOf({ ...DONE, written: 0, status: 'failure' })).toBe('nothing');
  });

  it('calls a simulation a simulation, whatever it counted', () => {
    expect(runOutcomeOf({ ...DONE, simulation: true })).toBe('simulation');
  });
});

describe('runDrawnAsFailed', () => {
  it('draws as failed a run whose status is no success, or that failed a record', () => {
    expect(runDrawnAsFailed({ status: 'failure', cancelled: false, failedRecords: 0 })).toBe(true);
    // Partial for a record it linked to one already in the target.
    expect(runDrawnAsFailed({ status: 'partial', cancelled: false, failedRecords: 3 })).toBe(true);
    expect(runDrawnAsFailed({ status: 'partial', cancelled: false, failedRecords: 0 })).toBe(true);
    expect(runDrawnAsFailed({ status: 'success', cancelled: false, failedRecords: 1 })).toBe(true);
  });

  it('draws quietly a success that failed nothing, and a run a cancel stopped before it failed a record', () => {
    expect(runDrawnAsFailed({ status: 'success', cancelled: false, failedRecords: 0 })).toBe(false);
    expect(runDrawnAsFailed({ status: 'partial', cancelled: true, failedRecords: 0 })).toBe(false);
    expect(runDrawnAsFailed({ status: 'partial', cancelled: true, failedRecords: 2 })).toBe(true);
  });
});

describe('RunOutcome', () => {
  /** Every slot filled, each marked by a test id. */
  function renderAll(kind: RunOutcomeKind) {
    return render(
      <RunOutcome
        kind={kind}
        sentence="Copied 6 of 8 records into QASandbox."
        lines={<p data-testid="line">2 fields went in empty.</p>}
        refusals={<div data-testid="refusals">Contact: 2 refused</div>}
        primary={<button type="button">Open the Account cloned in QASandbox</button>}
        next={<div data-testid="next">Verify</div>}
        detail={<div data-testid="in-detail">Id mapping</div>}
        testId="outcome"
      >
        <table data-testid="table" />
      </RunOutcome>,
    );
  }

  it('says the run in one heading, then the refusals, the one action, the next steps, the table and the detail, in that order', () => {
    renderAll('short');
    const heading = screen.getByRole('heading', { level: 2 });
    expect(heading.textContent).toBe('Copied 6 of 8 records into QASandbox.');
    const order = ['outcome-sentence', 'line', 'refusals', 'outcome-primary', 'next', 'table'].map(
      (id) => screen.getByTestId(id),
    );
    for (let at = 1; at < order.length; at += 1) {
      expect(
        order[at - 1].compareDocumentPosition(order[at]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(
      screen.getByTestId('table').compareDocumentPosition(screen.getByTestId('outcome-detail')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('folds the detail, closed, under its own words', () => {
    renderAll('short');
    const detail = screen.getByTestId('outcome-detail') as HTMLDetailsElement;
    expect(detail.tagName).toBe('DETAILS');
    expect(detail.open).toBe(false);
    expect(detail.querySelector('summary')?.textContent).toBe('What the run did, in detail');
    expect(detail.contains(screen.getByTestId('in-detail'))).toBe(true);
  });

  it('keeps the lines of what the run is short of out of the fold, under the sentence', () => {
    renderAll('short');
    expect(screen.getByTestId('outcome-header').contains(screen.getByTestId('line'))).toBe(true);
    expect(screen.getByTestId('outcome-detail').contains(screen.getByTestId('line'))).toBe(false);
  });

  it('draws the success colour for a run that is done, and for no other', () => {
    for (const kind of ['done', 'short', 'nothing', 'simulation'] as const) {
      const { unmount } = render(<RunOutcome kind={kind} sentence="Said." testId="outcome" />);
      const header = screen.getByTestId('outcome-header');
      const success = header.innerHTML.includes('status-success');
      expect(success, kind).toBe(kind === 'done');
      unmount();
    }
  });

  it('draws a run that wrote nothing as an error when it failed, and quietly when it had nothing to write', () => {
    const { rerender } = render(
      <RunOutcome kind="nothing" failed sentence="Nothing was written." testId="outcome" />,
    );
    expect(screen.getByTestId('outcome-header').getAttribute('data-tone')).toBe('failed');
    rerender(<RunOutcome kind="nothing" sentence="Nothing was written." testId="outcome" />);
    expect(screen.getByTestId('outcome-header').getAttribute('data-tone')).toBe('quiet');
  });

  it('hands its sentence the keyboard of the run it answers, and takes none of a page that shows a past one', () => {
    render(<RunOutcome kind="done" sentence="Wrote 3 records." testId="past" />);
    expect(keyboardOn()).toBeNull();

    const { rerender } = render(<button data-testid="start">Run</button>);
    act(() => screen.getByTestId('start').focus());
    actStarted();
    rerender(<RunOutcome kind="done" sentence="Wrote 4 records." testId="run" />);
    expect(keyboardOn()).toBe('run-sentence');
  });

  it('draws no empty slot and no fold when there is nothing to put in them', () => {
    render(<RunOutcome kind="done" sentence="Copied 8 records." testId="outcome" />);
    expect(screen.queryByTestId('outcome-primary')).toBeNull();
    expect(screen.queryByTestId('outcome-detail')).toBeNull();
    expect(screen.getByTestId('outcome').getAttribute('data-outcome')).toBe('done');
  });
});
