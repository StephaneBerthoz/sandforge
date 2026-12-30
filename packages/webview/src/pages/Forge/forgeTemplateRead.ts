/**
 * A Forge template's file read back, through the schema the extension saves
 * templates with.
 *
 * Apart from the rest of the file's handling (forgeTemplateFile.ts): the
 * schema brings zod and the module of Forge's schemas, which the page parsed
 * before its input step painted, for a file picked on the Template tab. The
 * tab brings this reader with its chunk, and hands it to the import.
 */
import { forgeTemplateKeyIssues, forgeTemplateSchema } from '@sandforge/shared';
import {
  TEMPLATE_FILE_MAX_BYTES,
  type TemplateFileReading,
  type TemplateFileRefusal,
} from './forgeTemplateFile';

const placeOf = (path: ReadonlyArray<PropertyKey>): string => path.map(String).join('.');

/**
 * Read `text` as a template, through the schema the extension saves templates
 * with: a file it refuses is refused here first, with the part it refused, and
 * so is one with a key no clone reads, which the schema would drop. A key that
 * was meant for another is said before what the schema misses, which may be
 * that other one; a key that resembles none, of a file the schema takes alone.
 */
export function readTemplateFile(text: string): TemplateFileReading {
  const refused = (refusal: TemplateFileRefusal): TemplateFileReading => ({ ok: false, refusal });
  if (text.length > TEMPLATE_FILE_MAX_BYTES) return refused({ reason: 'too_large' });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return refused({ reason: 'not_json' });
  }
  const result = forgeTemplateSchema.safeParse(parsed);
  const unread = forgeTemplateKeyIssues(parsed);
  const misplaced = unread.find(({ meant, goesIn }) => meant !== undefined || goesIn !== undefined);
  const key = misplaced ?? (result.success ? unread[0] : undefined);
  if (key !== undefined) {
    const { path, meant, goesIn } = key;
    return refused({
      reason: 'unread_key',
      where: placeOf(path),
      ...(meant !== undefined ? { meant } : {}),
      ...(goesIn !== undefined ? { goesIn } : {}),
    });
  }
  if (result.success) return { ok: true, template: result.data };
  const where = placeOf(result.error.issues[0]?.path ?? []);
  return refused({ reason: 'not_template', where });
}
