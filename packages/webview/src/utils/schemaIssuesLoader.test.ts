import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { loadSchemaIssues } from './schemaIssuesLoader';

describe('loadSchemaIssues', () => {
  it('brings the words of what a schema refuses, and their English', async () => {
    const words = await loadSchemaIssues();
    expect(words.schemaIssueLineWords(i18n.t, 'name: Not a name')).toBe(
      'name: It is no name of a person.',
    );
  });
});
