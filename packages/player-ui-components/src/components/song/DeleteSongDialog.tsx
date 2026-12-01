import { useDispatch, useSelector } from 'react-redux';

import { Button, Dialog, DialogContent, DialogTitle, Divider, Typography } from '@mui/material';
import { Box } from '../box/Box';

import { ToastMsgs } from '@ezplayer/shared-ui-components';

import { AppDispatch, postSequenceData, RootState } from '../..';

export interface DeleteSongProps {
    title: string;
    open: boolean;
    onClose: () => void;
    songIdToDelete: string | null;
}

export function DeleteSongDialog({ onClose, open, title, songIdToDelete }: DeleteSongProps) {
    const dispatch = useDispatch<AppDispatch>();

    const sequenceData = useSelector((state: RootState) => state.sequences.sequenceData);

    // Handle confirmed deletion
    const handleConfirmDelete = async () => {
        if (!songIdToDelete) return;
        const song = sequenceData?.find((song) => song.id === songIdToDelete);
        if (!song) return;

        try {
            // The player takes the song out of its playlists and schedules as part of the delete.
            await dispatch(postSequenceData([{ ...song, deleted: true }])).unwrap();

            ToastMsgs.showSuccessMessage('Song deleted successfully', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });

            // Close the dialog
            onClose();
        } catch (error) {
            console.error('Error deleting song:', error);
            ToastMsgs.showErrorMessage('Failed to delete song', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
            onClose();
        }
    };

    // Add this delete confirmation dialog content
    const deleteDialogContent = (
        <Box
            sx={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
            }}
        >
            <Typography>{`Are you sure you want to delete this song?`}</Typography>
            <Box
                sx={{
                    display: 'flex',
                    margin: 2,
                    justifyContent: 'flex-end',
                }}
            >
                <Button
                    onClick={handleConfirmDelete}
                    type="submit"
                    variant="contained"
                    color="error"
                    sx={{ marginRight: 2 }}
                >
                    Delete
                </Button>
                <Button type="button" variant="outlined" color="secondary" onClick={onClose}>
                    Cancel
                </Button>
            </Box>
        </Box>
    );

    return (
        <Dialog open={open} onClose={onClose}>
            <DialogTitle>
                <Typography variant="h5">{title}</Typography>
                <Divider />
            </DialogTitle>
            <DialogContent>{deleteDialogContent}</DialogContent>
        </Dialog>
    );
}
