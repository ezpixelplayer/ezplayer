import { useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';

import {
    Button,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    List,
    ListItemButton,
    ListItemText,
    Typography,
} from '@mui/material';

import { TextField } from '@ezplayer/shared-ui-components';

import { AppDispatch, listShowFiles } from '../..';

export interface ServerFilePickerProps {
    open: boolean;
    onClose: () => void;
    title: string;
    /** Logical show-folder directory: sequences | music | images */
    dir: string;
    onSelect: (fileName: string) => void;
}

/** Pick a file that already exists in the player's show folder (web flow —
 *  the browser can't see the player's filesystem, but the file API can). */
export function ServerFilePickerDialog({ open, onClose, title, dir, onSelect }: ServerFilePickerProps) {
    const dispatch = useDispatch<AppDispatch>();
    const [files, setFiles] = useState<string[] | undefined>(undefined);
    const [error, setError] = useState<string | undefined>(undefined);
    const [search, setSearch] = useState('');

    useEffect(() => {
        if (!open) return;
        setFiles(undefined);
        setError(undefined);
        setSearch('');
        dispatch(listShowFiles(dir))
            .unwrap()
            .then(setFiles)
            .catch((e) => setError(String(e?.message ?? e)));
    }, [open, dir, dispatch]);

    const shownFiles = useMemo(() => {
        const needle = search.trim().toLowerCase();
        if (!files || !needle) return files ?? [];
        return files.filter((name) => name.toLowerCase().includes(needle));
    }, [files, search]);

    return (
        <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
            <DialogTitle>{title}</DialogTitle>
            {!!files?.length && (
                <TextField
                    size="small"
                    type="search"
                    placeholder="Search files..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    autoFocus
                    sx={{ mx: 3, mb: 2 }}
                />
            )}
            <DialogContent dividers sx={{ minHeight: 200, maxHeight: 400 }}>
                {error ? (
                    <Typography color="error">{error}</Typography>
                ) : files === undefined ? (
                    <CircularProgress size={24} />
                ) : files.length === 0 ? (
                    <Typography color="text.secondary">No files found in the show folder.</Typography>
                ) : shownFiles.length === 0 ? (
                    <Typography color="text.secondary">No files match the search.</Typography>
                ) : (
                    <List dense>
                        {shownFiles.map((name) => (
                            <ListItemButton
                                key={name}
                                onClick={() => {
                                    onSelect(name);
                                    onClose();
                                }}
                            >
                                <ListItemText primary={name} />
                            </ListItemButton>
                        ))}
                    </List>
                )}
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose}>Cancel</Button>
            </DialogActions>
        </Dialog>
    );
}
