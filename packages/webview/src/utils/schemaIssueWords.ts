import {
  schemaIssueOf,
  schemaIssueWords,
  type SchemaIssue,
  type SyncNoteValue,
  type SyncNoteWords,
} from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { formatNumber } from './formatters';

/** What a sentence holds under one name, as the page writes it. */
function paramWords(t: TFunction, name: string, value: SyncNoteValue): string | number {
  if (typeof value === 'object') return value.map((each) => sentence(t, each)).join(', ');
  // The values a key takes, as a schema lists them: "a"|"b", 'a' | 'b'.
  if (name === 'values') return String(value).replace(/\s*\|\s*/g, ', ');
  const figure = typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isNaN(figure) ? value : formatNumber(figure);
}

function sentence(t: TFunction, { key, params }: SyncNoteWords): string {
  return t(
    key,
    Object.fromEntries(
      Object.entries(params).map(([name, value]) => [name, paramWords(t, name, value)]),
    ),
  );
}

/** Where an issue is, as the file or the box it comes from is read: `objects[0].matchKey`. */
function whereWords(path: string): string {
  return path.replace(/^config\.(?=.)/, '').replace(/\.(\d+)(?=\.|$)/g, '[$1]');
}

/** An issue in the language of the page; the schema's own words when the page does not know its rule. */
function issueWords(t: TFunction, { path, message }: SchemaIssue): string {
  const said =
    schemaIssueWords(message)
      ?.map((each) => sentence(t, each))
      .join(' ') ?? message;
  return path === '' ? said : t('schemaIssues.at', { where: whereWords(path), said });
}

/**
 * A line of a refusal, "where: what", in the language of the page: the issue
 * of a template's file, of a scenario pack, of a pipeline's file.
 */
export function schemaIssueLineWords(t: TFunction, line: string): string {
  return issueWords(t, schemaIssueOf(line));
}

/**
 * A request the extension refused as it came, before it started anything: each
 * issue, where it is, and what to do when the rule is one no page breaks — a
 * panel an update left behind.
 */
export function refusedPayloadWords(t: TFunction, issues: readonly SchemaIssue[]): string {
  const said = t('schemaIssues.refused', {
    issues: issues.map((issue) => issueWords(t, issue)).join(' '),
  });
  const unknown = issues.some(({ message }) => schemaIssueWords(message) === undefined);
  return unknown ? [said, t('schemaIssues.panelBehind')].join(' ') : said;
}

/** Why a text typed as JSON does not read, with where the parser stopped when it says so. */
export function notJsonWords(t: TFunction, said: string): string {
  const [, line, column] = /line (\d+) column (\d+)/.exec(said) ?? [];
  return line === undefined
    ? t('schemaIssues.notJson')
    : t('schemaIssues.notJsonAt', { line, column });
}
