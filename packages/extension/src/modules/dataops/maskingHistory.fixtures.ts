/** An org whose contacts have a field history and a feed, for the tests of what a masking leaves there. */
import type { HistoryOrg } from './maskingHistory.js';

/** A record id of the org, fake but shaped like one: `003` and a number. */
export function idOf(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(15, '0')}`;
}

export interface Line {
  Id: string;
  parent: string;
  Field: string;
}

export interface FakeOrgOptions {
  /** Fields of Contact whose history is tracked, as FieldDefinition says. */
  tracked?: string[];
  /** Whether the user may delete lines of ContactHistory. */
  deletable?: boolean;
  /** FieldDefinition refused, in these words. */
  toolingRefused?: string;
  /** Lines of ContactHistory. */
  lines?: Line[];
  /** Contacts the org holds, by Id, with a flag a condition selects. */
  contacts?: Array<{ Id: string; Selected: boolean }>;
  /** Lines the org refuses to delete. */
  undeletable?: string[];
  /** Whether Contact has no history at all. */
  noHistory?: boolean;
  /** Whether the org follows Contact in the feed of its records. */
  followed?: boolean;
  /** Posts of the feeds, tracked or written by a person. */
  posts?: Post[];
  /** Whether the user may delete posts: true unless said. */
  postsDeletable?: boolean;
  /** What a read of posts is refused with; given which one it is, the first being 1. */
  feedRefused?: string | ((read: number) => string | undefined);
  /** What a read or a count of lines is refused with, given which one it is, the first being 1. */
  linesRefused?: (read: number) => string | undefined;
  /** Whether a call that deletes gives no answer once it deleted. */
  deletesUnanswered?: boolean;
}

/** A post of the feed of a contact. */
export interface Post {
  Id: string;
  parent: string;
  /** `TrackedChange` unless a person wrote it. */
  Type?: string;
  comments?: number;
  /** Each change it says: the field, as `Contact.FirstName`, its old value and its new. */
  changes?: Array<[string, string | null, string | null]>;
}

/**
 * An org with Contact and its ContactHistory, answering the statements the
 * history read and its deletes send as Salesforce does: `SELECT COUNT()` and
 * `SELECT Id` with `Field IN (…)` and `ContactId IN (…)`; a `SELECT Id FROM
 * Contact WHERE Selected = true ORDER BY Id LIMIT n`; FieldDefinition on
 * Tooling; the tracked posts of `FeedItem` and `ContactFeed`, their changes
 * under each; and a composite delete answering each line or post.
 */
export function fakeOrg(options: FakeOrgOptions = {}): HistoryOrg & {
  statements: string[];
  lines: Line[];
  posts: Post[];
  deletes: string[][];
} {
  const statements: string[] = [];
  const deletes: string[][] = [];
  const lines = [...(options.lines ?? [])];
  const posts = [...(options.posts ?? [])];
  const contacts = options.contacts ?? [];
  const asked = { posts: 0, lines: 0 };
  const gaveUp = (what: keyof typeof asked, refused: FakeOrgOptions['feedRefused']): void => {
    asked[what]++;
    const why = typeof refused === 'function' ? refused(asked[what]) : refused;
    if (why !== undefined) throw new Error(why);
  };
  const select = (soql: string): Line[] => {
    gaveUp('lines', options.linesRefused);
    const fields = /Field IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
    const names = fields.split(',').map((f) => f.trim().replace(/'/g, ''));
    const parents = /ContactId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = parents?.split(',').map((p) => p.trim().replace(/'/g, ''));
    return lines.filter(
      (line) => names.includes(line.Field) && (ids === undefined || ids.includes(line.parent)),
    );
  };
  return {
    statements,
    lines,
    posts,
    deletes,
    describe: async (name) => {
      if (name === 'Contact') {
        return {
          name,
          feedEnabled: options.followed === true,
          fields: [
            { name: 'Email' },
            { name: 'Phone' },
            { name: 'FirstName', compoundFieldName: 'Name' },
            { name: 'MailingStreet', compoundFieldName: 'MailingAddress' },
            // A long text and a rich text, whose changes the org tracks without their value.
            {
              name: 'Description',
              type: 'textarea',
              length: 32000,
              extraTypeInfo: 'plaintextarea',
            },
            { name: 'Notes__c', type: 'textarea', length: 32768, extraTypeInfo: 'richtextarea' },
            { name: 'Short__c', type: 'textarea', length: 255, extraTypeInfo: 'plaintextarea' },
          ],
          childRelationships: [
            { childSObject: 'Task', field: 'WhoId', relationshipName: 'Tasks' },
            ...(options.noHistory
              ? []
              : [
                  {
                    childSObject: 'ContactHistory',
                    field: 'ContactId',
                    relationshipName: 'Histories',
                  },
                ]),
            ...(options.followed
              ? [{ childSObject: 'ContactFeed', field: 'ParentId', relationshipName: 'Feeds' }]
              : []),
          ],
        };
      }
      if (name === 'FeedItem' && options.followed) {
        return { name, deletable: options.postsDeletable !== false };
      }
      if (name === 'ContactHistory') return { name, deletable: options.deletable === true };
      throw new Error(`INVALID_TYPE: ${name}`);
    },
    count: async (soql) => {
      statements.push(soql);
      return select(soql).length;
    },
    ids: async (soql) => {
      statements.push(soql);
      if (soql.startsWith('SELECT Id FROM Contact ')) {
        const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? '0');
        return contacts
          .filter((c) => c.Selected)
          .map((c) => c.Id)
          .slice(0, limit);
      }
      return select(soql).map((line) => line.Id);
    },
    rows: async (soql) => {
      statements.push(soql);
      gaveUp('posts', options.feedRefused);
      const type = /Type = '(\w+)'/.exec(soql)?.[1];
      const parents = /ParentId IN \(([^)]*)\)/.exec(soql)?.[1]?.split(',');
      const ids = parents?.map((p) => p.trim().replace(/'/g, ''));
      const after = /Id > '(\w+)'/.exec(soql)?.[1] ?? '';
      return posts
        .filter((post) => type === undefined || (post.Type ?? 'TrackedChange') === type)
        .filter((post) => ids === undefined || ids.includes(post.parent))
        .filter((post) => post.Id > after)
        .sort((a, b) => (a.Id < b.Id ? -1 : 1))
        .slice(0, Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? '2000'))
        .map((post) => ({
          Id: post.Id,
          ParentId: post.parent,
          CommentCount: post.comments ?? 0,
          FeedTrackedChanges:
            post.changes === undefined
              ? null
              : {
                  done: true,
                  totalSize: post.changes.length,
                  records: post.changes.map(([FieldName, OldValue, NewValue]) => ({
                    ...{ FieldName, OldValue, NewValue },
                  })),
                },
        }));
    },
    destroy: async (objectApiName, ids) => {
      deletes.push([objectApiName, ...ids]);
      if (ids.length > 200) throw new Error('EXCEEDED_ID_LIMIT');
      const answer = ids.map((id) => {
        if (options.undeletable?.includes(id)) {
          return { id, success: false, errors: [{ message: 'insufficient access rights' }] };
        }
        const held: Array<{ Id: string }> = objectApiName === 'FeedItem' ? posts : lines;
        const at = held.findIndex((row) => row.Id === id);
        if (at >= 0) held.splice(at, 1);
        return { id, success: true, errors: [] };
      });
      if (options.deletesUnanswered) throw new Error('socket hang up');
      return answer;
    },
    tooling: {
      query: async (soql) => {
        statements.push(soql);
        if (options.toolingRefused) throw new Error(options.toolingRefused);
        if (!soql.includes("'Contact'")) return { done: true, records: [] };
        return {
          done: true,
          records: [
            'Email',
            'Phone',
            'Name',
            'MailingAddress',
            'Department',
            'Description',
            'Notes__c',
            'Short__c',
          ].map((field) => ({
            QualifiedApiName: field,
            IsFieldHistoryTracked: options.tracked?.includes(field) === true,
          })),
        };
      },
    },
  };
}

export const C1 = idOf('003', 1);
export const C2 = idOf('003', 2);
export const C3 = idOf('003', 3);

/** Two contacts whose Email and Phone were changed, and a third left alone. */
export const LINES: Line[] = [
  { Id: idOf('017', 1), parent: C1, Field: 'created' },
  { Id: idOf('017', 2), parent: C1, Field: 'Email' },
  { Id: idOf('017', 3), parent: C1, Field: 'Phone' },
  { Id: idOf('017', 4), parent: C2, Field: 'created' },
  { Id: idOf('017', 5), parent: C2, Field: 'Email' },
  { Id: idOf('017', 6), parent: C3, Field: 'Email' },
  { Id: idOf('017', 7), parent: C1, Field: 'Department' },
];

/**
 * The feeds of the same contacts, as an org that follows their name holds
 * them once they were masked: one post a save, with the real name; a post
 * that says a phone too; one of a phone alone; one commented on; and what a
 * person wrote.
 */
export const POSTS: Post[] = [
  {
    Id: idOf('0D5', 1),
    parent: C1,
    changes: [
      ['Contact.FirstName', 'Ada', 'Peyton'],
      ['Contact.LastName', 'Vale', 'Hazelgate'],
    ],
  },
  {
    Id: idOf('0D5', 2),
    parent: C2,
    changes: [
      ['Contact.LastName', 'Orme', 'Brook'],
      ['Contact.Phone', '1', '2'],
    ],
  },
  { Id: idOf('0D5', 3), parent: C1, changes: [['Contact.Phone', '3', '4']] },
  { Id: idOf('0D5', 4), parent: C2, comments: 2, changes: [['Contact.FirstName', 'Ira', 'Lee']] },
  { Id: idOf('0D5', 5), parent: C1, Type: 'TextPost' },
  { Id: idOf('0D5', 6), parent: C3, changes: [['Contact.FirstName', 'Noa', 'Kim']] },
];
