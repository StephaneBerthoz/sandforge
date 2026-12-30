import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { textsWritten, type TextSink } from './textsWritten.js';

const LIB = `
  interface Array<T> {
    readonly length: number;
    map<U>(each: (item: T) => U): U[];
    filter(is: (item: T) => boolean): T[];
    push(...items: T[]): number;
    join(between?: string): string;
    [n: number]: T;
  }
  interface Map<K, V> { get(key: K): V | undefined }
  interface String { replace(a: string, b: string): string; toLocaleString(): string }
  interface Number { toLocaleString(): string }
  interface Boolean {} interface Function {} interface IArguments {} interface Object {}
  interface RegExp {} interface CallableFunction {} interface NewableFunction {}
  interface ReadonlyArray<T> extends Array<T> {}
`;

/** What `files` hand to the argument of `sink`, each text with holes as `<>`. */
function said(
  files: Readonly<Record<string, string>>,
  sink: TextSink,
  notTheirs?: ReadonlySet<string>,
): string[] {
  const sources = new Map(
    Object.entries({ '/lib.d.ts': LIB, ...files }).map(([name, text]) => [
      name,
      ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true),
    ]),
  );
  const program = ts.createProgram(
    [...sources.keys()],
    { noLib: true, strict: true, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    {
      getSourceFile: (name) => sources.get(name),
      getDefaultLibFileName: () => '/lib.d.ts',
      writeFile: () => undefined,
      getCurrentDirectory: () => '/',
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      fileExists: (name) => sources.has(name),
      readFile: (name) => files[name],
    },
  );
  return textsWritten(program, [sink], (name) => name in files, notTheirs).map(({ words }) =>
    words.join('<>'),
  );
}

const TELL: TextSink = { of: 'tell', argument: 1 };
const DECLARED = 'export function tell(at: number, text: string): void {}\n';

describe('textsWritten', () => {
  it('follows a text through names, helpers, lists and the callers of a parameter', () => {
    const texts = said(
      {
        '/words.ts': `
          export const WHY = 'for want of room';
          export function counted(n: number, why: string): string { return \`\${n} left, \${why}\`; }
          export function notes(rows: number): string[] {
            const notes: string[] = [];
            notes.push('first note');
            if (rows > 2) notes.push(\`more than \${rows}\`);
            return notes;
          }
        `,
        '/run.ts': `
          import { counted, notes, WHY } from './words';
          ${DECLARED}
          function step(text: string): void { tell(1, text); }
          let line = 'started';
          line = counted(3, WHY);
          tell(0, line);
          step('a step');
          tell(2, 'Notes: ' + notes(4).map((note) => \`(\${note})\`).join('; '));
        `,
      },
      TELL,
    );
    expect(texts.sort()).toEqual(
      [
        '<> left, <>',
        'Notes: <>',
        'a step',
        'first note',
        'for want of room',
        'more than <>',
        'started',
      ].sort(),
    );
  });

  it('gives a sentence once with each word it chooses, a condition answered the same twice', () => {
    expect(
      said(
        {
          '/run.ts': `
            ${DECLARED}
            export function lines(rows: number, named: string): void {
              tell(0, \`\${rows} row\${rows === 1 ? '' : 's'} kept \${rows === 1 ? 'its' : 'their'} \${named}\`);
            }
          `,
        },
        TELL,
      ),
    ).toEqual(['<> row kept its <>', '<> rows kept their <>']);
  });

  it('follows a property to what the objects of its type hold, and a callback to its calls', () => {
    const texts = said(
      {
        '/run.ts': `
          ${DECLARED}
          interface Step { message: string }
          interface Other { message: string }
          type Say = (step: Step) => void;
          const say: Say = (step) => tell(0, step.message);
          export function run(onStep: Say): void { onStep({ message: 'under way' }); }
          run(say);
          export const other: Other = { message: 'said of another thing' };
        `,
      },
      TELL,
    );
    expect(texts).toContain('under way');
    expect(texts).not.toContain('said of another thing');
  });

  it('leaves out what is not theirs, and the name of a thing', () => {
    expect(
      said(
        {
          '/run.ts': `
            ${DECLARED}
            function theirWords(cause: string): string { return 'an org said ' + cause; }
            const objectName = 'no word of the line';
            tell(0, \`Failed \${objectName}: \${theirWords('x')}\`);
          `,
        },
        TELL,
        new Set(['theirWords']),
      ),
    ).toEqual(['Failed <>: <>']);
  });

  it('refuses a function nothing declares: a sink renamed would read as nothing written', () => {
    expect(() => said({ '/run.ts': DECLARED }, { of: 'told', argument: 0 })).toThrow(
      'Nothing in the files declares told',
    );
  });
});
