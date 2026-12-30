/**
 * What a graph keeps of its personal fields beside their names, and the
 * method a run writes each with, as the compliance report says it.
 *
 * The report said `fake` for a state, a country and a coordinate the mode
 * `everything` empties, and `nullify` for a long text it redacts: it read
 * the method of the field's category, and the run writes some fields by
 * their type or by what they are, whatever that method.
 */

import type {
  AnonymizationMethod,
  ForgeGraphNode,
  ForgePiiFieldFacts,
  NumberRoom,
} from '@sandforge/shared';

import { takesNoText } from '../autopilot/SmartAnonymizer.js';
import {
  everythingEmpties,
  everythingKindOf,
  isPersonalNumber,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import { personalCheckboxesOf } from '../dataops/personalCheckboxes.js';
import { isPersonObject } from '../dataops/personObjects.js';
import { madeUpWhereRequired, takesOneOfItsList } from '../dataops/requiredValues.js';
import { numberRoomOf } from './describeBounds.js';
import type {
  ForgeAnonymizationMethods,
  ForgeAnonymizer,
  PIIFieldInfo,
} from './ForgeAnonymizer.js';

/** A coordinate, by its name: a number wherever it stands. */
const COORDINATE = /(?:Latitude|Longitude)(?:__p?[cs])?$/;

/**
 * What a node keeps of its personal fields: the type of each, that the source
 * requires it, that it computes it, the digits one of numbers takes, and, of
 * a `Name`, that the object's own fields say it is a person's. Nothing of a
 * node with none.
 *
 * @param objectApiName - The node's object.
 * @param names - The node's personal fields (`piiFields`).
 * @param fields - The object's fields, as the source describes them.
 */
export function personalFieldFactsOf(
  objectApiName: string,
  names: readonly string[],
  fields: ReadonlyArray<
    {
      name: string;
      type: string;
      nillable?: boolean;
      createable?: boolean;
      updateable?: boolean;
    } & NumberRoom
  >,
): Pick<ForgeGraphNode, 'piiFieldFacts'> {
  const personal = new Set(names);
  const facts = fields
    .filter((field) => personal.has(field.name))
    .map((field): [string, ForgePiiFieldFacts] => {
      const { name, type, nillable, createable, updateable } = field;
      return [
        name,
        {
          type,
          ...(nillable === false && type !== 'boolean' ? { required: true as const } : {}),
          ...(createable === false && updateable === false ? { computed: true as const } : {}),
          ...(name === 'Name' && isPersonObject(objectApiName, fields)
            ? { ofItsPeople: true as const }
            : {}),
          ...numberRoomOf(field),
        },
      ];
    });
  return facts.length > 0 ? { piiFieldFacts: Object.fromEntries(facts) } : {};
}

/**
 * The checkboxes of an object recognized as personal by name or label that
 * say what the person chose (`personalCheckboxes`), as a node keeps them:
 * every run copies them as the source holds them, and one that anonymizes
 * names them. Nothing of an object with none.
 *
 * @param fields - The object's fields, as the source describes them.
 */
export function optOutsOf(
  fields: ReadonlyArray<{ name: string; type: string; label?: string; createable?: boolean }>,
): Pick<ForgeGraphNode, 'optOuts'> {
  const optOuts = personalCheckboxesOf(
    'unknown',
    fields.filter((field) => field.createable !== false),
  )
    .filter((checkbox) => checkbox.optOut)
    .map((checkbox) => checkbox.field.name);
  return optOuts.length > 0 ? { optOuts } : {};
}

/**
 * The method a run writes a field of a node with, as the report names it:
 * that of its category, but `nullify` where the run empties the field
 * whatever the method, `redact` for a long text the mode `everything`
 * redacts where it stands, and `fake` where a field the source requires
 * takes a made-up value, or one value of its list, for being emptied, and for
 * a person's number held as a number, which the mode `everything` makes up.
 *
 * A graph that kept no type is read by the names alone: a long text it does
 * not tell is said by its category.
 *
 * @param everything - Whether the run anonymizes every personal field.
 * @param methods - The method Review holds per category.
 * @returns The method, and whether it is one the user chose over the default.
 */
export function writtenMethodOf(
  anonymizer: Pick<ForgeAnonymizer, 'categoryOf' | 'getDefaultMethod'>,
  node: Pick<ForgeGraphNode, 'objectApiName' | 'piiFieldFacts' | 'orgClassified'>,
  fieldName: string,
  everything: boolean,
  methods: ForgeAnonymizationMethods,
): { method: AnonymizationMethod; userOverridden: boolean } {
  const facts = node.piiFieldFacts?.[fieldName];
  const named = COORDINATE.test(fieldName) ? 'double' : everything ? 'string' : '';
  const classification = node.orgClassified?.[fieldName]?.classification;
  const field: PIIFieldInfo = {
    name: fieldName,
    type: facts?.type ?? named,
    ...numberRoomOf({ ...facts, type: facts?.type }),
    ...(classification ? { classification } : {}),
  };
  const category = anonymizer.categoryOf(node.objectApiName, field, everything);
  const usual = anonymizer.getDefaultMethod(category);
  const chosen = methods[category] ?? usual;
  const kind = everything
    ? everythingKindOf(node.objectApiName, field, NAMED_BY_A_RULE)
    : undefined;
  if (kind === 'free_text') return { method: 'redact', userOverridden: false };
  // Written as a made-up number, whichever method but emptying was chosen.
  if (isPersonalNumber(kind) && chosen !== 'nullify') {
    return { method: 'fake', userOverridden: false };
  }
  const emptied =
    chosen === 'nullify' || takesNoText(field.type) || everythingEmpties(kind, fieldName);
  if (!emptied) return { method: chosen, userOverridden: chosen !== usual };
  const madeUp =
    facts?.required === true &&
    (takesOneOfItsList(field.type) || madeUpWhereRequired(field.type, '00000000') !== undefined);
  return {
    method: madeUp ? 'fake' : 'nullify',
    userOverridden: !madeUp && chosen === 'nullify' && usual !== 'nullify',
  };
}
