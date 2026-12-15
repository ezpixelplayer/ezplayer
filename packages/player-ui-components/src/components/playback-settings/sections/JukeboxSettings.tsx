import React, { useState } from 'react';
import { Slider, Typography } from '@mui/material';
import { useDispatch, useSelector } from 'react-redux';
import { Box } from '../../box/Box';
import { TagListInput } from '../../tag-list-input/TagListInput';
import { playbackSettingsActions } from '../../../store/slices/PlaybackSettingsStore';
import type { AppDispatch, RootState } from '../../../store/Store';
import {
    JUKEBOX_CARD_MIN_WIDTH,
    setJukeboxCardMinWidth,
    useJukeboxCardMinWidth,
} from '../../../services/jukeboxCardWidth';

/** This section's key on the Settings screen, for `?section=` deep links. */
export const JUKEBOX_SETTINGS_SECTION_KEY = 'jukebox';

export const JukeboxSettings: React.FC = () => {
    const dispatch = useDispatch<AppDispatch>();
    const settings = useSelector((s: RootState) => s.playbackSettings.settings);

    // Card width is a per-device preference (like the theme), not a show setting.
    // The slider value is held here while dragging and stored on commit.
    const savedCardWidth = useJukeboxCardMinWidth();
    const [draftCardWidth, setDraftCardWidth] = useState<number | null>(null);
    const cardWidth = draftCardWidth ?? savedCardWidth;

    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <TagListInput
                label="Excluded Tags (Always Filtered Out)"
                value={settings.jukebox?.excludedTags || ['nojukebox']}
                onChange={(next) => dispatch(playbackSettingsActions.setJukeboxExcludedTags(next))}
                placeholder='Type a tag and press Enter (e.g., "nojukebox")'
                helperText="Songs containing any of these tags will always be excluded from the jukebox."
            />
            <TagListInput
                label="Included Tags (Optional Filter)"
                value={settings.jukebox?.includedTags || []}
                onChange={(next) => dispatch(playbackSettingsActions.setJukeboxIncludedTags(next))}
                placeholder="Leave empty to allow all (except excluded). Add tags to restrict."
                helperText="If empty: no filtering is applied. If one or more tags are present: only songs matching at least one tag are allowed."
            />
            <Box>
                <Typography variant="subtitle2">Minimum song card width: {cardWidth}px</Typography>
                <Box sx={{ px: 2, maxWidth: 480 }}>
                    <Slider
                        aria-label="Minimum song card width"
                        value={cardWidth}
                        onChange={(_, value) => setDraftCardWidth(value as number)}
                        onChangeCommitted={(_, value) => {
                            setDraftCardWidth(null);
                            setJukeboxCardMinWidth(value as number);
                        }}
                        min={JUKEBOX_CARD_MIN_WIDTH.min}
                        max={JUKEBOX_CARD_MIN_WIDTH.max}
                        step={JUKEBOX_CARD_MIN_WIDTH.step}
                        marks={[{ value: JUKEBOX_CARD_MIN_WIDTH.default, label: 'Default' }]}
                    />
                </Box>
                <Typography variant="body2" color="text.secondary">
                    The jukebox fits as many song cards across as this width allows: lower for more cards per row,
                    higher for bigger cards. Applies to this device only.
                </Typography>
            </Box>
        </Box>
    );
};
