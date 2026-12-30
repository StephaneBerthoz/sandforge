import type { TFunction } from 'i18next';

/**
 * The pipeline templates SandForge ships, in the language of the page.
 *
 * The extension keeps them in English, as its log and its documentation name
 * them. The gallery shows them in the reader's language, and a template
 * installed becomes a pipeline of the reader's, with its steps and what its
 * notifications say in that language too: they are the user's to edit from
 * then on. What is written here is matched to the shipped template by its id,
 * and its steps by their English text: `pipelineTemplateWords.test.ts` reads
 * every template that ships against both.
 */
const TEMPLATES = {
  'tpl-sandbox-refresh': 'sandboxRefresh',
  'tpl-nightly-backup': 'nightlyBackup',
  'tpl-dev-onboarding': 'devOnboarding',
  'tpl-release-validation': 'releaseValidation',
  'tpl-mass-anonymization': 'massAnonymization',
  'tpl-incremental-sync': 'checkedSync',
  'tpl-schema-drift': 'schemaDrift',
  'tpl-api-limit-monitoring': 'apiLimits',
  'tpl-emergency-rollback': 'protectedWrite',
} as const;

const STEPS = {
  'Anonymize PII': 'anonymize',
  'Seed Test Data': 'seed',
  'Show Notification': 'notify',
  'Backup Accounts': 'backupAccounts',
  'Backup Opportunities': 'backupOpportunities',
  'Seed CRM Starter': 'seedCrm',
  'Seed Leads and Activities': 'seedLeads',
  'Pre-Deployment Checks': 'precheck',
  'Compare Metadata': 'compareMetadata',
  'Check the Target': 'checkTarget',
  'Sync Records': 'sync',
  'Compare Schemas': 'compareSchemas',
  'Any Difference': 'anyDifference',
  'Check API Usage': 'checkApi',
  'Evaluate Thresholds': 'thresholds',
  'Take a Checkpoint': 'checkpoint',
} as const;

/** What a step's settings say to a person: a notification's message, a checkpoint's name. */
const SAYS = {
  'Sandbox post-processing finished.': 'refreshDone',
  'The nightly backup finished: the DataOps page lists it.': 'backupDone',
  'The developer sandbox is provisioned.': 'sandboxReady',
  'The masking finished: its snapshot is on the DataOps page.': 'maskingDone',
  'The sync finished: its counts are in the run history.': 'syncDone',
  'Schema drift detection found differences: the run history lists the counts.': 'driftFound',
  'API usage has passed 60% of the daily limit.': 'apiUsed',
  'The protected write finished: Rewind… on the Checkpoints page undoes it.': 'writeDone',
  'Before the protected write {date}': 'checkpointName',
} as const;

/** What a table holds under a text read from a template: nothing for one it does not know. */
function under<T extends object>(table: T, text: unknown): T[keyof T] | undefined {
  return typeof text === 'string' && Object.keys(table).includes(text)
    ? table[text as keyof T]
    : undefined;
}

/** The category a template is shipped under, which its card shows. */
export function templateCategoryWords(t: TFunction, category: string): string {
  return t(`automation.templateCategories.${category}`, { defaultValue: category });
}

/** What a card shows of a template, or of one installed, before it is read as a pipeline. */
interface TemplateSaid {
  name?: unknown;
  description?: unknown;
  steps?: unknown;
}

function stepSaid(t: TFunction, step: unknown): unknown {
  if (typeof step !== 'object' || step === null) return step;
  const { name, config } = step as { name?: unknown; config?: unknown };
  const nameKey = under(STEPS, name);
  const settings =
    typeof config === 'object' && config !== null
      ? Object.fromEntries(
          Object.entries(config).map(([setting, value]) => {
            const key = under(SAYS, value);
            return [setting, key === undefined ? value : t(`automation.templateSays.${key}`)];
          }),
        )
      : config;
  return {
    ...step,
    ...(nameKey === undefined ? {} : { name: t(`automation.templateSteps.${nameKey}`) }),
    ...(config === undefined ? {} : { config: settings }),
  };
}

/**
 * A template that ships, named and described in the language of the page, its
 * steps too; one the page does not know, as it came.
 *
 * @param t - The page's translator.
 * @param id - The id the template ships under.
 * @param template - Its card, or what an install answers of it.
 */
export function templateInPageWords<T extends TemplateSaid>(
  t: TFunction,
  id: string | undefined,
  template: T,
): T {
  const key = under(TEMPLATES, id);
  if (key === undefined) return template;
  return {
    ...template,
    name: t(`automation.templates.${key}.name`),
    description: t(`automation.templates.${key}.description`),
    ...(Array.isArray(template.steps)
      ? { steps: template.steps.map((step: unknown) => stepSaid(t, step)) }
      : {}),
  };
}
