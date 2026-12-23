import { Typography } from '@mui/material';

/** Differences under this many seconds, or this share of the longer one, are normal (encoder padding, rounding). */
const MIN_DIFF_SECS = 3;
const MIN_DIFF_RATIO = 0.02;

const fmt = (secs: number) => {
    const m = Math.floor(secs / 60);
    return `${m}:${(secs - m * 60).toFixed(1).padStart(4, '0')}`;
};

/** True when both lengths are known and differ by more than normal timing variation. */
export function isDurationMismatch(audioSecs?: number, seqSecs?: number): boolean {
    if (!(audioSecs! > 0) || !(seqSecs! > 0)) return false;
    const diff = Math.abs(audioSecs! - seqSecs!);
    return diff > Math.max(MIN_DIFF_SECS, MIN_DIFF_RATIO * Math.max(audioSecs!, seqSecs!));
}

/** Warns, without blocking the save, when the audio and sequence lengths differ significantly.
 *  Shows nothing when either length is unknown. */
export function DurationMismatchWarning({ audioSecs, seqSecs }: { audioSecs?: number; seqSecs?: number }) {
    if (!isDurationMismatch(audioSecs, seqSecs)) return null;
    return (
        <Typography variant="body2" color="warning.main" sx={{ mt: 1 }} role="alert">
            Possible duration mismatch: the audio is {fmt(audioSecs!)} but the sequence is {fmt(seqSecs!)}. They may not
            belong together.
        </Typography>
    );
}
