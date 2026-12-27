import { describe, expect, it } from 'vitest';
import { articleLines, articleNotes, articlesSchema } from './publishedArticles';

const ARTICLES = [
  { objectApiName: 'Knowledge__kav', published: 12, asInSource: 1 },
  { objectApiName: 'Faq__kav', published: 1, asInSource: 2 },
];

describe('the Knowledge articles of a clone, in its words', () => {
  it('says those published and those left drafts, an object a line', () => {
    expect(articleLines(ARTICLES)).toEqual([
      '',
      'Knowledge articles, which the platform creates as drafts:',
      '  Knowledge__kav  12 articles published, as the source holds them; 1 article left a draft: ' +
        'the source holds it as a draft or archived',
      '  Faq__kav  1 article published, as the source holds them; 2 articles left drafts: the ' +
        'source holds them as a draft or archived',
    ]);
  });

  it('says, of a dry run, those the run would publish, and those the source would not tell of', () => {
    const [note] = articleNotes(
      [
        {
          objectApiName: 'Knowledge__kav',
          published: 0,
          asInSource: 1,
          untold: { count: 3, reason: 'INVALID_FIELD: PublishStatus' },
        },
      ],
      true,
    );
    expect(note).toBe(
      'Knowledge__kav: 1 article that would stay a draft: the source holds it as a draft or ' +
        'archived; 3 articles the source would not say it holds published (INVALID_FIELD: ' +
        'PublishStatus): the run asks again',
    );
    expect(articleLines(ARTICLES, true).join('\n')).toContain(
      '12 articles the source holds published, which the run would publish once everything is ' +
        'written, a request each',
    );
  });

  it('says nothing of a run that wrote none, or recorded before it was kept', () => {
    expect(articleLines(undefined)).toEqual([]);
    expect(articleLines([])).toEqual([]);
    expect(articleNotes(undefined, false)).toEqual([]);
  });

  it('reads back what the clone prints, and refuses a count that is none', () => {
    expect(articlesSchema.parse(ARTICLES)).toEqual(ARTICLES);
    expect(articlesSchema.safeParse([{ ...ARTICLES[0], published: -1 }]).success).toBe(false);
  });
});
