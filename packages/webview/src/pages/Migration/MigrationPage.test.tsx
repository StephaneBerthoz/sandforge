import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { loadSchemaIssues } from '../../utils/schemaIssuesLoader';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { MigrationPage } from './MigrationPage';

/* ------------------------------------------------------------------ */
/* Mock bridge hooks                                                   */
/* ------------------------------------------------------------------ */

/** A mutation as the page reads it, its state set by each test. */
interface MockMutationState {
  mutate: ReturnType<typeof vi.fn>;
  data: Record<string, unknown> | null;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  reset: ReturnType<typeof vi.fn>;
}

function mutationState(data: Record<string, unknown> | null = null): MockMutationState {
  return { mutate: vi.fn(), data, loading: false, error: null, errorCode: null, reset: vi.fn() };
}

/** migration:import-sfdmu, migration:save-sync-config and migration:pick-file. */
let importState = mutationState();
let saveState = mutationState();
let pickState = mutationState();

/** Every channel the page set up a mutation on. */
const asked = new Set<string>();

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    asked.add(type);
    if (type === 'migration:import-sfdmu') return importState;
    if (type === 'migration:save-sync-config') return saveState;
    if (type === 'migration:pick-file') return pickState;
    return mutationState();
  },
}));

/** Converted SyncConfig as returned by the SFDMU importer. */
const sfdmuConfig: Record<string, unknown> = {
  id: 'cfg-1',
  name: 'SFDMU Import',
  description: 'Imported from SFDMU export.json',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'External_Id__c',
      fieldMappings: [{ sourceField: 'a', targetField: 'b', type: 'rename' }],
      transformRules: [],
      excludedFields: ['CreatedDate'],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 1,
    },
    {
      objectApiName: 'Contact',
      operation: 'insert',
      fieldMappings: [],
      transformRules: [
        { type: 'prefix', config: { prefix: 'QA-' } },
        { type: 'suffix', config: { suffix: '-x' } },
      ],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 2,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};

const [account, contact] = sfdmuConfig.objects as Array<Record<string, unknown>>;

beforeEach(() => {
  importState = mutationState();
  saveState = mutationState();
  pickState = mutationState();
  asked.clear();
  useAppStore.setState({ currentRoute: 'migration', navigationIntent: null });
  useOrgStore.setState({
    orgs: [
      { id: 'org-a', alias: 'devA', username: 'a@e.com', orgType: 'Sandbox', tags: [] },
      { id: 'org-b', alias: 'devB', username: 'b@e.com', orgType: 'Sandbox', tags: [] },
    ] as never,
  });
});

function typePath(value: string): void {
  fireEvent.change(screen.getByTestId('migration-path-input'), { target: { value } });
}

describe('MigrationPage — the file to import', () => {
  it('opens on the SFDMU export.json importer, with no card for a CSV or JSON data file', () => {
    // "CSV or JSON file" promised its columns mapped to Salesforce fields: it
    // read the column names, dropped the rows and named the object after the
    // file, so a run copied the source org's own records.
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-page')).toBeDefined();
    expect(screen.getByTestId('migration-source-card').textContent).toContain('SFDMU export.json');
    expect(screen.queryByTestId('migration-type-universal')).toBeNull();
    expect(screen.getByTestId('migration-page').textContent).not.toMatch(/CSV or JSON/);
    expect(asked.has('migration:import')).toBe(false);
  });

  it('sends a CSV file of records to Seed’s CSV Upload, which loads its rows', () => {
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-csv-data').textContent).toContain(
      "Seed's CSV Upload loads a CSV file's rows into an org.",
    );

    fireEvent.click(screen.getByTestId('migration-csv-data-btn'));

    expect(useAppStore.getState().currentRoute).toBe('seed');
    expect(useAppStore.getState().navigationIntent).toEqual({ route: 'seed', seedMode: 'csv' });
  });

  it('offers neutral example paths, not Windows ones', () => {
    // "C:/projects/sfdmu/export.json" was the example on Linux and macOS too.
    render(<MigrationPage />);
    const input = screen.getByTestId('migration-path-input') as HTMLInputElement;
    expect(input.placeholder).toBe('/path/to/export.json');
    typePath('relative/export.json');
    expect(screen.getByText(/The path must be absolute/).textContent).not.toMatch(/C:/);
  });

  it('fills File path with the file Browse… picked in the window’s dialog', () => {
    const { rerender } = render(<MigrationPage />);

    fireEvent.click(screen.getByTestId('migration-browse-btn'));
    expect(pickState.mutate).toHaveBeenCalledTimes(1);

    pickState = mutationState({ filePath: '/home/user/sfdmu/export.json' });
    rerender(<MigrationPage />);

    expect((screen.getByTestId('migration-path-input') as HTMLInputElement).value).toBe(
      '/home/user/sfdmu/export.json',
    );
    fireEvent.click(screen.getByTestId('migration-import-btn'));
    expect(importState.mutate).toHaveBeenCalledWith({ filePath: '/home/user/sfdmu/export.json' });
  });

  it('leaves File path as typed when the dialog was closed', () => {
    const { rerender } = render(<MigrationPage />);
    typePath('/home/user/typed/export.json');
    fireEvent.click(screen.getByTestId('migration-browse-btn'));

    pickState = mutationState({});
    rerender(<MigrationPage />);

    expect((screen.getByTestId('migration-path-input') as HTMLInputElement).value).toBe(
      '/home/user/typed/export.json',
    );
  });

  it('says why Browse… was refused', () => {
    pickState = { ...mutationState(), error: 'pick a file there' };
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-browse-error').textContent).toContain('pick a file there');
  });

  it('should keep the import button disabled while the path is empty', () => {
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-import-btn').hasAttribute('disabled')).toBe(true);
  });

  it('should reject a relative path with a validation error', () => {
    render(<MigrationPage />);
    typePath('relative/path/export.json');
    expect(screen.getByText(/The path must be absolute/)).toBeDefined();
    expect(screen.getByTestId('migration-import-btn').hasAttribute('disabled')).toBe(true);
    expect(importState.mutate).not.toHaveBeenCalled();
  });

  it('refuses a .csv path: the importer takes an export.json', () => {
    render(<MigrationPage />);
    typePath('/home/user/data.csv');
    expect(screen.getByText('Unsupported file extension. Expected: .json.')).toBeDefined();
    expect(screen.getByTestId('migration-import-btn').hasAttribute('disabled')).toBe(true);
  });

  it('should send migration:import-sfdmu with the trimmed absolute path', () => {
    render(<MigrationPage />);
    typePath('  /home/user/sfdmu/export.json  ');
    fireEvent.click(screen.getByTestId('migration-import-btn'));
    expect(importState.mutate).toHaveBeenCalledWith({ filePath: '/home/user/sfdmu/export.json' });
  });

  it('should accept a Windows drive path', () => {
    render(<MigrationPage />);
    typePath('C:\\projects\\sfdmu\\export.json');
    fireEvent.click(screen.getByTestId('migration-import-btn'));
    expect(importState.mutate).toHaveBeenCalledWith({
      filePath: 'C:\\projects\\sfdmu\\export.json',
    });
  });

  it('should display the error carried by a failed response payload', () => {
    importState = mutationState({ success: false, error: 'Invalid import path: not absolute.' });
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-error').textContent).toContain(
      'Invalid import path: not absolute.',
    );
  });

  it('says which objects an export sends to another object, in the page’s words, and offers nothing to save', () => {
    importState = mutationState({
      success: false,
      code: 'TARGET_OBJECT_MAPPED',
      objects: ['Account → Lead (Name → Company)', 'Contact → Staff__c'],
      error: 'The English the host logs.',
    });
    render(<MigrationPage />);

    const text = screen.getByTestId('migration-error').textContent ?? '';
    expect(text).toContain('Nothing was imported');
    expect(text).toContain('Account → Lead (Name → Company); Contact → Staff__c');
    expect(text).not.toContain('The English the host logs.');
    expect(screen.queryByTestId('migration-save-sync-btn')).toBeNull();
  });

  it.each([
    ['NOT_JSON', [], /is not JSON/],
    ['NO_OBJECTS', [], /lists no object/],
    ['OBJECT_NOT_NAMED', ['objects[1] (SELECT Id)'], /objects\[1\] \(SELECT Id\)/],
    ['INVALID_EXPORT', ['objects[0].query'], /objects\[0\]\.query/],
  ])('says in the page’s words why %s imported nothing', (code, objects, said) => {
    importState = mutationState({
      success: false,
      code,
      objects,
      error: 'The host’s words, not the page’s.',
    });
    render(<MigrationPage />);

    const banner = screen.getByTestId('migration-error');
    expect(banner.textContent).toMatch(said);
    expect(banner.textContent).not.toContain('The host’s words');
    expect(screen.queryByTestId('migration-result')).toBeNull();
  });

  it('should display a bridge-level error', () => {
    importState = { ...mutationState(), error: 'Request timed out' };
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-error').textContent).toContain('Request timed out');
  });

  it('should show the loading state while importing', () => {
    importState = { ...mutationState(), loading: true };
    render(<MigrationPage />);
    const button = screen.getByTestId('migration-import-btn');
    expect(button.textContent).toBe('Importing…');
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('should reset the form and the mutations when starting a new import', () => {
    const { rerender } = render(<MigrationPage />);
    typePath('/home/user/sfdmu/export.json');
    importState = mutationState({ success: true, config: sfdmuConfig });
    rerender(<MigrationPage />);
    fireEvent.click(screen.getByTestId('migration-reset-btn'));
    expect(importState.reset).toHaveBeenCalled();
    expect(saveState.reset).toHaveBeenCalled();
    importState = mutationState();
    rerender(<MigrationPage />);
    expect((screen.getByTestId('migration-path-input') as HTMLInputElement).value).toBe('');
  });

  it('says the file it imported in one line once imported, its box and buttons gone', () => {
    // The card stayed whole above the configuration it made: the path, its
    // hint, Browse… and Import, which a second press would run again.
    const { rerender } = render(<MigrationPage />);
    typePath('/home/user/sfdmu/export.json');
    importState = mutationState({ success: true, config: sfdmuConfig });
    rerender(<MigrationPage />);

    expect(screen.getByTestId('migration-source-card').textContent).toBe(
      'Imported from /home/user/sfdmu/export.json',
    );
    expect(screen.queryByTestId('migration-path-input')).toBeNull();
    expect(screen.queryByTestId('migration-browse-btn')).toBeNull();
    expect(screen.queryByTestId('migration-import-btn')).toBeNull();
    // New import, beside the title, on one line.
    const again = screen.getByTestId('migration-reset-btn');
    expect(again.textContent).toBe('New import');
    expect(again.className).toContain('whitespace-nowrap');
  });

  it('hands the keyboard of Import, gone with its card, to the line that says what was imported', () => {
    const { rerender } = render(<MigrationPage />);
    typePath('/home/user/sfdmu/export.json');
    pressFromTheKeyboard(screen.getByTestId('migration-import-btn'));
    importState = { ...mutationState(), loading: true };
    rerender(<MigrationPage />);
    expect(keyboardOn()).toBe('migration-import-btn');
    importState = mutationState({ success: true, config: sfdmuConfig });
    rerender(<MigrationPage />);
    expect(keyboardOn()).toBe('migration-imported-from');
  });

  it('names itself SFDMU Import, for what it does: it converts a file and writes nothing', () => {
    // "Migration" promised a move of data, on a page that writes nothing.
    render(<MigrationPage />);
    expect(screen.getByTestId('page-header').textContent).toContain('SFDMU Import');
    expect(screen.getByTestId('page-header').textContent).not.toContain('Migration');
  });
});

describe('MigrationPage — the imported config', () => {
  beforeEach(() => {
    importState = mutationState({ success: true, config: sfdmuConfig });
  });

  it('lists each object once, in the editor, with what it carries under its row in the plural it takes', () => {
    // The objects were listed twice, read-only above the editor, and the
    // counts read "1 field mappings".
    render(<MigrationPage />);
    expect(screen.getByTestId('migration-result')).toBeDefined();
    expect(screen.queryByTestId('migration-objects')).toBeNull();
    expect(screen.getAllByText('Account')).toHaveLength(1);
    expect(screen.getByTestId('object-detail-Account').textContent).toBe(
      '1 field mapping · 0 transform rules · 1 excluded field',
    );
    expect(screen.getByTestId('object-detail-Contact').textContent).toBe(
      '0 field mappings · 2 transform rules · 0 excluded fields',
    );
    expect(screen.getByTestId('migration-raw-config')).toBeDefined();
  });
});

describe('MigrationPage — what the import did not carry over', () => {
  const imported = (notes?: unknown[]) => {
    importState = mutationState({ success: true, config: sfdmuConfig, notes });
    render(<MigrationPage />);
  };

  it('says each thing above the save, by object, a note on the whole file naming none', () => {
    imported([
      { code: 'contactPoints' },
      { code: 'settings', detail: 'allOrNone, bulkApiVersion' },
      { code: 'excluded', object: 'Attachment' },
      { code: 'mockFields', object: 'Account', detail: 'Name, Phone' },
      { code: 'everyField', object: 'Account', detail: 'all' },
      { code: 'limit', object: 'Contact', detail: '10' },
    ]);

    const items = within(screen.getByTestId('migration-notes')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Sync writes every email address/),
      expect.stringContaining('allOrNone, bulkApiVersion'),
      expect.stringMatching(/^Attachment:.*excluded/),
      expect.stringMatching(/^Account:.*Name, Phone/),
      'Account: Its query selects all, not a list of fields Sync can follow, so Sync copies ' +
        "every field the source org describes. To leave one out, add it to the export's " +
        'excludedFields.',
      expect.stringMatching(/^Contact:.*LIMIT 10/),
    ]);
    const notes = screen.getByTestId('migration-notes');
    const forSync = screen.getByTestId('migration-for-sync');
    expect(notes.compareDocumentPosition(forSync) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ['excluded', undefined],
    ['readonly', undefined],
    ['readonlyMatched', 'ProductCode'],
    ['readonlyWhereLeft', undefined],
    ['readonlyNoKey', 'A__r.B__r.Name'],
    ['noQuery', undefined],
    ['unknownOperation', 'Merge'],
    ['deletesElsewhere', 'DeleteSource'],
    ['mockAllFields', undefined],
    ['notCopied', undefined],
    ['csvSource', 'Account.csv'],
    ['duplicate', 'objectSets[0].objects[0]'],
    ['delete', 'HardDelete'],
    ['updateKey', 'Name'],
    ['defaultKey', 'Name'],
    ['upsertKey', 'Name'],
    ['personNameKey', undefined],
    ['contactPointKey', 'Email'],
    ['unusableKey', 'Name;Phone;Fax;Site'],
    ['parentKey', 'Region__r.Name'],
    ['unnamedParentKey', 'Lead_Contact__r.Email'],
    ['fieldMappingOff', '2'],
    ['valueRows', 'Rating (Cold)'],
    ['notMaster', undefined],
    ['limit', '10'],
    ['queryClause', 'OFFSET 5'],
    ['queryUnread', undefined],
    ['whereRefused', undefined],
    ['deleteOldData', undefined],
    ['mockFields', 'Name'],
    ['nameDiffers', 'Lead'],
    ['settings', 'allOrNone'],
    ['everyField', 'FIELDS(ALL)'],
    ['contactPoints', undefined],
    ['objectSets', '2'],
    ['mappingFileUnread', 'FieldMapping.csv'],
  ])('words the note %s, with what it names', (code, detail) => {
    imported([{ code, object: 'Account', detail }]);

    const text = screen.getByTestId('migration-notes').textContent ?? '';
    expect(text).not.toContain('migration.notes');
    if (detail !== undefined) expect(text).toContain(detail);
  });

  it('names the lookup to match on in place of a key through a relationship no object of the export is named after', () => {
    imported([
      {
        code: 'unnamedParentKey',
        object: 'Site__c',
        detail: 'Lead_Contact__r.Email',
        lookup: 'Lead_Contact__c',
      },
    ]);

    expect(screen.getByTestId('migration-notes').textContent).toContain(
      'set Match by to Match on fields and name its lookup, Lead_Contact__c, if this export or ' +
        'an earlier run copies the parent',
    );
  });

  // A run leaves the fields an object is matched on as read, and the page
  // said every address and number was written unreachable.
  it('says the fields of a key go as read, and names each object whose key holds an email', () => {
    imported([
      { code: 'contactPoints' },
      { code: 'contactPointKey', object: 'Contact', detail: 'Email' },
    ]);

    const items = within(screen.getByTestId('migration-notes')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining(
        "The fields of an object's key, its External ID or the fields it is matched on, are " +
          'written as read all the same.',
      ),
      "Contact: Its key holds Email, which Sync writes as the source holds it, so the target org's " +
        'automation can reach these addresses or numbers. To write them unreachable, key it on ' +
        'other fields on its row.',
    ]);
    // The box that neutralizes them says it too.
    expect(document.body.textContent).toContain(
      "the fields of an object's key are still written as read",
    );
  });

  it('says once, of every object, what it says of several', () => {
    imported([
      { code: 'upsertKey', object: 'Account', detail: 'Name' },
      { code: 'upsertKey', object: 'Region__c', detail: 'Name' },
      { code: 'upsertKey', object: 'Contact', detail: 'LastName, FirstName' },
    ]);

    const items = within(screen.getByTestId('migration-notes')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      "Account, Region__c: Sync matches on Name, the export's key. A record with an empty field " +
        'there, or a lookup there at a record the target does not hold, is refused, not ' +
        'created, and so are two records that hold the same values ' +
        'there, rather than one picked: Simulate counts them before you run.',
      expect.stringMatching(/^Contact: Sync matches on LastName, FirstName, the export's key\./),
    ]);
  });

  // A record whose key has an empty field is refused: an upsert on Email
  // created no contact without one, and the note spoke of duplicates alone.
  it('says a record with an empty key field is refused, for an update too', () => {
    imported([{ code: 'updateKey', object: 'Account', detail: 'Name' }]);

    const items = within(screen.getByTestId('migration-notes')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      "Account: Sync finds each record to update by Name, the export's key. A record with an " +
        'empty field there, one the target does not hold, or one it holds twice, is refused: ' +
        'Simulate counts them before you run.',
    ]);
  });

  it('says, of what is not carried, what the product does instead', () => {
    // The notes said what was not carried, and nothing of what to do.
    imported([
      { code: 'limit', object: 'Contact', detail: '10' },
      { code: 'notMaster', object: 'Account' },
      { code: 'deleteOldData', object: 'Case' },
      { code: 'mockAllFields', object: 'Lead' },
    ]);

    const [limit, notMaster, deleteOldData, mockAll] = within(screen.getByTestId('migration-notes'))
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    expect(limit).toContain('set a filter on its row, a range of CreatedDate for instance');
    expect(limit).toContain('Forge with Depth ALL and Records per object set to A sample');
    expect(notMaster).toContain('copies only those related to the records of the other objects');
    expect(deleteOldData).toContain('DataOps → Emptying → Empty objects');
    // An honest note: never "copy, then mask", which writes the real values first.
    expect(mockAll).toContain("name in the export's mockFields only the fields to keep out");
    expect(mockAll).not.toMatch(/mask/i);
  });

  it('opens Empty objects on the run’s target with the objects SFDMU would empty first', () => {
    imported([
      { code: 'deleteOldData', object: 'Case' },
      { code: 'deleteOldData', object: 'Contact' },
    ]);

    const empty = screen.getByTestId('migration-empty-first') as HTMLButtonElement;
    expect(empty.disabled).toBe(true);
    expect(screen.getByTestId('migration-empty-first-hint').textContent).toBe(
      'Pick the target org under Run it from Sync to empty these objects there.',
    );

    fireEvent.change(screen.getByTestId('migration-run-target'), { target: { value: 'org-b' } });
    fireEvent.click(screen.getByTestId('migration-empty-first'));

    expect(useAppStore.getState().navigationIntent).toMatchObject({
      route: 'dataops',
      targetOrgId: 'org-b',
      emptyObjects: ['Case', 'Contact'],
    });
    expect(useOrgStore.getState().selectedOrgId).toBe('org-b');
  });

  it('shows nothing of the kind when the import carried everything', () => {
    imported([]);

    expect(screen.queryByTestId('migration-notes')).toBeNull();
    expect(screen.getByTestId('migration-for-sync')).toBeTruthy();
  });
});

describe('MigrationPage — saving the import and opening it in Sync', () => {
  beforeEach(() => {
    importState = mutationState({ success: true, config: sfdmuConfig });
  });

  type SentConfig = Record<string, unknown> & { objects: Array<Record<string, unknown>> };

  function pickOrgs(): void {
    fireEvent.change(screen.getByTestId('migration-run-source'), { target: { value: 'org-a' } });
    fireEvent.change(screen.getByTestId('migration-run-target'), { target: { value: 'org-b' } });
  }

  /** Pick the two orgs, name the configuration, save, and return what was sent. */
  function saveAndRead(name = 'Nightly accounts'): { name: string; config: SentConfig } {
    pickOrgs();
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), { target: { value: name } });
    fireEvent.click(screen.getByTestId('migration-save-sync-btn'));
    expect(saveState.mutate).toHaveBeenCalledTimes(1);
    return saveState.mutate.mock.calls[0][0] as { name: string; config: SentConfig };
  }

  /** The host's answer to the save, as the page reads it on its next render. */
  function hostSaved(rerender: (ui: React.ReactElement) => void, id = 'cfg-9'): void {
    saveState = { ...saveState, data: { success: true, id, name: 'Nightly accounts' } };
    rerender(<MigrationPage />);
  }

  it('runs nothing itself: no Run sync, and no sync:execute or sync:simulate set up', () => {
    // Its Run sync waited 120 s, said "Try again" while the host went on
    // writing, and a second click wrote every record twice.
    render(<MigrationPage />);
    expect(screen.queryByTestId('migration-run-btn')).toBeNull();
    expect(screen.queryByText('Run sync')).toBeNull();
    expect(asked.has('sync:execute')).toBe(false);
    expect(asked.has('sync:simulate')).toBe(false);
  });

  it('opens the configuration saved on Sync’s execute step, between the orgs picked', () => {
    const { rerender } = render(<MigrationPage />);
    saveAndRead();
    expect(screen.queryByTestId('migration-open-in-sync-btn')).toBeNull();

    hostSaved(rerender);
    expect(screen.getByTestId('migration-save-sync-saved').textContent).toBe(
      'Saved as the Sync configuration “Nightly accounts”: the Sync page lists it with its saved configurations, and a schedule can run it.',
    );
    fireEvent.click(screen.getByTestId('migration-open-in-sync-btn'));

    expect(useAppStore.getState().currentRoute).toBe('sync');
    expect(useAppStore.getState().navigationIntent).toEqual({
      route: 'sync',
      sourceOrgId: 'org-a',
      targetOrgId: 'org-b',
      syncConfig: { id: 'cfg-9', name: 'Nightly accounts' },
    });
  });

  it('keeps Save off once the configuration on screen is saved: a second save would be refused its name', () => {
    const { rerender } = render(<MigrationPage />);
    saveAndRead();
    hostSaved(rerender);
    expect((screen.getByTestId('migration-save-sync-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('hands the keyboard of Save, off once done, to what it was saved as', () => {
    const { rerender } = render(<MigrationPage />);
    pickOrgs();
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), {
      target: { value: 'Nightly accounts' },
    });
    pressFromTheKeyboard(screen.getByTestId('migration-save-sync-btn'));
    saveState = { ...saveState, loading: true };
    rerender(<MigrationPage />);
    expect(keyboardOn()).toBe('migration-save-sync-btn');
    saveState = { ...saveState, loading: false };
    hostSaved(rerender);
    expect(keyboardOn()).toBe('migration-save-sync-saved');
  });

  it('offers no Open in Sync for a configuration changed since it was saved', () => {
    // Sync would have opened what was saved, not what the page shows.
    const { rerender } = render(<MigrationPage />);
    saveAndRead();
    hostSaved(rerender);

    fireEvent.click(screen.getByTestId('remove-obj-Contact'));

    expect(screen.queryByTestId('migration-open-in-sync-btn')).toBeNull();
    expect(screen.getByTestId('migration-save-sync-changed').textContent).toBe(
      'Changed since it was saved as “Nightly accounts”: save it under another name to open it in Sync.',
    );
    expect((screen.getByTestId('migration-save-sync-btn') as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('saves the config as edited here, between the orgs picked here, under the name given', () => {
    render(<MigrationPage />);
    fireEvent.click(screen.getByTestId('remove-obj-Contact'));

    const sent = saveAndRead('  Nightly accounts  ');

    expect(sent.name).toBe('Nightly accounts');
    expect(sent.config).toMatchObject({ sourceOrgId: 'org-a', targetOrgId: 'org-b' });
    // Excluded fields, mappings and add-on fields go as the import gave them.
    expect(sent.config.objects).toEqual([account]);
    expect(sent.config.name).toBe('SFDMU Import');
  });

  it('saves the emails and phone numbers neutralized, as Sync does, unless the box is unticked', () => {
    // SFDMU copies them as read; Sync's own box is on a step Open in Sync skips.
    const { rerender } = render(<MigrationPage />);
    const toggle = screen.getByTestId('migration-contact-points-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(screen.getByLabelText('Neutralize emails and phone numbers (recommended)')).toBe(toggle);

    expect(saveAndRead().config).not.toHaveProperty('keepContactPoints');

    hostSaved(rerender);
    fireEvent.click(toggle);
    // Changed since it was saved: Open in Sync would open the neutralized one.
    expect(screen.queryByTestId('migration-open-in-sync-btn')).toBeNull();
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), {
      target: { value: 'Nightly accounts as read' },
    });
    fireEvent.click(screen.getByTestId('migration-save-sync-btn'));
    expect(saveState.mutate.mock.calls[1][0].config).toMatchObject({ keepContactPoints: true });
  });

  it('saves an object with the operation, External ID, batch size and filter edited here', () => {
    render(<MigrationPage />);
    fireEvent.change(screen.getByLabelText('Operation — Contact'), { target: { value: 'upsert' } });
    fireEvent.change(screen.getByLabelText('External ID — Contact'), {
      target: { value: 'Ext_Key__c' },
    });
    fireEvent.change(screen.getByLabelText('Batch size — Contact'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('WHERE clause — Contact'), {
      target: { value: 'LastName != null' },
    });

    expect(saveAndRead().config.objects).toEqual([
      account,
      {
        ...contact,
        operation: 'upsert',
        externalIdField: 'Ext_Key__c',
        batchSize: 50,
        where: 'LastName != null',
      },
    ]);
  });

  it('shows the fields an import matches on, and saves them as they are', () => {
    // The page asked for an External ID, which an account's Name is not, and
    // had no control to match on fields, though its guide said to set it.
    const onName = { ...account, externalIdField: undefined, matchKey: ['Name', 'Phone'] };
    importState = mutationState({
      success: true,
      config: { ...sfdmuConfig, objects: [onName, contact] },
    });
    render(<MigrationPage />);

    expect((screen.getByTestId('match-mode-Account') as HTMLSelectElement).value).toBe('fields');
    expect((screen.getByTestId('match-key-Account') as HTMLInputElement).value).toBe('Name, Phone');
    expect(screen.queryByTestId('migration-edit-problem')).toBeNull();

    expect(saveAndRead().config.objects).toEqual([onName, contact]);
  });

  it('matches an object on the fields typed on its row, in place of its External ID', () => {
    render(<MigrationPage />);
    fireEvent.change(screen.getByTestId('match-mode-Account'), { target: { value: 'fields' } });
    // No key yet: the External ID the row no longer shows is not kept for it.
    expect(screen.getByTestId('migration-edit-problem').textContent).toMatch(
      /^An upsert of Account needs a key/,
    );

    const typed = (value: string): HTMLInputElement => {
      const box = screen.getByTestId('match-key-Account') as HTMLInputElement;
      fireEvent.change(box, { target: { value } });
      return screen.getByTestId('match-key-Account') as HTMLInputElement;
    };
    // As typed: a comma waits for the field after it.
    expect(typed('Name,').value).toBe('Name,');
    const five = 'Name, Phone, Fax, Site, Rating';
    expect(typed(five).value).toBe(five);
    expect(screen.queryByTestId('migration-edit-problem')).toBeNull();
    typed(`${five}, Industry`);
    expect(screen.getByTestId('migration-edit-problem').textContent).toContain(
      'Account is matched on 6 fields: a key holds 5 at most.',
    );
    typed('Name, Phone');
    expect(screen.queryByTestId('migration-edit-problem')).toBeNull();

    const [sent] = saveAndRead().config.objects;
    expect(sent).toMatchObject({ operation: 'upsert', matchKey: ['Name', 'Phone'] });
    expect(sent).not.toHaveProperty('externalIdField');
    expect(sent).not.toHaveProperty('keyMode');
  });

  // Saved, it went by the source's record Ids, which only an org copied from
  // it has: between two others it found none of its records. The command line
  // refused the same file.
  it.each(['unusableKey', 'parentKey', 'unnamedParentKey'])(
    'does not save an update whose key Sync cannot hold (%s) until fields are named for it',
    (code) => {
      const byId = { ...contact, operation: 'update', transformRules: [] };
      importState = mutationState({
        success: true,
        config: { ...sfdmuConfig, objects: [account, byId] },
        notes: [{ code, object: 'Contact', detail: 'FirstName;LastName;Email;Phone;Fax;Title' }],
      });
      render(<MigrationPage />);
      pickOrgs();
      fireEvent.change(screen.getByTestId('migration-save-sync-name'), { target: { value: 'N' } });

      expect(screen.getByTestId('migration-edit-problem').textContent).toBe(
        'Sync cannot hold the key the file gives Contact, and an update of it would go by the ' +
          "source org's record Ids, which only an org copied from it has. On its row, set Match " +
          'by to Match on fields and name the fields, or leave the object out.',
      );
      const save = screen.getByTestId('migration-save-sync-btn') as HTMLButtonElement;
      expect(save.disabled).toBe(true);

      // The way out it names: fields to match on, on the object's row.
      fireEvent.change(screen.getByTestId('match-mode-Contact'), { target: { value: 'fields' } });
      expect(save.disabled).toBe(true);
      fireEvent.change(screen.getByTestId('match-key-Contact'), { target: { value: 'Email' } });
      expect(screen.queryByTestId('migration-edit-problem')).toBeNull();
      expect(saveAndRead().config.objects[1]).toMatchObject({
        operation: 'update',
        matchKey: ['Email'],
      });
    },
  );

  it('saves an update the export matches on Id as it is, as SFDMU does', () => {
    const byId = { ...contact, operation: 'update', transformRules: [] };
    importState = mutationState({
      success: true,
      config: { ...sfdmuConfig, objects: [byId] },
      notes: [],
    });
    render(<MigrationPage />);

    expect(screen.queryByTestId('migration-edit-problem')).toBeNull();
    expect(saveAndRead().config.objects).toEqual([byId]);
  });

  it('gives a row its External ID back when it goes back to it', () => {
    render(<MigrationPage />);
    const mode = (value: string): void => {
      fireEvent.change(screen.getByTestId('match-mode-Account'), { target: { value } });
    };
    mode('fields');
    fireEvent.change(screen.getByTestId('match-key-Account'), { target: { value: 'Name' } });
    mode('externalId');

    expect(saveAndRead().config.objects).toEqual([account, contact]);
  });

  it('puts a removed object back as imported, where it stood', () => {
    render(<MigrationPage />);
    fireEvent.change(screen.getByTestId('match-mode-Account'), { target: { value: 'fields' } });
    fireEvent.click(screen.getByTestId('remove-obj-Account'));

    const addRow = screen.getByTestId('add-object-row');
    fireEvent.change(within(addRow).getByRole('combobox'), { target: { value: 'Account' } });
    fireEvent.click(screen.getByTestId('add-object-btn'));

    expect(saveAndRead().config.objects).toEqual([account, contact]);
  });

  it('names each org with its type, and picks none until the user does', () => {
    useOrgStore.setState({
      orgs: [
        { id: 'org-a', alias: 'devA', username: 'a@e.com', orgType: 'Sandbox', tags: [] },
        {
          id: 'org-p',
          alias: '',
          username: 'p@e.com',
          orgId: '00D000000000002AAA',
          orgType: 'Production',
          tags: [],
        },
      ] as never,
    });
    render(<MigrationPage />);

    for (const testId of ['migration-run-source', 'migration-run-target']) {
      const select = screen.getByTestId(testId) as HTMLSelectElement;
      const options = Array.from(select.querySelectorAll('option'));
      expect(options.map((option) => option.textContent)).toEqual([
        'Select an org',
        'devA [SANDBOX]',
        // No alias: its Organization Id, never its username.
        '00D000000000002AAA [PROD]',
      ]);
      expect(select.value).toBe('');
      expect(options[0].disabled).toBe(true);
    }
  });

  it('asks for two different orgs, a name and a config Sync accepts before it offers to save', () => {
    render(<MigrationPage />);
    const save = (): HTMLButtonElement =>
      screen.getByTestId('migration-save-sync-btn') as HTMLButtonElement;

    fireEvent.change(screen.getByTestId('migration-save-sync-name'), {
      target: { value: 'Nightly accounts' },
    });
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByTestId('migration-run-source'), { target: { value: 'org-a' } });
    fireEvent.change(screen.getByTestId('migration-run-target'), { target: { value: 'org-a' } });
    expect(save().disabled).toBe(true);
    expect(screen.getByTestId('migration-run-hint').textContent).toBe(
      'Pick two different orgs to save this import for Sync.',
    );
    pickOrgs();
    expect(save().disabled).toBe(false);
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), { target: { value: '   ' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), {
      target: { value: 'Nightly accounts' },
    });
    fireEvent.change(screen.getByLabelText('Operation — Contact'), { target: { value: 'upsert' } });
    expect(save().disabled).toBe(true);
    expect(screen.getByTestId('migration-edit-problem').textContent).toBe(
      'An upsert of Contact needs a key: an External ID both orgs share, or fields to match on. Name one on its row, or set the operation to insert.',
    );
    fireEvent.click(save());
    expect(saveState.mutate).not.toHaveBeenCalled();
  });

  it('keeps Save off once every object is removed, saying why', () => {
    render(<MigrationPage />);
    fireEvent.click(screen.getByTestId('remove-obj-Account'));
    fireEvent.click(screen.getByTestId('remove-obj-Contact'));
    pickOrgs();
    fireEvent.change(screen.getByTestId('migration-save-sync-name'), {
      target: { value: 'Nightly accounts' },
    });

    expect((screen.getByTestId('migration-save-sync-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId('migration-edit-problem').textContent).toBe(
      'Keep at least one object: a run with none would move nothing.',
    );
  });

  it('says the import changes nothing, and that Sync writes the records', () => {
    render(<MigrationPage />);
    const page = screen.getByTestId('migration-page').textContent ?? '';
    expect(page).toMatch(/Importing reads the file and changes nothing in any org/);
    expect(page).toMatch(/writes records to the target org/);
  });

  it('says why nothing was saved, in the page’s words, for each refusal of the host', () => {
    const refusal = (payload: Record<string, unknown>): string => {
      saveState = mutationState();
      const { unmount, rerender } = render(<MigrationPage />);
      saveAndRead();
      saveState = { ...saveState, data: { success: false, ...payload } };
      rerender(<MigrationPage />);
      const text = screen.getByTestId('migration-save-sync-error').textContent ?? '';
      expect(screen.queryByTestId('migration-open-in-sync-btn')).toBeNull();
      unmount();
      return text;
    };

    expect(refusal({ code: 'DUPLICATE_NAME' })).toContain(
      'A saved Sync configuration is already named “Nightly accounts”.',
    );
    // Sync copies a record's files when asked: "files" alone said it never did.
    const cannotCopy = refusal({ code: 'SYNC_CANNOT_COPY', objects: ['User', 'ContentVersion'] });
    expect(cannotCopy).toContain('Sync does not copy User, ContentVersion:');
    expect(cannotCopy).toContain(
      "file objects (a record's files go with it when Copy the files of these records is ticked in Sync)",
    );
    expect(
      refusal({ code: 'INVALID_CONFIG', reason: 'mode: Sync runs a full sync only' }),
    ).toContain(
      'Sync cannot run this configuration, so it was not saved — mode: Sync runs a full sync only',
    );
    expect(refusal({ code: 'NAME_REQUIRED' })).toContain(
      'Give the configuration a name, then save it.',
    );
  });

  it('says in the language of the page the rule of Sync the configuration breaks', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    await loadSchemaIssues();
    try {
      saveState = {
        ...saveState,
        data: {
          success: false,
          code: 'INVALID_CONFIG',
          reason:
            'objects.0.where: A WHERE clause may only filter: no LIMIT, OFFSET, ORDER BY, GROUP BY, ' +
            'HAVING, FOR, WITH, ALL ROWS, subquery or DML keyword, no semicolon or comment, and ' +
            'every parenthesis and quote closed.',
        },
      };
      render(<MigrationPage />);
      expect(screen.getByTestId('migration-save-sync-error').textContent).toContain(
        'objects[0].where : Un filtre ne fait que choisir des enregistrements : ni LIMIT,',
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('forgets the save with the import when a new import starts', () => {
    render(<MigrationPage />);
    fireEvent.click(screen.getByTestId('migration-reset-btn'));
    expect(saveState.reset).toHaveBeenCalled();
  });
});
