/**
 * The fields of an object each module takes for personal, by the module's own
 * way in: what one table of names is held to everywhere, so that no module
 * replaces a field another copies.
 */

import type { ForgeGraph, OrgFieldClassification } from '@sandforge/shared';

import { PIIDetector, personalFieldsByApiName } from '../core/precheck/PIIDetector.js';
import { detectPersonalFields } from '../modules/autopilot/personalFields.js';
import { replayMaskingOf } from '../modules/checkpoint/replay/replayMasking.js';
import type { DescribedField } from '../modules/dataops/DataQualityScanner.js';
import { inventoryPersonalData } from '../modules/dataops/PersonalDataInventory.js';
import { prepareErasure } from '../modules/dataops/SubjectErasure.js';
import { personalFieldsOfMode } from '../modules/dataops/everyPersonalField.js';
import type { FieldInfo } from '../modules/forge/ForgeExecutor.js';
import { runAnonymization } from '../modules/forge/ForgeAnonymizer.js';
import { previewPersonalFields } from '../modules/forge/previewPersonalFields.js';
import { draftRules } from '../modules/frozendataset/rulesDraft.js';
import { syncAnonymizedFieldsOf } from '../modules/sync/syncAnonymization.js';

/** A field of an object, as a test writes it. */
export interface ReadField {
  name: string;
  type: string;
  label?: string;
  length?: number;
  precision?: number;
  scale?: number;
}

/**
 * The fields a module takes for personal on an object of those fields: those
 * it writes another value in, and with `emptied` those it empties too, a text
 * of notes or a list of values.
 */
export type Reader = (
  objectApiName: string,
  fields: readonly ReadField[],
  emptied?: boolean,
) => Promise<string[]>;

const detector = new PIIDetector();

/** A field people write, as a describe gives it; labelled by its name, as Forge reads it. */
const described = (field: ReadField): DescribedField => ({
  createable: true,
  updateable: true,
  nillable: true,
  filterable: true,
  ...field,
  label: field.label ?? field.name,
  ...(field.name === 'Name' ? { nameField: true } : {}),
});

const ID = '003000000000001AAA';

/** An org that holds one empty record of the object: what a field's name says is all there is. */
function orgOf(objectApiName: string, fields: readonly ReadField[]) {
  const id = { name: 'Id', label: 'Id', type: 'id', filterable: true };
  return {
    describe: async () => ({
      name: objectApiName,
      label: objectApiName,
      queryable: true,
      updateable: true,
      deletable: true,
      fields: [id, ...fields.map(described)],
      childRelationships: [],
    }),
    describeGlobal: async () => ({ sobjects: [] }),
    query: async () => ({ totalSize: 1, done: true, records: [{ Id: ID }] }),
  };
}

/**
 * Whether a field a module lists with its texts is emptied, and not read for
 * what it holds as a text of one line is, whatever that one is named.
 */
const isEmptied = (name: string, fields: readonly ReadField[]): boolean =>
  fields.some((field) => field.name === name && field.type !== 'string');

const UNCLASSIFIED: ReadonlyMap<string, OrgFieldClassification> = new Map();

/** What the inventory lists of an object, by API name. */
async function inventoried(
  objectApiName: string,
  fields: readonly ReadField[],
  emptied: boolean,
  asked: { everything?: true; addressParts?: true },
): Promise<string[]> {
  const { objects } = await inventoryPersonalData(orgOf(objectApiName, fields), detector, {
    orgId: 'org-1',
    objects: [objectApiName],
    ...asked,
  });
  const [scan] = objects;
  if (scan?.status !== 'scanned') throw new Error(`The inventory did not read ${objectApiName}.`);
  return scan.fields.flatMap((field) =>
    field.suggestedRule?.ruleType === 'redact' &&
    !(emptied && isEmptied(field.fieldApiName, fields))
      ? []
      : [field.fieldApiName],
  );
}

/** What an erasure in place overwrites. */
const erased: Reader = async (objectApiName, fields) => {
  const [prepared] = await prepareErasure(orgOf(objectApiName, fields), detector, 'anonymize', [
    { objectApiName, ids: [ID] },
  ]);
  return (prepared?.erased ?? []).map(({ field }) => field.name);
};

/** A graph of one object no node of which knew its fields, as a clone of whole tables has. */
const graphOf = (objectApiName: string): ForgeGraph =>
  ({ nodes: [{ objectApiName, piiFields: [], anonymizeFields: [], included: true }] }) as never;

/** What a clone replaces of an object, read from its describe as it writes. */
const cloned =
  (mode: 'standard' | 'everything'): Reader =>
  async (objectApiName, fields) => {
    const run = runAnonymization(
      true,
      graphOf(objectApiName),
      {},
      (read) => personalFieldsByApiName(detector, read),
      mode,
    );
    return run?.personalFieldsOf?.(fields.map(described), objectApiName) ?? [];
  };

/** What a preview of a record marks: in both modes, or in `everything` besides. */
const previewed =
  (mode: 'standard' | 'everything'): Reader =>
  async (objectApiName, fields) =>
    previewPersonalFields(objectApiName, fields.map(described))
      .filter(({ everythingOnly }) => mode === 'everything' || everythingOnly !== true)
      .map(({ name }) => name);

/** What a replay masks. */
const replayed =
  (mode: 'standard' | 'everything'): Reader =>
  async (objectApiName, fields, emptied = false) => {
    const written = fields.map((field) => ({ ...field, createable: true }));
    const masking = replayMaskingOf(objectApiName, written, UNCLASSIFIED, mode, detector);
    const redacted = new Set(emptied ? [] : masking.redacted);
    return masking.fields.map(({ name }) => name).filter((name) => !redacted.has(name));
  };

/** What Autopilot anonymizes, by the describes of its plan. */
const planned =
  (everything: boolean): Reader =>
  async (objectApiName, fields) => {
    const describe = {
      name: objectApiName,
      label: objectApiName,
      fields: fields.map(described),
      childRelationships: [],
      recordTypeInfos: [],
    };
    const found = detectPersonalFields(
      detector,
      new Map([[objectApiName, describe]]) as never,
      undefined,
      everything,
    );
    return found.map(({ fieldApiName }) => fieldApiName);
  };

/** A field as a Sync reads it in its target. */
const inTheTarget = (field: ReadField): FieldInfo => ({
  ...field,
  nillable: true,
  queryable: true,
  createable: true,
  isReference: false,
});

/** What a Sync that anonymizes replaces, which goes by everything recognized. */
const synced: Reader = async (objectApiName, fields, emptied = false) => {
  const { fields: replaced } = syncAnonymizedFieldsOf(
    { objectApiName, fieldMappings: [] },
    {
      creatable: new Set(fields.map(({ name }) => name)),
      fields: fields.map(inTheTarget),
    },
    new Map(),
    [],
  );
  return replaced.flatMap(({ name, treatment }) =>
    treatment === 'redact' && !emptied ? [] : [name],
  );
};

/** What a draft of a frozen dataset's rules takes for personal. */
const drafted: Reader = async (objectApiName, fields) => {
  const { personal } = draftRules(
    [{ objectApiName, fields: fields.map(described) as never, classified: new Map() }],
    detector,
  );
  return [...personal].map((key) => key.slice(objectApiName.length + 1));
};

/** The readers that go by everything recognized, by the name of what they do. */
export const READERS_OF_EVERYTHING: Readonly<Record<string, Reader>> = {
  'discovery of a clone': async (objectApiName, fields) =>
    personalFieldsOfMode(
      (read) => personalFieldsByApiName(detector, read),
      objectApiName,
      fields.map(described),
      'everything',
    ),
  'a clone': cloned('everything'),
  'a preview of a record': previewed('everything'),
  'a masking in place': (object, fields, emptied = false) =>
    inventoried(object, fields, emptied, { everything: true }),
  'what a template leaves': (object, fields, emptied = false) =>
    inventoried(object, fields, emptied, { addressParts: true }),
  'an erasure': erased,
  'a replay': replayed('everything'),
  'a Sync': synced,
  'an Autopilot run': planned(true),
  'the draft of a frozen dataset': drafted,
};

/** The readers that go by what the detector names, in the mode `standard` and in the frameworks. */
export const READERS_OF_STANDARD: Readonly<Record<string, Reader>> = {
  'a clone': cloned('standard'),
  'a preview of a record': previewed('standard'),
  'the inventory': (object, fields, emptied = false) => inventoried(object, fields, emptied, {}),
  'an erasure': erased,
  'a replay': replayed('standard'),
  'an Autopilot run': planned(false),
};
