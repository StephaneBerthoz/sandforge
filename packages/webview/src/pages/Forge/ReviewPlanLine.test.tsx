import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildSyntheticForgeGraph } from '@sandforge/shared';
import type { ForgeGraph, ForgeGraphNode, ForgePlan } from '@sandforge/shared';
import '../../i18n';
import { ReviewPlanLine, ReviewSourceTablesNote } from './ReviewPlanLine';

function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 12,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 1,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 15,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

/** A table discovery counted and found empty, left out as "Skip empty objects" asks. */
function emptyTable(objectApiName: string): ForgeGraphNode {
  return node(objectApiName, { recordCount: 0, included: false });
}

function graphOf(nodes: ForgeGraphNode[]): ForgeGraph {
  return {
    nodes,
    edges: [],
    totalRecords: nodes.reduce((sum, n) => sum + n.recordCount, 0),
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 1,
  };
}

/** What a part of the line says: its label, its count, and the objects it names. */
function tile(testId: string): string {
  return screen.getByTestId(testId).textContent ?? '';
}

function renderCard(nodes: ForgeGraphNode[]): void {
  render(<ReviewPlanLine graph={graphOf(nodes)} plan={null} cycleCount={0} truncated={false} />);
}

describe('ReviewPlanLine', () => {
  it('says of a graph cut short at the highest object cap what lifts it, never to raise the cap', () => {
    // "Raise it and discover again" of a graph cut at 500, the most the
    // select offers.
    render(
      <ReviewPlanLine
        graph={graphOf([node('Account', { level: 0 })])}
        plan={null}
        cycleCount={0}
        truncated
        maxNodes={500}
      />,
    );

    const said = screen.getByTestId('forge-preview-truncated').textContent ?? '';
    expect(said).not.toMatch(/raise/i);
    expect(said).toContain('500');
    expect(said).toMatch(/lower depth/);
    expect(said).toMatch(/query/);
    expect(said).toMatch(/ALL/);
  });

  it('names the cap a graph was cut short at, and how far it goes, below the highest', () => {
    render(
      <ReviewPlanLine
        graph={graphOf([node('Account', { level: 0 })])}
        plan={null}
        cycleCount={0}
        truncated
      />,
    );

    const said = screen.getByTestId('forge-preview-truncated').textContent ?? '';
    expect(said).toContain('50');
    expect(said).toContain('500');
  });

  it.each([
    [undefined, /the most at an object cap of 50 — raise the cap, up to 500/],
    [500, /the most discovery examines — .*lower depth/],
  ])(
    'names the objects examined when they are the limit a graph was cut at, under a cap of %s',
    (maxNodes, way) => {
      render(
        <ReviewPlanLine
          graph={{ ...graphOf([node('Account', { level: 0 })]), truncated: true, examined: 200 }}
          plan={null}
          cycleCount={0}
          truncated
          {...(maxNodes === undefined ? {} : { maxNodes })}
        />,
      );

      const said = screen.getByTestId('forge-preview-truncated').textContent ?? '';
      expect(said).toContain('200 objects had been examined, empty ones included');
      expect(said).toMatch(way);
    },
  );

  it('counts the empty tables discovery left out as empty, and only what the user left out as theirs', () => {
    // With "Skip empty objects" on, discovery leaves every empty table out,
    // and each was counted as excluded: a clone of one opportunity read
    // hundreds of objects "Skipped (excluded)" that nobody had unchecked, and
    // none "Skipped (empty)".
    renderCard([
      node('Opportunity', { level: 0 }),
      node('OpportunityLineItem', { recordCount: 30 }),
      emptyTable('Quote'),
      emptyTable('Case'),
      emptyTable('Contract'),
      node('Contact', { recordCount: 8, included: false, leftOutByUser: true }),
    ]);

    expect(tile('forge-preview-left-out-by-you')).toBe('Left out by you 1 Contact');
    expect(screen.queryByTestId('forge-preview-skipped-excluded')).toBeNull();
    expect(tile('forge-preview-skipped-empty')).toBe('Skipped (empty) 3 Quote, Case, Contract');
    expect(tile('forge-preview-clone')).toBe(
      'Will clone 2 objects · 42 records Opportunity, OpportunityLineItem',
    );
  });

  it('counts an empty table the user left out as the user’s', () => {
    // Without "Skip empty objects", discovery keeps the empty tables in: one
    // unchecked then is left out by the user, whatever it counts.
    renderCard([
      node('Opportunity', { level: 0 }),
      node('Quote', { recordCount: 0, included: false, leftOutByUser: true }),
    ]);

    expect(tile('forge-preview-left-out-by-you')).toBe('Left out by you 1 Quote');
    expect(screen.queryByTestId('forge-preview-skipped-empty')).toBeNull();
  });

  it('keeps an object discovery could not count among the excluded, never among the empty tables nor the user’s', () => {
    // Its count failed, so it may hold records: the run cannot read it either.
    renderCard([
      node('Opportunity', { level: 0 }),
      node('Invoice__c', {
        recordCount: 0,
        included: false,
        status: 'error',
        errors: ['Record count unavailable: INVALID_TYPE_FOR_OPERATION'],
      }),
      emptyTable('Quote'),
    ]);

    expect(tile('forge-preview-skipped-excluded')).toBe('Skipped (excluded) 1 Invoice__c');
    expect(screen.queryByTestId('forge-preview-left-out-by-you')).toBeNull();
    expect(tile('forge-preview-skipped-empty')).toBe('Skipped (empty) 1 Quote');
  });

  it('clones every object of a starter template, whose counts nobody took, and says they come with discovery', () => {
    // The template's graph skips discovery and counts every table 0: Review
    // read "Will clone 0 objects", every object "Skipped (empty)", and the
    // plan's "0 API calls · ~0s", of a run that reads them all.
    const graph = buildSyntheticForgeGraph(['Account', 'Contact', 'Case']);
    const plan: ForgePlan = {
      waves: [],
      totalRecords: 0,
      totalApiCalls: 0,
      estimatedDurationSeconds: 0,
      cycleResolutions: [],
    };
    render(<ReviewPlanLine graph={graph} plan={plan} cycleCount={0} truncated={false} />);

    expect(tile('forge-preview-clone')).toBe(
      'Will clone 3 objects · records not counted Account, Contact, Case',
    );
    expect(screen.queryByTestId('forge-preview-skipped-empty')).toBeNull();
    expect(screen.getByTestId('forge-preview-not-counted').textContent).toBe(
      'Record counts come with discovery, and this graph skipped it: the run counts the records as it reads them.',
    );
    expect(screen.queryByText(/API call/)).toBeNull();
  });

  it('counts the records of a graph discovery counted, and gives the plan’s calls as the estimate they are, without the note', () => {
    // The plan puts a call on each batch of the rows discovery counted, before
    // anything is read: "2 API calls" read as calls counted, where the
    // execution and results tiles already said theirs were estimated.
    const plan: ForgePlan = {
      waves: [],
      totalRecords: 15,
      totalApiCalls: 2,
      estimatedDurationSeconds: 4,
      cycleResolutions: [],
    };
    render(
      <ReviewPlanLine
        graph={graphOf([node('Opportunity', { level: 0 }), node('Quote', { recordCount: 3 })])}
        plan={plan}
        cycleCount={0}
        truncated={false}
      />,
    );

    expect(tile('forge-preview-clone')).toBe(
      'Will clone 2 objects · 15 records Opportunity, Quote',
    );
    expect(tile('forge-preview-reckoned')).toBe('2 estimated API calls · ~4s');
    expect(screen.queryByTestId('forge-preview-not-counted')).toBeNull();
  });

  it('says of a clone of one record that its counts are the source tables’, and gives no calls or duration reckoned from them', () => {
    // A clone of one case's graph was told "Will clone 9 objects · 1.2 M
    // records, ~40 min", and read a few hundred.
    const plan: ForgePlan = {
      waves: [],
      totalRecords: 1_200_000,
      totalApiCalls: 6_000,
      estimatedDurationSeconds: 2_400,
      cycleResolutions: [],
    };
    render(
      <ReviewPlanLine
        graph={graphOf([
          node('Case', { level: 0, recordCount: 200_000 }),
          node('CaseComment', { recordCount: 1_000_000 }),
        ])}
        plan={plan}
        cycleCount={0}
        truncated={false}
        oneRecord
      />,
    );

    expect(tile('forge-preview-clone')).toBe(
      `Will clone 2 objects · ${(1_200_000).toLocaleString('en')} records in the source tables Case, CaseComment`,
    );
    // Why they are the source tables' is said in the row once it is open: on
    // the folded line, it pushed Automation under the fold of an 800 pixel panel.
    expect(screen.queryByTestId('forge-preview-source-tables')).toBeNull();
    expect(screen.queryByText(/estimated API calls/)).toBeNull();
    expect(screen.queryByText(/~2400s/)).toBeNull();
  });

  it('says, once the row is open, why the counts are the source tables’, of one record or of the records a query chooses', () => {
    const { unmount } = render(<ReviewSourceTablesNote fromQuery={false} />);
    expect(screen.getByTestId('forge-preview-source-tables').textContent).toBe(
      'The clone reads only what its record reaches: these counts are of the source tables, not of what it will write.',
    );
    unmount();
    render(<ReviewSourceTablesNote fromQuery />);
    expect(screen.getByTestId('forge-preview-source-tables').textContent).toBe(
      'The clone reads only what the records its query chooses reach: these counts are of the source tables, not of what it will write.',
    );
  });

  it('still counts an object left in with no record as empty, and the reference data as mapped', () => {
    renderCard([
      node('Opportunity', { level: 0 }),
      node('Quote', { recordCount: 0 }),
      node('BusinessHours', { included: false }),
    ]);

    expect(tile('forge-preview-skipped-empty')).toBe('Skipped (empty) 1 Quote');
    expect(tile('forge-preview-map')).toBe('Will map 1 BusinessHours');
    expect(screen.queryByTestId('forge-preview-skipped-excluded')).toBeNull();
  });

  it('names four objects, counts the rest, and keeps them all in its title', () => {
    renderCard(['A', 'B', 'C', 'D', 'E', 'F'].map((name) => node(`${name}__c`)));

    const clone = screen.getByTestId('forge-preview-clone');
    expect(clone.textContent).toContain('A__c, B__c, C__c, D__c +2');
    expect(clone.getAttribute('title')).toBe('A__c, B__c, C__c, D__c, E__c, F__c');
  });

  it('says a graph cut short and the cycles the run writes in two passes', () => {
    render(
      <ReviewPlanLine graph={graphOf([node('Account')])} plan={null} cycleCount={2} truncated />,
    );

    expect(tile('forge-preview-cycles')).toBe('2 cycles (2-pass UPDATE)');
    expect(tile('forge-preview-truncated')).toContain('Graph cut short by the object cap');
  });

  it('holds only what a button may: no heading, list or block', () => {
    // It sits inside the row's button, where anything else is invalid markup.
    renderCard([node('Account')]);
    const line = screen.getByTestId('forge-preview-card');
    const tags = new Set([...line.querySelectorAll('*')].map((element) => element.tagName));
    expect([...tags].filter((tag) => tag !== 'SPAN' && tag !== 'svg')).toEqual([]);
  });
});
