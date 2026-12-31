import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../../i18n';
import en from '../../../i18n/locales/en.json';
import { useOrgStore } from '../../../stores/useOrgStore';
import { developerOrg } from '../../Checkpoint/testing/checkpointFixtures';
import { ClonePreviewPanel } from './ClonePreviewPanel';
import type { ClonePreviewResult } from '@sandforge/shared';

const mockPreview: ClonePreviewResult = {
  insertOrder: ['Account', 'Contact', 'Opportunity'],
  objects: [
    {
      objectApiName: 'Account',
      recordCount: 50,
      sampleRecords: [
        { Id: '001xx001', Name: 'Acme Corp', Industry: 'Technology' },
        { Id: '001xx002', Name: 'Globex', Industry: 'Manufacturing' },
      ],
      relationships: [],
    },
    {
      objectApiName: 'Contact',
      recordCount: 120,
      sampleRecords: [{ Id: '003xx001', FirstName: 'John', LastName: 'Doe' }],
      relationships: [{ field: 'AccountId', referenceTo: 'Account' }],
    },
    {
      objectApiName: 'Opportunity',
      recordCount: 30,
      sampleRecords: [],
      relationships: [{ field: 'AccountId', referenceTo: 'Account' }],
    },
  ],
};

const largeMockPreview: ClonePreviewResult = {
  insertOrder: ['Account'],
  objects: [
    {
      objectApiName: 'Account',
      recordCount: 15000,
      sampleRecords: [],
      relationships: [],
    },
  ],
};

describe('ClonePreviewPanel', () => {
  it('offers above Execute the checkpoint first of the org it writes to, off', () => {
    useOrgStore.setState({ orgs: [developerOrg()] });
    const onChange = vi.fn();
    render(
      <ClonePreviewPanel
        previewResult={mockPreview}
        onExecute={vi.fn()}
        onBack={vi.fn()}
        checkpoint={{ checked: false, onChange, orgId: 'org-dev' }}
      />,
    );

    const toggle = screen.getByTestId('clone-checkpoint-first-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByTestId('clone-checkpoint-first-cost-said').textContent).toContain(
      'the question before the first write',
    );
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('says above Execute the records held back for their record type, apart from those to clone', () => {
    // Announced among the records to clone, they failed once the run began.
    const why =
      '3 Case records use record type Billing, which has no active Case record type of that API ' +
      'name in the target org.';
    render(
      <ClonePreviewPanel
        previewResult={{
          insertOrder: ['Case', 'Lead', 'Order'],
          objects: [
            {
              objectApiName: 'Case',
              recordCount: 7,
              sampleRecords: [],
              relationships: [],
              heldBack: { records: 3, why: [why] },
            },
            {
              objectApiName: 'Lead',
              recordCount: 0,
              sampleRecords: [],
              relationships: [],
              heldBack: { records: 5, wholeObject: true, why: ['Closed to the user.'] },
            },
            {
              objectApiName: 'Order',
              recordCount: 2,
              sampleRecords: [],
              relationships: [],
              recordTypesUnread: 'QUERY_TIMEOUT',
            },
          ],
        }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByTestId('clone-total-records').textContent).toContain('9 records');
    expect(
      screen.getAllByTestId('clone-preview-held-back-count').map((count) => count.textContent),
    ).toEqual(['Held back (record type): 3', 'Held back (record type): 5']);
    const said = screen.getByTestId('clone-preview-held-back').textContent;
    expect(said).toContain('The clone will not write these records');
    expect(said).toContain(why);
    expect(said).toContain(
      'Closed to the user. No Lead record goes in until then, whatever its record type.',
    );
    expect(said).toContain(
      'The records of Order could not be counted per record type (QUERY_TIMEOUT)',
    );
    // What the target is changed for goes in under a preview that counts it.
    expect(said).toContain('Once you have changed the target org, preview again');
  });

  it('says above Execute the lookups the records go in without, and the records held back for one', () => {
    // Announced among the records to clone, each was refused once the run began.
    const plain = { sampleRecords: [], relationships: [] };
    render(
      <ClonePreviewPanel
        previewResult={{
          insertOrder: ['Case', 'OrderItem', 'Task'],
          objects: [
            {
              ...plain,
              objectApiName: 'Case',
              recordCount: 7,
              lookupsNotCarried: [
                { field: 'ContactId', records: 1 },
                { field: 'OwnerId', records: 7 },
              ],
            },
            {
              ...plain,
              objectApiName: 'OrderItem',
              recordCount: 0,
              heldForLookups: [
                {
                  field: 'PricebookEntryId',
                  of: 'PricebookEntry',
                  why: 'outside',
                  records: 1200,
                },
                { field: 'OrderId', of: 'Order', why: 'notWritten', records: 1 },
              ],
            },
            {
              ...plain,
              objectApiName: 'Task',
              recordCount: 2,
              lookupsUnread: 'QUERY_TIMEOUT',
            },
          ],
        }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByTestId('clone-preview-lookups-not-carried').textContent).toContain(
      'Case — ContactId on 1 record, OwnerId on 7 records',
    );
    expect(screen.getByTestId('clone-preview-held-for-lookups-count').textContent).toBe(
      'Held back (lookup): 1,201',
    );
    const held = screen.getByTestId('clone-preview-held-for-lookups').textContent;
    expect(held).toContain(
      'OrderItem, 1,200 records: the PricebookEntry each belongs to (PricebookEntryId) is not ' +
        'among the records to clone, and the target org holds none under the same Id.',
    );
    expect(held).toContain(
      'OrderItem, 1 record: the Order it belongs to (OrderId) is held back itself.',
    );
    expect(held).toContain('Add to the clone the object they belong to');
    expect(screen.getByTestId('clone-preview-lookups-unread').textContent).toContain(
      'What the records of Task name could not be read in the source org (QUERY_TIMEOUT)',
    );
  });

  it('says the records that go in another currency, their prices, and an object it could not count', () => {
    // The target refused every one of them, after a preview that counted them.
    const plain = { recordCount: 2, sampleRecords: [], relationships: [] };
    render(
      <ClonePreviewPanel
        previewResult={{
          insertOrder: ['Account', 'PricebookEntry', 'Contact'],
          objects: [
            {
              ...plain,
              objectApiName: 'Account',
              currenciesReplaced: [
                {
                  objectApiName: 'Account',
                  from: 'GBP',
                  to: 'USD',
                  chosenBy: 'corporate',
                  rows: 2,
                  fields: ['AnnualRevenue'],
                },
              ],
            },
            {
              ...plain,
              objectApiName: 'PricebookEntry',
              pricesSettled: [
                { from: 'GBP', to: 'USD', how: 'converted', forLines: false, prices: 2 },
              ],
            },
            { ...plain, objectApiName: 'Contact', currenciesUnread: 'QUERY_TIMEOUT' },
          ],
        }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    const said = screen.getByTestId('forge-results-currencies').textContent;
    expect(said).toContain('To be written in another currency');
    expect(said).toContain(
      "Account — 2 rows in GBP, written in USD, the target org's corporate currency",
    );
    expect(said).toContain('AnnualRevenue');
    expect(screen.getByTestId('results-price-currencies-row').textContent).toContain(
      '2 prices in GBP, written in USD',
    );
    expect(screen.getByTestId('clone-preview-currencies-unread').textContent).toContain(
      'The records of Contact could not be counted per currency (QUERY_TIMEOUT)',
    );
  });

  it('says the picklist values the target’s lists lack, before Execute, and an object whose values it could not read', () => {
    // The target refused each record that held one, after a preview that said no risk.
    const plain = { recordCount: 2, sampleRecords: [], relationships: [] };
    render(
      <ClonePreviewPanel
        previewResult={{
          insertOrder: ['Account', 'Contact'],
          objects: [
            {
              ...plain,
              objectApiName: 'Account',
              picklistValuesChanged: [
                {
                  objectApiName: 'Account',
                  field: 'Tier__c',
                  reason: 'not-in-target',
                  values: ['Tin'],
                  rows: 2,
                },
              ],
            },
            { ...plain, objectApiName: 'Contact', picklistsUnread: 'QUERY_TIMEOUT' },
          ],
        }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    const said = screen.getByTestId('clone-picklist-values').textContent;
    expect(said).toContain('Picklist values the clone will not write as read');
    expect(said).toContain('Account.Tier__c on 2 records: Tin, left out');
    expect(screen.getByTestId('clone-preview-picklists-unread').textContent).toContain(
      'The picklist values of Contact could not be read in the source org (QUERY_TIMEOUT)',
    );
  });

  it('says nothing of picklists when every value goes in', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-picklist-values')).toBeNull();
    expect(screen.queryByTestId('clone-preview-picklists-unread')).toBeNull();
  });

  it('says nothing of currencies when every record keeps its own', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('forge-results-currencies')).toBeNull();
    expect(screen.queryByTestId('results-price-currencies')).toBeNull();
    expect(screen.queryByTestId('clone-preview-currencies-unread')).toBeNull();
  });

  it('says nothing of record types when none holds a record back', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-held-back')).toBeNull();
    expect(screen.queryByTestId('clone-preview-held-back-count')).toBeNull();
  });

  it('should render insert order list', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-preview-panel')).toBeDefined();
    expect(screen.getByTestId('clone-insert-order')).toBeDefined();

    const orderItems = screen.getByTestId('clone-insert-order');
    expect(orderItems.textContent).toContain('Account');
    expect(orderItems.textContent).toContain('Contact');
    expect(orderItems.textContent).toContain('Opportunity');
  });

  it('should render record counts per object', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);

    const counts = screen.getByTestId('clone-record-counts');
    expect(counts.textContent).toContain('50');
    expect(counts.textContent).toContain('120');
    expect(counts.textContent).toContain('30');
  });

  it('should show total record count', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);

    const totalEl = screen.getByTestId('clone-total-records');
    expect(totalEl.textContent).toContain('200');
  });

  it('counts apart the rows the clone leaves to the platform, and not in the total', () => {
    // Forty of forty-four feed items were tracked changes, which the clone
    // never sends: the preview counted them among the records to clone.
    const feed: ClonePreviewResult = {
      insertOrder: ['FeedItem'],
      objects: [
        {
          objectApiName: 'FeedItem',
          recordCount: 4,
          leftToThePlatform: 40,
          sampleRecords: [],
          relationships: [],
        },
      ],
    };
    render(<ClonePreviewPanel previewResult={feed} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-preview-left-to-the-platform').textContent).toBe(
      'Not sent (the platform writes them, or what they depend on, itself): 40',
    );
    expect(screen.getByTestId('clone-total-records').textContent).toContain('4 records');
  });

  it('says, of the records it does not send, the relations of emails tied to nobody', () => {
    const relations: ClonePreviewResult = {
      insertOrder: ['EmailMessageRelation'],
      objects: [
        {
          objectApiName: 'EmailMessageRelation',
          recordCount: 5,
          leftToThePlatform: 3,
          emailRelationsUntied: 2,
          sampleRecords: [],
          relationships: [],
        },
      ],
    };
    render(<ClonePreviewPanel previewResult={relations} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-preview-email-relations-untied').textContent).toMatch(
      /^Of them, email relations tied to nobody, .*: 2$/,
    );
    expect(screen.getByTestId('clone-total-records').textContent).toContain('5 records');
  });

  it('counts apart the relations of emails of an address their email goes in without', () => {
    const relations: ClonePreviewResult = {
      insertOrder: ['EmailMessageRelation'],
      objects: [
        {
          objectApiName: 'EmailMessageRelation',
          recordCount: 5,
          emailRelationsWithoutAddress: 4,
          sampleRecords: [],
          relationships: [],
        },
      ],
    };
    render(<ClonePreviewPanel previewResult={relations} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(
      screen.getByTestId('clone-preview-email-relations-without-address').textContent,
    ).toContain('Email relations not written, their email in the target not holding their address');
    expect(screen.getByTestId('clone-total-records').textContent).toContain('5 records');
  });

  it('says of events the copies and the series it does not send, in words of their own', () => {
    const events: ClonePreviewResult = {
      insertOrder: ['Event'],
      objects: [
        {
          objectApiName: 'Event',
          recordCount: 1,
          leftToThePlatform: 2,
          sampleRecords: [],
          relationships: [],
        },
      ],
    };
    const { unmount } = render(
      <ClonePreviewPanel previewResult={events} onExecute={vi.fn()} onBack={vi.fn()} />,
    );
    expect(screen.getByTestId('clone-preview-left-to-the-platform').textContent).toBe(
      'Not sent (copies of events in invitees’ calendars, as the clone invites no user in the target unless EventRelation is one of its objects, and series, whose occurrences are sent one by one): 2',
    );
    unmount();

    const [event] = events.objects;
    const relations = { ...event, objectApiName: 'EventRelation', leftToThePlatform: 0 };
    render(
      <ClonePreviewPanel
        previewResult={{ ...events, objects: [event, relations] }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByTestId('clone-preview-left-to-the-platform').textContent).toBe(
      'Not sent (copies of events in invitees’ calendars, as Salesforce makes one for each user invited in the target, and series, whose occurrences are sent one by one): 2',
    );
  });

  it('names the lookups a second pass fills in, under the insert order', () => {
    // An account's key contact against a contact's account used to stop the
    // clone on a cycle; the accounts now go in without it, filled in once the
    // contacts are in, as each account's parent is once every account is.
    const cycle: ClonePreviewResult = {
      ...mockPreview,
      insertOrder: ['Account', 'Contact'],
      filledAfterInsert: [
        { objectApiName: 'Account', field: 'ParentId', referenceTo: 'Account' },
        { objectApiName: 'Account', field: 'Key_Contact__c', referenceTo: 'Contact' },
      ],
    };
    render(<ClonePreviewPanel previewResult={cycle} onExecute={vi.fn()} onBack={vi.fn()} />);

    const filled = screen.getByTestId('clone-preview-filled-after');
    expect(filled.textContent).toContain(
      'Written empty, then filled in once the record they point at is in (second pass):',
    );
    expect([...filled.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Account.ParentId → Account',
      'Account.Key_Contact__c → Contact',
    ]);
  });

  it('says which objects are written as drafts and updated afterwards', () => {
    const orders: ClonePreviewResult = { ...mockPreview, draftsFirst: ['Contract', 'Order'] };
    render(<ClonePreviewPanel previewResult={orders} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(screen.getByTestId('clone-preview-drafts-first').textContent).toBe(
      "Records past Draft are written as drafts, then given their status once every object is in. Salesforce takes them no other way, and the target's automation runs on that update too:" +
        'Contract, Order',
    );
  });

  it('says that the relation of a contact with its own account is linked to, when it copies relations', () => {
    const { unmount } = render(
      <ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />,
    );
    expect(screen.queryByTestId('clone-preview-direct-relations')).toBeNull();
    unmount();

    const relations: ClonePreviewResult = {
      ...mockPreview,
      objects: [
        ...mockPreview.objects,
        {
          objectApiName: 'AccountContactRelation',
          recordCount: 4,
          sampleRecords: [],
          relationships: [],
        },
      ],
    };
    render(<ClonePreviewPanel previewResult={relations} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByTestId('clone-preview-direct-relations').textContent).toContain(
      'the run links to it, does not write it again',
    );
  });

  it('says before Execute what becomes of a record that names one the clone does not read', () => {
    const panel = (previewResult: ClonePreviewResult) => (
      <ClonePreviewPanel previewResult={previewResult} onExecute={vi.fn()} onBack={vi.fn()} />
    );
    const { rerender } = render(panel(mockPreview));
    expect(screen.queryByTestId('clone-preview-names-others')).toBeNull();

    rerender(panel({ ...mockPreview, namesOthers: ['Contact', 'Case'] }));
    const others = screen.getByTestId('clone-preview-names-others');
    expect(others.textContent).toContain('Contact, Case');
    expect(others.textContent).toMatch(/as a contact to its account, is not sent/);
  });

  it('names the lookups only the source org has, whose values the clone will not write', () => {
    // A key contact deployed to the source alone: the run leaves it out of
    // every record, and its order does not go by it.
    const sourceOnly: ClonePreviewResult = {
      ...mockPreview,
      sourceOnlyLookups: [
        { objectApiName: 'Account', field: 'Key_Contact__c', referenceTo: 'Contact' },
      ],
    };
    render(<ClonePreviewPanel previewResult={sourceOnly} onExecute={vi.fn()} onBack={vi.fn()} />);

    const lookups = screen.getByTestId('clone-preview-source-only');
    expect(lookups.textContent).toContain(
      'Only in the source org — the target org does not have these lookups, so their values will not be written:',
    );
    expect([...lookups.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Account.Key_Contact__c → Contact',
    ]);
  });

  it('names no lookup of the source alone when the two orgs have the same', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-source-only')).toBeNull();
  });

  it('names, before Execute, the lookups the target requires and the source lacks, whose records the target will refuse', () => {
    // A contact's region, required in the target and never deployed to the
    // source: the target refused every contact after a preview that said
    // nothing of it.
    const required: ClonePreviewResult = {
      ...mockPreview,
      targetOnlyRequiredLookups: [
        { objectApiName: 'Contact', field: 'Region__c', referenceTo: 'Region__c' },
      ],
    };
    render(<ClonePreviewPanel previewResult={required} onExecute={vi.fn()} onBack={vi.fn()} />);

    const warning = screen.getByTestId('clone-preview-target-only-required');
    expect(warning.textContent).toContain(en.seed.clone.preview.targetOnlyRequired);
    expect([...warning.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Contact.Region__c → Region__c',
    ]);
    // Placed before Execute, and read out with it.
    const execute = screen.getByTestId('clone-preview-execute');
    expect(warning.compareDocumentPosition(execute) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(execute.getAttribute('aria-describedby')).toBe(warning.id);
  });

  it('names, before Execute, the objects the target does not let its user create, and what to do', () => {
    render(
      <ClonePreviewPanel
        previewResult={{ ...mockPreview, notCreateableInTarget: ['Contact', 'Case'] }}
        onExecute={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    const warning = screen.getByTestId('clone-preview-not-createable');
    expect(warning.textContent).toContain(en.seed.clone.preview.notCreateable);
    expect(warning.textContent).toContain('Contact, Case');
    expect(screen.getByTestId('clone-preview-execute').getAttribute('aria-describedby')).toBe(
      warning.id,
    );
  });

  it('warns of no object when the target lets its user create every one', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-not-createable')).toBeNull();
  });

  it('warns of no lookup the target requires when the source has every one', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-target-only-required')).toBeNull();
    expect(screen.getByTestId('clone-preview-execute').getAttribute('aria-describedby')).toBeNull();
  });

  it('no longer says before Execute that SandForge cannot take back what the clone writes', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-no-way-back')).toBeNull();
    expect(screen.queryByText(en.common.noWayBack)).toBeNull();
  });

  it('names no lookup when the clone leaves none to a second pass', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-filled-after')).toBeNull();
  });

  it('says nothing left out for a clone that sends every row its filters match', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByTestId('clone-preview-left-to-the-platform')).toBeNull();
  });

  it('should show large clone warning when records exceed threshold', () => {
    render(
      <ClonePreviewPanel previewResult={largeMockPreview} onExecute={vi.fn()} onBack={vi.fn()} />,
    );

    expect(screen.getByTestId('clone-large-warning')).toBeDefined();
  });

  it('should not show large clone warning for small clones', () => {
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={vi.fn()} />);

    expect(screen.queryByTestId('clone-large-warning')).toBeNull();
  });

  it('should call onExecute when clicking Execute button', () => {
    const onExecute = vi.fn();
    render(
      <ClonePreviewPanel previewResult={mockPreview} onExecute={onExecute} onBack={vi.fn()} />,
    );

    fireEvent.click(screen.getByTestId('clone-preview-execute'));
    expect(onExecute).toHaveBeenCalledTimes(1);
  });

  it('should call onBack when clicking Back button', () => {
    const onBack = vi.fn();
    render(<ClonePreviewPanel previewResult={mockPreview} onExecute={vi.fn()} onBack={onBack} />);

    fireEvent.click(screen.getByTestId('clone-preview-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('draws no Back and no Execute Clone when told not to: the preview of a run that ended', () => {
    render(
      <ClonePreviewPanel
        previewResult={mockPreview}
        onExecute={vi.fn()}
        onBack={vi.fn()}
        showActions={false}
      />,
    );

    expect(screen.getByTestId('clone-insert-order')).toBeDefined();
    expect(screen.queryByTestId('clone-preview-execute')).toBeNull();
    expect(screen.queryByTestId('clone-preview-back')).toBeNull();
  });

  describe('the email addresses and phone numbers', () => {
    it('are neutralized unless the box is ticked, which the hint beside it says', () => {
      const onChange = vi.fn();
      render(
        <ClonePreviewPanel
          previewResult={mockPreview}
          onExecute={vi.fn()}
          onBack={vi.fn()}
          keepContactPoints={false}
          onKeepContactPointsChange={onChange}
        />,
      );

      const box = screen.getByRole('checkbox', { name: en.runResults.contactPoints.keep });
      expect((box as HTMLInputElement).checked).toBe(false);
      expect(screen.getByText(en.runResults.contactPoints.keepHint)).toBeDefined();
      expect(screen.queryByTestId('clone-keep-contact-points-warning')).toBeNull();

      fireEvent.click(box);
      expect(onChange).toHaveBeenCalledWith(true);
    });

    it('kept as read, warn that the target org may reach real people', () => {
      render(
        <ClonePreviewPanel
          previewResult={mockPreview}
          onExecute={vi.fn()}
          onBack={vi.fn()}
          keepContactPoints
          onKeepContactPointsChange={vi.fn()}
        />,
      );

      const warning = screen.getByTestId('clone-keep-contact-points-warning');
      expect(warning.getAttribute('role')).toBe('alert');
      expect(warning.textContent).toBe(en.runResults.contactPoints.keepWarning);
      expect(
        screen
          .getByRole('checkbox', { name: en.runResults.contactPoints.keep })
          .getAttribute('aria-describedby'),
      ).toBe(warning.id);
    });
  });
});
