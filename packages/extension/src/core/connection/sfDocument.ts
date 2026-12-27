import * as z from 'zod';
import { withoutWebPage } from '../common/webPage.js';

/** The `--json` document every `sf` command prints, on success and on failure alike. */
const sfDocumentSchema = z
  .object({
    status: z.number().optional(),
    result: z.unknown().optional(),
    /** Its reason on a failure, less the web page sf was answered and quotes. */
    message: z.string().transform(withoutWebPage).optional(),
    /** The error's name on a failure: `NamedOrgNotFoundError` for a user the CLI does not hold. */
    name: z.string().optional(),
  })
  .loose();

/** What one `sf … --json` run said. */
export type SfDocument = z.infer<typeof sfDocumentSchema>;

/**
 * Whether `sf` warned that it could not renew the org's session. It ends on
 * exit 0 all the same, with the token it had stored: `sf org display` and `sf
 * org auth show-access-token` both ask the org first, and say so of a login
 * that ended as of a network that failed.
 */
export function sessionNotRenewed(document: SfDocument): boolean {
  const { warnings } = document;
  return (
    Array.isArray(warnings) && warnings.some((said) => /unable to refresh auth/i.test(String(said)))
  );
}

/**
 * The document `sf` printed, or undefined when `text` holds none it could
 * have written. Colour codes are left out, and so is what came before it: an
 * update notice or a plugin's warning, even one with a brace of its own, as
 * the document opens a line.
 */
export function sfDocumentOf(text: unknown): SfDocument | undefined {
  if (typeof text !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex -- the colour codes sf may print
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
  for (const start of new Set([plain.search(/^\{/m), plain.indexOf('{')])) {
    if (start === -1) continue;
    try {
      const parsed = sfDocumentSchema.safeParse(JSON.parse(plain.slice(start)));
      if (parsed.success) return parsed.data;
    } catch {
      // Not a document from there.
    }
  }
  return undefined;
}
