/**
 * What the clone command, and an environment that runs it, say of the
 * Knowledge articles a run wrote: the platform creates each as a draft, and
 * the run publishes those the source holds published
 * (`forge/stages/ArticlePublisher.ts`).
 */
import { z } from 'zod';
import type { ForgeArticles } from '@sandforge/shared';

const countSchema = z.number().int().nonnegative();

/** `result.articles` of a clone's answer, as an environment reads it back. */
export const articlesSchema = z.array(
  z.object({
    objectApiName: z.string().min(1),
    published: countSchema,
    asInSource: countSchema,
    untold: z.object({ count: countSchema, reason: z.string() }).optional(),
  }) satisfies z.ZodType<ForgeArticles>,
);

/** `3 articles`, `1 article`. */
const articlesOf = (count: number): string => `${count} article${count === 1 ? '' : 's'}`;

/** What the command line says of the articles of one object. */
function wordsOf({ published, asInSource, untold }: ForgeArticles, dryRun: boolean): string {
  return [
    ...(published > 0
      ? [
          dryRun
            ? `${articlesOf(published)} the source holds published, which the run would publish ` +
              'once everything is written, a request each: whoever the channels show them to in ' +
              'the target reads them'
            : `${articlesOf(published)} published, as the source holds them`,
        ]
      : []),
    ...(asInSource > 0
      ? [
          `${articlesOf(asInSource)} ${dryRun ? 'that would stay' : 'left'} ` +
            `${asInSource === 1 ? 'a draft' : 'drafts'}: the source holds ` +
            `${asInSource === 1 ? 'it' : 'them'} as a draft or archived`,
        ]
      : []),
    ...(untold
      ? [
          `${articlesOf(untold.count)} the source would not say it holds published ` +
            `(${untold.reason}): the run asks again`,
        ]
      : []),
  ].join('; ');
}

/** What an environment says of the articles of its run, or of the dry run its plan reads, an object a note. */
export function articleNotes(
  entries: readonly ForgeArticles[] | undefined,
  dryRun: boolean,
): string[] {
  return (entries ?? []).map((entry) => `${entry.objectApiName}: ${wordsOf(entry, dryRun)}`);
}

/**
 * What the clone command says of the articles its run wrote, an object a
 * line: those published, or, of a dry run, those a run would publish, and
 * those left drafts as the source holds them. Nothing of a run that wrote none.
 */
export function articleLines(
  entries: readonly ForgeArticles[] | undefined,
  dryRun = false,
): string[] {
  if (!entries || entries.length === 0) return [];
  return [
    '',
    'Knowledge articles, which the platform creates as drafts:',
    ...entries.map((entry) => `  ${entry.objectApiName}  ${wordsOf(entry, dryRun)}`),
  ];
}
