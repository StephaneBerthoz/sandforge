/**
 * A target that runs, as the records of one object are created, a flow a
 * managed package hides, read by the reader every module reads its target's
 * automation with (`TargetAutomationReader`): what a run's gate is told of a
 * definition the org gives no one.
 *
 * The answers are those a Developer Edition gave for the one hidden flow of a
 * package whose 24 others were templates it let anyone read: a row of
 * `FlowDefinitionView` with the package's namespace beside a name without its
 * prefix, a version with a real id, and a `Metadata` of a label, a
 * description, an API version and a process type, with no error. A column the
 * real view lacks is refused as an org refuses it (`realDescribes.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { ForgeTargetAutomation } from '@sandforge/shared';
import {
  FLOWS_SOQL,
  TargetAutomationReader,
  type TargetAutomationDeps,
  type ToolingAnswer,
} from '../modules/forge/TargetAutomationReader.js';
import { asTheOrg, readRefusal } from './realDescribes.js';

/** The namespace of the package that hides the flow. */
export const HIDING_PACKAGE = 'shelter_kit';

/** The flow's label, as Setup shows it. */
export const HIDDEN_FLOW_LABEL = 'Send the reminder';

/** The active version of the flow: a real id, unlike one the org names after the flow. */
export const HIDDEN_VERSION = '301000000000237AAA';

/** The row of `FlowDefinitionView` for the hidden flow, started after a record of the object is created. */
export function hiddenFlowRow(objectApiName: string): Record<string, unknown> {
  return {
    ApiName: 'Send_the_reminder',
    NamespacePrefix: HIDING_PACKAGE,
    Label: HIDDEN_FLOW_LABEL,
    TriggerType: 'RecordAfterSave',
    RecordTriggerType: 'Create',
    TriggerObjectOrEvent: { QualifiedApiName: objectApiName },
    ActiveVersionId: HIDDEN_VERSION,
    HasAsyncAfterCommitPath: false,
  };
}

/** The definition the org gives of it: emptied of all it does. */
export const HIDDEN_METADATA: Readonly<Record<string, unknown>> = {
  apiVersion: 59,
  description: 'Reminds whoever follows the record.',
  environments: ['Default'],
  label: HIDDEN_FLOW_LABEL,
  processType: 'AutoLaunchedFlow',
};

/** What the reader asks an org with, answered by an org that runs the hidden flow and nothing else. */
export function hiddenFlowDeps(objectApiName: string): TargetAutomationDeps {
  const version = { Id: HIDDEN_VERSION, Metadata: { ...HIDDEN_METADATA } };
  return {
    query: async (_orgId, soql) => {
      const [, columns = '', object = ''] = /SELECT\s+(.+?)\s+FROM\s+(\w+)/is.exec(soql) ?? [];
      const refused = asTheOrg(
        readRefusal({ object, select: columns.split(',').map((column) => column.trim()) }),
        {},
        { fake: 'hiddenFlow' },
      );
      if (refused) throw refused;
      return { records: soql === FLOWS_SOQL ? [hiddenFlowRow(objectApiName)] : [], requests: 1 };
    },
    toolingQuery: async () => ({ records: [], requests: 1 }),
    toolingQueries: async (_orgId, soqls) =>
      soqls.map((): ToolingAnswer => ({ records: [version] })),
    toolingRetrieves: async (_orgId, reads) =>
      reads.map((): ToolingAnswer => ({ records: [version] })),
  };
}

/** What the reader reads of that org on `objectApiNames`, the hidden flow running on the first. */
export function readHiddenFlowOn(
  objectApiNames: readonly [string, ...string[]],
): Promise<ForgeTargetAutomation> {
  return new TargetAutomationReader(hiddenFlowDeps(objectApiNames[0])).read('tgt', objectApiNames);
}
