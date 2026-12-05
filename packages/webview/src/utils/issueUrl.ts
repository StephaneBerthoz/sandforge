import { isCataloguedErrorCode, translateError } from '@sandforge/shared';

/**
 * The bug form of the repository (`.github/ISSUE_TEMPLATE/bug_report.yml`),
 * which GitHub fills from the query of this address: each field by its id.
 */
const ISSUE_FORM_URL = 'https://github.com/StephaneBerthoz/sandforge/issues/new';

/** Where a run that worked is said, in the repository's Discussions. */
export const DISCUSSIONS_URL = 'https://github.com/StephaneBerthoz/sandforge/discussions';

/** The reviews of the extension's Marketplace page. */
export const MARKETPLACE_REVIEW_URL =
  'https://marketplace.visualstudio.com/items?itemName=StephaneBerthoz.sandforge&ssr=false#review-details';

/**
 * The only parameters the address ever carries: the form, its title, and the
 * fields of the bug form a run can fill. A field outside this list never
 * reaches the address, whatever a caller passes.
 */
export const ISSUE_FORM_FIELDS: readonly string[] = [
  'template',
  'title',
  'version',
  'vscode',
  'os',
  'sfcli',
  'module',
  'orgtype',
  'actual',
];

/** The modules of the bug form's list, as it spells them. */
const FORM_MODULES = [
  'Forge',
  'Seed',
  'Sync',
  'Frozen Dataset',
  'Monitor',
  'Compare',
  'DataOps',
  'Automation',
  'Migration',
  'Autopilot',
  'AI Assistant',
  'Orgs / connection',
  'Reports',
  'Other',
] as const;

/** A module of the bug form's list. */
export type ReportModule = (typeof FORM_MODULES)[number];

/** The org types of the bug form's list, which are SandForge's own. */
const FORM_ORG_TYPES: readonly string[] = ['Sandbox', 'Scratch', 'Developer', 'Production'];

/** The systems of the bug form's list. */
const FORM_SYSTEMS: readonly string[] = ['Windows', 'macOS', 'Linux'];

/** How a run that is reported ended. */
export type ReportOutcome = 'failed' | 'partial' | 'refused';

const OUTCOME_WORDS: Record<ReportOutcome, string> = {
  failed: 'failed',
  partial: 'partly failed',
  refused: 'refused',
};

/** One object of a run: its counts, and the codes read in the org's words for it. */
export interface ReportedObject {
  objectApiName: string;
  written: number;
  failed: number;
  /** Codes read in the errors the org gave; only those the error catalogue explains are kept. */
  codesRead?: readonly string[];
}

/** What a run's report may say of it. Anything else it holds stays out. */
export interface RunReportFacts {
  module: ReportModule;
  outcome: ReportOutcome;
  /** The type of the org the run wrote to, as SandForge read it. */
  orgType?: string;
  /**
   * The code the extension sent with the failure: kept only when the error
   * catalogue holds it. A handler may send the head of the org's words as its
   * code, and an alias in capitals has the shape of one.
   */
  code?: string | null;
  /** Codes read in the org's words: kept only when the error catalogue explains them. */
  codesRead?: readonly string[];
  objects?: readonly ReportedObject[];
}

/** What the extension host says of itself, each field checked again here. */
export interface ReportHost {
  vscode?: string;
  os?: string;
  sfcli?: string;
}

/** A version as VS Code and the extension print it. */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** VS Code's version, an Insiders build's included. */
const EDITOR_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-insider)?$/;

/**
 * The first line of `sf --version`: the CLI's version, its platform and its
 * Node. Under WSL the CLI names its platform `wsl`, not `linux`:
 * `@salesforce/cli/2.159.7 wsl-x64 node-v24.23.0`.
 */
const SF_CLI_VERSION =
  /^@salesforce\/cli\/\d{1,4}\.\d{1,4}\.\d{1,4}(?: (?:linux|wsl|darwin|win32)-(?:x64|arm64|ia32|arm))?(?: node-v\d{1,3}\.\d{1,3}\.\d{1,3})?$/;

/**
 * A status code as Salesforce and SandForge write one: capitals and digits
 * in two words or more. An Id has no underscore, an address no capital run.
 */
const STATUS_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** A standard object's API name: a custom one, or a namespaced one, has two underscores. */
const STANDARD_OBJECT = /^[A-Z][A-Za-z0-9]{1,79}$/;

/** The kinds of custom object a suffix says, which say nothing of the org. */
const CUSTOM_SUFFIXES: readonly string[] = [
  'c',
  'mdt',
  'e',
  'x',
  'b',
  'kav',
  'ka',
  'Share',
  'History',
  'Feed',
  'ChangeEvent',
];

/** The objects written one line each; the rest are counted in one. */
const OBJECTS_LISTED = 15;

/** The codes said of one object. */
const CODES_PER_OBJECT = 3;

/** `value` when it is one of `allowed`, else nothing. */
function oneOf(value: string | null | undefined, allowed: readonly string[]): string | undefined {
  return typeof value === 'string' && allowed.includes(value) ? value : undefined;
}

/** `value` when the whole of it has the shape, else nothing: never a part of it. */
function shaped(value: string | null | undefined, shape: RegExp): string | undefined {
  return typeof value === 'string' && shape.test(value) ? value : undefined;
}

/** The codes the error catalogue explains, each once: what the org said or the host sent. */
function cataloguedOf(codes: readonly string[] | undefined): string[] {
  const kept = (codes ?? []).filter(
    (code) => STATUS_CODE.test(code) && isCataloguedErrorCode(code),
  );
  return [...new Set(kept)];
}

/** A count of records, or 0 for what is not one. */
function countOf(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * The object named as a person may read it in a public issue: a standard
 * object by its name; any other by its place in the run and the kind its
 * suffix says. A custom object's name is the org's own vocabulary, often its
 * company's name.
 */
function objectNameOf(name: string, position: number): string {
  if (STANDARD_OBJECT.test(name)) return name;
  const suffix = /__([A-Za-z]{1,12})$/.exec(name)?.[1];
  return suffix !== undefined && CUSTOM_SUFFIXES.includes(suffix)
    ? `Object ${position} (custom, __${suffix})`
    : `Object ${position}`;
}

/** The lines that count the run's records, object by object. */
function objectLines(objects: readonly ReportedObject[]): string[] {
  const lines = objects.slice(0, OBJECTS_LISTED).map((object, index) => {
    const codes = cataloguedOf(object.codesRead).slice(0, CODES_PER_OBJECT);
    const said = codes.length > 0 ? ` (${codes.join(', ')})` : '';
    return (
      `- ${objectNameOf(object.objectApiName, index + 1)}: ` +
      `written ${countOf(object.written)}, failed ${countOf(object.failed)}${said}`
    );
  });
  const more = objects.length - OBJECTS_LISTED;
  if (more > 0) lines.push(`- objects not listed: ${more}`);
  return lines;
}

/**
 * The address of the bug form, filled with what a run's report may say: the
 * versions, the system, the module, the org's type, the error's code and the
 * counts by object. Every value is checked against a list or a shape and
 * left out when it fails, never cut down to fit: no value of a record, no Id,
 * no alias, no username, no path, no message of the org reaches the address.
 * The browser opens the address, so github.com receives what it fills in;
 * nothing is published until the person reads, edits and submits the form.
 *
 * @param facts - The run, as its page knows it.
 * @param host - What the extension host says of itself; empty until it answers.
 * @param version - The extension's version.
 */
export function issueUrlOf(facts: RunReportFacts, host: ReportHost, version?: string): string {
  const module = oneOf(facts.module, FORM_MODULES);
  const code = cataloguedOf(facts.code ? [facts.code] : [])[0] ?? cataloguedOf(facts.codesRead)[0];
  const outcome = OUTCOME_WORDS[facts.outcome] ?? OUTCOME_WORDS.failed;
  const run = module ? `${module} run` : 'run';

  const body = [`${module ? `${module} run` : 'The run'} ${outcome}.`];
  if (code) body.push(`Error code: ${code}`);
  if (facts.objects && facts.objects.length > 0) {
    body.push('Records by object:', ...objectLines(facts.objects));
  }
  body.push(
    '',
    'Filled by SandForge\'s "Report this run": versions, counts and error codes only. ' +
      'No value, record id, org alias, username or custom object name was put in this form; ' +
      'add the error message if it holds nothing you would not share.',
  );

  const fields: Array<[string, string | undefined]> = [
    ['template', 'bug_report.yml'],
    ['title', `[Bug]: ${run} ${outcome}${code ? ` (${code})` : ''}`],
    ['version', shaped(version, VERSION)],
    ['vscode', shaped(host.vscode, EDITOR_VERSION)],
    ['os', oneOf(host.os, FORM_SYSTEMS)],
    ['sfcli', shaped(host.sfcli, SF_CLI_VERSION)],
    ['module', module],
    ['orgtype', oneOf(facts.orgType, FORM_ORG_TYPES)],
    ['actual', body.join('\n')],
  ];
  const url = new URL(ISSUE_FORM_URL);
  for (const [field, value] of fields) {
    if (value !== undefined && ISSUE_FORM_FIELDS.includes(field)) {
      url.searchParams.set(field, value);
    }
  }
  return url.toString();
}

/**
 * The objects of a Seed run as its report says them: the counts, and the
 * codes read at the head of the org's errors that the catalogue explains.
 */
export function reportedObjectsOf(
  results: ReadonlyArray<{
    objectApiName: string;
    recordsCreated: number;
    recordsFailed: number;
    errors: readonly string[];
  }>,
): ReportedObject[] {
  return results.map((result) => ({
    objectApiName: result.objectApiName,
    written: result.recordsCreated,
    failed: result.recordsFailed,
    codesRead: cataloguedOf(
      result.errors
        .map((error) => translateError(error)?.code)
        .filter((code): code is string => code !== undefined),
    ),
  }));
}
