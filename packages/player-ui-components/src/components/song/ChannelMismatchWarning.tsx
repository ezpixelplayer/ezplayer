import { useMemo } from 'react';
import { useSelector } from 'react-redux';

import { Typography } from '@mui/material';

import type { RootState } from '../..';

/** Channels the current layout spans (highest end channel of its xLights controllers), or undefined when unknown. */
export function layoutChannelCount(
    known: readonly { source: string; startChannel?: number; channelCount?: number }[] | undefined,
): number | undefined {
    let total = 0;
    for (const c of known ?? []) {
        if (c.source === 'ezp') continue; // not from the layout
        if (!(c.startChannel! >= 1) || !(c.channelCount! > 0)) continue;
        total = Math.max(total, c.startChannel! - 1 + c.channelCount!);
    }
    return total > 0 ? total : undefined;
}

/**
 * Warns when the chosen .fseq's channel count differs from the layout's. Matching
 * counts do not prove the layout is right, and a differing count may be legitimate,
 * so this is only a hint. Shows nothing when either count is unknown.
 */
export function ChannelMismatchWarning({ fseqChannels }: { fseqChannels?: number }) {
    const known = useSelector((state: RootState) => state.controllerOps?.known);
    const layoutChannels = useMemo(() => layoutChannelCount(known), [known]);

    if (!fseqChannels || !layoutChannels || fseqChannels === layoutChannels) return null;
    return (
        <Typography variant="body2" color="warning.main" sx={{ mt: 1 }} role="alert">
            Possible layout mismatch: this sequence has {fseqChannels.toLocaleString()} channels, but the current
            layout has {layoutChannels.toLocaleString()}. It may have been made for a different layout.
        </Typography>
    );
}
