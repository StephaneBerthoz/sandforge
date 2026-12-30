import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { useOrgStore } from '../../stores/useOrgStore';
import {
  developerOrg,
  fakeHost,
  previewAnswer,
  previewDiff,
  readyCheckpoint,
} from './testing/checkpointFixtures';
import type { FakeHost } from './testing/checkpointFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { DataChangedSince } from './DataChangedSince';
import { RewindPreview, type OnRewind } from './RewindPreview';

const ID = 'ck-20261020-140512-a1b2';
const MASKED = { fields: ['Contact.Email', 'Contact.Phone'], at: '2026-10-21T09:30:00.000Z' };
const ERASED = { objects: ['Contact'], at: '2026-10-21T10:00:00.000Z' };

function renderPreview(withRewind = true) {
  const onRewind = vi.fn();
  // What it is given beside, the requests the preview said, is the page's to show.
  const asks: OnRewind = (acceptances, counted) => onRewind(acceptances, counted);
  render(
    <RewindPreview
      org={developerOrg()}
      checkpoint={readyCheckpoint()}
      onClose={vi.fn()}
      {...(withRewind ? { onRewind: asks } : {})}
    />,
  );
  return { onRewind };
}

function answerPreview(overrides: Parameters<typeof previewAnswer>[0] = {}): void {
  act(() =>
    host.current?.answer(
      'checkpoint:preview',
      'checkpoint:preview:response',
      previewAnswer(overrides),
    ),
  );
}

function confirmRewind(): void {
  fireEvent.click(screen.getByTestId('checkpoint-preview-rewind'));
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SB' } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
}

describe('a rewind preview after DataOps masked or erased since the checkpoint', () => {
  beforeEach(() => {
    host.current = fakeHost();
    useOrgStore.setState({ orgs: [developerOrg()], selectedOrgId: 'org-dev' });
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('says the fields masked since are left masked, and rewinds without giving them back', () => {
    const { onRewind } = renderPreview();
    answerPreview({ diff: previewDiff({ maskedSince: MASKED }) });

    const section = screen.getByTestId('checkpoint-preview-masked-since');
    expect(section).toHaveAccessibleName('Masked since this checkpoint');
    expect(section.textContent).toContain('masked Contact.Email and Contact.Phone');
    expect(section.textContent).toContain('the rewind leaves these fields masked');
    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).not.toBeChecked();

    confirmRewind();
    expect(onRewind.mock.calls[0]?.[0]).not.toHaveProperty('acceptUnmask');
  });

  it('reads the preview again comparing them once their box is ticked, and rewinds giving them back', () => {
    const { onRewind } = renderPreview();
    answerPreview({ diff: previewDiff({ maskedSince: MASKED }) });

    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));

    expect(host.current?.lastPayload('checkpoint:preview')).toEqual({
      checkpointId: ID,
      acceptUnmask: true,
      maskedShownAt: MASKED.at,
    });
    answerPreview({
      diff: previewDiff({ previewId: 'pv-2', maskedSince: { ...MASKED, givenBack: true } }),
    });
    expect(screen.getByTestId('checkpoint-preview-masked-since').textContent).toContain(
      'the org is unmasked, and they go into field history and the posts of the feed again',
    );
    confirmRewind();
    expect(onRewind).toHaveBeenCalledWith(
      expect.objectContaining({
        previewId: 'pv-2',
        acceptUnmask: true,
        maskedShownAt: MASKED.at,
      }),
      expect.anything(),
    );
  });

  it('starts ticked when the rewind it takes up was giving them back, and says no once unticked', () => {
    const { onRewind } = renderPreview();
    answerPreview({
      diff: previewDiff({
        maskedSince: { ...MASKED, givenBack: true },
        acceptedBefore: ['unmask'],
      }),
    });
    const box = screen.getByTestId('checkpoint-preview-accept-unmask');
    expect(box).toBeChecked();
    confirmRewind();
    expect(onRewind.mock.calls[0]?.[0]).toMatchObject({
      acceptUnmask: true,
      maskedShownAt: MASKED.at,
    });

    fireEvent.click(box);
    expect(host.current?.lastPayload('checkpoint:preview')).toEqual({
      checkpointId: ID,
      acceptUnmask: false,
    });
    answerPreview({ diff: previewDiff({ previewId: 'pv-2', maskedSince: MASKED }) });
    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).not.toBeChecked();
    confirmRewind();
    expect(onRewind.mock.calls[1]?.[0]).toMatchObject({ previewId: 'pv-2', acceptUnmask: false });
  });

  it('unticks the box when the preview it asks for lists a masking ended since, and asks again under that list', () => {
    const { onRewind } = renderPreview();
    answerPreview({ diff: previewDiff({ maskedSince: MASKED }) });
    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));
    // Still ticked as the org is read: the list on screen is the one it was ticked under.
    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).toBeChecked();
    expect(screen.queryByTestId('checkpoint-preview-unmask-unticked')).toBeNull();

    const longer = { fields: ['Contact.Email', 'Lead.Email'], at: '2026-10-21T09:45:00.000Z' };
    answerPreview({ diff: previewDiff({ previewId: 'pv-2', maskedSince: longer }) });

    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).not.toBeChecked();
    expect(screen.getByTestId('checkpoint-preview-unmask-unticked')).toHaveTextContent(
      'This box was unticked: what DataOps masked has changed since you ticked it.',
    );
    expect(screen.getByTestId('checkpoint-preview-masked-since').textContent).toContain(
      'the rewind leaves these fields masked',
    );
    confirmRewind();
    expect(onRewind.mock.calls[0]?.[0]).toMatchObject({ previewId: 'pv-2' });
    expect(onRewind.mock.calls[0]?.[0]).not.toHaveProperty('acceptUnmask');

    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));
    expect(host.current?.lastPayload('checkpoint:preview')).toEqual({
      checkpointId: ID,
      acceptUnmask: true,
      maskedShownAt: longer.at,
    });
    answerPreview({
      diff: previewDiff({ previewId: 'pv-3', maskedSince: { ...longer, givenBack: true } }),
    });
    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).toBeChecked();
    expect(screen.queryByTestId('checkpoint-preview-unmask-unticked')).toBeNull();
    confirmRewind();
    expect(onRewind.mock.calls[1]?.[0]).toMatchObject({
      previewId: 'pv-3',
      acceptUnmask: true,
      maskedShownAt: longer.at,
    });
  });

  it('keeps the box ticked for a masking killed on its way, which each read dates later, and rewinds on the list it was ticked under', () => {
    const { onRewind } = renderPreview();
    answerPreview({ diff: previewDiff({ maskedSince: MASKED }) });
    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));

    answerPreview({
      diff: previewDiff({
        previewId: 'pv-2',
        maskedSince: { ...MASKED, at: '2026-10-21T09:31:00.000Z', givenBack: true },
      }),
    });

    expect(screen.getByTestId('checkpoint-preview-accept-unmask')).toBeChecked();
    confirmRewind();
    expect(onRewind.mock.calls[0]?.[0]).toMatchObject({
      previewId: 'pv-2',
      acceptUnmask: true,
      maskedShownAt: MASKED.at,
    });
  });

  it('says of a masked price its owner stopped comparing that only a product made again takes it, never that the org is unmasked', () => {
    renderPreview();
    const maskedSince = {
      fields: [],
      madeAgain: ['OpportunityLineItem.TotalPrice'],
      at: MASKED.at,
    };
    answerPreview({ diff: previewDiff({ maskedSince }) });

    const section = screen.getByTestId('checkpoint-preview-masked-since');
    expect(section.querySelectorAll('p')).toHaveLength(1);
    expect(section.textContent).toContain('masked OpportunityLineItem.TotalPrice after');
    expect(section.textContent).toContain('Salesforce refuses a product without a price');

    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));
    answerPreview({
      diff: previewDiff({ previewId: 'pv-2', maskedSince: { ...maskedSince, givenBack: true } }),
    });
    const given = screen.getByTestId('checkpoint-preview-masked-since');
    expect(given.textContent).toContain('one still in the org keeps the price it has');
    expect(given.textContent).not.toContain('the org is unmasked');
  });

  it('dates each list of masked fields by its own last masking, not by the last of all', () => {
    renderPreview();
    const hour = (utc: string): string => new Date(`2026-11-21T${utc}:00.000Z`).toISOString();
    answerPreview({
      diff: previewDiff({
        maskedSince: {
          fields: ['Contact.Email'],
          madeAgain: ['OpportunityLineItem.TotalPrice'],
          notCompared: ['Account.Industry'],
          at: hour('08:43'),
          maskedAt: {
            'Contact.Email': hour('08:01'),
            'OpportunityLineItem.TotalPrice': hour('08:22'),
            'Account.Industry': hour('08:43'),
          },
        },
      }),
    });

    const section = screen.getByTestId('checkpoint-preview-masked-since');
    const minutes = [...section.querySelectorAll('p')].map(
      (line) => /last on [^)]*:(\d\d)/.exec(line.textContent ?? '')?.[1],
    );
    expect(minutes).toEqual(['01', '22', '43']);
  });

  it('says of a masked field its owner stopped comparing what becomes of each record, never that the org is unmasked', () => {
    renderPreview();
    const maskedSince = { fields: [], notCompared: ['Contact.Description'], at: MASKED.at };
    answerPreview({ diff: previewDiff({ maskedSince }) });

    const section = screen.getByTestId('checkpoint-preview-masked-since');
    expect(section.querySelectorAll('p')).toHaveLength(1);
    expect(section.textContent).toContain('masked Contact.Description after');
    expect(section.textContent).toContain('You chose not to compare these fields');
    expect(section.textContent).toContain('deleted before the masking stays in the recycle bin');

    fireEvent.click(screen.getByTestId('checkpoint-preview-accept-unmask'));
    answerPreview({
      diff: previewDiff({ previewId: 'pv-2', maskedSince: { ...maskedSince, givenBack: true } }),
    });
    const given = screen.getByTestId('checkpoint-preview-masked-since');
    expect(given.textContent).toContain('has the values it was deleted with');
    expect(given.textContent).not.toContain('the org is unmasked');
  });

  it('holds Rewind after an erasure since until its box is ticked, then rewinds accepting it', () => {
    const { onRewind } = renderPreview();
    answerPreview({
      diff: previewDiff({ erasedSince: ERASED }),
      refusal: {
        code: 'REWIND_PREDATES_ERASURE',
        message: "DataOps erased a person's records from DEV-SB (Contact).",
      },
    });

    expect(screen.getByTestId('checkpoint-preview-erased-since').textContent).toContain(
      "erased a person's records from Contact",
    );
    const rewind = screen.getByTestId('checkpoint-preview-rewind');
    expect(rewind).toBeDisabled();
    fireEvent.click(screen.getByTestId('checkpoint-preview-needs-box-erased'));
    const box = screen.getByTestId('checkpoint-preview-accept-erased');
    expect(box).toHaveFocus();

    fireEvent.click(box);
    expect(rewind).toBeEnabled();
    confirmRewind();
    expect(onRewind).toHaveBeenCalledWith(
      expect.objectContaining({ acceptErased: true, erasedShownAt: ERASED.at }),
      expect.anything(),
    );
  });

  it('offers no box where the preview cannot rewind, and says the same', () => {
    renderPreview(false);
    answerPreview({ diff: previewDiff({ maskedSince: MASKED, erasedSince: ERASED }) });

    expect(screen.getByTestId('checkpoint-preview-masked-since')).toBeInTheDocument();
    expect(screen.getByTestId('checkpoint-preview-erased-since')).toBeInTheDocument();
    expect(screen.queryByTestId('checkpoint-preview-accept-unmask')).toBeNull();
    expect(screen.queryByTestId('checkpoint-preview-accept-erased')).toBeNull();
  });
});

describe('DataChangedSince', () => {
  it('says nothing when DataOps changed nothing since', () => {
    const { container } = render(
      <DataChangedSince
        offer
        unmask={false}
        unmaskOutdated={false}
        onUnmask={vi.fn()}
        erasedBoxId="erased"
        erased={false}
        onErased={vi.fn()}
      />,
    );
    expect(container.textContent).toBe('');
  });
});
