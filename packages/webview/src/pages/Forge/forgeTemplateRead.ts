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
import { TEMPLATE_FILE_MAX_BYTES, type TemplateFileReading } from './forgeTemplateFile';

/**
 * Read `text` as a template, through the schema the extension saves templates
 * with: a file it refuses is refused here first, with the part it refused, and
 * so is one with a key no clone reads, which the schema would drop.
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
  const [unread] = forgeTemplateKeyIssues(parsed);
  if (result.success && !unread) return { ok: true, template: result.data };
  const where = (unread ?? result.error?.issues[0])?.path.map(String).join('.') ?? '';
  return { ok: false, reason: 'not_template', where };
}
