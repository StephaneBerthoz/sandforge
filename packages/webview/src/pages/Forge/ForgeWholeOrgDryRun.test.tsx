import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, within, fireEvent } from '@testing-library/react';
import '../../i18n';
import {
  ForgeWholeOrgDryRunResult,
  type ForgeWholeOrgDryRunResultProps,
} from './ForgeWholeOrgDryRun';
import { sampleBudgetTerms, wholeOrgDryRun, wholeOrgSample } from './testing/wholeOrg';

/** The result as the results screen draws it, the source `prod` into `uat`. */
function renderDry(
  over: Parameters<typeof wholeOrgDryRun>[0] = {},
  anonymization?: ForgeWholeOrgDryRunResultProps['anonymization'],
): void {
  render(
    <ForgeWholeOrgDryRunResult
      dry={wholeOrgDryRun(over)}
      source="prod"
      target="uat"
      anonymization={anonymization}
      checkpointAsked={false}
    />,
  );
}

/*
 * The dry run of a clone of the whole org stops at its gate, reading past the
 * counts only what they cannot tell and writing nothing: what it says there
 * is all the page has to decide on a run that can write millions of records
 * into an org.
 */
describe('ForgeWholeOrgDryRunResult', () => {
  it('says it stopped at the gate, and what the run would write and how long it would take', () => {
    renderDry();

    const panel = screen.getByTestId('forge-whole-org-dry-run');
    expect(panel.textContent).toContain('Simulation of the whole org');
    // It said no row was read past the counts, where it reads the ids of the
    // records the run would hold back or leave aside, and more.
    expect(panel.textContent).toContain(
      'past the counts, only the ids of the records the run would hold back or leave aside ' +
        'and of the contact roles the platform writes itself were read, with the size of the ' +
        'emails and files, and nothing was written to either org.',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-records').textContent).toBe(
      '9,400 records to write into uat (objects: 4), in about 1h 6min.',
    );
  });

  it('names every refusal the run would meet, each in the words of its own stop', () => {
    renderDry();

    const verdict = screen.getByTestId('forge-whole-org-dry-run-verdict');
    expect(verdict.textContent).toContain('The run would be refused, for 2 reasons:');
    const refusals = within(screen.getByTestId('forge-whole-org-dry-run-refusals')).getAllByRole(
      'listitem',
    );
    expect(refusals.map((item) => item.textContent)).toEqual([
      // A dry run of every record names the sample, which takes fewer of them.
      'The run was refused before it wrote anything: its Bulk API jobs would take about 16,000 batches of the target org, which has 2,000 left over the last 24 hours. Run it once the org has more to spare, leave objects out on Review or narrow them with a filter in Review → Controls, or copy a sample of the org that fits the target (Records per object: A sample that fits the target).',
      'The run was refused before it wrote anything: reading the source org would take about 120,000 of its API requests, and it has 4,000 left today. Run it once the org has more to spare, leave objects out on Review or narrow them with a filter in Review → Controls, or copy a sample of the org that fits the target (Records per object: A sample that fits the target).',
    ]);
  });

  it('says a refusal the page has no words for in the host’s own', () => {
    renderDry({
      wouldBeRefused: [{ code: 'MAX_TOTAL_EXCEEDED', message: 'Over the total the run allows.' }],
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-refusals').textContent).toBe(
      'Over the total the run allows.',
    );
  });

  it('says the records the run holds back with their parent and those it leaves aside, its parent not in the source', () => {
    const dry = wholeOrgDryRun();
    renderDry({
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [{ objectApiName: 'Opportunity', rows: 1 }],
          withoutParent: [{ objectApiName: 'OpportunityLineItem', rows: 4 }],
          noParentInSource: [{ objectApiName: 'PricebookEntry', rows: 34 }],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-held-under').textContent).toBe(
      '4 records of OpportunityLineItem, under records held back that they cannot be written without',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-left-aside').textContent).toBe(
      '34 records of PricebookEntry: a lookup they may not leave empty names a record the source does not hold, so no copy can write them',
    );
  });

  it('says the records the run holds back for a record type the target has none of, apart from those closed to its user', () => {
    // Live, an opportunity of a record type the target lacked was counted to
    // write, sent with the source's id and refused, and the dry run had said
    // nothing of it.
    const dry = wholeOrgDryRun();
    renderDry({
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [{ objectApiName: 'Opportunity', rows: 1 }],
          recordTypeNotInTarget: [{ objectApiName: 'Opportunity', rows: 1 }],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-type-not-in-target').textContent).toBe(
      '1 record of Opportunity, whose record type the target has none of, which it would refuse',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-held-back').textContent).toBe(
      '1 record of Opportunity, whose record type is closed to the user the run writes as',
    );
  });

  it('says the run would go through when nothing refuses it', () => {
    renderDry({ wouldBeRefused: [] });

    expect(screen.getByTestId('forge-whole-org-dry-run-verdict').textContent).toBe(
      'The run would go through its gate: Execute still asks you first, saying what it writes and takes.',
    );
    expect(screen.queryByTestId('forge-whole-org-dry-run-refusals')).toBeNull();
  });

  it('weighs the requests, the batches and the storage of both orgs against what each has left', () => {
    renderDry();

    expect(screen.getByTestId('forge-whole-org-dry-run-target-requests').textContent).toBe(
      'about 140, of 92,000 left today out of 100,000',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-source-requests').textContent).toBe(
      'about 120,000, past the 4,000 left today out of 150,000',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-bulk-batches').textContent).toBe(
      'about 16,000, past the 2,000 left today out of 15,000',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-storage').textContent).toBe(
      'about 18.8 MB, of 800 MB left out of 1,024 MB',
    );
    expect(screen.getByText('API requests of uat, the target')).toBeDefined();
    expect(screen.getByText('API requests of prod, the source')).toBeDefined();
  });

  it('says how much of the storage is what the target’s automation creates under the records', () => {
    // Run for real into a Developer Edition, a flow opening a task under each
    // contact took 2.34 MB the records alone never said.
    renderDry({
      storage: {
        verdict: 'exceeds',
        estimateMB: 5.1,
        maxMB: 5,
        remainingMB: 5,
        automationMB: 2.34,
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-storage').textContent).toBe(
      'about 5.1 MB, past the 5 MB left out of 5 MB; of it, about 2.3 MB for what the target’s automation creates under the records',
    );
  });

  it('says what an org would not tell, rather than a figure', () => {
    renderDry({
      sourceRequests: { verdict: 'unread', estimate: 300, unread: 'INVALID_SESSION_ID' },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-source-requests').textContent).toBe(
      'about 300; what is left could not be read: INVALID_SESSION_ID',
    );
  });

  it('says the files are not copied unless asked, and weighs them when they are', () => {
    renderDry();
    expect(screen.getByTestId('forge-whole-org-dry-run-files').textContent).toBe(
      'none: the copy of files is off',
    );
  });

  it('weighs the files asked for against the file storage left', () => {
    renderDry({
      files: {
        count: 40,
        check: { verdict: 'near', estimateMB: 300, maxMB: 2_000, remainingMB: 350 },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-files').textContent).toBe(
      '40 files: about 300 MB, of 350 MB left out of 2,000 MB: more than 80 % of what is left',
    );
  });

  it('counts what it leaves out by why, and the personal fields it copies as they are', () => {
    renderDry();

    expect(screen.getByTestId('forge-whole-org-dry-run-left-out').textContent).toContain(
      '6 objects of the source:',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-left-out').textContent).toContain(
      'Chatter feeds (1)',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-personal').textContent).toBe(
      '5 fields, on Account, Contact, Lead',
    );
  });

  it('says what a run copies as it is by its mode, never none of one that anonymizes', () => {
    const personal = () => screen.getByTestId('forge-whole-org-dry-run-personal').textContent;
    const standard =
      'account names, most of each address, every text and any field SandForge does not recognize';
    const everything =
      'in a text, the first or last name alone of someone the record is not about (but for a last name after a title such as Mrs), the name of someone whose record the clone does not read and a postal address, and any field SandForge does not recognize';
    const neutralized =
      'Email addresses and phone numbers among them are neutralized all the same.';
    const birthdate = [{ objectApiName: 'Contact', fields: ['Birthdate'] }];

    for (const [asIs, anonymization, said] of [
      [[], { anonymizePII: true }, standard],
      [[], { anonymizePII: true, anonymizationMode: 'everything' }, everything],
      [birthdate, { anonymizePII: true }, `1 field, on Contact; and ${standard}. ${neutralized}`],
      [birthdate, { anonymizePII: false }, `1 field, on Contact. ${neutralized}`],
      // Kept on the form's own asking, they are copied as they are too.
      [birthdate, { anonymizePII: false, keepContactPoints: true }, '1 field, on Contact'],
      [
        [],
        { anonymizePII: false, anonymizationMode: 'everything' },
        `every field, as Anonymize PII is off; discovery named none personal. ${neutralized}`,
      ],
    ] as const) {
      renderDry(
        { personalAsIs: asIs.map((o) => ({ ...o, fields: [...o.fields] })) },
        anonymization,
      );
      expect(personal()).toBe(said);
      cleanup();
    }
  });

  it('says the person accounts a target without any takes as business accounts, and nothing of a target that has them', () => {
    // Run for real, ten went in so: the run said it of their contacts, the
    // dry run nothing.
    renderDry({ personAccountsAsBusiness: 10 });
    expect(screen.getByTestId('forge-whole-org-dry-run-as-business').textContent).toBe(
      '10 person accounts of the source go in as business accounts, the target having none, ' +
        'and their contacts as contacts of their own',
    );
  });

  it('says nothing of person accounts a target takes as they are', () => {
    renderDry();
    expect(screen.queryByTestId('forge-whole-org-dry-run-as-business')).toBeNull();
  });

  it('lists what it would write of each object, in jobs and by REST, in a region the keyboard scrolls', () => {
    renderDry();

    const region = screen.getByTestId('forge-whole-org-dry-run-objects');
    expect(region.getAttribute('role')).toBe('region');
    expect(region.getAttribute('tabindex')).toBe('0');
    const rows = within(region).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      'Contact4,80010',
      'Lead2,50010',
      'Account1,20001,200',
      'Opportunity9000900',
    ]);
  });

  it('says the records it leaves aside, a lookup they need naming one outside its object’s filter', () => {
    const dry = wholeOrgDryRun();
    renderDry({
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [],
          outsideFilter: [{ objectApiName: 'Contact', rows: 12 }],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-outside-filter').textContent).toBe(
      '12 records of Contact: a lookup they may not leave empty names a record outside its object’s filter, so the run does not write them',
    );
  });

  it('says the copies of events and the series it reads and does not write', () => {
    const dry = wholeOrgDryRun();
    renderDry({
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [],
          eventCopies: [{ objectApiName: 'Event', rows: 2 }],
          series: [
            { objectApiName: 'Event', rows: 1 },
            { objectApiName: 'Task', rows: 3 },
          ],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-event-copies').textContent).toBe(
      '2 records of Event, copies of events in the calendars of the users they invite: Salesforce makes one for each user invited in the target',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-series').textContent).toBe(
      '4 records of Event, Task, of series: the run writes their occurrences on their own, and Salesforce would make them a second time',
    );
  });

  it('says the records it leaves to Salesforce, and the relations of emails it may send none of', () => {
    const dry = wholeOrgDryRun();
    renderDry({
      relationsMayBeUntied: 2,
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [],
          leftToThePlatform: [
            { objectApiName: 'FeedItem', rows: 7 },
            { objectApiName: 'FeedComment', rows: 2, through: 'FeedItemId' },
            { objectApiName: 'EmailMessageRelation', rows: 9 },
            { objectApiName: 'EmailMessageRelation', rows: 1, untied: 'address' },
          ],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-left-to-salesforce').textContent).toBe(
      '16 records of FeedItem, EmailMessageRelation, which Salesforce writes itself',
    );
    expect(screen.getByTestId('forge-whole-org-dry-run-left-with-theirs').textContent).toBe(
      '2 records of FeedComment, each tied to a record Salesforce writes itself',
    );
    expect(
      screen.getByTestId('forge-whole-org-dry-run-relations-without-address').textContent,
    ).toBe('1 email relation: its email goes in without its address');
    expect(screen.getByTestId('forge-whole-org-dry-run-relations-may-be-untied').textContent).toBe(
      'Up to 2 of those counted are tied to a contact, a lead or a user the run does not copy: one with no match in the target is not sent',
    );
  });

  it('says that nobody is invited, not that Salesforce makes the copies, when the relations stay out', () => {
    const dry = wholeOrgDryRun();
    renderDry({
      leftOut: {
        ...dry.leftOut,
        rows: {
          writtenBefore: 0,
          heldBack: [],
          eventCopies: [{ objectApiName: 'Event', rows: 1, invitesNobody: 'relations' }],
        },
      },
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-event-copies').textContent).toBe(
      '1 record of Event, the copy of an event in the calendar of a user it invites. The clone invites no user in the target: to invite them, clone EventRelation with the events, and keep the same owners',
    );
  });

  it('says what a sample drew before the rest, whose counts are then the plan’s', () => {
    renderDry({ sample: wholeOrgSample(), wouldBeRefused: [] });

    const panel = screen.getByTestId('forge-whole-org-dry-run');
    const sample = screen.getByTestId('forge-whole-org-sample');
    const verdict = screen.getByTestId('forge-whole-org-dry-run-verdict');
    // The sample comes first, before the verdict and the counts.
    expect(sample.compareDocumentPosition(verdict) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.textContent).toContain('Simulation of a sample of the whole org');
    expect(screen.queryByTestId('forge-whole-org-dry-run-sample-offer')).toBeNull();
  });

  it('says what drawing a sample read, never that only the ids of the records held back were', () => {
    renderDry({ sample: wholeOrgSample(), wouldBeRefused: [] });

    const panel = screen.getByTestId('forge-whole-org-dry-run').textContent ?? '';
    // Drawing a sample reads the id of every root and what they reach, far
    // past the ids of the records a run of every record would hold back.
    expect(panel).not.toContain('past the counts, only the ids');
    expect(panel).toContain(
      'It stopped at the run’s write gate once the sample was drawn: drawing it read the ids ' +
        'and lookups of the records it reached, and only the few values that decide which it ' +
        'keeps and how each is written, such as record types and creation dates; then the gate ' +
        'counted what its plan keeps. Nothing was written to either org.',
    );
  });

  it('says a refusal of a sample in its own words, with what it needs and may take', () => {
    renderDry({
      sample: wholeOrgSample(),
      wouldBeRefused: [
        {
          code: 'STORAGE_EXCEEDED',
          message: 'The host says it in English.',
          storage: { estimateMB: 3.1, remainingMB: 1 },
          sample: { fittedMB: 3.2, holdsMB: 0.4 },
        },
      ],
    });

    expect(screen.getByTestId('forge-whole-org-dry-run-refusals').textContent).toBe(
      'The run was refused before it wrote anything: the sample was fitted to 3.2 MB of the target org’s data storage, and what the target has left now holds 0.4 MB of a sample. Simulate again to draw a sample that fits.',
    );
  });

  it('offers a sample that fits when every record takes more than the target has left', () => {
    const copy = vi.fn();
    render(
      <ForgeWholeOrgDryRunResult
        dry={wholeOrgDryRun()}
        source="prod"
        target="uat"
        checkpointAsked={false}
        sampleOffer={sampleBudgetTerms()}
        onCopySample={copy}
      />,
    );

    expect(screen.getByTestId('forge-whole-org-dry-run-sample-offer').textContent).toContain(
      'Every record takes more data storage than uat has left. A sample that fits would take about 3.2 MB.',
    );
    fireEvent.click(screen.getByTestId('forge-whole-org-dry-run-copy-sample'));
    expect(copy).toHaveBeenCalledTimes(1);
  });
});
