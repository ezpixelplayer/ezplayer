import { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';

import { Typography } from '@mui/material';

import type { SongCheckRequest, SongCheckWarning } from '@ezplayer/ezplayer-core';
import { AppDispatch, checkSongFiles } from '../..';

/** The player's warnings for a song's files, refreshed whenever the files change. */
export function useSongCheck(req: SongCheckRequest, enabled = true): SongCheckWarning[] {
    const dispatch = useDispatch<AppDispatch>();
    const [warnings, setWarnings] = useState<SongCheckWarning[]>([]);
    const { id, fseq, audio } = req;

    useEffect(() => {
        setWarnings([]);
        if (!enabled || !(id || fseq)) return;
        let stale = false;
        const checked =
            typeof window !== 'undefined' && window.electronAPI?.checkSongFiles
                ? window.electronAPI.checkSongFiles({ id, fseq, audio })
                : dispatch(checkSongFiles({ id, fseq, audio })).unwrap();
        checked
            .then((w) => {
                if (!stale) setWarnings(w ?? []);
            })
            .catch((error) => console.warn('Song check failed:', error));
        return () => {
            stale = true;
        };
    }, [dispatch, enabled, id, fseq, audio]);

    return warnings;
}

/** Warnings of one kind, or all of them. They never block a save. */
export function SongCheckWarnings({
    warnings,
    kind,
}: {
    warnings: SongCheckWarning[];
    kind?: SongCheckWarning['kind'];
}) {
    return (
        <>
            {warnings
                .filter((w) => !kind || w.kind === kind)
                .map((w) => (
                    <Typography key={w.kind} variant="body2" color="warning.main" sx={{ mt: 1 }} role="alert">
                        {w.message}
                    </Typography>
                ))}
        </>
    );
}
