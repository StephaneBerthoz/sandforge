/**
 * A Forge template's file read back, through the schema the extension saves
 * templates with.
 *
 * Apart from the rest of the file's handling (forgeTemplateFile.ts): the
 * schema brings zod and the module of Forge's schemas, which the page parsed
 * before its input step painted, for a file picked on the Template tab. The
 * tab brings this reader with its chunk, and hands it to the import.
 */
import { forgeTemplateSchema } from '@sandforge/shared';
import { TEMPLATE_FILE_MAX_BYTES, type TemplateFileReading } from './forgeTemplateFile';

/**
 * Read `text` as a template, through the schema the extension saves templates
 * with: what it does not name is dropped, and a file it refuses is refused
 * here first, with the part it refused.
 */
export function readTemplateFile(text: string): TemplateFileReading {
  if (text.length > TEMPLATE_FILE_MAX_BYTES) return { ok: false, reason: 'too_large' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  const result = forgeTemplateSchema.safeParse(parsed);
  if (result.success) return { ok: true, template: result.data };
  const where = result.error.issues[0]?.path.map(String).join('.') ?? '';
  return { ok: false, reason: 'not_template', where };
}
