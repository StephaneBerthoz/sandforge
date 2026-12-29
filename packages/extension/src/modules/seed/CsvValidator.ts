import type {
  CsvColumnMapping,
  CsvValidationError,
  CsvValidationResult,
  RequiredFieldUnmapped,
} from '@sandforge/shared';
import { accountNamesOf, askedOfPersonAccounts, requiredFieldsUnmapped } from '@sandforge/shared';
import { hasValuesOfItsOwn } from '../forge/stages/RecordTypePicklists.js';
import { CELL_FORM_WORDS, csvCellValue, misreadCsvCell } from './csvCells.js';
import type { DescribeField } from './describeField.js';

/** The errors listed, at most: past them they are counted alone. */
const MAX_LISTED_ERRORS = 100;

/** The field types that list their values. */
const PICKLIST_TYPES: ReadonlySet<string> = new Set(['picklist', 'multipicklist']);

/** What a picklist holds a cell to. */
interface ListedValues {
  /** Its active values: a restricted one refuses a value set inactive too. */
  values: ReadonlySet<string>;
  /** Whether its describe says the org takes a value outside them. */
  open: boolean;
}

/** The values a picklist lists, or undefined for a field that lists none. */
function listedValues(field: DescribeField): ListedValues | undefined {
  if (!PICKLIST_TYPES.has(field.type.toLowerCase()) || !field.picklistValues?.length) {
    return undefined;
  }
  return {
    values: new Set(field.picklistValues.filter((pv) => pv.active !== false).map((pv) => pv.value)),
    open: field.restrictedPicklist === false,
  };
}

/** The values of a picklist's cell: several, `;`-separated, of a multi-select one. */
function cellValues(cell: string, field: DescribeField): string[] {
  if (field.type.toLowerCase() !== 'multipicklist') return [cell];
  return cell.split(';').flatMap((part) => part.trim() || []);
}

/** Whether a record is refused without a value of the field: the org gives it none itself. */
function needsValue(field: DescribeField): boolean {
  return !field.nillable && !field.defaultedOnCreate && field.defaultValue === null;
}

/**
 * The fields every new record needs that no column goes to: the check said
 * such a file valid, and the org refused each of its rows.
 */
function requiredUnmapped(
  fields: readonly DescribeField[],
  mapped: ReadonlySet<string>,
  objectApiName: string,
): RequiredFieldUnmapped[] {
  return requiredFieldsUnmapped(
    fields
      .filter((field) => field.createable !== false)
      .map((field) => ({ name: field.name, label: field.label, needsValue: needsValue(field) })),
    mapped,
    objectApiName,
  );
}

/** A cell of a unique field as the org compares it: as written, letters in any case for one. */
function uniqueValue(cell: string, field: DescribeField): string {
  const written = String(csvCellValue(cell, field.type));
  return field.caseSensitive ? written : written.toLowerCase();
}

/**
 * Validates CSV records against Salesforce field metadata.
 *
 * Checks for type mismatches, missing required fields, length violations,
 * invalid picklist values, and values given twice to a unique field. Every row is read and
 * every error counted, the first {@link MAX_LISTED_ERRORS} listed: a file is
 * judged on the share of its rows in error.
 */
export class CsvValidator {
  /**
   * Validate an array of CSV records against Salesforce field describe metadata.
   *
   * Validation rules applied per record per mapped column:
   * 1. **Type mismatch** -- number, date or checkbox field whose cell the import could not
   *    write as one.
   * 2. **Missing required** -- empty value of a non-nillable field the org gives no value itself,
   *    one of a person account's on the rows that hold a last name. In an org with person
   *    accounts, whose describe calls the name of either kind optional, an account's row that
   *    gives neither.
   * 3. **Length exceeded** -- value longer than field's `length` attribute.
   * 4. **Invalid picklist** -- value not in the active values of a restricted picklist
   *    (case-sensitive), each value of a multi-select picklist on its own. One outside the list
   *    of a picklist that takes others is counted, and refuses nothing.
   * 5. **Duplicate value** -- value an earlier row gives to the same unique field, or to
   *    `externalIdField`.
   *
   * Of the file as a whole, the fields every new record needs that no column goes to, unless
   * the rows update records by `externalIdField`.
   *
   * @param records - Array of CSV rows as key-value objects (string values).
   * @param columnMappings - Mappings from CSV headers to Salesforce fields.
   * @param describeFields - Salesforce field metadata from describe call.
   * @param externalIdField - The external ID the rows are matched on, when they are upserted.
   * @param objectApiName - The object the rows go to, which says whether a field is a standard status.
   * @returns Validation result, with the first errors found and the count of all.
   */
  validate(
    records: Record<string, string>[],
    columnMappings: CsvColumnMapping[],
    describeFields: DescribeField[],
    externalIdField?: string,
    objectApiName = '',
  ): CsvValidationResult {
    const errors: CsvValidationError[] = [];
    let errorCount = 0;
    const errorRows = new Set<number>();
    /** The rows the import keeps back (`csvRowsToSend`). */
    const unsentRows = new Set<number>();
    const report = (error: CsvValidationError): void => {
      errorCount++;
      errorRows.add(error.row);
      if (errors.length < MAX_LISTED_ERRORS) errors.push(error);
    };
    /** The values outside the list of a picklist that takes others, by field. */
    const unlisted = new Map<string, number>();

    const fieldMap = new Map(describeFields.map((f) => [f.name, f]));
    const columns = columnMappings.flatMap((mapping) => {
      const field = fieldMap.get(mapping.sfFieldApiName);
      if (!field) return [];
      /** The row each value of a unique field was first met on. */
      const firstRows =
        field.unique || field.name === externalIdField ? new Map<string, number>() : undefined;
      return [{ mapping, field, listed: listedValues(field), firstRows }];
    });

    /** Whether a row holds a value in one of `named`: an empty cell and one that says `null` hold none. */
    const gives = (record: Record<string, string>, named: typeof columns): boolean =>
      named.some(({ mapping: { csvHeader } }) => !['', 'null'].includes(record[csvHeader] ?? ''));
    /** The columns that give a row its last name, which a person account's alone holds. */
    const lastNames = columns.filter(({ field }) => field.name === 'LastName');
    /** The name each kind of account is asked for, which the describe says of neither. */
    const names = accountNamesOf(objectApiName, describeFields);
    const nameColumns = columns.filter(
      ({ field }) => field === names?.business || field === names?.person,
    );
    /** The column a row without a name is said at; none for rows a key may find an account by, without it. */
    const namedAt =
      nameColumns.find(({ field }) => field === names?.business) ??
      (externalIdField ? undefined : nameColumns[0]);

    // Per-row, per-column validation
    for (let rowIndex = 0; rowIndex < records.length; rowIndex++) {
      const record = records[rowIndex];

      for (const column of columns) {
        const { mapping, field, listed, firstRows } = column;
        const value = record[mapping.csvHeader] ?? '';
        const at = { row: rowIndex + 1, column: mapping.csvHeader, field: mapping.sfFieldApiName };
        // The import empties the field of a cell that says `null`.
        const empty = value === '' || value === 'null';

        // Missing required. A company's account goes in without a field of
        // a person account's, its empty cell being left out of what is sent.
        if (empty) {
          if (names && nameColumns.includes(column)) {
            if (column === namedAt && !gives(record, nameColumns)) {
              const [business, person] = [names.business.name, names.person.name];
              report({
                ...at,
                errorType: 'missing_required',
                message: `The row names no account: a business account needs "${business}", a person account "${person}"`,
                names: { business, person },
                value,
              });
            }
            continue;
          }
          const leftToPersons =
            value === '' && askedOfPersonAccounts(field.name) && !gives(record, lastNames);
          if (needsValue(field) && !leftToPersons) {
            report({
              ...at,
              errorType: 'missing_required',
              message: `Required field "${mapping.sfFieldApiName}" is empty`,
              value,
            });
          }
          continue;
        }

        // Type mismatch: read as the import reads the cell
        const expected = misreadCsvCell(value, field.type);
        if (expected) {
          unsentRows.add(at.row);
          report({
            ...at,
            errorType: 'type_mismatch',
            message: `Field "${mapping.sfFieldApiName}" takes ${CELL_FORM_WORDS[expected]}, got "${value}"`,
            expected,
            value,
          });
        }

        // Length exceeded
        if (field.length && field.length > 0 && value.length > field.length) {
          report({
            ...at,
            errorType: 'length_exceeded',
            message: `Value exceeds max length ${field.length} for field "${mapping.sfFieldApiName}" (got ${value.length})`,
            maxLength: field.length,
            length: value.length,
            value,
          });
        }

        // Invalid picklist
        const outside = listed
          ? cellValues(value, field).filter((each) => !listed.values.has(each))
          : [];
        if (outside.length > 0 && listed?.open) {
          unlisted.set(field.name, (unlisted.get(field.name) ?? 0) + outside.length);
        } else if (outside.length > 0) {
          report({
            ...at,
            errorType: 'invalid_picklist',
            message: `Invalid picklist value "${outside.join('", "')}" for field "${mapping.sfFieldApiName}"`,
            value: outside.join(';'),
          });
        }

        // Duplicate value of a unique field
        if (firstRows) {
          const written = uniqueValue(value, field);
          const firstRow = firstRows.get(written);
          if (firstRow === undefined) {
            firstRows.set(written, at.row);
          } else {
            report({
              ...at,
              errorType: 'duplicate_external_id',
              message: `Field "${mapping.sfFieldApiName}" takes a value once, and row ${firstRow} gives it this one too`,
              firstRow,
              value,
            });
          }
        }
      }
    }

    // The describe calls a standard status unrestricted too, and nothing says
    // whether the org takes a value its list does not hold.
    const unlistedValues = [...unlisted].map(([field, count]) => ({
      field,
      count,
      ...(hasValuesOfItsOwn(objectApiName, field) ? { mayBeRefused: true as const } : {}),
    }));
    const missing = externalIdField
      ? []
      : requiredUnmapped(
          describeFields,
          new Set(columnMappings.map((m) => m.sfFieldApiName)),
          objectApiName,
        );
    return {
      valid: errorCount === 0 && missing.length === 0,
      errors,
      errorCount,
      errorRowCount: errorRows.size,
      ...(unsentRows.size > 0 ? { unsentRowCount: unsentRows.size } : {}),
      ...(missing.length > 0 ? { requiredUnmapped: missing } : {}),
      ...(unlistedValues.length > 0 ? { unlistedValues } : {}),
      warningCount: unlistedValues.reduce((total, { count }) => total + count, 0),
    };
  }
}
