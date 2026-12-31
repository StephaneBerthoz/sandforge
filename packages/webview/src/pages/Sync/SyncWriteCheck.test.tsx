import { describe, it, expect } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { DATA_STORAGE_NOT_TOLD, type SalesforceOrg, type SyncWriteCheck } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SyncAlreadyCopiedLine } from './SyncAlreadyCopiedLine';
import { SyncWriteCheckCard } from './SyncWriteCheck';

/** 30 contacts into a Developer Edition whose contact flow sends two emails each. */
const PAST_EMAILS: SyncWriteCheck = {
  objects: [{ objectApiName: 'Contact', rows: 30 }],
  total: 30,
  alreadyCopied: 40,
  storage: { verdict: 'fits', estimateMB: 0.06, maxMB: 5, remainingMB: 3 },
  emails: [
    {
      limit: 'SingleEmail',
      emails: 60,
      verdict: 'exceeds',
      remaining: 15,
      max: 15,
      objects: [{ objectApiName: 'Contact', perRecord: 2 }],
    },
  ],
  verdict: 'asks',
};

describe('SyncWriteCheckCard', () => {
  it('says why a run would be refused for a checkpoint whose scope could not be read', () => {
    const why = 'The checkpoint before the run could not be taken: the org would not say.';
    render(
      <SyncWriteCheckCard check={{ ...PAST_EMAILS, verdict: 'refused', checkpointUnread: why }} />,
    );
    expect(screen.getByTestId('sync-write-check-checkpoint-unread').textContent).toBe(why);
    expect(screen.getByTestId('sync-write-check-verdict').className).toContain('text-status-error');
  });

  it('says what a run would meet before its first write, and that it asks first', () => {
    render(<SyncWriteCheckCard check={PAST_EMAILS} />);

    expect(screen.getByTestId('sync-write-check-records').textContent).toBe(
      '30 records to write (Contact 30)',
    );
    expect(screen.getByTestId('sync-write-check').textContent).toContain(
      'Not counted: 40 records an earlier run of this configuration copied, still in the target, left as they are.',
    );
    expect(screen.getByTestId('sync-write-check-storage').textContent).toBe(
      'Data storage: about 0.06 MB, of the 3 MB the target org has left out of 5 MB.',
    );
    expect(screen.getByTestId('sync-write-check-emails-SingleEmail').textContent).toBe(
      "Single emails: about 60 sent by the target org's automation as these records go in, more than the 15 of 15 left today. Past them, a record whose Flow fails in the save is refused.",
    );
    expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
      'The run asks you before it writes.',
    );
  });

  it('says under the count that the source is read as a user without View All Data, naming it, and asks nothing more', () => {
    useOrgStore.setState({
      orgs: [
        { id: 'org-src', alias: 'SRC-SB' } as SalesforceOrg,
        { id: 'org-tgt', alias: 'TGT-SB' } as SalesforceOrg,
      ],
    });
    render(
      <SyncWriteCheckCard
        check={{ ...PAST_EMAILS, readAs: { viewAllData: false } }}
        pair={{ sourceOrgId: 'org-src', targetOrgId: 'org-tgt' }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-read-as').textContent).toBe(
      'The user SandForge reads SRC-SB as has no View All Data: what that user cannot see is ' +
        'neither counted nor copied.',
    );
    expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
      'The run asks you before it writes.',
    );
    useOrgStore.setState({ orgs: [] });
  });

  it('says nothing of how the source is read when its user sees every record', () => {
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, readAs: { viewAllData: true } }} />);

    expect(screen.queryByTestId('sync-write-check-read-as')).toBeNull();
  });

  it("says in the page's language that the target does not tell a Standard User its storage", async () => {
    // Its `/limits` leave the storage out: the card quoted the reason the
    // command line prints, a JSON dump before it was put in words.
    const notTold: SyncWriteCheck = {
      ...PAST_EMAILS,
      storage: { verdict: 'unread', estimateMB: 0.06, unread: DATA_STORAGE_NOT_TOLD },
    };
    const { unmount } = render(<SyncWriteCheckCard check={notTold} />);

    expect(screen.getByTestId('sync-write-check-storage').textContent).toBe(
      'Data storage: about 0.06 MB. The target org does not tell the user the run writes as what it has left.',
    );
    unmount();
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<SyncWriteCheckCard check={notTold} />);
      expect(screen.getByTestId('sync-write-check-storage').textContent).toBe(
        "Stockage de données : environ 0,06 Mo. L'org cible ne dit pas à l'utilisateur avec lequel l'exécution écrit ce qu'il lui reste.",
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says how many records it may write over, kept first and put back by its removal', () => {
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, overwrites: 30 }} />);

    expect(screen.getByTestId('sync-write-check-overwrites').textContent).toBe(
      'Of them, up to 30 may write over records the target org holds: what they hold is read ' +
        'and kept first, and removing the run puts it back.',
    );
  });

  it('says the contact roles the platform may write with the opportunities, which the run links and sends not', () => {
    // On a scratch org the gate counted the role, and the run linked it.
    const { unmount } = render(
      <SyncWriteCheckCard check={{ ...PAST_EMAILS, rolesByThePlatform: 1 }} />,
    );

    expect(screen.getByTestId('sync-write-check-platform-roles').textContent).toBe(
      'Of them, 1 may be a contact role the platform writes itself with an opportunity the run ' +
        'creates, for its contact: the run links it and does not send it.',
    );
    unmount();
    render(<SyncWriteCheckCard check={PAST_EMAILS} />);
    expect(screen.queryByTestId('sync-write-check-platform-roles')).toBeNull();
  });

  it('says apart from the records to write the contact roles the run links to the platform’s', () => {
    // On a scratch org the page counted the role among the records to write,
    // and the run linked it.
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, rolesLinked: 1 }} />);

    expect(screen.getByTestId('sync-write-check-roles-linked').textContent).toBe(
      'Not counted: 1 contact role the platform writes itself with an opportunity the run ' +
        'creates, for its contact: the run links it and does not send it.',
    );
    expect(screen.queryByTestId('sync-write-check-platform-roles')).toBeNull();
  });

  it('says the tasks the platform writes for the emails, counted among the records or found by a simulation', () => {
    const { unmount } = render(
      <SyncWriteCheckCard check={{ ...PAST_EMAILS, tasksByThePlatform: 4 }} />,
    );

    expect(screen.getByTestId('sync-write-check-platform-tasks').textContent).toBe(
      'Of them, up to 4 may be tasks the platform writes itself for the emails the run creates: ' +
        "the run links each, gives it the source's fields and does not send it.",
    );
    unmount();
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, tasksLinked: 1 }} />);
    expect(screen.getByTestId('sync-write-check-tasks-linked').textContent).toBe(
      'Not counted: 1 task the platform writes itself for an email the run creates: the run ' +
        "links it, gives it the source's fields and does not send it.",
    );
  });

  it('says the emails of earlier runs the run ties to their contacts, whose tasks the platform writes again', () => {
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, emailsTiedLate: 2 }} />);

    expect(screen.getByTestId('sync-write-check-emails-tied-late').textContent).toBe(
      'Beside them, up to 2 emails an earlier run copied may be tied to their contacts: the ' +
        'platform deletes the task each names and writes one a contact. The run gives that one ' +
        'what the task deleted held, or deletes it where the contact has theirs already.',
    );
  });

  it('says the prices the org holds already, which the run links and does not write', () => {
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, pricesLinked: 2 }} />);

    expect(screen.getByTestId('sync-write-check-prices-linked').textContent).toBe(
      'Not counted: 2 prices of products the target org already prices in the same price book: ' +
        'the run links each to the price the org holds, which keeps its amount.',
    );
  });

  it('says the relations the platform makes with the contacts, told apart or counted among the records to write', () => {
    const { unmount } = render(
      <SyncWriteCheckCard check={{ ...PAST_EMAILS, relationsLinked: 4 }} />,
    );

    expect(screen.getByTestId('sync-write-check-relations-linked').textContent).toBe(
      'Not counted: 4 relations the platform makes itself with the contacts the run creates, ' +
        'for the account of each: the run links each and does not send it.',
    );
    expect(screen.queryByTestId('sync-write-check-platform-relations')).toBeNull();
    unmount();
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, relationsByThePlatform: 4 }} />);
    expect(screen.getByTestId('sync-write-check-platform-relations').textContent).toBe(
      'Of them, up to 4 may be relations the platform makes itself with the contacts the run ' +
        'writes, for the account of each: the run links each and does not send it.',
    );
    expect(screen.queryByTestId('sync-write-check-relations-linked')).toBeNull();
  });

  it('says the contacts the platform writes with their person account, and the accounts the run gives what they hold', () => {
    render(
      <SyncWriteCheckCard
        check={{ ...PAST_EMAILS, personContactsLinked: 70, personAccountsUpdated: 1 }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-person-contacts').textContent).toBe(
      'Not counted: 70 contacts the platform writes itself with their person account: the run ' +
        'links each and does not send it.',
    );
    expect(screen.getByTestId('sync-write-check-person-accounts').textContent).toBe(
      'Of them, 1 may be a person account the run updates with what its contact holds and its ' +
        'own write does not carry.',
    );
  });

  it('names each object the target would take none of, and that the run asks whether to leave it out', () => {
    // Nothing said it: the run wrote the objects before, then had every
    // record of these refused.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          unwritable: [
            { objectApiName: 'Case', rows: 120, why: 'notCreateable' },
            { objectApiName: 'Invoice__c', rows: 8, why: 'notInTarget' },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-unwritable-Case').textContent).toBe(
      'Case (records: 120): the user the run writes as may not create its records in the target ' +
        'org. None of them can be written.',
    );
    expect(screen.getByTestId('sync-write-check-unwritable-Invoice__c').textContent).toBe(
      'Invoice__c (records: 8): the target org has no such object, or the user the run writes as ' +
        'cannot see it. None of its records can be written. If the target has not the object, ' +
        'Compare deploys it from the source: tick Data Model, compare, then Deploy from Diff.',
    );
    expect(screen.getByTestId('sync-write-check').textContent).toContain(
      'Started from the page, the run asks whether to leave these objects out and writes the rest',
    );
  });

  it('opens Compare for an object the target has not, and for none other', () => {
    useAppStore.setState({ currentRoute: 'sync', navigationIntent: null });
    const { unmount } = render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          unwritable: [{ objectApiName: 'Case', rows: 120, why: 'notCreateable' }],
        }}
      />,
    );
    expect(screen.queryByTestId('sync-write-check-open-compare')).toBeNull();
    unmount();

    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          unwritable: [{ objectApiName: 'Invoice__c', rows: 8, why: 'notInTarget' }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('sync-write-check-open-compare'));

    expect(useAppStore.getState().currentRoute).toBe('compare');
  });

  it('opens Compare on the two orgs simulated, the source and the target picked there', () => {
    // Compare opened empty: the person picked again the pair Sync had just simulated.
    useAppStore.setState({ currentRoute: 'sync', navigationIntent: null });
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          unwritable: [{ objectApiName: 'Invoice__c', rows: 8, why: 'notInTarget' }],
        }}
        pair={{ sourceOrgId: 'org-source', targetOrgId: 'org-target' }}
      />,
    );
    fireEvent.click(screen.getByTestId('sync-write-check-open-compare'));

    expect(useAppStore.getState().currentRoute).toBe('compare');
    expect(useAppStore.getState().navigationIntent).toMatchObject({
      route: 'compare',
      compareSourceOrgId: 'org-source',
      compareTargetOrgId: 'org-target',
    });
  });

  it('counts what a simulation found the run would write, and says what of the count it would not', () => {
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, total: 4, notWritten: 3 }} />);

    expect(screen.getByTestId('sync-write-check-records').textContent).toContain(
      '1 record to write',
    );
    expect(screen.getByTestId('sync-write-check-not-written').textContent).toBe(
      'Of the 4 a run counts from the source, 3 would not be written: held back or refused, as each object says. What follows is measured on all of them.',
    );
  });

  it('says of a simulation that would write none of what it counts that it has nothing to write, and what it counted', () => {
    // 34 prices whose product and book name nothing the target holds.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          objects: [{ objectApiName: 'PricebookEntry', rows: 34 }],
          total: 0,
          notWritten: 34,
          emails: [],
          verdict: 'nothing',
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-records').textContent).toBe(
      '0 records to write (PricebookEntry 34)',
    );
    expect(screen.getByTestId('sync-write-check-not-written').textContent).toBe(
      'Of the 34 a run counts from the source, 34 would not be written: held back or refused, as each object says. What follows is measured on all of them.',
    );
    expect(screen.getByTestId('sync-write-check-storage')).toBeTruthy();
    expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
      'The run would write none of the records it counts: each is held back or refused, as its object says.',
    );
  });

  it('says what of the count it would not write under the count, above the figures measured on all of it', () => {
    // Said below the storage, the API requests and the emails, "what follows"
    // spoke of the lines above it, read as measured on the records written.
    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, total: 4, notWritten: 3 }} />);

    const notWritten = screen.getByTestId('sync-write-check-not-written');
    expect(screen.getByTestId('sync-write-check-records').nextElementSibling).toBe(notWritten);
    for (const figure of ['sync-write-check-storage', 'sync-write-check-emails-SingleEmail']) {
      expect(
        notWritten.compareDocumentPosition(screen.getByTestId(figure)) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('names the field of an upsert the target matches none on', () => {
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          unwritable: [{ objectApiName: 'Account', rows: 2, why: 'notAKey', key: 'Name' }],
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-unwritable-Account').textContent).toContain(
      'its upsert matches on Name, neither an External ID nor an idLookup field',
    );
  });

  it('says the contacts an account left out holds back, and the cases under them, none of them to write', async () => {
    // Counted under each filter alone, they were said to be written: "4
    // records to write" of a run that would write none.
    const check: SyncWriteCheck = {
      ...PAST_EMAILS,
      objects: [],
      total: 0,
      alreadyCopied: 0,
      emails: [],
      verdict: 'refused',
      unwritable: [{ objectApiName: 'Account', rows: 2, why: 'notAKey', key: 'Name' }],
      heldBack: [
        { objectApiName: 'Contact', rows: 4, parent: 'Account', field: 'AccountId' },
        { objectApiName: 'Case', rows: 1, parent: 'Contact', field: 'ContactId' },
      ],
    };
    const { unmount } = render(<SyncWriteCheckCard check={check} />);

    expect(screen.getByTestId('sync-write-check-records').textContent).toBe('0 records to write');
    expect(screen.getByTestId('sync-write-check-held-back-Contact').textContent).toBe(
      'Contact (4 records): held back, not written — their AccountId names Account records ' +
        'left out, and written without them, they would stand without their Account.',
    );
    expect(screen.getByTestId('sync-write-check-held-back-Case').textContent).toBe(
      'Case (1 record): held back, not written — its ContactId names a Contact record held back.',
    );
    unmount();

    // In the page's language.
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<SyncWriteCheckCard check={check} />);
      expect(screen.getByTestId('sync-write-check-held-back-Contact').textContent).toBe(
        fr.sync.writeCheck.heldBack.leftOut_other
          .replace('{{object}}', 'Contact')
          .replace('{{count}}', '4')
          .replace('{{field}}', 'AccountId')
          .split('{{parent}}')
          .join('Account'),
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says each lookup that holds back rows of an object, with its rows', () => {
    // Named by their first row alone, 13 prices were said held back by
    // Pricebook2Id where the dry run held 9 back by Product2Id.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          objects: [],
          total: 0,
          alreadyCopied: 0,
          emails: [],
          verdict: 'refused',
          unwritable: [
            { objectApiName: 'Product2', rows: 3, why: 'notAKey', key: 'Description' },
            { objectApiName: 'Pricebook2', rows: 1, why: 'notAKey', key: 'Description' },
          ],
          heldBack: [
            {
              objectApiName: 'PricebookEntry',
              rows: 13,
              parent: 'Pricebook2',
              field: 'Pricebook2Id',
              parents: [
                { parent: 'Pricebook2', field: 'Pricebook2Id', rows: 4 },
                { parent: 'Product2', field: 'Product2Id', rows: 9 },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-held-back-PricebookEntry').textContent).toBe(
      'PricebookEntry (4 records): held back, not written — their Pricebook2Id names ' +
        'Pricebook2 records left out, and written without them, they would stand without ' +
        'their Pricebook2. PricebookEntry (9 records): held back, not written — their ' +
        'Product2Id names Product2 records left out, and written without them, they would ' +
        'stand without their Product2.',
    );
  });

  it('says the API requests the run takes against what the target has left today', () => {
    // Only Forge's Review compared them.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          apiRequests: { verdict: 'near', estimate: 15, remaining: 900, max: 15_000 },
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-api').textContent).toBe(
      'API requests: about 15, which would leave the target org less than a tenth of its 15,000 a day (900 left).',
    );
    // What no count made before the write knows of: the rows a lock refuses, sent again.
    expect(screen.getByTestId('sync-write-check-api-lock-resends').textContent).toBe(
      'Rows the target org refuses for a record lock go again on their own, up to 3 times ' +
        'each: up to 3 more requests for every 200 of them, which this estimate cannot count ' +
        'before the write.',
    );
    // A run one way reads nothing of the target whole: nothing said of it.
    expect(screen.queryByTestId('sync-write-check-api-reads-again')).toBeNull();
  });

  it('says how many of the requests are for the records a duplicate rule may refuse, and nothing when none is', () => {
    const card = (duplicates?: number) => (
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          apiRequests: {
            verdict: 'fits',
            estimate: 1_215,
            remaining: 14_000,
            max: 15_000,
            parts: { run: 15, ...(duplicates !== undefined ? { duplicates } : {}) },
          },
        }}
      />
    );
    const { rerender } = render(card(1_200));

    expect(screen.getByTestId('sync-write-check-api-ruled-rows').textContent).toBe(
      'Up to 1,200 of these requests are for the records a duplicate rule of the target org ' +
        'refuses: each goes again on its own, the only call that names the record the rule matched.',
    );
    rerender(card());
    expect(screen.queryByTestId('sync-write-check-api-ruled-rows')).toBeNull();
  });

  it('says that a run both ways sends its whole read of the target again past a passing failure, on top of the estimate', () => {
    // The panel's read of the target goes through its retry, describe and
    // pages sent again whole, and the estimate priced it once without a word.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          apiRequests: {
            verdict: 'fits',
            estimate: 15,
            remaining: 14_000,
            max: 15_000,
            readsAgain: 3,
          },
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-api-reads-again').textContent).toBe(
      'A read of the target org that fails for a passing reason is sent again whole, up to 3 ' +
        'more times: its requests come on top of this estimate.',
    );
  });

  it('says that what a run sends to delete the records its source deleted comes on top of the estimate, and nothing when it carries no deletion', () => {
    const card = (more: { deletionsNotCounted?: true }) => (
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          apiRequests: {
            verdict: 'fits',
            estimate: 15,
            remaining: 14_000,
            max: 15_000,
            ...more,
          },
        }}
      />
    );
    const { rerender } = render(card({ deletionsNotCounted: true }));

    expect(screen.getByTestId('sync-write-check-api-deletions').textContent).toBe(
      'The requests that delete what was deleted in the source org come on top of this estimate.',
    );
    rerender(card({}));
    expect(screen.queryByTestId('sync-write-check-api-deletions')).toBeNull();
  });

  it('says what the gate took off what the target says it has left before it judged the records', () => {
    // The gate judged 3 MB of records against 5 MB said left as near, once
    // it had taken off what a run from this machine was still writing and
    // the half MB of the rounding: the card said 5 MB left and nothing of it.
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          emails: [],
          storage: {
            verdict: 'near',
            estimateMB: 3,
            maxMB: 5,
            remainingMB: 5,
            uncountedWrites: { mb: 1.2, runs: 1, minutes: 2, writing: 1 },
            roundingMB: 0.5,
          },
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-storage').textContent).toBe(
      'Data storage: about 3 MB, more than 80% of the 5 MB the target org has left out of 5 MB. ' +
        'Of what the org says it has left, about 1.2 MB is taken by what runs from this machine ' +
        'wrote to it in the last 10 minutes, or are still writing, which Salesforce has not ' +
        'counted yet. Salesforce says what is left rounded to the MB: up to 0.5 MB of it may be ' +
        'taken already.',
    );
  });

  it('says a run past the storage is refused before it writes anything', () => {
    render(
      <SyncWriteCheckCard
        check={{
          ...PAST_EMAILS,
          emails: [],
          alreadyCopied: 0,
          storage: { verdict: 'exceeds', estimateMB: 5.86, maxMB: 5, remainingMB: 4 },
          verdict: 'refused',
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-storage').textContent).toBe(
      'Data storage: about 5.86 MB, more than the 4 MB the target org has left out of 5 MB.',
    );
    expect(screen.getByTestId('sync-write-check-verdict').textContent).toBe(
      'The run is refused before it writes anything.',
    );
  });

  it('says the write order, and when the records could not be counted', () => {
    render(
      <SyncWriteCheckCard
        unread="INVALID_FIELD"
        order={{
          objects: ['Account', 'Contact'],
          moved: [{ objectApiName: 'Contact', after: 'Account', field: 'AccountId' }],
          cycles: [],
        }}
      />,
    );

    expect(screen.getByTestId('sync-write-check-order').textContent).toBe(
      'Written in this order: Account and Contact.',
    );
    expect(screen.getByTestId('sync-write-check').textContent).toContain(
      'Contact — Written after Account, which its AccountId names.',
    );
    expect(screen.getByTestId('sync-write-check-unread').textContent).toBe(
      'The records to write could not be counted (INVALID_FIELD): a run is refused until they can be.',
    );
  });

  it('says how many of the relations it counts may be of somebody the target does not hold', () => {
    const { rerender } = render(
      <SyncWriteCheckCard check={{ ...PAST_EMAILS, relationsMayBeUntied: 12 }} />,
    );

    expect(screen.getByTestId('sync-write-check-relations-may-be-untied').textContent).toBe(
      'Of the email relations counted, those tied to a contact, lead or user the run may not ' +
        'copy: 12 at most. One with no match in the target is not sent.',
    );

    rerender(<SyncWriteCheckCard check={PAST_EMAILS} />);
    expect(screen.queryByTestId('sync-write-check-relations-may-be-untied')).toBeNull();
  });

  it('says apart, in the language of the panel, the rows a run reads and does not send', async () => {
    const check: SyncWriteCheck = {
      ...PAST_EMAILS,
      leftToThePlatform: [
        {
          objectApiName: 'EmailMessageRelation',
          rows: 2,
          note: "2 email relations left out: the platform writes them itself, from the email's addresses",
        },
        {
          objectApiName: 'EmailMessageRelation',
          rows: 1,
          untied: 'target',
          note:
            '1 email relation tied to nobody: no match was found in the target for the contact, ' +
            "lead or user named, and the platform writes it, from the email's addresses",
        },
      ],
    };
    const lines = () =>
      screen
        .getAllByTestId('sync-write-check-left-to-the-platform-EmailMessageRelation')
        .map((line) => line.textContent);
    const { rerender } = render(<SyncWriteCheckCard check={check} />);

    expect(lines()).toEqual([
      "Not counted, EmailMessageRelation: 2 email relations left out: the platform writes them itself, from the email's addresses.",
      'Not counted, EmailMessageRelation: 1 email relation tied to nobody: no match was found in ' +
        'the target for the contact, lead or user it names. The platform writes it, from the ' +
        "email's addresses.",
    ]);

    await act(async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
    });
    rerender(<SyncWriteCheckCard check={check} />);

    expect(lines()[0]).toMatch(/^Non compté, EmailMessageRelation : 2 relations d'e-mail/);
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('shows nothing when there is nothing to say', () => {
    const { container } = render(<SyncWriteCheckCard />);
    expect(container.textContent).toBe('');
  });
});

describe('SyncAlreadyCopiedLine', () => {
  it('says of the records to write those that are lookups earlier runs left', () => {
    const { rerender } = render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, owedLookups: 3 }} />);
    expect(screen.getByTestId('sync-write-check-owed-lookups').textContent).toBe(
      'Of them, up to 3 are lookups left by earlier runs: records they created without one, which the run updates to set it.',
    );
    rerender(<SyncWriteCheckCard check={PAST_EMAILS} />);
    expect(screen.queryByTestId('sync-write-check-owed-lookups')).toBeNull();
  });

  it('says linked to a copy, with the date of the run that made it, never to a record the target held', () => {
    const copies = [{ records: 1, runAt: '2026-10-14T08:05:00' }];
    const { rerender } = render(
      <SyncAlreadyCopiedLine count={1} linked copies={copies} testId="linked" />,
    );
    expect(screen.queryByTestId('linked')).toBeNull();
    expect(screen.getByTestId('linked-copies').textContent).toBe(
      '1 record already linked by an earlier run of this configuration to a copy the run of 2026-10-14 08:05 made, left as it was.',
    );

    rerender(<SyncAlreadyCopiedLine count={3} simulated linked copies={copies} testId="linked" />);
    expect(screen.getByTestId('linked').textContent).toBe(
      '2 already linked by an earlier run of this configuration to records the target holds, left as they are.',
    );
    expect(screen.getByTestId('linked-copies').textContent).toBe(
      '1 already linked by an earlier run of this configuration to a copy the run of 2026-10-14 08:05 made, left as it is.',
    );

    render(
      <SyncWriteCheckCard
        check={{ ...PAST_EMAILS, alreadyLinked: 1, alreadyLinkedToCopies: copies }}
      />,
    );
    expect(screen.queryByTestId('sync-write-check-linked')).toBeNull();
    expect(screen.getByTestId('sync-write-check-linked-copies').textContent).toBe(
      'Not counted: 1 record an earlier run of this configuration linked to a copy the run of 2026-10-14 08:05 made, left as it is.',
    );
  });

  it('says linked, not copied, what an earlier run linked to records the target held', () => {
    // A second run said "already copied" of an account the first had linked
    // to one the target held: no run copied it.
    const { rerender } = render(<SyncAlreadyCopiedLine count={1} linked testId="linked" />);
    expect(screen.getByTestId('linked').textContent).toBe(
      '1 record already linked by an earlier run of this configuration to a record the target held, left as it was.',
    );

    rerender(<SyncAlreadyCopiedLine count={2} simulated linked testId="linked" />);
    expect(screen.getByTestId('linked').textContent).toBe(
      '2 already linked by an earlier run of this configuration to records the target holds, left as they are.',
    );

    render(<SyncWriteCheckCard check={{ ...PAST_EMAILS, alreadyLinked: 3 }} />);
    expect(screen.getByTestId('sync-write-check-linked').textContent).toBe(
      'Not counted: 3 records an earlier run of this configuration linked to records the target held, left as they are.',
    );
  });
});
