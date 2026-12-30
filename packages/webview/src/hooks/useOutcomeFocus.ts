import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** What was confirmed or started last, until something on the page says how it went. */
interface Awaited {
  /** The button that asked: it may stay on the page while the act goes on. */
  readonly opener: HTMLElement | null;
  /** What says the act is under way: it holds the keyboard until its outcome does. */
  work: HTMLElement | null;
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

/**
 * The focus is nowhere: what held it went with what the page redrew, or is a
 * button that stopped answering, which the browser takes the focus from.
 */
function nowhere(focused: Element | null): boolean {
  return focused === null || focused === document.body || focused.matches(':disabled');
}

/** The focus is on the part of the page that holds `target`, such as the step a wizard shows. */
function onItsPart(focused: Element | null, target: HTMLElement): boolean {
  return (
    focused instanceof HTMLElement &&
    focused.tabIndex < 0 &&
    focused !== target &&
    focused.contains(target)
  );
}

/** A question took the keyboard. */
export function questionAsked(): void {
  question = 'open';
  drawnWith = null;
}

/**
 * The question asked from `opener` was confirmed: what says the act is under
 * way takes the keyboard, then what says how it went.
 */
export function questionConfirmed(opener: HTMLElement | null): void {
  question = 'confirmed';
  awaited = { opener, work: null, outcome: null };
}

/**
 * The button that holds the keyboard started an act without asking anything:
 * what says it is under way takes the keyboard, then what says how it went.
 * Called from the confirmation of a question, it changes nothing: the act is
 * that question's.
 */
export function actStarted(): void {
  if (question !== null) return;
  drawnWith = null;
  const focused = document.activeElement;
  const opener = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  awaited = { opener, work: null, outcome: null };
}

/**
 * The question has left the page. Once confirmed, the keyboard goes to what
 * already says how the act went, else to what says it is under way. It goes
 * back to `opener`, the button that asked, when nothing says either, or when
 * the question was closed and that button is still there to take it: of a
 * question an act refused asked again by itself, the button of that act.
 * Something else that took it as the question closed keeps it.
 */
export function questionLeft(opener: HTMLElement | null): void {
  const confirmed = question === 'confirmed';
  const { opener: first = null, work = null, outcome = null } = awaited ?? {};
  question = null;
  if (outcome) awaited = null;
  if (!nowhere(document.activeElement)) return;
  const back = [opener, first].find((one) => one?.isConnected && !one.matches(':disabled'));
  const said = [outcome, work].find((element) => element?.isConnected);
  if (said && (confirmed || back !== opener)) said.focus({ preventScroll: true });
  else back?.focus();
}

/** Whether `element` is the one to go to of two drawn at once: the first on the page says it. */
function comesFirst(element: HTMLElement, other: HTMLElement | null): boolean {
  if (!other?.isConnected) return true;
  return (element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** Hand `work` the keyboard while the act awaited goes on, unless somebody moved it since. */
function waitOn(work: HTMLElement): void {
  if (!awaited) return;
  if (question !== null) {
    if (comesFirst(work, awaited.work)) awaited.work = work;
    return;
  }
  const focused = document.activeElement;
  const free =
    nowhere(focused) || focused === awaited.opener || focused === work || onItsPart(focused, work);
  if (!free) return;
  awaited.work = work;
  work.focus({ preventScroll: true });
}

/** Hand `outcome` the keyboard, when an act waits for it and nobody moved it since. */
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
  const { opener, work } = awaited;
  awaited = null;
  const focused = document.activeElement;
  const free =
    nowhere(focused) || focused === opener || focused === work || onItsPart(focused, outcome);
  if (!free) return;
  drawnWith = outcome;
  queueMicrotask(() => {
    drawnWith = null;
  });
  outcome.focus({ preventScroll: true });
}

/**
 * The focus of what says an act is under way: the line or the title of its
 * step at work, which gets the ref and a `tabIndex={-1}`.
 *
 * The button that confirmed or started it goes, or stops answering, for as
 * long as the act lasts, minutes for a large one: the focus fell to `<body>`,
 * where the next Tab started over at the top of the panel and a screen reader
 * said no more where one was. The focus stays on `work` until the outcome
 * takes it (`useOutcomeFocus`). Only what a confirmation, or a button that
 * says so ({@link actStarted}), waits for does: a page opened on an act
 * already under way, or a person who moved on, keeps the focus where it is.
 *
 * @param work - What the element says, new with each stage; `null` or
 *   `undefined` while nothing is under way.
 * @param held - The element's ref, when its component holds one already.
 */
export function useWorkFocus<T extends HTMLElement>(
  work: unknown,
  held?: RefObject<T | null>,
): RefObject<T | null> {
  const own = useRef<T>(null);
  const ref = held ?? own;
  useEffect(() => {
    if (work === null || work === undefined || !ref.current) return;
    waitOn(ref.current);
  }, [work, ref]);
  return ref;
}

/**
 * The focus of what says how an act went: the heading or the card of its
 * outcome, which gets the ref and a `tabIndex={-1}`.
 *
 * The button that asked goes with what the act changed — the run is removed,
 * the preview answered — and the focus fell to `<body>`: the next Tab started
 * over at the top of the panel, and a screen reader said nothing of how it
 * went. Once `outcome` is there, its element takes the focus, without
 * scrolling to it. Only what a confirmation, or a button that says so
 * ({@link actStarted}), waits for does: an outcome drawn with a page, or
 * after the person moved on, takes nothing.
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

/** What can hold the keyboard: a control, or a line, a heading or an alert that takes it by script. */
const PLACES = [
  '[role="alert"][tabindex]',
  '[role="status"][tabindex]',
  '[role="group"][tabindex]',
  ':is(h1, h2, h3, h4, h5, h6)[tabindex]',
  'a[href]',
  'summary',
  ':is(button, input, select, textarea):enabled:not([type="hidden"], [tabindex="-1"])',
  '[tabindex="0"]',
].join(', ');

/** Whether it is drawn, and answers: not in a part closed, hidden or set aside behind a dialog. */
function answers(element: HTMLElement): boolean {
  if (element.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  return element.checkVisibility?.() ?? true;
}

/**
 * The first element past `place` that can hold the keyboard, else the last one
 * before it: in the dialog that holds `place` when one does, else in the page.
 */
function nearest(place: Range): HTMLElement | undefined {
  const { startContainer } = place;
  const around = startContainer instanceof Element ? startContainer : startContainer.parentElement;
  const within = around?.closest('[role="dialog"], [role="alertdialog"], dialog') ?? document.body;
  const places = [...within.querySelectorAll<HTMLElement>(PLACES)].filter(answers);
  return (
    places.find((element) => place.comparePoint(element, 0) > 0) ??
    places.at(-1) ??
    around?.closest<HTMLElement>('[tabindex]') ??
    undefined
  );
}

/**
 * The ref of what goes while the keyboard is on it, for something drawn in its
 * place: a Retry, which goes for the line that says what is read again, and
 * that line, which goes for what was read.
 *
 * The focus fell to `<body>` with it: the next Tab started over at the top of
 * the panel, and a screen reader said nothing of what came. It goes to what
 * the page drew in its place, the first thing there that can hold it — give a
 * line, a heading or an alert a `tabIndex={-1}` —, else to what comes next, or
 * to what stood just before when it was the last.
 * Something else that took the focus keeps it, and nothing moves while the
 * keyboard was elsewhere.
 */
export function keyboardGoesOn(element: HTMLElement | null): (() => void) | undefined {
  if (!element) return undefined;
  return () => {
    // React lets go of a ref before it takes the element out: the focus is still on it here.
    if (document.activeElement !== element) return;
    // A range follows the page as it is redrawn: past here, it starts where the element stood.
    const place = document.createRange();
    place.setStartBefore(element);
    place.collapse(true);
    queueMicrotask(() => {
      const focused = document.activeElement;
      if (element.isConnected || (focused !== null && focused !== document.body)) return;
      nearest(place)?.focus();
    });
  };
}

/** Why a button does not answer: the work it started, or something it waits for. */
export interface HeldButtonState {
  /** What it was pressed for is under way. */
  busy: boolean;
  /** It has nothing to act on yet: a field to fill in, an org to pick. */
  unavailable?: boolean;
}

/** What {@link heldButton} puts on a `<button>`. */
export interface HeldButtonProps {
  disabled: boolean;
  'aria-disabled': true | undefined;
  'aria-busy': true | undefined;
  onClick: (() => void) | undefined;
}

/**
 * A `<button>` of its own markup held while the work it started goes on, as
 * `Button` holds one that is `loading`: it says it is busy and ignores its
 * clicks, and keeps the keyboard. The `disabled` attribute, which it takes
 * only while it has nothing to act on, hands the keyboard to the page: the
 * next Tab started again from the top of the panel.
 */
export function heldButton(
  onClick: () => void,
  { busy, unavailable = false }: HeldButtonState,
): HeldButtonProps {
  return {
    disabled: unavailable && !busy,
    'aria-disabled': busy || undefined,
    'aria-busy': busy || undefined,
    onClick: busy ? undefined : onClick,
  };
}
