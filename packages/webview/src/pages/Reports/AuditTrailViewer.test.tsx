import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import fr from '../../i18n/locales/fr.json';
import { AuditTrailViewer } from './AuditTrailViewer';
import type { AuditAction, AuditLogEntry } from '@sandforge/shared';
import en from '../../i18n/locales/en.json';
import { atTheClock } from '../../test/atTheClock';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const entries: AuditLogEntry[] = [
  {
    id: 'aud-1',
    action: 'seed_execute',
    module: 'seed',
    orgId: 'org-1',
    details: { records: 500 },
    timestamp: '2026-02-20T10:00:00Z',
  },
  {
    id: 'aud-2',
    action: 'backup_create',
    module: 'dataops',
    orgId: 'org-1',
    details: { size: '4.9 KB' },
    timestamp: '2026-02-20T11:00:00Z',
  },
  {
    id: 'aud-3',
    action: 'settings_change',
    module: 'settings',
    details: { key: 'language', value: 'fr' },
    timestamp: '2026-02-20T12:00:00Z',
  },
];

/** A run as a write path records it: its org, its source, its outcome, its counts. */
const forgeRun: AuditLogEntry = {
  id: 'aud-forge',
  action: 'forge_execute',
  module: 'forge',
  orgId: '00D000000000001AAA',
  orgAlias: 'target-sandbox',
  sourceOrgId: '00D000000000002AAA',
  sourceOrgAlias: 'source-uat',
  operationId: 'op-1',
  outcome: 'partial',
  guard: 'confirmed',
  objects: [
    { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 },
    { objectApiName: 'Contact', created: 0, updated: 0, deleted: 0, failed: 0, upserted: 5 },
    { objectApiName: 'Case', created: 0, updated: 0, deleted: 0, failed: 0 },
  ],
  details: {},
  timestamp: '2026-09-02T08:00:00.000Z',
};

describe('AuditTrailViewer', () => {
  it('should render the viewer', () => {
    render(<AuditTrailViewer />);
    expect(screen.getByTestId('audit-trail-viewer')).toBeDefined();
  });

  it('should show empty state when no entries', () => {
    render(<AuditTrailViewer />);
    expect(screen.getByText('No audit entries')).toBeDefined();
  });

  it('says where each run was started: the panel, a command line, an MCP tool, a pipeline', async () => {
    // The runs of a terminal, of an agent and of a pipeline were listed
    // nowhere; listed beside the panel's, each says where it came from.
    render(
      <AuditTrailViewer
        entries={[
          { ...forgeRun, id: 'from-panel', surface: 'panel' },
          { ...forgeRun, id: 'from-cli', surface: 'cli' },
          { ...forgeRun, id: 'from-mcp', surface: 'mcp' },
          { ...forgeRun, id: 'from-pipeline', surface: 'pipeline' },
          { ...forgeRun, id: 'unsaid' },
        ]}
      />,
    );

    expect(screen.getByTestId('audit-surface-from-panel').textContent).toBe('VS Code panel');
    expect(screen.getByTestId('audit-surface-from-cli').textContent).toBe('Command line');
    expect(screen.getByTestId('audit-surface-from-mcp').textContent).toBe('MCP tool');
    expect(screen.getByTestId('audit-surface-from-pipeline').textContent).toBe('Pipeline');
    expect(screen.queryByTestId('audit-surface-unsaid')).toBeNull();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(screen.getByTestId('audit-surface-from-cli').textContent).toBe('Ligne de commande');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should show audit entries', () => {
    render(<AuditTrailViewer entries={entries} />);
    expect(screen.getByTestId('audit-aud-1')).toBeDefined();
    expect(screen.getByTestId('audit-aud-2')).toBeDefined();
    expect(screen.getByTestId('audit-aud-3')).toBeDefined();
  });

  it('names each action in the reader’s language, not by its code', () => {
    render(<AuditTrailViewer entries={[...entries, forgeRun]} />);
    const badges = screen.getAllByText(/Seed run|Backup created|Settings changed|Forge clone/);
    expect(badges.length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('seed_execute')).toBeNull();
    expect(screen.queryByText('forge_execute')).toBeNull();
  });

  describe('the module an entry was recorded by', () => {
    /** A removal, which Forge, Frozen, Seed, Sync and Compare all record. */
    const frozenRemoval: AuditLogEntry = {
      id: 'aud-cleanup',
      action: 'cleanup_delete',
      module: 'frozen',
      orgId: '00D000000000001AAA',
      orgAlias: 'target-sandbox',
      details: {},
      timestamp: '2026-09-11T12:00:00.000Z',
    };

    it('is named as the navigation names its page, not by the id it was recorded under', () => {
      // "Cleanup delete frozen into QASandbox": the id, in lower case, beside
      // a navigation that says Frozen Dataset.
      render(<AuditTrailViewer entries={[frozenRemoval, entries[1]]} />);

      expect(screen.getByTestId('audit-module-aud-cleanup').textContent).toBe('Frozen Dataset');
      expect(screen.getByTestId('audit-module-aud-2').textContent).toBe('DataOps');
      expect(screen.queryByText('frozen')).toBeNull();
      expect(screen.queryByText('dataops')).toBeNull();
    });

    it('is said once, where the action already names it', () => {
      // "Forge clone forge into …" said it twice.
      render(<AuditTrailViewer entries={[forgeRun, entries[0]]} />);

      expect(screen.queryByTestId('audit-module-aud-forge')).toBeNull();
      expect(screen.queryByTestId('audit-module-aud-1')).toBeNull();
      expect(screen.getByTestId('audit-aud-forge').textContent).toContain('Forge clone');
    });

    it('is shown as recorded when the navigation has no name for it', () => {
      render(<AuditTrailViewer entries={[{ ...frozenRemoval, module: 'cli' }]} />);

      expect(screen.getByTestId('audit-module-aud-cleanup').textContent).toBe('cli');
    });

    it('is named in the reader’s language', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<AuditTrailViewer entries={[frozenRemoval, forgeRun]} />);

        expect(screen.getByTestId('audit-module-aud-cleanup').textContent).toBe(
          'Jeu de données figé',
        );
        // "Clonage Forge" names it already.
        expect(screen.queryByTestId('audit-module-aud-forge')).toBeNull();
        expect(screen.getByRole('option', { name: 'Jeu de données figé' })).toBeDefined();
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  it('writes when a run ended at the clock of who reads it, as the other pages do', () => {
    render(<AuditTrailViewer entries={entries} />);
    expect(screen.getByText(atTheClock('2026-02-20T10:00:00Z', 'medium'))).toBeDefined();
    expect(screen.queryByText('2026-02-20 10:00:00')).toBeNull();
  });

  it('tells apart by their ids two orgs one alias named in turn, and those alone', () => {
    const orgs = [
      { orgId: '00D000000000001AAA', orgAlias: 'scratch' },
      { orgId: '00D000000000002AAA', orgAlias: 'scratch' },
      { orgId: '00D000000000003AAA', orgAlias: 'uat' },
    ];
    render(<AuditTrailViewer entries={entries} facets={{ modules: [], orgs }} />);
    const offered = within(screen.getByTestId('org-filter')).getAllByRole('option');
    expect(offered.map((option) => option.textContent).slice(-3)).toEqual([
      'scratch (00D000000000001AAA)',
      'scratch (00D000000000002AAA)',
      'uat',
    ]);
  });

  it('says of a run filed under an alias alone which org it is thought to be of, and offers it with that org', () => {
    const filed: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-alias',
      orgId: 'uat',
      orgAlias: 'uat',
      likelyOrgId: '00D000000000003AAA',
    };
    render(<AuditTrailViewer entries={[forgeRun, filed]} />);

    expect(screen.getByTestId('audit-aud-alias').textContent).toContain('into uat');
    expect(screen.getByTestId('audit-org-deduced-aud-alias').textContent).toBe(
      'The run kept only the alias: 00D000000000003AAA is deduced from what that alias has ' +
        'named at another time, and the run may have written to another org.',
    );
    expect(screen.queryByTestId('audit-org-deduced-aud-forge')).toBeNull();
    const filter = screen.getByTestId('org-filter');
    fireEvent.change(filter, { target: { value: '00D000000000003AAA' } });
    expect(screen.queryByTestId('audit-aud-forge')).toBeNull();
    expect(screen.getByTestId('audit-aud-alias')).toBeDefined();
  });

  it('should show entry details', () => {
    render(<AuditTrailViewer entries={entries} />);
    expect(screen.getByText('Records: 500')).toBeDefined();
  });

  it('says which org a run wrote, where from, how it ended and what the guard decided', () => {
    render(<AuditTrailViewer entries={[forgeRun]} />);
    const row = screen.getByTestId('audit-aud-forge');

    expect(row.textContent).toContain('into target-sandbox');
    expect(row.textContent).toContain('from source-uat');
    expect(row.textContent).toContain('Partial');
    expect(row.textContent).toContain('Guard: confirmed');
  });

  it('lists what the run did per object, naming only the columns it filled', () => {
    render(<AuditTrailViewer entries={[forgeRun]} />);
    const row = screen.getByTestId('audit-aud-forge');

    expect(row.textContent).toContain('Account 3 created · 1 failed');
    // An upsert is counted apart: Salesforce does not say which way it went.
    expect(row.textContent).toContain('Contact 5 upserted');
    // An object the run wrote nothing to is not listed.
    expect(row.textContent).not.toContain('Case');
  });

  it('counts apart the rows a cancel kept from the target', () => {
    // Neither written nor failed: the entry of a load cancelled while an
    // object was written said what it wrote and what failed, and nothing of
    // the rows it never sent.
    const cancelledLoad: AuditLogEntry = {
      id: 'aud-frozen',
      action: 'frozen_load',
      module: 'frozen',
      orgId: '00D000000000001AAA',
      outcome: 'partial',
      objects: [
        {
          objectApiName: 'Account',
          created: 200,
          updated: 0,
          deleted: 0,
          failed: 1,
          notSent: 299,
        },
      ],
      details: {},
      timestamp: '2026-09-25T08:00:00.000Z',
    };
    render(<AuditTrailViewer entries={[cancelledLoad]} />);

    expect(screen.getByTestId('audit-aud-frozen').textContent).toContain(
      'Account 200 created · 1 failed · 299 not sent',
    );
  });

  it('counts apart from the deleted a license the org took back with the set a run took back', () => {
    // The run deleted the set; Salesforce took the license back with it. The
    // entry listed the license's object with nothing to say of it.
    const usersRun: AuditLogEntry = {
      id: 'aud-users',
      action: 'users_apply',
      module: 'recovery',
      orgId: '00D000000000001AAA',
      outcome: 'success',
      objects: [
        {
          objectApiName: 'PermissionSetAssignment',
          created: 0,
          updated: 0,
          deleted: 1,
          failed: 0,
        },
        {
          objectApiName: 'PermissionSetLicenseAssign',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          goneWithTheRun: 1,
        },
      ],
      details: {},
      timestamp: '2026-12-03T08:00:00.000Z',
    };
    render(<AuditTrailViewer entries={[usersRun]} />);

    const lines = [...screen.getByTestId('audit-aud-users').querySelectorAll('li')].map(
      (li) => li.textContent,
    );
    expect(lines).toEqual([
      'PermissionSetAssignment 1 deleted',
      'PermissionSetLicenseAssign 1 taken back by the org with what the run deleted',
    ]);
  });

  it('counts apart what a restore brought back from the recycle bin', () => {
    const restore: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-restore-bin',
      action: 'backup_restore',
      module: 'dataops',
      objects: [
        {
          objectApiName: 'Contact',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          broughtBack: 800,
        },
      ],
    };
    render(<AuditTrailViewer entries={[restore]} />);

    expect(screen.getByTestId('audit-aud-restore-bin').querySelector('li')?.textContent).toBe(
      'Contact 800 brought back from the recycle bin',
    );
  });

  it('counts apart, after what was written, the records written without a field the target refused', () => {
    const clone: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-forge-without',
      objects: [
        {
          objectApiName: 'Contact',
          created: 3,
          updated: 0,
          deleted: 0,
          failed: 1,
          writtenWithoutFields: 2,
        },
      ],
    };
    render(<AuditTrailViewer entries={[clone]} />);

    // One count for both: the entry keeps how many records, the run's
    // results which refused each field.
    expect(screen.getByTestId('audit-aud-forge-without').querySelector('li')?.textContent).toBe(
      'Contact 3 created · 2 written without a field the target refused · 1 failed',
    );
  });

  it('counts after the failed, apart, the records a call may have written before its answer was lost', () => {
    const clone: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-forge-unanswered',
      objects: [
        {
          objectApiName: 'Contact',
          created: 3,
          updated: 0,
          deleted: 0,
          failed: 2,
          mayHaveBeenWritten: 2,
        },
      ],
    };
    render(<AuditTrailViewer entries={[clone]} />);

    expect(screen.getByTestId('audit-aud-forge-unanswered').querySelector('li')?.textContent).toBe(
      'Contact 3 created · 2 failed · 2 may be in the target, their call unanswered',
    );
  });

  it('counts after what was written the records a stopped run left with a lookup empty or as drafts', () => {
    const stoppedRun: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-autopilot-stopped',
      action: 'autopilot_execute',
      module: 'autopilot',
      outcome: 'partial',
      objects: [
        {
          objectApiName: 'Order',
          created: 8,
          updated: 0,
          deleted: 0,
          failed: 0,
          lookupsLeftEmpty: 3,
          statusesNotGivenBack: 5,
        },
      ],
    };
    render(<AuditTrailViewer entries={[stoppedRun]} />);

    expect(screen.getByTestId('audit-aud-autopilot-stopped').querySelector('li')?.textContent).toBe(
      'Order 8 created · 3 kept a lookup empty, the run stopped · 5 left drafts, the run stopped',
    );
  });

  it('says the records of a run that kept a lookup it could not fill', () => {
    const run: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-autopilot-lookups',
      action: 'autopilot_execute',
      module: 'autopilot',
      outcome: 'partial',
      objects: [
        {
          objectApiName: 'Account',
          created: 8,
          updated: 0,
          deleted: 0,
          failed: 0,
          lookupsNotFilled: 3,
        },
      ],
    };
    render(<AuditTrailViewer entries={[run]} />);

    expect(screen.getByTestId('audit-aud-autopilot-lookups').querySelector('li')?.textContent).toBe(
      'Account 8 created · 3 kept a lookup empty, filling it failed',
    );
  });

  it('says the records left drafts by a refused status, on a run that never stopped, as such', () => {
    // Under the stop's column, an order whose activation the target refused
    // read "left a draft, the run stopped" on a run that ran to its end.
    const run: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-autopilot-statuses',
      action: 'autopilot_execute',
      module: 'autopilot',
      outcome: 'partial',
      objects: [
        {
          objectApiName: 'Order',
          created: 3,
          updated: 0,
          deleted: 0,
          failed: 0,
          statusesNotApplied: 1,
        },
      ],
    };
    render(<AuditTrailViewer entries={[run]} />);

    expect(
      screen.getByTestId('audit-aud-autopilot-statuses').querySelector('li')?.textContent,
    ).toBe('Order 3 created · 1 left a draft, its status not given back');
  });

  it('names an object of a clone a cancel stopped before it wrote, with the rows it never sent', () => {
    // Nothing created, nothing failed: what the cancel kept from the target
    // is all there is to say of the object, and the entry says why it stopped.
    const cancelledClone: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-forge-cancelled',
      outcome: 'stopped',
      guard: 'allowed',
      objects: [
        { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 0, notSent: 2 },
      ],
      details: { code: 'RUN_CANCELLED' },
    };
    render(<AuditTrailViewer entries={[cancelledClone]} />);
    const row = screen.getByTestId('audit-aud-forge-cancelled');

    expect(row.textContent).toContain('Stopped');
    expect(row.querySelectorAll('li')).toHaveLength(1);
    expect(row.querySelector('li')?.textContent).toBe('Account 2 not sent');
    expect(row.textContent).toContain('Code: RUN_CANCELLED');
  });

  it('names an object the run skipped whole, told apart from one it did nothing to', () => {
    // Nothing in any column, an object a clone skipped before it could count
    // its records was not listed: the entry of a run that lost it read as
    // that of a run that never met it.
    const skippedRun: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-forge-skipped',
      outcome: 'failure',
      objects: [
        { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 7 },
        {
          objectApiName: 'Contract',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          skipped: 'uncounted',
        },
        {
          objectApiName: 'Task__c',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 2,
          skipped: 'counted',
        },
        { objectApiName: 'Case', created: 0, updated: 0, deleted: 0, failed: 0 },
      ],
    };
    render(<AuditTrailViewer entries={[skippedRun]} />);
    const row = screen.getByTestId('audit-aud-forge-skipped');

    expect([...row.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Account 7 failed',
      'Contract skipped, record count unknown',
      'Task__c skipped · 2 failed',
    ]);
  });

  it('says a removal the user stopped was cancelled, with what it deleted by then', () => {
    // Recorded as partial, a stopped removal read as one the org had refused
    // part of; only Live Operations said the user had stopped it.
    const stopped: AuditLogEntry = {
      id: 'aud-removal-cancelled',
      action: 'cleanup_delete',
      module: 'forge',
      orgId: '00D000000000001AAA',
      orgAlias: 'target-sandbox',
      outcome: 'cancelled',
      guard: 'allowed',
      objects: [{ objectApiName: 'Contact', created: 0, updated: 0, deleted: 2, failed: 0 }],
      details: {},
      timestamp: '2026-10-13T10:00:00.000Z',
    };
    render(<AuditTrailViewer entries={[stopped]} />);
    const row = screen.getByTestId('audit-aud-removal-cancelled');

    expect(row.textContent).toContain('Cancelled');
    expect(row.textContent).not.toContain('Partial');
    expect(row.querySelector('li')?.textContent).toBe('Contact 2 deleted');
  });

  it('says a deployment SandForge left running in the org was left running, and names it', () => {
    // A deployment that outlasted its wait read "Failed" while the org went on
    // with it, and one a command line stopped waiting on had no entry.
    const leftRunning: AuditLogEntry = {
      id: 'aud-deploy-left-running',
      action: 'metadata_deploy',
      module: 'compare',
      orgId: '00D000000000001AAA',
      orgAlias: 'target-sandbox',
      outcome: 'unsettled',
      guard: 'allowed',
      objects: [],
      details: { deployId: '0Af000000000002' },
      timestamp: '2026-12-02T10:00:00.000Z',
    };
    render(<AuditTrailViewer entries={[leftRunning]} />);
    const row = screen.getByTestId('audit-aud-deploy-left-running');

    expect(row.textContent).toContain('Left running');
    expect(row.textContent).not.toContain('Failed');
    expect(row.textContent).toContain('Deployment Status id: 0Af000000000002');
  });

  it('says a removal took up what an earlier one left, and when that one ended', () => {
    // Counted alone, the few records a second removal took read as the
    // removal of the whole run.
    const removal: AuditLogEntry = {
      id: 'aud-removal',
      action: 'cleanup_delete',
      module: 'frozen',
      orgId: '00D000000000001AAA',
      orgAlias: 'target-sandbox',
      outcome: 'success',
      guard: 'allowed',
      objects: [{ objectApiName: 'Order', created: 0, updated: 0, deleted: 2, failed: 0 }],
      leftBy: '2026-09-29T15:51:27.295Z',
      details: {},
      timestamp: '2026-09-29T16:10:00.000Z',
    };
    render(
      <AuditTrailViewer entries={[removal, { ...removal, id: 'aud-first', leftBy: undefined }]} />,
    );

    expect(screen.getByTestId('audit-left-by-aud-removal').textContent).toBe(
      `picked up where the removal of ${atTheClock('2026-09-29T15:51:27.295Z', 'medium')} left off`,
    );
    expect(screen.queryByTestId('audit-left-by-aud-first')).toBeNull();
  });

  describe('the link from an entry to its run', () => {
    const untraced: AuditLogEntry = { ...forgeRun, id: 'aud-untraced', operationId: 'op-gone' };
    const noId: AuditLogEntry = { ...forgeRun, id: 'aud-no-id', operationId: undefined };

    it('is offered only on an entry whose run has a lineage graph kept', () => {
      render(
        <AuditTrailViewer
          entries={[forgeRun, untraced, noId]}
          runsWithLineage={new Set(['op-1'])}
          onOpenRun={vi.fn()}
        />,
      );

      expect(screen.getByTestId('audit-view-run-aud-forge').textContent).toBe('View run');
      expect(screen.queryByTestId('audit-view-run-aud-untraced')).toBeNull();
      expect(screen.queryByTestId('audit-view-run-aud-no-id')).toBeNull();
    });

    it('opens the run the entry records', () => {
      const onOpenRun = vi.fn();
      render(
        <AuditTrailViewer
          entries={[forgeRun]}
          runsWithLineage={new Set(['op-1'])}
          onOpenRun={onOpenRun}
        />,
      );

      fireEvent.click(screen.getByTestId('audit-view-run-aud-forge'));

      expect(onOpenRun).toHaveBeenCalledWith('op-1');
    });

    it('is not offered when nothing can open a run', () => {
      render(<AuditTrailViewer entries={[forgeRun]} runsWithLineage={new Set(['op-1'])} />);
      expect(screen.queryByTestId('audit-view-run-aud-forge')).toBeNull();
    });
  });

  it('should show filters', () => {
    render(<AuditTrailViewer entries={entries} />);
    expect(screen.getByTestId('audit-filters')).toBeDefined();
  });

  it('should filter by action', () => {
    render(<AuditTrailViewer entries={entries} />);
    const actionSelect = screen.getByTestId('audit-filters').querySelectorAll('select')[0];
    fireEvent.change(actionSelect, { target: { value: 'seed_execute' } });
    expect(screen.getByTestId('audit-aud-1')).toBeDefined();
    expect(screen.queryByTestId('audit-aud-2')).toBeNull();
  });

  it('should filter by module', () => {
    render(<AuditTrailViewer entries={entries} />);
    const moduleSelect = screen.getByTestId('audit-filters').querySelectorAll('select')[1];
    fireEvent.change(moduleSelect, { target: { value: 'dataops' } });
    expect(screen.getByTestId('audit-aud-2')).toBeDefined();
    expect(screen.queryByTestId('audit-aud-1')).toBeNull();
  });

  it('hands module and org to the host when it filters the trail itself', () => {
    // The host filters the whole trail, not the page on screen: its filter
    // reaches entries the page never held.
    const onFilterChange = vi.fn();
    render(
      <AuditTrailViewer
        entries={[forgeRun]}
        facets={{
          modules: ['forge', 'sync'],
          orgs: [
            { orgId: '00D000000000001AAA', orgAlias: 'target-sandbox' },
            { orgId: '00D000000000003AAA' },
          ],
        }}
        filter={{ module: 'forge' }}
        onFilterChange={onFilterChange}
      />,
    );

    fireEvent.change(screen.getByTestId('org-filter'), {
      target: { value: '00D000000000003AAA' },
    });

    expect(onFilterChange).toHaveBeenCalledWith({
      module: 'forge',
      orgId: '00D000000000003AAA',
    });
    // Offered from the whole trail, including a module this page does not
    // hold, under the name the navigation gives it.
    expect(screen.getByRole('option', { name: 'Sync' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'Forge' })).toHaveProperty('value', 'forge');
    // An org recorded without an alias is offered under its id.
    expect(screen.getByRole('option', { name: '00D000000000003AAA' })).toBeDefined();
  });

  it('offers the next entries when the host holds more than the page', () => {
    const onShowMore = vi.fn();
    render(<AuditTrailViewer entries={[forgeRun]} total={240} onShowMore={onShowMore} />);

    expect(screen.getByText('Showing 1 of 240')).toBeDefined();
    fireEvent.click(screen.getByTestId('audit-show-more'));
    expect(onShowMore).toHaveBeenCalledTimes(1);
  });

  it('offers nothing more once every entry is on screen', () => {
    render(<AuditTrailViewer entries={[forgeRun]} total={1} onShowMore={vi.fn()} />);

    expect(screen.queryByTestId('audit-show-more')).toBeNull();
  });

  it('says how a run was set up and let through, and the user it wrote as, in words', () => {
    const setUp: AuditLogEntry = {
      ...forgeRun,
      userId: 'sha256:0123456789ab',
      context: {
        anonymized: true,
        contactPoints: 'neutralized',
        reviewSkipped: true,
        simulatedMinutesBefore: 6,
        rehearsedMinutesBefore: 2,
        firedOnInsert: { flow: 2, trigger: 1, process: 0, workflowRule: 0, unread: ['processes'] },
        firedOnUpdate: { flow: 1, trigger: 0, process: 0, workflowRule: 0 },
        confirmed: ['automation', 'emails', 'volume'],
        decisions: [
          { kind: 'map_value', count: 2, rows: 9 },
          { kind: 'ignore', count: 1 },
        ],
      },
    };

    render(<AuditTrailViewer entries={[setUp]} />);

    expect(screen.getByTestId('audit-context-aud-forge').textContent).toBe(
      [
        'Anonymized',
        'Emails and phones neutralized',
        'Review skipped',
        'Simulated 6 min before',
        'Rehearsed 2 min before',
        'Fires on insert: 2 flows, 1 Apex trigger',
        'automation partly unread',
        'Fires on update: 1 flow',
        'Confirmed: what fires on insert and update, the emails that may go out, the records to write',
        'Decisions: values mapped: 2 (9 rows), gaps ignored: 1',
        'User sha256:0123456789ab',
      ].join(' · '),
    );
  });

  it('says under the prediction what the target did after a command-line run, or that it was not observed', () => {
    const observed: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-observed',
      surface: 'cli',
      context: {
        anonymized: false,
        contactPoints: 'kept',
        reviewSkipped: false,
        firedOnInsert: { flow: 1, trigger: 1, process: 0, workflowRule: 0, unread: [] },
      },
      orgReaction: {
        made: [{ objectApiName: 'Task', count: 20 }],
        late: [],
        untied: [],
        jobs: [
          { jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 },
          { jobType: 'Queueable', status: 'Queued', count: 1, errors: 0 },
        ],
        looked: 50,
        notLooked: 0,
      },
    };
    const quiet: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-quiet',
      orgReaction: {
        made: [],
        late: [],
        untied: [],
        jobs: [],
        ofCalls: [{ objectApiName: 'Event', count: 5 }],
        looked: 50,
        notLooked: 0,
        cut: true,
      },
    };
    const skipped: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-skipped',
      orgReaction: {
        made: [],
        late: [],
        untied: [],
        jobs: [],
        looked: 0,
        notLooked: 0,
        notObserved: 'apiBudget',
      },
    };

    render(<AuditTrailViewer entries={[observed, quiet, skipped]} />);

    const said = screen.getByTestId('audit-org-reaction-aud-observed');
    expect(said.textContent).toBe(
      "After the run, the target's automation made: Task: 20 · Apex jobs: Queueable: 2 (1 failed)",
    );
    // Under the prediction, which it answers.
    const context = screen.getByTestId('audit-context-aud-observed');
    expect(context.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('audit-org-reaction-aud-quiet').textContent).toBe(
      "After the run, the target's automation made nothing tied to the run's records · perhaps written by the run itself, in a call whose answer never came: Event: 5 · read cut at its request budget",
    );
    expect(screen.getByTestId('audit-org-reaction-aud-skipped').textContent).toBe(
      'After the run: not observed',
    );
  });

  it('says nothing after the run of an entry that keeps no such read, the panel’s among them', () => {
    render(<AuditTrailViewer entries={[forgeRun]} />);

    expect(screen.queryByTestId('audit-org-reaction-aud-forge')).toBeNull();
  });

  it('says nothing fires on insert when nothing did, and what the config kept for a run that never got there', () => {
    const quiet: AuditLogEntry = {
      ...forgeRun,
      context: {
        anonymized: false,
        contactPoints: 'kept',
        reviewSkipped: false,
        firedOnInsert: { flow: 0, trigger: 0, process: 0, workflowRule: 0, unread: [] },
      },
    };
    const refused: AuditLogEntry = {
      ...forgeRun,
      id: 'aud-refused',
      context: { anonymized: false, contactPoints: 'neutralized', reviewSkipped: false },
    };

    render(<AuditTrailViewer entries={[quiet, refused]} />);

    expect(screen.getByTestId('audit-context-aud-forge').textContent).toBe(
      'Not anonymized · Emails and phones kept as read · Nothing fires on insert',
    );
    expect(screen.getByTestId('audit-context-aud-refused').textContent).toBe(
      'Not anonymized · Emails and phones neutralized',
    );
  });

  it.each([
    ['fr', fr, 'dans la cible', /Essai à blanc/],
    ['de', de, 'im Ziel', /Probe\b|geprobt|Probelauf/],
  ] as const)(
    'names a rehearsal in %s with the words its button says, not the old ones',
    async (lng, catalogue, where, old) => {
      // Forge's button became « Essai à blanc » and „Probelauf“, the trail
      // still saying « Répétition Forge », « Répété 2 min avant », „Forge-Probe“.
      // Those were Automation's dry run, which writes nothing: the button now
      // says the rehearsal happens in the target, and so does the trail.
      const rehearsal: AuditLogEntry = {
        ...forgeRun,
        action: 'forge_rehearse',
        context: {
          anonymized: false,
          contactPoints: 'neutralized',
          reviewSkipped: false,
          rehearsedMinutesBefore: 2,
        },
      };
      i18n.addResourceBundle(lng, 'translation', catalogue, true, true);
      await i18n.changeLanguage(lng);
      try {
        render(<AuditTrailViewer entries={[rehearsal]} />);

        const row = screen.getByTestId('audit-aud-forge');
        const badge = catalogue.reports.auditActions.forge_rehearse;
        expect(catalogue.forgeRun.rehearsal.action).toContain(where);
        expect(badge).toContain(where);
        expect(within(row).getByText(badge)).toBeDefined();
        expect(screen.getByTestId('audit-context-aud-forge').textContent).toContain(`${where} 2 `);
        expect(row.textContent).not.toMatch(old);
      } finally {
        await i18n.changeLanguage('en');
      }
    },
  );

  it('shows no set-up line for an entry that says nothing of it', () => {
    render(<AuditTrailViewer entries={[forgeRun]} />);

    expect(screen.queryByTestId('audit-context-aud-forge')).toBeNull();
  });

  it('exports the trail as filtered, with the action picked on the tab', () => {
    const onExport = vi.fn();
    render(<AuditTrailViewer entries={entries} onExport={onExport} />);

    fireEvent.click(screen.getByTestId('audit-export-csv'));
    fireEvent.change(screen.getByTestId('action-filter'), { target: { value: 'seed_execute' } });
    fireEvent.click(screen.getByTestId('audit-export-json'));

    expect(onExport.mock.calls).toEqual([
      ['csv', undefined],
      ['json', 'seed_execute'],
    ]);
  });

  it('holds its export buttons while an export is made, and offers none without a host', () => {
    const onExport = vi.fn();
    const { rerender } = render(
      <AuditTrailViewer entries={entries} onExport={onExport} exporting />,
    );

    for (const button of ['audit-export-csv', 'audit-export-json']) {
      pressFromTheKeyboard(screen.getByTestId(button));
      expect(screen.getByTestId(button).getAttribute('aria-disabled')).toBe('true');
      // The Enter that started the export left the keyboard there.
      expect(keyboardOn()).toBe(button);
    }
    expect(onExport).not.toHaveBeenCalled();

    rerender(<AuditTrailViewer entries={entries} />);
    expect(screen.queryByTestId('audit-export-csv')).toBeNull();
  });
});

/** Every action the audit trail records: an action added to the type without a label here fails to compile. */
const EVERY_ACTION: Readonly<Record<AuditAction, true>> = {
  org_connect: true,
  org_disconnect: true,
  seed_execute: true,
  sync_execute: true,
  backup_create: true,
  backup_restore: true,
  anonymize_execute: true,
  masking_verify: true,
  delete_execute: true,
  compare_execute: true,
  pipeline_run: true,
  pipeline_approval: true,
  settings_change: true,
  template_create: true,
  template_update: true,
  template_delete: true,
  forge_execute: true,
  forge_verify: true,
  sync_verify: true,
  seed_verify: true,
  forge_rehearse: true,
  seed_csv_import: true,
  seed_clone: true,
  autopilot_execute: true,
  frozen_load: true,
  metadata_deploy: true,
  realtime_sync: true,
  subject_erase: true,
  cleanup_delete: true,
  empty_undo: true,
  checkpoint_take: true,
  checkpoint_rewind: true,
  checkpoint_undo: true,
  checkpoint_export: true,
  checkpoint_import: true,
  checkpoint_replay: true,
  users_apply: true,
};

describe('audit action labels', () => {
  it('names every action the audit trail records, so none shows as its raw key', () => {
    const labels: Record<string, string> = en.reports.auditActions;
    const unlabelled = Object.keys(EVERY_ACTION).filter((action) => !(action in labels));
    expect(unlabelled).toEqual([]);
  });
});
