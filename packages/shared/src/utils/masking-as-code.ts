/**
 * A DataOps masking of the panel as the line that runs it again from a
 * terminal, and as a mask resource of `sandforge.yaml`.
 *
 * A template that ships is named by its id, on the line and in the resource.
 * One of the user's is named by its file on the line, as the panel's Export
 * writes it and `--rules` reads it, and its rules go under the file's
 * `masking:` in the resource, as the file's own set: a template's rules are
 * that file's, word for word, and hold no salt. Every personal field, the
 * automatic template, is the line's `--anonymize-everything`; a resource does
 * not take it, its rules drawn from the org as it is when each plan reads it.
 */

import { envResourceNameOf, sandforgeDryRunLine } from './command-line.js';
import { maskingTemplateFileName, maskingTemplateFileOf } from './masking-template-file.js';
import { yamlOf } from './yaml-text.js';

/** A template as the DataOps page lists it, enough of it to say how it is named. */
export interface MaskingTemplateToCode {
  id: string;
  name: string;
  /** Saved by the user: named by its file. Otherwise one that ships, named by its id. */
  saved?: boolean;
  /** Drawn from the org: every personal field. */
  automatic?: boolean;
  rules: ReadonlyArray<{ fieldPattern: string; ruleType: string; config?: object }>;
}

/** What a masking is given back as. */
export interface MaskingAsCode {
  /** `npx sandforge dataops anonymize --dry-run --org <alias> …`. */
  line: string;
  /** The resource's name and its keys, as the file's schema reads them; none for every personal field. */
  resource?: { name: string; keys: Record<string, unknown> };
  /** The set of rules and the resource, under `masking:` and `resources:`, as YAML; none for every personal field. */
  yaml?: string;
  /** The template's file the line reads, as Export names it; none for one that ships. */
  rulesFile?: string;
}

/**
 * A masking as the line and the resource that run it again: the template, the
 * org by its alias, and the object and the records it was held to, if any.
 */
export function maskingAsCode(input: {
  template: MaskingTemplateToCode;
  org: string;
  object?: string;
  where?: string;
}): MaskingAsCode {
  const { template } = input;
  const scope = {
    words: [
      ...(input.object !== undefined ? ['--object', input.object] : []),
      ...(input.object !== undefined && input.where !== undefined ? ['--where', input.where] : []),
    ],
    keys: {
      ...(input.object !== undefined ? { object: input.object } : {}),
      ...(input.object !== undefined && input.where !== undefined ? { where: input.where } : {}),
    },
  };
  const line = (rules: string[]) =>
    sandforgeDryRunLine(['dataops', 'anonymize'], ['--org', input.org, ...rules, ...scope.words]);
  if (template.automatic === true) {
    return { line: line(['--anonymize-everything']) };
  }
  const name = envResourceNameOf(template.name, 'mask');
  if (template.saved !== true) {
    const keys = { kind: 'mask', rules: { template: template.id }, ...scope.keys };
    return {
      line: line(['--template', template.id]),
      resource: { name, keys },
      yaml: yamlOf({ resources: { [name]: keys } }),
    };
  }
  const rulesFile = maskingTemplateFileName(template.name);
  const keys = { kind: 'mask', rules: name, ...scope.keys };
  return {
    line: line(['--rules', rulesFile]),
    resource: { name, keys },
    yaml: yamlOf({
      masking: { [name]: { rules: maskingTemplateFileOf(template).rules } },
      resources: { [name]: keys },
    }),
    rulesFile,
  };
}
