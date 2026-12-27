import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import type { CheckpointReplayChangedSince } from '@sandforge/shared';
import { NOTHING_ACCEPTED, sinceAccepted, sinceWaits } from './ChangedSinceBoxes';
import { ReplayChangedSince, replaySinceLines } from './ReplayChangedSince';

const MASKED = { fields: ['Contact.Email', 'Lead.Phone'], at: '2026-10-22T14:09:00.000Z' };
const ERASED = { objects: ['Case', 'Contact'], at: '2026-10-23T08:00:00.000Z' };
const THERE = { objects: ['Lead'], at: '2026-10-20T08:00:00.000Z' };

/** What a simulation says of a masking, with the ways out its refusal found. */
function maskedWith(ways: Record<string, string | number>): CheckpointReplayChangedSince {
  return {
    maskedSince: MASKED,
    refusal: {
      code: 'REWIND_PREDATES_ERASURE',
      message: 'refused',
      params: { target: 'QA', fields: 'Contact.Email, Lead.Phone', ...ways },
    },
  };
}

function renderSince(since: CheckpointReplayChangedSince | undefined) {
  const onAccepted = vi.fn();
  const { container, unmount } = render(
    <ReplayChangedSince
      since={since}
      accepted={NOTHING_ACCEPTED}
      onAccepted={onAccepted}
      target="QA"
    />,
  );
  return { onAccepted, container, unmount };
}

describe('what a replay would set up from before a masking or an erasure', () => {
  it('says nothing where the simulation said nothing', () => {
    expect(renderSince(undefined).container).toBeEmptyDOMElement();
    expect(replaySinceLines(undefined, 'QA', i18n.t)).toEqual([]);
  });

  it('names the fields, the objects and the org they would go into, each with its own box', () => {
    const { onAccepted } = renderSince({ maskedSince: MASKED, erasedSince: ERASED });
    expect(screen.getByTestId('checkpoint-replay-masked-since')).toHaveTextContent(
      'masked Contact.Email and Lead.Phone after this checkpoint was taken',
    );
    expect(screen.getByTestId('checkpoint-replay-masked-since')).toHaveTextContent(
      'The replay would set QA up with the values from before the masking.',
    );
    expect(screen.getByTestId('checkpoint-replay-erased-since')).toHaveTextContent(
      'the replay would create them again in QA',
    );
    fireEvent.click(screen.getByLabelText('Replay the erased people into QA'));
    expect(onAccepted).toHaveBeenCalledWith({ erased: ERASED.at });
    fireEvent.click(screen.getByLabelText('Replay the values from before the masking into QA'));
    expect(onAccepted).toHaveBeenLastCalledWith({ unmask: MASKED.at });
    // Neither masking nor an object left out answers for the person erased.
    expect(screen.queryByTestId('checkpoint-replay-since-without')).toBeNull();
  });

  it('says apart the person erased from the org replayed into, under the one box about the erased people', () => {
    const { onAccepted, unmount } = renderSince({ erasedSince: ERASED, erasedInTarget: THERE });
    const box = screen.getByTestId('checkpoint-replay-erased-since');
    expect(box).toHaveTextContent("a person's records from Case and Contact after this checkpoint");
    expect(box).toHaveTextContent("a person's records from Lead in QA (last on");
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Replay the erased people into QA'));
    expect(onAccepted).toHaveBeenCalledWith({ erased: ERASED.at });
    unmount();

    const since = { erasedInTarget: THERE };
    renderSince(since);
    expect(screen.getByTestId('checkpoint-replay-erased-since')).not.toHaveTextContent('Contact');
    // Refused without its box, sent with it, and said once it went.
    expect(sinceWaits(since, NOTHING_ACCEPTED)).toBe(true);
    const accepted = { erased: THERE.at };
    expect(sinceWaits(since, accepted)).toBe(false);
    expect(sinceAccepted(since, accepted)).toEqual({
      acceptErased: true,
      erasedShownAt: THERE.at,
    });
    expect(replaySinceLines(since, 'QA', i18n.t)).toEqual([
      {
        id: 'erased-in-target',
        text: "DataOps erased a person's records from Lead in QA: as you accepted, the replay may have created them again there.",
        warn: true,
      },
    ]);
  });

  it('says how the replay goes without the values, only as the simulation found it can', () => {
    for (const [ways, said] of [
      [{ masks: 1 }, 'tick Mask personal data above, then simulate again.'],
      [{ leaveOut: 'Contact, Lead' }, 'untick Contact and Lead above, then simulate again.'],
      [
        { masks: 1, leaveOut: 'Contact, Lead' },
        'tick Mask personal data or untick Contact and Lead above, then simulate again.',
      ],
    ] as const) {
      const { unmount } = renderSince(maskedWith(ways));
      expect(screen.getByTestId('checkpoint-replay-since-without')).toHaveTextContent(
        `To replay without these values, ${said}`,
      );
      unmount();
    }
    renderSince(maskedWith({}));
    expect(screen.queryByTestId('checkpoint-replay-since-without')).toBeNull();
  });

  it('says in the result what was accepted and went', () => {
    expect(
      replaySinceLines({ maskedSince: MASKED, erasedSince: ERASED }, 'QA', i18n.t).map(
        ({ id, text, warn }) => [id, text, warn],
      ),
    ).toEqual([
      [
        'masked-since',
        'DataOps masked Contact.Email, Lead.Phone after this checkpoint was taken: as you accepted, the replay gave its records in QA the values from before the masking.',
        true,
      ],
      [
        'erased-since',
        "DataOps erased a person's records from Case, Contact after this checkpoint was taken: as you accepted, the replay may have created them again in QA.",
        true,
      ],
    ]);
  });
});
