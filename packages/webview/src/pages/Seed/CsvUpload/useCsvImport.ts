import { useState, useCallback, useMemo } from 'react';
import type { TFunction } from 'i18next';
import type {
  CsvColumnMapping,
  CsvRowNotSent,
  SeedLimitCost,
  CsvValidationResult,
  ForgeContactPointsReport,
  RunCheckpointInfo,
  SeedDescribeObjectResponse,
  SeedFieldInfo,
  SyncWrittenWithoutFields,
} from '@sandforge/shared';
import { CSV_IMPORT_MAX_COLUMNS, CSV_IMPORT_MAX_ROWS } from '@sandforge/shared';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import { actStarted } from '../../../hooks/useOutcomeFocus';
import { useStoppedRunCheckpoint } from '../../../hooks/useStoppedRunCheckpoint';
import { useStoppedSeedRun } from '../useStoppedSeedRun';
import { WRITE_RUN_TIMEOUT_MS } from '../../../hooks/writeRunTimeout';
import { formatNumber } from '../../../utils/formatters';
import { decodeCsv, parseCsv } from './csvFile';
import type { CsvFileRefusal, CsvFileRows, DecodedCsv, NamedRows } from './csvFile';

/** Step in the CSV import wizard. */
export type CsvImportStep = 'upload' | 'map' | 'validate' | 'execute';

/** Execution status for the CSV import flow. */
export type CsvExecutionStatus = 'idle' | 'validating' | 'executing' | 'complete' | 'error';

/**
 * The refusals of an import that wrote nothing, which Execute can meet again
 * once what they say is changed: Checkpoint first unticked, for one. On any
 * other error the step stays empty, as its rows may have gone in part.
 */
const REFUSED_BEFORE_WRITING: readonly (string | null)[] = [
  'CHECKPOINT_REFUSED',
  'API_BUDGET_EXCEEDED',
  'CSV_STORAGE_EXCEEDED',
  'CSV_CONTACT_POINTS_UNREAD',
  'SEED_WRITE_DECLINED',
  'SEED_CONFIRMATION_UNAVAILABLE',
];

/** Execution result shape from the operation completed event. */
export interface CsvExecutionResult {
  insertedCount: number;
  failedCount: number;
  errors: string[];
  /** The rows it did not send, each among its errors too. */
  rowsNotSent?: CsvRowNotSent[];
  /** The rows written without an address, as the file holds it, the org takes for none. */
  writtenWithoutFields?: SyncWrittenWithoutFields;
  /** Set when the import stopped before its end: the rows it wrote stay in the org. */
  cancelled?: boolean;
  /** The rows of the file a stop kept from being sent. Absent when it had sent them all. */
  notSent?: number;
  /** Why it stopped with nobody cancelling it, each among its errors too. */
  stoppedFor?: string[];
  /**
   * The id what the import created is kept under, for its removal from the
   * results or Earlier seeds. Absent when it created nothing, or its file lacks some of it.
   */
  runId?: string;
  /**
   * The checkpoint of the object it writes, when it took one first: taken,
   * or deleted as it wrote nothing.
   */
  checkpoint?: RunCheckpointInfo;
  /**
   * What it did with the email addresses and phone numbers of its rows:
   * neutralized, field by field, or written as the file holds them.
   */
  contactPoints?: ForgeContactPointsReport;
  /**
   * What a limit of the target's automation cost the import: the smaller
   * calls it sent, and the rows it left refused.
   */
  limitCost?: SeedLimitCost;
}

/** Return type of the useCsvImport hook. */
export interface CsvImportState {
  /** Currently selected file. */
  file: File | null;
  /** Parsed CSV headers. */
  headers: string[];
  /** All parsed rows from the CSV. */
  parsedRows: Record<string, string>[];
  /** What the file holds that the import reads otherwise than one may expect, in words. */
  fileNotes: string[];
  /** First 10 rows for preview display. */
  previewRows: Record<string, string>[];
  /** Column mappings between CSV headers and Salesforce fields. */
  columnMappings: CsvColumnMapping[];
  /**
   * How many columns are mapped past what one import takes, or 0: the map
   * step says so, and its Next waits until some are left unmapped.
   */
  columnsOverLimit: number;
  /** Target org ID. */
  targetOrgId: string;
  /** Target Salesforce object API name. */
  targetObjectApiName: string;
  /** Described Salesforce fields for the target object. */
  describeFields: SeedFieldInfo[];
  /** Validation result from the extension. */
  validationResult: CsvValidationResult | null;
  /** Current execution status. */
  executionStatus: CsvExecutionStatus;
  /**
   * The id of the request that started the import, which the extension runs
   * it under: what a Cancel sends to stop it. Null before the first one.
   */
  runRequestId: string | null;
  /** Execution result after completion. */
  executionResult: CsvExecutionResult | null;
  /** Whether the import takes a checkpoint of its object first, as its box is left: off unless ticked. */
  checkpointFirst: boolean;
  setCheckpointFirst: (first: boolean) => void;
  /**
   * Whether the import writes the email addresses and phone numbers as the
   * file holds them, as its box is left: off unless ticked, every address
   * then under `.invalid` and every number a fictional one.
   */
  keepContactPoints: boolean;
  setKeepContactPoints: (keep: boolean) => void;
  /** What became of the checkpoint the last import took first, when its error says. */
  stoppedCheckpoint: RunCheckpointInfo | undefined;
  /** The last import, when an error ended it once it had created records: they are deleted by it. */
  stoppedRunId: string | undefined;
  /**
   * Why none of the file chosen last was kept, or null: kept apart from
   * {@link error}, as only another file clears it. Choosing the object
   * after the file emptied it, and the page then said nothing of why.
   */
  fileRefusal: string | null;
  /** Error message from the last failed step, if any. */
  error: string | null;
  /** Current wizard step. */
  step: CsvImportStep;
  /** Whether describe-object is loading. */
  describeLoading: boolean;
  /** Whether validation is loading. */
  validateLoading: boolean;
  /** Handle file selection and trigger CSV parsing. */
  handleFileSelected: (file: File) => void;
  /** Handle target object selection and trigger describe + auto-mapping. */
  handleObjectSelected: (orgId: string, objectApiName: string) => void;
  /** Update a single column mapping. */
  handleMappingChange: (csvHeader: string, sfFieldApiName: string) => void;
  /** Trigger validation of mapped data. */
  handleValidate: () => void;
  /** Trigger execution of the CSV import. */
  handleExecute: () => void;
  /** Reset all state to initial values. */
  reset: () => void;
  /** Navigate to a specific step: back from the check, what it answered is dropped. */
  setStep: (step: CsvImportStep) => void;
  /** Choose the target org: the object is then chosen again, among that org's. */
  setTargetOrgId: (orgId: string) => void;
}

/**
 * Normalize a string for fuzzy column matching.
 * Lowercases, removes underscores, spaces, and special characters.
 */
function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[_\s-]/g, '');
}

/**
 * Auto-map CSV headers to Salesforce fields using case-insensitive,
 * underscore-tolerant matching. Only maps to createable fields.
 */
function autoMapColumns(headers: string[], fields: SeedFieldInfo[]): CsvColumnMapping[] {
  const createableFields = fields.filter(
    (f) =>
      ![
        'id',
        'createddate',
        'lastmodifieddate',
        'systemmodstamp',
        'createdbyid',
        'lastmodifiedbyid',
        'isdeleted',
      ].includes(f.apiName.toLowerCase()),
  );

  return headers.map((header) => {
    const normalizedHeader = normalizeForMatch(header);
    const match = createableFields.find(
      (f) =>
        normalizeForMatch(f.apiName) === normalizedHeader ||
        normalizeForMatch(f.label) === normalizedHeader,
    );

    return {
      csvHeader: header,
      sfFieldApiName: match?.apiName ?? '',
      sfFieldType: match?.type ?? '',
      sfFieldLength: match?.maxLength ?? null,
    };
  });
}

/** The fields of `seed:describe-object`'s answer, as the extension sends them. */
type DescribedFields = SeedDescribeObjectResponse['payload']['fields'];

/**
 * The fields of the target object as the map step lists them, from the
 * describe as the extension sends it: `fieldApiName` and `length`. Read as
 * `apiName` and `maxLength`, which it never sends, the step had no name for
 * any field, and listing them failed on the first field of a real org.
 */
function csvFieldsOf(fields: DescribedFields): SeedFieldInfo[] {
  return fields.map((field) => ({
    apiName: field.fieldApiName,
    label: field.label,
    type: field.type,
    // The check asks for no column of a field its describe gives a default to.
    required: field.required && !field.hasDefault,
    defaultValue: null,
    picklistValues: field.picklistValues,
    ...(field.referenceTo.length > 0 ? { referenceTo: field.referenceTo[0] } : {}),
    unique: false,
    externalId: false,
    maxLength: field.length,
  }));
}

/** The lines a message names, with a mark when there are others. */
function linesSaid({ count, lines }: NamedRows): string {
  return lines.join(', ') + (count > lines.length ? '…' : '');
}

/** Why none of a file is kept, and what to correct before choosing it again. */
function refusalWords(t: TFunction, refusal: CsvFileRefusal): string {
  // An empty file said nothing, and a header alone was refused at Validate, as
  // a payload that did not hold.
  if (refusal.refused === 'empty') return t('seed.csv.wizard.emptyFile');
  if (refusal.refused === 'noRows') return t('seed.csv.wizard.headerAlone');
  /*
   * A file past what one import takes is refused as it is read, in words.
   * The host refused it only at Validate, once every column had been
   * mapped, as "Invalid payload — records: Too big".
   */
  if (refusal.refused === 'tooManyRows') {
    return t('seed.csv.wizard.tooManyRows', { max: formatNumber(CSV_IMPORT_MAX_ROWS) });
  }
  if (refusal.refused === 'quotes') {
    return t('seed.csv.wizard.brokenQuotes', { line: formatNumber(refusal.line) });
  }
  const { rows } = refusal;
  return t('seed.csv.wizard.tooManyCells', { count: rows.count, lines: linesSaid(rows) });
}

/**
 * What one should know of a file before mapping it: how it was read, the line
 * its columns were named by when that is not the first, its short rows and
 * its blank ones.
 */
function notesOf(
  t: TFunction,
  decoded: DecodedCsv,
  { headerLine, shortRows, blankRows }: CsvFileRows,
): string[] {
  const sample = decoded.windows1252Sample;
  return [
    ...(sample !== undefined ? [t('seed.csv.wizard.readAsWindows1252', { sample })] : []),
    ...(headerLine !== undefined
      ? [t('seed.csv.wizard.headerLine', { line: formatNumber(headerLine) })]
      : []),
    ...(shortRows
      ? [
          t('seed.csv.wizard.missingCells', {
            count: shortRows.count,
            lines: linesSaid(shortRows),
          }),
        ]
      : []),
    ...(blankRows
      ? [
          t('seed.csv.wizard.blankRows', {
            count: blankRows.count,
            lines: linesSaid(blankRows),
          }),
        ]
      : []),
  ];
}

/** The mappings of the columns mapped to a field: the only ones an import sends. */
function mappedColumns(mappings: readonly CsvColumnMapping[]): CsvColumnMapping[] {
  return mappings.filter((mapping) => mapping.sfFieldApiName !== '');
}

/**
 * Each row with only the mapped columns: an import of an 800-column export
 * sent every cell of every column twice, the unmapped ones too.
 */
function mappedCells(
  rows: readonly Record<string, string>[],
  mappings: readonly CsvColumnMapping[],
): Record<string, string>[] {
  const headers = mappings.map((mapping) => mapping.csvHeader);
  return rows.map((row) => {
    const cells: Record<string, string> = {};
    for (const header of headers) {
      if (header in row) cells[header] = row[header];
    }
    return cells;
  });
}

/**
 * Hook managing the complete CSV import lifecycle: file selection,
 * parsing with Papaparse, column auto-mapping, validation, and execution.
 *
 * @param t - i18next translation function for error messages.
 */
export function useCsvImport(t: TFunction): CsvImportState {
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [parsedRows, setParsedRows] = useState<Record<string, string>[]>([]);
  const [previewRows, setPreviewRows] = useState<Record<string, string>[]>([]);
  const [fileNotes, setFileNotes] = useState<string[]>([]);
  const [columnMappings, setColumnMappings] = useState<CsvColumnMapping[]>([]);
  const [targetOrgId, setTargetOrgId] = useState('');
  const [targetObjectApiName, setTargetObjectApiName] = useState('');
  const [describeFields, setDescribeFields] = useState<SeedFieldInfo[]>([]);
  const [validationResult, setValidationResult] = useState<CsvValidationResult | null>(null);
  const [executionStatus, setExecutionStatus] = useState<CsvExecutionStatus>('idle');
  const [executionResult, setExecutionResult] = useState<CsvExecutionResult | null>(null);
  const [checkpointFirst, setCheckpointFirst] = useState(false);
  const [keepContactPoints, setKeepContactPoints] = useState(false);
  const [fileRefusal, setFileRefusal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<CsvImportStep>('upload');

  const describeMutation =
    useBridgeMutation<SeedDescribeObjectResponse['payload']>('seed:describe-object');
  /** The answer {@link describeFields} was last read from. */
  const [describedFrom, setDescribedFrom] = useState<DescribedFields | null>(null);
  /** The file and the object {@link columnMappings} were last built from. */
  const [mappedFrom, setMappedFrom] = useState({ headers, describeFields });
  const validateMutation = useBridgeMutation<CsvValidationResult>('seed:csv:validate', {
    errorType: 'seed:csv:error',
  });
  const executeMutation = useBridgeMutation<CsvExecutionResult>('seed:csv:execute', {
    // SeedCsvHandler reports failures here, correlated to the request.
    errorType: 'seed:csv:error',
    // The import goes on in the extension until it ends, and answers then:
    // held to two minutes, a long import lost its page while it went on writing.
    timeoutMs: WRITE_RUN_TIMEOUT_MS,
    runOutlivesWait: true,
  });
  const stoppedCheckpoint = useStoppedRunCheckpoint('seed:csv:error', executeMutation.requestId);
  const stoppedRunId = useStoppedSeedRun('seed:csv:error', executeMutation.requestId);

  const handleFileSelected = useCallback(
    (selectedFile: File) => {
      setFile(selectedFile);

      /** Keep none of the file, and say why. */
      const refuse = (why: string): void => {
        setHeaders([]);
        setPreviewRows([]);
        setParsedRows([]);
        setFileNotes([]);
        setFileRefusal(why);
      };
      const reader = new FileReader();
      reader.onerror = () => refuse(t('seed.csv.wizard.unreadable'));
      reader.onload = () => {
        const decoded = decodeCsv(new Uint8Array(reader.result as ArrayBuffer));
        if (!decoded) {
          refuse(t('seed.csv.wizard.unknownEncoding'));
          return;
        }
        // Parsed once: the preview is the first rows of the whole parse. The
        // file was parsed twice, the second time whole.
        const read = parseCsv(decoded.text);
        if ('refused' in read) {
          refuse(refusalWords(t, read));
          return;
        }
        setFileRefusal(null);
        setError(null);
        setHeaders(read.headers);
        setPreviewRows(read.rows.slice(0, 10));
        setParsedRows(read.rows);
        setFileNotes(notesOf(t, decoded, read));
      };
      reader.readAsArrayBuffer(selectedFile);
    },
    [t],
  );

  const handleOrgSelected = useCallback(
    (orgId: string) => {
      setTargetOrgId(orgId);
      setTargetObjectApiName('');
      setDescribeFields([]);
      // What the fields of an object of the org left said.
      setError(null);
      describeMutation.reset();
    },
    [describeMutation],
  );

  const handleObjectSelected = useCallback(
    (orgId: string, objectApiName: string) => {
      setTargetOrgId(orgId);
      setTargetObjectApiName(objectApiName);
      setDescribeFields([]);
      // What the fields of the last object said; a file refused keeps its words.
      setError(null);

      describeMutation.mutate({ orgId, objectApiName });
    },
    [describeMutation],
  );

  // React to describe response
  if (describeMutation.data && describeMutation.data.fields !== describedFrom) {
    setDescribedFrom(describeMutation.data.fields);
    setDescribeFields(csvFieldsOf(describeMutation.data.fields));
  }

  // An object whose fields could not be read is asked for again, with why: it
  // stayed chosen, no column mapped to it, and nothing said so.
  if (describeMutation.error && targetObjectApiName !== '') {
    setTargetObjectApiName('');
    setError(describeMutation.error);
  }

  // The columns are matched whichever of the file and the object comes last.
  // Matched as the object was described alone, they stayed unmapped when it
  // was chosen first, as the page asks, and kept the headers of a file
  // replaced since. A header the same object's columns already held keeps
  // what was chosen for it: a corrected file is not mapped again by hand.
  if (mappedFrom.headers !== headers || mappedFrom.describeFields !== describeFields) {
    setMappedFrom({ headers, describeFields });
    const kept = new Map(
      mappedFrom.describeFields === describeFields
        ? columnMappings.map((mapping) => [mapping.csvHeader, mapping])
        : [],
    );
    setColumnMappings(
      autoMapColumns(headers, describeFields).map((auto) => kept.get(auto.csvHeader) ?? auto),
    );
  }

  // React to validate response
  if (validateMutation.data && validateMutation.data !== validationResult) {
    setValidationResult(validateMutation.data);
    setExecutionStatus('idle');
    if (validateMutation.data.valid) {
      setStep('execute');
    }
  }

  // React to execute response
  if (executeMutation.data && executeMutation.data !== executionResult) {
    setExecutionResult(executeMutation.data);
    setExecutionStatus('complete');
  }

  // React to validate/execute failures (bridge timeout or hook-level error) —
  // without this the status stays stuck on 'validating'/'executing' forever.
  if (validateMutation.error && executionStatus === 'validating') {
    setExecutionStatus('error');
    setError(validateMutation.error);
  }
  if (executeMutation.error && executionStatus === 'executing') {
    setExecutionStatus(
      REFUSED_BEFORE_WRITING.includes(executeMutation.errorCode) ? 'idle' : 'error',
    );
    // A missing Production Guard is said by its code: the host's words are
    // English. So is the import cancelled at its question, which would read
    // as a seed's.
    setError(
      executeMutation.errorCode === 'NOT_INITIALIZED'
        ? t('common.refusal.guardMissing')
        : executeMutation.errorCode === 'SEED_WRITE_DECLINED'
          ? t('seed.csv.wizard.writeDeclined')
          : executeMutation.error,
    );
  }

  const handleMappingChange = useCallback(
    (csvHeader: string, sfFieldApiName: string) => {
      setColumnMappings((prev) =>
        prev.map((m) => {
          if (m.csvHeader !== csvHeader) return m;
          const field = describeFields.find((f) => f.apiName === sfFieldApiName);
          return {
            ...m,
            sfFieldApiName,
            sfFieldType: field?.type ?? '',
            sfFieldLength: field?.maxLength ?? null,
          };
        }),
      );
    },
    [describeFields],
  );

  const mapped = useMemo(() => mappedColumns(columnMappings), [columnMappings]);
  const columnsOverLimit = Math.max(0, mapped.length - CSV_IMPORT_MAX_COLUMNS);

  /**
   * What the extension is sent to check or write: the mapped columns, and
   * each row's cells of those columns. Undefined, with the refusal said, when
   * more columns are mapped than one import takes.
   */
  const importPayload = useCallback((): Record<string, unknown> | undefined => {
    if (mapped.length > CSV_IMPORT_MAX_COLUMNS) {
      setExecutionStatus('error');
      setError(
        t('seed.csv.wizard.tooManyColumns', {
          columns: formatNumber(mapped.length),
          max: formatNumber(CSV_IMPORT_MAX_COLUMNS),
        }),
      );
      return undefined;
    }
    return {
      orgId: targetOrgId,
      objectApiName: targetObjectApiName,
      records: mappedCells(parsedRows, mapped),
      columnMappings: mapped,
    } as unknown as Record<string, unknown>;
  }, [mapped, parsedRows, targetOrgId, targetObjectApiName, t]);

  const handleValidate = useCallback(() => {
    setValidationResult(null);
    setError(null);
    const payload = importPayload();
    if (!payload) return;
    setExecutionStatus('validating');
    validateMutation.mutate(payload);
  }, [importPayload, validateMutation]);

  // A check left for the steps before it is dropped, answered or not: what it
  // read can change there. Kept, "Fix and Re-validate" showed the old errors
  // again and checked nothing, and a check still under way opened Execute on
  // a mapping it had not read.
  const goToStep = useCallback(
    (target: CsvImportStep) => {
      setStep(target);
      if (target !== 'upload' && target !== 'map') return;
      setValidationResult(null);
      setExecutionStatus('idle');
      validateMutation.reset();
    },
    [validateMutation],
  );

  const handleExecute = useCallback(() => {
    setError(null);
    const payload = importPayload();
    if (!payload) return;
    actStarted();
    setExecutionStatus('executing');
    executeMutation.mutate({
      ...payload,
      ...(checkpointFirst ? { checkpointFirst: {} } : {}),
      ...(keepContactPoints ? { keepContactPoints: true } : {}),
    });
  }, [importPayload, checkpointFirst, keepContactPoints, executeMutation]);

  const reset = useCallback(() => {
    setFile(null);
    setHeaders([]);
    setParsedRows([]);
    setPreviewRows([]);
    setFileNotes([]);
    setFileRefusal(null);
    setColumnMappings([]);
    setTargetOrgId('');
    setTargetObjectApiName('');
    setDescribeFields([]);
    setDescribedFrom(null);
    setValidationResult(null);
    setExecutionStatus('idle');
    setExecutionResult(null);
    setCheckpointFirst(false);
    setKeepContactPoints(false);
    setError(null);
    setStep('upload');
    describeMutation.reset();
    validateMutation.reset();
    executeMutation.reset();
  }, [describeMutation, validateMutation, executeMutation]);

  return {
    file,
    headers,
    parsedRows,
    previewRows,
    fileNotes,
    columnMappings,
    columnsOverLimit,
    targetOrgId,
    targetObjectApiName,
    describeFields,
    validationResult,
    executionStatus,
    runRequestId: executeMutation.requestId,
    executionResult,
    checkpointFirst,
    setCheckpointFirst,
    keepContactPoints,
    setKeepContactPoints,
    stoppedCheckpoint,
    stoppedRunId,
    fileRefusal,
    error,
    step,
    describeLoading: describeMutation.loading,
    validateLoading: validateMutation.loading,
    handleFileSelected,
    handleObjectSelected,
    handleMappingChange,
    handleValidate,
    handleExecute,
    reset,
    setStep: goToStep,
    setTargetOrgId: handleOrgSelected,
  };
}
