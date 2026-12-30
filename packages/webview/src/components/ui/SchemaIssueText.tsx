import React from 'react';
import { useTranslation } from 'react-i18next';
import { useLoaded } from '../../utils/loadOnce';
import { loadSchemaIssues } from '../../utils/schemaIssuesLoader';

/**
 * One line of what a schema refused, "where: what", in the interface language:
 * as the extension wrote it until its words are in, or when they could not be
 * fetched. `notJson` when the line is what the parser said of a text that is
 * no JSON.
 */
export const SchemaIssueText: React.FC<{ line: string; notJson?: boolean }> = ({
  line,
  notJson = false,
}) => {
  const { t } = useTranslation();
  const words = useLoaded(loadSchemaIssues);
  if (!words) return <>{line}</>;
  return <>{notJson ? words.notJsonWords(t, line) : words.schemaIssueLineWords(t, line)}</>;
};
