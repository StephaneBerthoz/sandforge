import { describe, expect, it } from 'vitest';

import en from './locales/en.json';
import panelCatalogue from './panelCatalogue';
import {
  ENGLISH_PIECES,
  englishOf,
  namespaceOf,
  sectionsApart,
  type PieceList,
} from './englishPieces';

const pieces = Object.entries(ENGLISH_PIECES) as Array<[string, readonly string[]]>;

describe('the pieces of the English catalogue', () => {
  it('names sections the catalogue has, each in one piece', () => {
    expect(pieces.length).toBeGreaterThan(0);
    const listed = pieces.flatMap(([piece, sections]) =>
      sections.map((section) => `${namespaceOf(piece)}.${section}`),
    );
    expect(listed.filter((path, at) => listed.indexOf(path) !== at)).toEqual([]);
    for (const path of listed) {
      const [namespace, section] = path.split('.');
      const strings = en[namespace as keyof typeof en] as Record<string, unknown>;
      expect(typeof strings[section], path).toBe('object');
    }
  });

  it('are nothing a panel starts with, and leave each of theirs something of its own', () => {
    const start = panelCatalogue as Readonly<Record<string, object | undefined>>;
    for (const [piece, sections] of pieces) {
      const namespace = namespaceOf(piece);
      // Held from the start, a piece of it would be built and never fetched.
      const held = sections.filter((section) => section in (start[namespace] ?? {}));
      expect(held, piece).toEqual([]);
      // Whether a namespace is in is read from what only its own chunk holds.
      expect(Object.keys(englishOf(namespace, en) ?? {}), namespace).not.toEqual([]);
    }
  });

  it('give each namespace back whole, once put together', () => {
    for (const namespace of Object.keys(en)) {
      const parts = [
        namespace,
        ...pieces.map(([piece]) => piece).filter((piece) => namespaceOf(piece) === namespace),
      ].map((name) => englishOf(name, en));
      expect(Object.assign({}, ...parts)).toEqual(en[namespace as keyof typeof en]);
      const keys = parts.flatMap((part) => Object.keys(part ?? {}));
      expect(new Set(keys).size, namespace).toBe(keys.length);
    }
  });

  it('hold nothing under a name the catalogue does not have', () => {
    expect(englishOf('noSuchNamespace', en)).toBeUndefined();
    expect(englishOf('runResults-noSuchPiece', en)).toBeUndefined();
    expect(sectionsApart('noSuchNamespace')).toEqual([]);
  });

  it('are checked as the panel is built: a section, or a namespace, the catalogue does not have is an error', () => {
    const wrong = [
      // @ts-expect-error `runResults` has no such section.
      { 'runResults-results': ['noSuchSection'] } satisfies PieceList,
      // @ts-expect-error A sentence of its own is no section.
      { 'runResults-results': ['targetWords'] } satisfies PieceList,
      // @ts-expect-error A section of another namespace.
      { 'runResults-results': ['verify'] } satisfies PieceList,
      // @ts-expect-error No namespace of that name.
      { 'noSuchNamespace-results': ['owners'] } satisfies PieceList,
      { 'runResults-results': ['owners'] } satisfies PieceList,
    ];
    expect(wrong).toHaveLength(5);
  });
});
