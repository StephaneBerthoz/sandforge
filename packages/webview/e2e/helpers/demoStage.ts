import type { CDPSession, Frame, Locator, Page } from '@playwright/test';

import { hostColours, vscodeTheme } from '../../src/styles/testing/vscodeThemes';
import { VSCODE_DEFAULT_STYLES } from '../fixtures/vscode-default-styles';
import { injectVSCodeApiMock } from '../mocks/vscode-api';
import { FRAME_MS, type VideoRecorder } from './videoRecorder';

/**
 * The stage a demo is filmed on: one page that holds the launcher and the
 * panels side by side, as VS Code shows them, each a frame of the app served
 * as the other specs load it. Over them, a pointer that moves and clicks where
 * the mouse does; around them, the steps of the demo, and a band for the
 * captions.
 *
 * Every movement is drawn frame by frame ({@link VideoRecorder}): the time the
 * panels read is the video's, so what a run says it took is what a viewer
 * sees it take.
 */

/** The video's size. */
export const STAGE = { width: 1280, height: 800 };

/** The bar of steps at the top, and the captions' band at the foot. */
const TOP_HEIGHT = 44;
const FOOT_HEIGHT = 72;

/** What is left between them: the screens. */
const VIEW_HEIGHT = STAGE.height - TOP_HEIGHT - FOOT_HEIGHT;

/** The strip that names the sidebar and the panel's tab, as VS Code has one. */
const STRIP_HEIGHT = 30;

/** The width VS Code opens a sidebar at, and its border. */
const LAUNCHER_WIDTH = 300;
const EDITOR_LEFT = LAUNCHER_WIDTH + 1;
const EDITOR_WIDTH = STAGE.width - EDITOR_LEFT;

/** How much a panel is enlarged when it alone fills the width. */
const CLOSE_UP = STAGE.width / EDITOR_WIDTH;

/**
 * The fonts VS Code draws a panel in, the system's own: Ubuntu's here first,
 * which a headless browser does not find by itself.
 */
const HOST_FONTS = {
  'font-family': "'Ubuntu Sans', Ubuntu, 'Segoe UI', system-ui, sans-serif",
  'font-size': '13px',
  'editor-font-family': "'Ubuntu Sans Mono', 'Ubuntu Mono', Consolas, monospace",
};

/** The time on the panels' clock when the video starts. */
const STARTS_AT = Date.parse('2026-12-21T09:30:00Z');

/** The words of the stage itself, in the video's language. */
export interface StageWords {
  lang: 'en' | 'fr';
  /** The steps the top bar lists. */
  steps: readonly string[];
  /** What the top bar says of the orgs, all along. */
  simulated: string;
}

/** A card over the screens: the title the video opens on, and its last words. */
export interface StageCard {
  title: string;
  lines: readonly string[];
}

/** What the stage draws of itself on a frame. */
interface StageState {
  clock: number;
  pointer: { x: number; y: number };
  /** How far a click's ring has grown, from 0 to 1; 0 draws none. */
  ring: number;
  /** 0 shows the launcher and the panel, 1 the panel alone. */
  closeUp: number;
  /** How much of the card shows, from 0 to 1, and whether it leaves the launcher in view. */
  card: number;
  cardBeside: boolean;
}

/** A movement that starts and stops gently. */
function eased(at: number): number {
  return at < 0.5 ? 4 * at ** 3 : 1 - (-2 * at + 2) ** 3 / 2;
}

/** What says of a still that it plays. */
const PLAY_MARK = `<svg id="play" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48"
  fill="#f5a623"/><path d="M40 29.5v41L74 50z" fill="#171a28"/></svg>`;

/** The page of the stage. */
function stagePage(words: StageWords, mark: string): string {
  const theme = hostColours(vscodeTheme('Light 2026'));
  const steps = words.steps
    .map((step, index) => `<li data-step="${index}"><b>${index + 1}</b>${step}</li>`)
    .join('');
  return `<!doctype html>
<html lang="${words.lang}"><head><meta charset="utf-8"><title>SandForge</title><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: ${STAGE.width}px; height: ${STAGE.height}px; overflow: hidden; background: #171a28;
    color: #e8ebf5; font: 15px/1.3 ${HOST_FONTS['font-family']}; }
  #top { height: ${TOP_HEIGHT}px; display: flex; align-items: center; gap: 10px; padding: 0 16px; }
  #top svg { height: 26px; }
  #top strong { font-size: 17px; }
  #steps { display: flex; gap: 6px; list-style: none; padding: 0; margin: 0 auto; }
  #steps li { padding: 4px 14px 4px 5px; border-radius: 14px; color: #a9b1cc; display: flex;
    align-items: center; gap: 8px; }
  #steps b { width: 20px; height: 20px; border-radius: 50%; background: #2c3149; font-size: 12px;
    display: grid; place-items: center; }
  #steps li.on { background: #2c3149; color: #fff; }
  #steps li.on b { background: #f5a623; color: #171a28; }
  #steps li.done b { background: #4d5677; color: #fff; }
  #simulated { font-size: 13px; color: #c3cae2; }
  #view { position: relative; height: ${VIEW_HEIGHT}px; overflow: hidden;
    background: ${theme['editor-background']}; }
  #desk { position: absolute; inset: 0; transform-origin: 0 0; }
  .strip { position: absolute; top: 0; height: ${STRIP_HEIGHT}px; display: flex; align-items: stretch;
    background: ${theme['editorGroupHeader-tabsBackground'] ?? theme['sideBar-background']};
    color: ${theme['foreground']}; font-size: 12px; }
  #side-strip { left: 0; width: ${LAUNCHER_WIDTH}px; align-items: center; padding-left: 14px;
    font-size: 11px; background: ${theme['sideBar-background']}; }
  #tabs { left: ${EDITOR_LEFT}px; width: ${EDITOR_WIDTH}px; }
  #tabs span { padding: 0 16px; display: flex; align-items: center; white-space: nowrap;
    border-right: 1px solid ${theme['editorWidget-border']}; opacity: 0.7; }
  #tabs span.on { background: ${theme['editor-background']}; opacity: 1;
    box-shadow: inset 0 2px 0 ${theme['focusBorder']}; }
  #border { position: absolute; left: ${LAUNCHER_WIDTH}px; width: 1px; top: 0; bottom: 0;
    background: ${theme['editorWidget-border']}; }
  iframe { position: absolute; top: ${STRIP_HEIGHT}px; border: 0; display: block; }
  iframe[data-side] { left: 0; width: ${LAUNCHER_WIDTH}px; }
  iframe[data-panel] { left: ${EDITOR_LEFT}px; width: ${EDITOR_WIDTH}px; visibility: hidden; }
  iframe[data-panel].on { visibility: visible; }
  #card { position: absolute; inset: 0; background: #171a28; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 14px; text-align: center; opacity: 0;
    padding: 0 60px; pointer-events: none; }
  #card.beside { left: ${EDITOR_LEFT}px; }
  #card svg { height: 92px; margin-bottom: 10px; }
  #card h1 { font-size: 46px; line-height: 1.15; max-width: 860px; text-wrap: balance; }
  #card p { font-size: 24px; color: #c3cae2; }
  #card #play { height: 116px; margin: 0 0 10px; display: none; }
  #pointer { position: absolute; left: 0; top: 0; width: 30px; pointer-events: none;
    filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.45)); }
  #ring { position: absolute; width: 52px; height: 52px; margin: -26px 0 0 -26px; border-radius: 50%;
    border: 4px solid #f5a623; pointer-events: none; opacity: 0; }
</style></head><body>
  <div id="top">${mark}<strong>SandForge</strong><ol id="steps">${steps}</ol>
    <span id="simulated">${words.simulated}</span></div>
  <div id="view"><div id="desk">
    <div class="strip" id="side-strip">SANDFORGE</div><div class="strip" id="tabs"></div>
    <div id="border"></div>
  </div><div id="card">${mark}${PLAY_MARK}<h1></h1></div></div>
  <div id="ring"></div>
  <svg id="pointer" viewBox="0 0 20 26"><path d="M1.5 1.5v18.2l4.6-4.3 3 7.1 3.5-1.5-3-6.9h6.3z"
    fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>
</body></html>`;
}

/** Everything a panel is given before its own code runs, in every frame of the stage. */
async function preparePanels(page: Page, lang: StageWords['lang']): Promise<void> {
  await injectVSCodeApiMock(page);
  await page.addInitScript(
    ({ colours, defaultStyles, language }) => {
      if (window.top === window) return;
      const panel = window as unknown as Record<string, unknown>;
      // The frame's name is the module it shows; the editor's language is the one a panel opens in.
      panel.__SANDFORGE_MODULE__ = window.name;
      // As VS Code announces it: without it, Seed's templates show no Copy link.
      panel.__SANDFORGE_LINK_BASE__ = 'vscode://StephaneBerthoz.sandforge';
      if (language !== 'en') panel.__SANDFORGE_EDITOR_LANGUAGE__ = language;
      const RealDate = Date;
      const now = (): number =>
        (window.top as unknown as { __STAGE_CLOCK__: number }).__STAGE_CLOCK__;
      class VideoDate extends RealDate {
        constructor(...args: unknown[]) {
          if (args.length === 0) super(now());
          else super(...(args as [number]));
        }
        static now(): number {
          return now();
        }
      }
      panel.Date = VideoDate;
      const paint = (): void => {
        for (const [name, value] of Object.entries(colours)) {
          document.documentElement.style.setProperty(`--vscode-${name}`, value);
        }
        const style = document.createElement('style');
        style.id = '_defaultStyles';
        style.textContent = defaultStyles;
        document.head.prepend(style);
      };
      if (document.head) paint();
      else document.addEventListener('DOMContentLoaded', paint);
    },
    {
      colours: { ...hostColours(vscodeTheme('Light 2026')), ...HOST_FONTS },
      defaultStyles: VSCODE_DEFAULT_STYLES,
      language: lang,
    },
  );
}

/** A message a panel posted. */
export interface PanelRequest {
  type: string;
  id: string;
  payload: Record<string, unknown>;
}

/**
 * One frame of the app on the stage, and the extension's side of its bridge:
 * what it asked, and the answers.
 */
export class StagePanel {
  private readonly answered = new Set<string>();

  constructor(readonly frame: Frame) {}

  /** An element of the panel, by its test id. */
  at(testId: string): Locator {
    return this.frame.getByTestId(testId);
  }

  /** Have the extension post a message to the panel. */
  async post(type: string, payload: unknown, correlationId?: string): Promise<void> {
    await this.frame.evaluate(
      (data) => window.dispatchEvent(new MessageEvent('message', { data, origin: '' })),
      { type, payload, id: `ext-${type}`, ...(correlationId && { correlationId }) },
    );
  }

  /** What the panel asked of a type and has no answer to, once it asked it. */
  async asked(type: string): Promise<PanelRequest[]> {
    const handle = await this.frame.waitForFunction(
      ({ asked, done }) => {
        const messages = (window as unknown as { __SANDFORGE_MESSAGES__?: unknown[] })
          .__SANDFORGE_MESSAGES__;
        const requests = (messages ?? [])
          .map((message) => {
            const outer = message as { type?: string; payload?: { type?: string } };
            // A panel wraps what it posts; the launcher does not.
            return outer.type === undefined || outer.payload?.type !== undefined
              ? outer.payload
              : outer;
          })
          .map((message, index) => ({ id: `raw-${index}`, payload: {}, ...message }))
          .filter((message) => message.type === asked && !done.includes(message.id));
        return requests.length > 0 ? requests : undefined;
      },
      { asked: type, done: [...this.answered] },
      { timeout: 15_000 },
    );
    return (await handle.jsonValue()) as PanelRequest[];
  }

  /** Answer every request of a type from now on, as soon as it is made. */
  async always(type: string, responseType: string, payload: unknown): Promise<void> {
    await this.frame.evaluate(
      ({ asked, response, answer }) => {
        const messages = (window as unknown as { __SANDFORGE_MESSAGES__: unknown[] })
          .__SANDFORGE_MESSAGES__;
        const push = messages.push.bind(messages);
        messages.push = (...posted: unknown[]): number => {
          for (const each of posted) {
            const message = (each as { payload?: { type?: string; id?: string } }).payload;
            if (message?.type !== asked) continue;
            const data = { type: response, payload: answer, correlationId: message.id };
            setTimeout(() =>
              window.dispatchEvent(
                new MessageEvent('message', { data: { ...data, id: 'ext' }, origin: '' }),
              ),
            );
          }
          return push(...posted);
        };
      },
      { asked: type, response: responseType, answer: payload },
    );
    // Then those made before: the other way round, one made in between had no answer.
    await this.answer(type, responseType, payload);
  }

  /**
   * Answer every request of a type still without an answer: a page mounted
   * twice by React's strict mode asks twice, and keeps the last.
   */
  async answer(type: string, responseType: string, payload: unknown): Promise<PanelRequest> {
    const requests = await this.asked(type);
    for (const { id } of requests) {
      await this.post(responseType, payload, id);
      this.answered.add(id);
    }
    return requests[requests.length - 1];
  }
}

/** Films a demo: opens panels, moves the pointer, clicks, waits. */
export class DemoStage {
  private readonly state: StageState = {
    clock: STARTS_AT,
    pointer: { x: 720, y: 620 },
    ring: 0,
    closeUp: 0,
    card: 0,
    cardBeside: false,
  };
  private readonly locales: Record<string, unknown>;
  private capture!: CDPSession;

  private constructor(
    readonly page: Page,
    readonly video: VideoRecorder,
    private readonly words: StageWords,
    locale: Record<string, unknown> | undefined,
  ) {
    this.locales = locale ? { lng: words.lang, bundle: locale } : {};
  }

  /**
   * Set the stage up.
   *
   * @param mark - SandForge's mark, an SVG.
   * @param locale - The panels' texts, for another language than English.
   */
  static async open(
    page: Page,
    video: VideoRecorder,
    words: StageWords,
    mark: string,
    locale?: Record<string, unknown>,
  ): Promise<DemoStage> {
    const stage = new DemoStage(page, video, words, locale);
    await page.setViewportSize(STAGE);
    await preparePanels(page, words.lang);
    await page.route('**/__stage__', (route) =>
      route.fulfill({ contentType: 'text/html', body: stagePage(words, mark) }),
    );
    await page.goto('/__stage__');
    stage.capture = await page.context().newCDPSession(page);
    await stage.draw();
    return stage;
  }

  /** The time the panels read, moved on by the video alone. */
  get clock(): number {
    return this.state.clock;
  }

  /** Draw the stage as it stands, without a frame of it. */
  private async draw(): Promise<void> {
    await this.page.evaluate(
      ({ state, view, closeUpScale, editorLeft, strip }) => {
        (window as unknown as { __STAGE_CLOCK__: number }).__STAGE_CLOCK__ = state.clock;
        const at = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
        const scale = 1 + (closeUpScale - 1) * state.closeUp;
        at('desk').style.transform =
          `translateX(${-editorLeft * scale * state.closeUp}px) scale(${scale})`;
        // A panel is as high as what shows of it: its foot is never out of the picture.
        for (const panel of document.querySelectorAll<HTMLElement>('iframe')) {
          const height = panel.hasAttribute('data-panel') ? view / scale : view;
          panel.style.height = `${height - strip}px`;
        }
        at('pointer').style.transform = `translate(${state.pointer.x}px, ${state.pointer.y}px)`;
        at('ring').style.cssText =
          `left:${state.pointer.x}px;top:${state.pointer.y}px;` +
          `transform:scale(${0.35 + 0.65 * state.ring});` +
          `opacity:${state.ring > 0 ? 1 - state.ring ** 2 : 0}`;
        at('card').style.opacity = String(state.card);
        at('card').classList.toggle('beside', state.cardBeside);
        at('pointer').style.opacity = state.cardBeside ? '1' : String(1 - state.card);
      },
      {
        state: this.state,
        view: VIEW_HEIGHT,
        closeUpScale: CLOSE_UP,
        editorLeft: EDITOR_LEFT,
        strip: STRIP_HEIGHT,
      },
    );
  }

  /** Film one frame. */
  async tick(): Promise<void> {
    const started = performance.now();
    this.state.clock += FRAME_MS;
    await this.draw();
    const { data } = await this.capture.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 95,
      optimizeForSpeed: true,
    });
    await this.video.add(Buffer.from(data, 'base64'));
    // The panels' own animations run on the machine's time: never faster than it.
    const spare = FRAME_MS - (performance.now() - started);
    if (spare > 1) await this.page.waitForTimeout(spare);
  }

  /** Film `ms` of the screens as they are, running what runs on them. */
  async roll(ms: number): Promise<void> {
    for (let left = Math.round(ms / FRAME_MS); left > 0; left--) await this.tick();
  }

  /**
   * Cut a wait: `ms` pass on the panels' clock and none in the video. A run
   * then says how long it takes on a real org, which is more than what was
   * shown of it; the caption beside it says the wait is cut.
   */
  cut(ms: number): void {
    this.state.clock += ms;
  }

  /**
   * Hold the picture for `ms`: filmed until what moves has settled, then the
   * same frame again.
   */
  async hold(ms: number): Promise<void> {
    const settling = Math.min(ms, 720);
    await this.roll(settling);
    const still = Math.round((ms - settling) / FRAME_MS);
    this.state.clock += still * FRAME_MS;
    await this.video.repeat(still);
  }

  /** Hold the picture until the caption on screen has been read. */
  async read(extraMs = 0): Promise<void> {
    await this.hold(this.video.leftToReadMs + extraMs);
  }

  /** The caption from now on, once the one before it has been read. */
  async say(text: string): Promise<void> {
    await this.read();
    this.video.caption(text);
  }

  /** Move something from 0 to 1 over `ms`. */
  private async over(ms: number, move: (at: number) => void | Promise<void>): Promise<void> {
    const frames = Math.max(1, Math.round(ms / FRAME_MS));
    for (let frame = 1; frame <= frames; frame++) {
      await move(eased(frame / frames));
      await this.tick();
    }
  }

  /** Mark a step of the top bar as the one under way. */
  async step(index: number): Promise<void> {
    await this.page.evaluate((current) => {
      for (const item of document.querySelectorAll<HTMLElement>('#steps li')) {
        const step = Number(item.dataset.step);
        item.className = step === current ? 'on' : step < current ? 'done' : '';
      }
    }, index);
  }

  /**
   * Bring a card over the screens, or take it away.
   *
   * @param beside - Leave the launcher in view: the card is over the editor.
   */
  async card(card: StageCard | undefined, { ms = 400, beside = false } = {}): Promise<void> {
    if (card) {
      this.state.cardBeside = beside;
      await this.page.evaluate(({ title, lines }) => {
        const box = document.getElementById('card') as HTMLElement;
        for (const line of box.querySelectorAll('p')) line.remove();
        (box.querySelector('h1') as HTMLElement).textContent = title;
        for (const line of lines) {
          box.append(Object.assign(document.createElement('p'), { textContent: line }));
        }
      }, card);
    }
    const from = this.state.card;
    const to = card ? 1 : 0;
    await this.over(ms, (at) => {
      this.state.card = from + (to - from) * at;
    });
  }

  /**
   * Save the picture as it stands, a play mark in place of the card's own: the
   * still that stands for the video, its title in full.
   */
  async poster(file: string): Promise<void> {
    const mark = (shown: boolean): Promise<void> =>
      this.page.evaluate((on) => {
        const show = (selector: string, display: string): void => {
          (document.querySelector(selector) as SVGElement).style.display = display;
        };
        show('#play', on ? 'block' : 'none');
        show('#card svg:not(#play)', on ? 'none' : '');
        show('#pointer', on ? 'none' : '');
      }, shown);
    await mark(true);
    await this.page.screenshot({ path: file });
    await mark(false);
  }

  /** Fill the width with the panel, or show the launcher beside it again. */
  async closeUp(on: boolean): Promise<void> {
    const from = this.state.closeUp;
    const to = on ? 1 : 0;
    if (from === to) return;
    await this.over(720, (at) => {
      this.state.closeUp = from + (to - from) * at;
    });
  }

  /**
   * Load a module of the app beside the stage, unseen until {@link show}.
   *
   * @param module - The module, as the extension names it to the bundle.
   * @param tab - What its tab says; none for the launcher.
   */
  async load(module: string, tab?: string): Promise<StagePanel> {
    await this.page.evaluate(
      ({ name, title }) => {
        const panel = document.createElement('iframe');
        panel.name = name;
        panel.src = '/';
        panel.setAttribute(title === undefined ? 'data-side' : 'data-panel', '');
        document.getElementById('desk')?.append(panel);
        if (title !== undefined) {
          const label = Object.assign(document.createElement('span'), { textContent: title });
          label.dataset.tab = name;
          label.hidden = true;
          label.style.display = 'none';
          document.getElementById('tabs')?.append(label);
        }
      },
      { name: module, title: tab },
    );
    await this.draw();
    const element = await this.page.waitForSelector(`iframe[name="${module}"]`, {
      state: 'attached',
    });
    const frame = await element.contentFrame();
    if (!frame) throw new Error(`the stage holds no frame for ${module}`);
    await frame.waitForURL(/\/$/);
    const panel = new StagePanel(frame);
    if (this.words.lang !== 'en') {
      await panel.answer('i18n:locale', 'i18n:locale:response', this.locales);
    }
    return panel;
  }

  /** Show a panel loaded before, its tab lit. */
  async show(module: string): Promise<void> {
    await this.page.evaluate((name) => {
      for (const panel of document.querySelectorAll<HTMLIFrameElement>('iframe[data-panel]')) {
        panel.classList.toggle('on', panel.name === name);
      }
      for (const tab of document.querySelectorAll<HTMLElement>('#tabs span')) {
        if (tab.dataset.tab === name) tab.style.display = '';
        tab.classList.toggle('on', tab.dataset.tab === name);
      }
    }, module);
  }

  /** Where an element is on the stage, and whether a click there reaches it. */
  private async placeOf(
    target: Locator,
  ): Promise<{ x: number; y: number; top: number; bottom: number; reached: boolean }> {
    return target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const frame = (window.frameElement as HTMLElement).getBoundingClientRect();
      const scale = frame.width / window.innerWidth;
      const x = box.left + Math.min(box.width / 2, 140);
      const y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x: frame.left + x * scale,
        y: frame.top + y * scale,
        top: box.top,
        bottom: window.innerHeight - box.bottom,
        reached: hit !== null && (element.contains(hit) || hit.contains(element)),
      };
    });
  }

  /**
   * Scroll a panel until an element is where it is read, as a wheel would.
   *
   * @param at - Where its middle goes, from 0 at the panel's top to 1 at its
   *   foot; or how far its own top stays from the panel's, in pixels.
   */
  async scrollTo(target: Locator, at: number | { top: number } = 0.5): Promise<void> {
    const distance = await target.evaluate((element, part) => {
      let box = element.parentElement;
      // A dialog that fits needs no scroll, and the page behind it stays put.
      const dialog = element.closest('[role="dialog"], [role="alertdialog"]');
      while (
        box &&
        !(
          box.scrollHeight > box.clientHeight + 1 &&
          getComputedStyle(box).overflowY !== 'visible' &&
          getComputedStyle(box).overflowY !== 'hidden'
        )
      ) {
        if (box === dialog) return 0;
        box = box.parentElement;
      }
      if (!box) return 0;
      const place = element.getBoundingClientRect();
      const wanted =
        box.scrollTop +
        (typeof part === 'number'
          ? place.top + place.height / 2 - window.innerHeight * part
          : place.top - part.top);
      const end = Math.max(0, Math.min(wanted, box.scrollHeight - box.clientHeight));
      box.dataset.stageScrolls = String(box.scrollTop);
      return end - box.scrollTop;
    }, at);
    if (Math.abs(distance) < 2) return;
    const frame = await target.evaluateHandle((element) => {
      let box: HTMLElement | null = element.parentElement;
      while (box && box.dataset.stageScrolls === undefined) box = box.parentElement;
      return box as HTMLElement;
    });
    await this.over(Math.min(1100, 400 + Math.abs(distance) * 0.9), (done) =>
      frame.evaluate(
        (box, { by, part }) => box.scrollTo(0, Number(box.dataset.stageScrolls) + by * part),
        { by: distance, part: done },
      ),
    );
    await frame.evaluate((box) => delete box.dataset.stageScrolls);
  }

  /** Scroll a panel back to its top. */
  async scrollUp(panel: StagePanel): Promise<void> {
    await this.scrollTo(panel.frame.locator('[data-testid="panel-app"] h1').first());
  }

  /** Move the pointer to an element, scrolled into view first. */
  async pointAt(target: Locator): Promise<void> {
    await target.waitFor({ state: 'attached' });
    let place = await this.placeOf(target);
    if (place.top < 0 || place.bottom < 0) {
      await this.scrollTo(target);
      place = await this.placeOf(target);
    }
    const from = { ...this.state.pointer };
    const length = Math.hypot(place.x - from.x, place.y - from.y);
    if (length < 1) return;
    await this.over(Math.min(1000, 360 + length * 0.75), async (at) => {
      this.state.pointer = {
        x: from.x + (place.x - from.x) * at,
        y: from.y + (place.y - from.y) * at,
      };
      await this.page.mouse.move(this.state.pointer.x, this.state.pointer.y);
    });
  }

  /** Move the pointer to an element and click it. */
  async click(target: Locator): Promise<void> {
    await this.pointAt(target);
    await this.roll(200);
    const place = await this.placeOf(target);
    if (!place.reached) throw new Error(`the pointer does not reach ${String(target)}`);
    await this.page.mouse.down();
    await this.over(120, (at) => {
      this.state.ring = 0.4 * at;
    });
    await this.page.mouse.up();
    await this.over(280, (at) => {
      this.state.ring = 0.4 + 0.6 * at;
    });
    this.state.ring = 0;
  }

  /** Type into the field the focus is in, a key at a time. */
  async type(text: string): Promise<void> {
    for (const key of text) {
      await this.page.keyboard.type(key);
      await this.roll(FRAME_MS * 3);
    }
  }
}
