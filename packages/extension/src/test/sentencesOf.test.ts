import { describe, expect, it } from 'vitest';
import { sentencesOf } from './sentencesOf.js';

describe('sentencesOf', () => {
  it('joins the pieces a line cut a sentence in', () => {
    expect(sentencesOf('modules/seed/articleRemoval.ts')).toContain(
      'a version published since — which deleting the article would delete with it. A removal ',
    );
  });

  it('gives bare a quote the sentence escapes', () => {
    const said = sentencesOf('core/removal/recycleBin.ts');
    expect(said).toContain("the org answers 'UNDELETE_FAILED: Entity is not in the recycle bin'");
  });
});
