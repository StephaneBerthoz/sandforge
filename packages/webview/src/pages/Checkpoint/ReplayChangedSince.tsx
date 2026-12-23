import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CheckpointReplayChangedSince } from '@sandforge/shared';
import { listWords } from '../../utils/listWords';
import { ChangedSinceBoxes, type SinceAcceptances } from './ChangedSinceBoxes';
import type { ReplayLine } from './replayFacts';

/** Props for {@link ReplayChangedSince}. */
export interface ReplayChangedSinceProps {
  /** As the simulation said it; nothing is drawn when it said none. */
  since: CheckpointReplayChangedSince | undefined;
  accepted: SinceAcceptances;
  onAccepted: (accepted: SinceAcceptances) => void;
  /** The other org, as the panel names it. */
  target: string;
}

/**
 * What a replay would set another org up with from before a masking or an
 * erasure DataOps made since the checkpoint was taken, or of a person it
 * erased from that org, under its simulation: the replay is refused until
 * each is ticked. Beside a masking, how the replay
 * goes without its values, only where the simulation found that it can.
 */
export const ReplayChangedSince: React.FC<ReplayChangedSinceProps> = ({
  since,
  accepted,
  onAccepted,
  target,
}) => {
  const { t } = useTranslation();
  if (!since) return null;
  const masks = since.refusal?.params?.masks === 1;
  const leaveOut = since.refusal?.params?.leaveOut;
  const objects = typeof leaveOut === 'string' ? listWords(leaveOut.split(', '), t) : undefined;
  const goWithout =
    objects === undefined
      ? masks
        ? t('checkpoint.replay.since.withoutMask')
        : undefined
      : masks
        ? t('checkpoint.replay.since.withoutEither', { objects })
        : t('checkpoint.replay.since.withoutObjects', { objects });
  return (
    <div
      className="flex flex-col gap-2 text-xs text-text-primary"
      data-testid="checkpoint-replay-since"
    >
      <ChangedSinceBoxes
        since={since}
        accepted={accepted}
        onAccepted={onAccepted}
        words={{
          masked: (fields, at) => t('checkpoint.replay.since.masked', { fields, at, target }),
          acceptUnmask: t('checkpoint.replay.since.acceptUnmask', { target }),
          erased: (named, at) =>
            t('checkpoint.replay.since.erased', { objects: named, at, target }),
          erasedInTarget: (named, at) =>
            t('checkpoint.replay.since.erasedInTarget', { objects: named, at, target }),
          acceptErased: t('checkpoint.replay.since.acceptErased', { target }),
        }}
        testId="checkpoint-replay"
      />
      {goWithout !== undefined && (
        <p className="text-text-secondary" data-testid="checkpoint-replay-since-without">
          {goWithout}
        </p>
      )}
    </div>
  );
};

/** What the result of a replay says it set up again, once accepted. */
export function replaySinceLines(
  since: CheckpointReplayChangedSince | undefined,
  target: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): ReplayLine[] {
  return [
    ...(since?.maskedSince
      ? [
          {
            id: 'masked-since',
            text: t('checkpoint.replay.since.maskedWent', {
              fields: since.maskedSince.fields.join(', '),
              target,
            }),
            warn: true as const,
          },
        ]
      : []),
    ...(since?.erasedSince
      ? [
          {
            id: 'erased-since',
            text: t('checkpoint.replay.since.erasedWent', {
              objects: since.erasedSince.objects.join(', '),
              target,
            }),
            warn: true as const,
          },
        ]
      : []),
    ...(since?.erasedInTarget
      ? [
          {
            id: 'erased-in-target',
            text: t('checkpoint.replay.since.erasedInTargetWent', {
              objects: since.erasedInTarget.objects.join(', '),
              target,
            }),
            warn: true as const,
          },
        ]
      : []),
  ];
}
