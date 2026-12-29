import type {
  AnonymizationMethod,
  AutopilotGraph,
  ComplianceFrameworkType,
  ExecutionPlan,
  PIICategory,
} from '@sandforge/shared';

/**
 * The locale key of each compliance framework's name, wherever the page says
 * one. The control panel built its key from the framework's own code, and
 * drew the key itself for the two whose code is written otherwise.
 */
export const FRAMEWORK_LABEL_KEYS: Readonly<Record<ComplianceFrameworkType, string>> = {
  none: 'autopilot.step3.none',
  gdpr: 'autopilot.step3.gdpr',
  ccpa: 'autopilot.step3.ccpa',
  hipaa: 'autopilot.step3.hipaa',
  pci_dss: 'autopilot.step3.pciDss',
  every_personal_field: 'autopilot.step3.everyPersonalField',
  custom: 'autopilot.step3.custom',
};

/**
 * The locale key of each anonymization method, wherever the page says one: the
 * tables printed the method's own code, `preserve_format`, in every language.
 */
export const METHOD_LABEL_KEYS: Readonly<Record<AnonymizationMethod, string>> = {
  fake: 'autopilot.anonMethod.fake',
  mask: 'autopilot.anonMethod.mask',
  hash: 'autopilot.anonMethod.hash',
  nullify: 'autopilot.anonMethod.nullify',
  redact: 'autopilot.anonMethod.redact',
  shuffle: 'autopilot.anonMethod.shuffle',
  truncate: 'autopilot.anonMethod.truncate',
  preserve_format: 'autopilot.anonMethod.preserve_format',
  age_band: 'autopilot.anonMethod.age_band',
  generalize: 'autopilot.anonMethod.generalize',
  constant: 'autopilot.anonMethod.constant',
};

/** The locale key of what a field anonymized holds, by the category of its detection. */
export const CATEGORY_LABEL_KEYS: Readonly<Record<PIICategory, string>> = {
  PII: 'autopilot.piiCategory.personal',
  PHI: 'autopilot.piiCategory.health',
  PCI: 'autopilot.piiCategory.card',
  SENSITIVE: 'autopilot.piiCategory.sensitive',
  NONE: 'autopilot.piiCategory.none',
};

/** What a run anonymizes, counted as the compliance report counts it. */
export interface AnonymizationCounts {
  /** The personal fields found in the plan's objects. */
  readonly detected: number;
  /** Those the run anonymizes; once it ended, those of the objects it wrote. */
  readonly anonymized: number;
  /** The objects those are on. */
  readonly objects: number;
  /** All the objects of the plan. */
  readonly ofObjects: number;
  /** Those with a field to anonymize an insert call of which lost its answer. */
  readonly mayHold: readonly string[];
}

/**
 * What the run anonymizes: the plan's figures while it goes on, and once it
 * ended those of the objects it wrote a record of. Undefined without a plan
 * and its graph: nothing is known then, and a zero would say nothing is
 * anonymized.
 *
 * @param plan - The plan the run copies.
 * @param graph - Its graph, whose nodes say what the run wrote of each object.
 * @param ended - Whether the run is over.
 */
export function anonymizationCounts(
  plan: ExecutionPlan | null,
  graph: AutopilotGraph | null,
  ended: boolean,
): AnonymizationCounts | undefined {
  if (!plan || !graph) return undefined;
  const planned = plan.anonymizationSummary;
  const anonymized = graph.nodes.filter((node) => node.anonymizationRules.length > 0);
  const written = anonymized.filter((node) => node.successCount > 0);
  return {
    detected: planned.totalPiiFields,
    anonymized: ended
      ? written.reduce((sum, node) => sum + node.anonymizationRules.length, 0)
      : planned.totalFieldsToAnonymize,
    objects: ended ? written.length : planned.objectsWithPii.length,
    ofObjects: graph.nodes.length,
    mayHold: anonymized.filter((node) => node.mayHaveWritten).map((node) => node.objectApiName),
  };
}
