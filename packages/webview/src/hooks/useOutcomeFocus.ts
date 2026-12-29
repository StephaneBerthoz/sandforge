import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** What was confirmed last, until something on the page says how it went. */
interface Awaited {
  /** The button that asked: it may stay on the page while the act goes on. */
  readonly opener: HTMLElement | null;
  /** What said how it went while a question held the keyboard. */
  outcome: HTMLElement | null;
}

/*
 * One for the window: a page asks one question at a time, and what answers it
 * is drawn by another component than the one that asked.
 */
let awaited: Awaited | null = null;
/** The question on the page, which holds the keyboard until it has left. */
let question: 'open' | 'confirmed' | null = null;
/** The outcome that took the keyboard as the page drew it, until that drawing is over. */
let drawnWith: HTMLElement | null = null;

/** The focus is nowhere: what held it went with what the page redrew. */
function nowhere(focused: Element | null): boolean {
  return focused === null || focused === document.body;
}

/** A question took the keyboard. */
export function questionAsked(): void {
  question = 'open';
  drawnWith = null;
}

/** The question asked from `opener` was confirmed: what says how it went takes the keyboard. */
export function questionConfirmed(opener: HTMLElement | null): void {
  question = 'confirmed';
  awaited = { opener, outcome: null };
}

/**
 * The question has left the page. The keyboard goes back to `opener`, the
 * button that asked, while that is on the page; to what already says how the
 * act went, once confirmed, or when the button is gone. Something else that
 * took it as the question closed keeps it.
 */
export function questionLeft(opener: HTMLElement | null): void {
  const confirmed = question === 'confirmed';
  const outcome = awaited?.outcome ?? null;
  question = null;
  if (outcome) awaited = null;
  if (!nowhere(document.activeElement)) return;
  if (outcome?.isConnected && (confirmed || !opener?.isConnected)) {
    outcome.focus({ preventScroll: true });
  } else if (opener?.isConnected) {
    opener.focus();
  }
}

/** Whether `outcome` is the one to go to of two drawn at once: the first on the page says it. */
function comesFirst(outcome: HTMLElement, other: HTMLElement | null): boolean {
  if (!other?.isConnected) return true;
  return (outcome.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** Hand `outcome` the keyboard, when a confirmation waits for it and nobody moved it since. */
function takeTheKeyboard(outcome: HTMLElement): void {
  if (drawnWith) {
    // A part of the result inside another is drawn before the one that holds it.
    if (document.activeElement !== drawnWith || !comesFirst(outcome, drawnWith)) return;
    drawnWith = outcome;
    outcome.focus({ preventScroll: true });
    return;
  }
  if (!awaited) return;
  if (question !== null) {
    if (comesFirst(outcome, awaited.outcome)) awaited.outcome = outcome;
    return;
  }
  const { opener } = awaited;
  awaited = null;
  const focused = document.activeElement;
  if (!nowhere(focused) && focused !== opener) return;
  drawnWith = outcome;
  queueMicrotask(() => {
    drawnWith = null;
  });
  outcome.focus({ preventScroll: true });
}

/**
 * The focus of what says how a confirmed act went: the heading or the card of
 * its outcome, which gets the ref and a `tabIndex={-1}`.
 *
 * The button that asked goes with what the act changed — the run is removed,
 * the preview answered — and the focus fell to `<body>`: the next Tab started
 * over at the top of the panel, and a screen reader said nothing of how it
 * went. Once `outcome` is there, its element takes the focus, without
 * scrolling to it. Only what a confirmation waits for does: an outcome drawn
 * with a page, or after the person moved on, takes nothing.
 *
 * @param outcome - What the element says, new with each act; `null` or
 *   `undefined` until it is known.
 * @param held - The element's ref, when its component holds one already.
 */
export function useOutcomeFocus<T extends HTMLElement>(
  outcome: unknown,
  held?: RefObject<T | null>,
): RefObject<T | null> {
  const own = useRef<T>(null);
  const ref = held ?? own;
  useEffect(() => {
    if (outcome === null || outcome === undefined || !ref.current) return;
    takeTheKeyboard(ref.current);
  }, [outcome, ref]);
  return ref;
}
