/**
 * Doc/code drift guard for the Migration module page.
 *
 * The page said what an SFDMU import changes in no org, and nothing of what
 * the configuration it makes then writes. One `fieldMapping` cut the write of
 * its object down to the mapped fields: an export renaming `BillingCity` onto
 * `ShippingCity` wrote ShippingCity alone and dropped every other field of
 * every record, unsaid. The page now says what a mapping, an exclusion and a
 * values mapping make a run write.
 *
 * Each test states the code it depends on, and fails first if that code moved.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');

// Normalised: the assertions below are LF-anchored and miss on a CRLF checkout.
const DOC = readFileSync(resolve(HERE, 'migration.md'), 'utf8').replace(/\r\n/g, '\n');

function source(path: string): string {
  return readFileSync(resolve(REPO_ROOT, path), 'utf8');
}

const SFDMU_IMPORTER = source('packages/extension/src/modules/migration/SfdmuImporter.ts');
const FIELD_MAPPING = source('packages/extension/src/modules/sync/FieldMapping.ts');
const SYNC_HANDLER = source('packages/extension/src/bridge/handlers/SyncOpsHandler.ts');

describe('docs/modules/migration.md', () => {
  it('says a fieldMapping renames its field and every other field is copied as read', () => {
    // Positive control: the importer makes each export mapping a rename, and
    // the mapped record keeps every field read but those taken or excluded.
    expect(SFDMU_IMPORTER).toContain(
      "const type: MappingType = m.sourceField === m.targetField ? 'direct' : 'rename';",
    );
    expect(SFDMU_IMPORTER).toContain('excludedFields: obj.excludedFields,');
    expect(FIELD_MAPPING).toContain(
      'Object.entries(read).filter(([field]) => !dropped.has(nameKey(field))),',
    );

    expect(DOC).toContain('A `fieldMapping` renames its field and that field alone');
    expect(DOC).toContain('a mapping does not narrow the write to the mapped fields');
    expect(DOC).toContain('`excludedFields` are not written, renamed or not');
  });

  it('says the object comes from the query, and a filter with it', () => {
    // Positive control: the importer reads both from the query, where a real
    // export holds them.
    expect(SFDMU_IMPORTER).toContain('readSfdmuQuery(entry.query).object');
    expect(SFDMU_IMPORTER).toContain('where: whereOf(obj),');
    expect(SFDMU_IMPORTER).toContain(
      'if (entry.read.where !== undefined) return entry.read.where;',
    );

    expect(DOC).toContain('Its name comes from the FROM of its `query`, as in SFDMU');
    expect(DOC).toContain("the query's WHERE filter and ORDER BY are carried over");
    expect(DOC).toContain(
      'A `where` key, which SFDMU does not read, counts only for a query with no WHERE',
    );
  });

  it('says the deletes go first, the last listed first, as SFDMU runs them', () => {
    // Positive control: the configuration takes the entries in SFDMU's order.
    expect(SFDMU_IMPORTER).toContain('this.convert(inRunOrder(kept, keepOrder))');
    expect(SFDMU_IMPORTER).toContain('deletes(entry) ? [entry.set, 0, keepOrder ? at : -at]');

    expect(DOC).toContain('SFDMU deletes before it writes, the last object listed first');
    expect(DOC).toContain('under `keepObjectOrderWhileExecute`');
  });

  it('says a delete is shown on Simulate & run before its run, opened from here or from Saved', () => {
    const HOOK = source('packages/webview/src/pages/Sync/useSyncPageData.ts');
    const PAGE = source('packages/webview/src/pages/Sync/SyncPage.tsx');
    // Positive control: the execute step lists the opened configuration's
    // objects and holds Run until it has, and Saved opens one there, as Open
    // in Sync does: no Run now sends one to the run unseen.
    expect(PAGE).toContain('{!busy && openedConfigEntries !== null && (');
    expect(PAGE).toContain('filesNeedSave || filesNeedAsIs || transformsNeedField || openedUnread');
    expect(HOOK).toContain('setOpenedConfig({ id: configId, label });');
    expect(HOOK).not.toContain('handleRunSavedConfig');

    expect(DOC).toContain(
      "**Open in Sync**, and **Open** on Sync's Saved tab, say what each object does above **Run the sync**",
    );
    expect(DOC).not.toContain('**Run now**');
    expect(DOC).not.toContain('Execute step');
  });

  it('names the page as the panel does, and the name it had', () => {
    const EN = JSON.parse(source('packages/webview/src/i18n/locales/en.json')) as {
      nav: Record<string, string>;
    };
    const PALETTE = source('packages/webview/src/components/CommandPalette/CommandPalette.tsx');
    // Positive control: the panel's label, and the palette that still finds
    // the page by its route, migration.
    expect(EN.nav.migration).toBe('SFDMU Import');
    expect(PALETTE).toContain('keywords: [route],');

    expect(DOC.startsWith('# SFDMU Import\n')).toBe(true);
    expect(DOC).toContain('Called Migration until 1.83.0');
  });

  it('says a run neutralizes emails and phone numbers, and where the box that keeps them is', () => {
    const PAGE = source('packages/webview/src/pages/Migration/MigrationPage.tsx');
    const CONTACT_POINTS = source('packages/extension/src/modules/sync/syncContactPoints.ts');
    expect(CONTACT_POINTS).toContain(
      'return config.keepContactPoints === true ? undefined : new ContactPointNeutralizer(salt);',
    );
    expect(PAGE).toContain('...(keepContactPoints ? { keepContactPoints: true } : {}),');

    expect(DOC).toContain('Emails and phone numbers, which SFDMU copies as read');
    expect(DOC).toContain(
      'Untick **Neutralize emails and phone numbers** under **Run it from Sync**',
    );
  });

  it('says a record with an empty field of its key is refused, not created', () => {
    const MATCH_KEYS = source('packages/extension/src/modules/sync/syncMatchKeys.ts');
    // Positive control: a row whose key has an empty part is refused, and the
    // dry run counts it.
    expect(MATCH_KEYS).toContain("refused: 'MATCH_KEY_EMPTY',");
    expect(MATCH_KEYS).toContain('counts.empty++;');

    expect(DOC).toContain('| A record with an empty field of its key');
    expect(DOC).toContain(
      'Refused, not created: Sync cannot find it in the target by its key. A contact upserted on `Email` that has none is not written',
    );
  });

  it('says the fields of a key go as read, and an export keyed on an email is named', () => {
    const CONTACT_POINTS = source('packages/extension/src/modules/sync/syncContactPoints.ts');
    // Positive control: the run leaves its key out of the neutralizer, and the
    // import names the objects whose key holds an email or a phone field.
    expect(CONTACT_POINTS).toContain(
      'const written = asRead.size > 0 ? fields.filter((field) => !asRead.has(field.name)) : fields;',
    );
    expect(SFDMU_IMPORTER).toContain("add('contactPointKey', reachable.join(', '));");

    expect(DOC).toContain("but for the fields of an object's key, written as read");
    expect(DOC).toContain(
      'An `externalId` that holds an email or a phone field, such as `Email` or `LastName;MobilePhone`',
    );
    expect(DOC).toContain('Key the object on other fields to write them unreachable');
  });

  it('says a mapping is read under the flag SFDMU reads it under, the two files with it', () => {
    expect(SFDMU_IMPORTER).toContain(
      'fieldMapping: entry.useFieldMapping ? [...fieldItems, ...entry.fieldMapping] : [],',
    );
    expect(SFDMU_IMPORTER).toContain(
      "? files.valueRows.filter((row) => isItsRow(row) && row.value.trim() !== '')",
    );

    expect(DOC).toContain('With the flag off or absent SFDMU ignores them, and so does the import');
    expect(DOC).toContain('Under `useValuesMapping`, the rows of `ValueMapping.csv`');
  });

  it('says how each key of an export finds the records, and where the row sets another', () => {
    const KEYS = source('packages/extension/src/modules/migration/sfdmuKeys.ts');
    const PAGE = source('packages/webview/src/pages/Migration/MigrationPage.tsx');
    const EN = JSON.parse(source('packages/webview/src/i18n/locales/en.json')) as {
      syncParts: { matchMode: Record<string, string> };
    };
    // Positive control: the key the importer reads, and the control the page
    // shows: the guide sent its reader to one the page did not have.
    expect(SFDMU_IMPORTER).toContain('matchKey: obj.key.matchKey');
    expect(KEYS).toContain("fields.push('LastName', 'FirstName');");
    expect(PAGE).toMatch(/<ObjectSetEditor[^/]*matchOnFields/);
    expect(EN.syncParts.matchMode.label).toBe('Match by');
    expect(EN.syncParts.matchMode.fields).toBe('Match on fields');

    expect(DOC).toContain('set **Match by** to **Match on fields** and name one to five fields');
    expect(DOC).toContain('is matched on as the lookup to that parent, `AccountId` or `Region__c`');
    expect(DOC).toContain('Kept, matched on `LastName` and `FirstName`');
    expect(DOC).toContain('**Simulate** counts them first');
    expect(DOC).not.toContain('Not carried yet');
  });

  it('lists what is not carried, each row of it one the importer says', () => {
    // Positive control: each note the table promises is one the importer emits.
    for (const code of [
      'excluded',
      'readonly',
      'readonlyWhereLeft',
      'readonlyNoKey',
      'noQuery',
      'unknownOperation',
      'deletesElsewhere',
      'mockAllFields',
      'notCopied',
      'csvSource',
      'duplicate',
      'delete',
      'updateKey',
      'defaultKey',
      'upsertKey',
      'personNameKey',
      'unusableKey',
      'parentKey',
      'unnamedParentKey',
      'fieldMappingOff',
      'valueRows',
      'limit',
      'queryClause',
      'whereRefused',
      'deleteOldData',
      'mockFields',
      'settings',
      'contactPoints',
      'objectSets',
    ]) {
      expect(SFDMU_IMPORTER).toContain(`'${code}'`);
    }

    expect(DOC).toContain('## What the import does not carry');
    expect(DOC).toContain('`DeleteSource`, `DeleteHierarchy`');
    expect(DOC).toContain('the fields are left out of the write rather than copied');
    expect(DOC).toContain('A key the import does not know never fails it');
    expect(DOC).toContain('An object Sync does not copy: `RecordType`, `CurrencyType`');
    expect(DOC).toContain('`useSourceCSVFile: true`');
  });

  it('gives the command that runs an export, with the words it reads and refuses', () => {
    const COMMAND = source('packages/extension/cli/sfdmuExport.ts');
    // Positive control: the flag, what it refuses beside it, and where the
    // summary lists the notes.
    expect(COMMAND).toContain("export const SFDMU_FLAG = '--sfdmu';");
    expect(COMMAND).toContain("['--object', '--where', '--operation', '--store']");
    expect(COMMAND).toContain('{ sfdmu: { file: run.file, notes: run.notes } }');

    expect(DOC).toContain(
      'npx sandforge sync --sfdmu export.json --source <alias> --target <alias> --dry-run',
    );
    expect(DOC).toContain('the summary lists them under `sfdmu.notes`');
    expect(DOC).toContain('`--match <Object>=<Field>[,<Field>...]` gives the fields to match on');
    expect(DOC).toContain('`csvfile` as the source or the target is refused by name');
  });

  it('says the fields written are those the query’s SELECT names, every field read all the same', () => {
    const TARGET_WRITE_FIELDS = source('packages/extension/src/modules/sync/targetWriteFields.ts');
    const SYNC_ORCHESTRATOR = source('packages/extension/src/modules/sync/SyncOrchestrator.ts');
    // Positive control: the read names its fields from the source's describe,
    // the importer keeps the query, and the run leaves out what it does not
    // select, its key and a mapping's source field kept.
    expect(SYNC_HANDLER).toContain('const describe = () => conn.describe(safeObj);');
    expect(SYNC_HANDLER).toMatch(
      /described = \(\s*await describeCached\(config\.sourceOrgId, safeObj, describe\)\s*\)\.fields\.map\(\(field\) => field\.name\);/,
    );
    expect(SFDMU_IMPORTER).toContain('query: obj.query,');
    expect(TARGET_WRITE_FIELDS).toContain(
      'const leftOut = [...target.creatable].filter((field) => !kept.has(field.toLowerCase()));',
    );
    expect(TARGET_WRITE_FIELDS).toContain("objectConfig.externalIdField ?? '',");
    expect(SYNC_ORCHESTRATOR).toContain(
      'withFieldsOfItsQuery(withKeyAsTargetNamesIt(objectConfig, access.target), access.target)',
    );

    expect(DOC).toContain(
      "Sync writes the fields the query's SELECT names, as SFDMU does, with the fields each object is matched on",
    );
    expect(DOC).toContain("though Sync still reads every field the source org's describe lists");
    expect(DOC).toContain(
      'names no list Sync follows: the object writes every field the target lets the run write, and the page says so of it',
    );
    expect(DOC).not.toContain("not the field list of the export's `query`");
  });
});
