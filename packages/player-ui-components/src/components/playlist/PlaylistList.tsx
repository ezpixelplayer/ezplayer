import { getPlaylistDurationMS, PlaylistRecord } from '@ezplayer/ezplayer-core';
import { PageHeader, TextField, ToastMsgs } from '@ezplayer/shared-ui-components';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import { Box } from '../box/Box';
import {
    alpha,
    Autocomplete,
    Button,
    Card,
    Dialog,
    DialogContent,
    DialogTitle,
    Divider,
    Typography,
    useTheme,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    Paper,
    TableSortLabel,
} from '@mui/material';
import { startTransition, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import { AppDispatch, postPlaylistData, RootState, Routes as ROUTES, useRouteBase } from '../..';
import { callImmediateCommand } from '../../store/slices/RuntimeStore';
import { PlayStopButton } from '../player/PlayStopButton';
interface PlaylistRow {
    id: string;
    title: string;
    tags: string;
    duration: string;
    items: number;
}

export interface PlaylistListProps {
    title: string;
    statusArea: React.ReactNode[];
}

type PlaylistTableColumn = {
    field: string;
    headerName: string;
    flex?: number;
    minWidth?: number;
    renderCell?: (params: { row: PlaylistRow; value: unknown }) => React.ReactNode;
    sortable?: boolean;
    renderHeader?: () => React.ReactNode;
};

type PlaylistTableProps = {
    rows: PlaylistRow[];
    columns: PlaylistTableColumn[];
    onRowDoubleClick?: (params: { row: PlaylistRow }) => void;
    getRowId?: (row: PlaylistRow) => string | number;
};

const formatDuration = (seconds: number): string => {
    const totalSeconds = Math.round(seconds);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const remainingSeconds = totalSeconds % 60;

    if (hours > 0) {
        return `${hours}h ${minutes}m ${remainingSeconds}s`;
    }
    return `${minutes}m ${remainingSeconds}s`;
};

const toPascalCase = (tags: string[]) => {
    return tags.map((tag) => tag.charAt(0).toUpperCase() + tag.slice(1).toLowerCase()).join(',');
};

// Module scope: a component defined during render would remount every cell on each render.
const RowWrapper = ({
    row,
    onOpen,
    children,
}: {
    row: PlaylistRow;
    onOpen: (playlistId: string) => void;
    children: React.ReactNode;
}) => {
    return (
        <Box
            sx={{
                width: '100%',
                cursor: 'pointer',
                userSelect: 'none',
            }}
            onDoubleClick={() => onOpen(row.id)}
        >
            {children}
        </Box>
    );
};

function PlaylistTable({ rows, columns, onRowDoubleClick, getRowId }: PlaylistTableProps) {
    const theme = useTheme();
    const [sortState, setSortState] = useState<{ field: string; direction: 'asc' | 'desc' } | null>(null);

    const resolveRowId = (row: PlaylistRow) => {
        if (getRowId) return getRowId(row);
        return row.id;
    };

    const handleSort = (col: PlaylistTableColumn) => {
        if (col.sortable === false) return;
        setSortState((prev) => {
            if (!prev || prev.field !== col.field) return { field: col.field, direction: 'asc' };
            if (prev.direction === 'asc') return { field: col.field, direction: 'desc' };
            return null;
        });
    };

    const sortedRows = (() => {
        if (!sortState) return rows;
        const { field, direction } = sortState;
        const copy = [...rows];
        copy.sort((a, b) => {
            const av = (a as unknown as Record<string, unknown>)?.[field];
            const bv = (b as unknown as Record<string, unknown>)?.[field];
            if (av === bv) return 0;
            if (av === undefined || av === null) return 1;
            if (bv === undefined || bv === null) return -1;
            if (typeof av === 'number' && typeof bv === 'number') return direction === 'asc' ? av - bv : bv - av;
            return direction === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
        });
        return copy;
    })();

    return (
        <TableContainer component={Paper} sx={{ width: '100%', overflow: 'auto' }}>
            <Table size="small" stickyHeader>
                <TableHead>
                    <TableRow>
                        {columns.map((col) => {
                            const isActive = sortState?.field === col.field;
                            const direction = isActive ? sortState?.direction : 'asc';
                            const headerContent = col.renderHeader ? col.renderHeader() : col.headerName;
                            return (
                                <TableCell
                                    key={col.field}
                                    padding="normal"
                                    onClick={() => handleSort(col)}
                                    sortDirection={isActive ? direction : false}
                                    sx={{
                                        minWidth: col.minWidth ?? 120,
                                        width: col.flex ? `${col.flex * 100}px` : 'auto',
                                        cursor: col.sortable === false ? 'default' : 'pointer',
                                        userSelect: 'none',
                                        fontWeight: 'bold',
                                        backgroundColor: alpha(theme.palette.action.disabledBackground, 0.2),
                                    }}
                                >
                                    {col.sortable === false ? (
                                        <Typography variant="body2" fontWeight="bold" noWrap>
                                            {headerContent}
                                        </Typography>
                                    ) : (
                                        <TableSortLabel
                                            active={isActive}
                                            direction={direction}
                                            hideSortIcon={!isActive}
                                        >
                                            <Typography variant="body2" fontWeight="bold" noWrap>
                                                {headerContent}
                                            </Typography>
                                        </TableSortLabel>
                                    )}
                                </TableCell>
                            );
                        })}
                    </TableRow>
                </TableHead>
                <TableBody>
                    {sortedRows.map((row) => {
                        const rowId = resolveRowId(row);
                        return (
                            <TableRow
                                key={rowId}
                                hover
                                sx={{
                                    cursor: onRowDoubleClick ? 'pointer' : 'default',
                                }}
                                onDoubleClick={() => onRowDoubleClick?.({ row })}
                            >
                                {columns.map((col) => {
                                    const value = (row as unknown as Record<string, unknown>)?.[col.field];
                                    return (
                                        <TableCell
                                            key={`${rowId}-${col.field}`}
                                            padding="normal"
                                            sx={{
                                                minWidth: col.minWidth ?? 120,
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {col.renderCell ? (
                                                col.renderCell({ row, value })
                                            ) : (
                                                <Typography variant="body2" noWrap>
                                                    {value as React.ReactNode}
                                                </Typography>
                                            )}
                                        </TableCell>
                                    );
                                })}
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
        </TableContainer>
    );
}

export function PlaylistList({ title, statusArea }: PlaylistListProps) {
    const [openDialog, setOpenDialog] = useState(false);
    const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedFilterTags, setSelectedFilterTags] = useState<string[]>([]);
    const [tagInputValue, setTagInputValue] = useState('');

    const navigate = useNavigate();
    const routeBase = useRouteBase();
    const dispatch = useDispatch<AppDispatch>();
    const playlistRecords = useSelector((s: RootState) => s.playlists.playlists);
    const sequenceData = useSelector((state: RootState) => state.sequences.sequenceData);
    const availableTags = useSelector((state: RootState) => state.playlists.tags || []);

    const deletePlaylist = async (id: string) => {
        const item = playlistRecords.find((e) => e.id == id);
        if (!item) return;
        await dispatch(postPlaylistData([{ ...item, deleted: true }])).unwrap();
    };

    const clonePlaylist = async (id: string) => {
        const originalPlaylist = playlistRecords.find((e) => e.id === id);
        if (!originalPlaylist) return;

        try {
            // Find the next available number for cloning
            const baseTitle = originalPlaylist.title;
            let cloneNumber = 1;
            let newTitle = `${baseTitle}-${cloneNumber}`;

            // Check if a playlist with this name already exists
            while (playlistRecords.some((playlist) => playlist.title === newTitle)) {
                cloneNumber++;
                newTitle = `${baseTitle}-${cloneNumber}`;
            }

            // Create a new playlist with sequential numbering
            const clonedPlaylist: PlaylistRecord = {
                ...originalPlaylist,
                id: uuidv4(), // Generate new ID
                title: newTitle,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            };

            await dispatch(postPlaylistData([clonedPlaylist])).unwrap();

            ToastMsgs.showSuccessMessage('Playlist cloned successfully', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        } catch (error) {
            console.error('Error cloning playlist:', error);
            ToastMsgs.showErrorMessage('Failed to clone playlist', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        }
    };

    const handleConfirmDelete = async () => {
        if (!selectedPlaylistId) return;

        try {
            await deletePlaylist(selectedPlaylistId);

            ToastMsgs.showSuccessMessage('Playlist deleted successfully', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });

            setOpenDialog(false);
        } catch (error) {
            console.error('Error deleting playlist:', error);
            setOpenDialog(false);
            ToastMsgs.showErrorMessage('Failed to delete playlist', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        }
    };

    // Same shape the FPP-compat 'Start Playlist' command emits, minus loop.
    const handlePlayPlaylistClick = async (row: PlaylistRow) => {
        try {
            await dispatch(
                callImmediateCommand({
                    command: 'playplaylist',
                    playlistId: row.id,
                    immediate: true,
                    priority: 5,
                    requestId: uuidv4(),
                }),
            ).unwrap();
            ToastMsgs.showSuccessMessage(`Playing "${row.title}"`, {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        } catch (error) {
            console.error('Error starting playlist playback:', error);
            ToastMsgs.showErrorMessage('Failed to start playlist', {
                theme: 'colored',
                position: 'bottom-right',
                autoClose: 2000,
            });
        }
    };

    const handleEditPlaylistClick = (playlistId: string) => {
        // Navigate to create-edit-playlist with the playlist ID. `routeBase`
        // is empty for LAN/Electron, `/p/<token>` for the cloud per-player view.
        navigate(`${routeBase}${ROUTES.CREATE_EDIT_PLAYLIST}/${playlistId}`);
    };

    const columns: PlaylistTableColumn[] = [
        {
            field: 'title',
            headerName: 'PLAYLIST',
            flex: 1,
            minWidth: 200,
            renderCell: (params: { row: PlaylistRow }) => (
                <RowWrapper row={params.row} onOpen={handleEditPlaylistClick}>
                    {params.row.title}
                </RowWrapper>
            ),
        },
        {
            field: 'tags',
            headerName: 'TAGS',
            flex: 1,
            minWidth: 150,
            renderCell: (params: { row: PlaylistRow }) => (
                <RowWrapper row={params.row} onOpen={handleEditPlaylistClick}>
                    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                        {params.row.tags && params.row.tags.length > 0
                            ? params.row.tags.split(',').map((tag: string, index: number) => (
                                  <Typography
                                      key={`${params.row.id}-tag-${index}-${tag}`}
                                      variant="body2"
                                      sx={{
                                          backgroundColor: 'primary.light',
                                          color: 'primary.contrastText',
                                          padding: '2px 8px',
                                          borderRadius: '12px',
                                          fontSize: '0.75rem',
                                          fontWeight: 500,
                                      }}
                                  >
                                      {tag}
                                  </Typography>
                              ))
                            : null}
                    </Box>
                </RowWrapper>
            ),
        },
        {
            field: 'duration',
            headerName: 'DURATION',
            flex: 0.4,
            minWidth: 80,
            renderCell: (params: { row: PlaylistRow }) => (
                <RowWrapper row={params.row} onOpen={handleEditPlaylistClick}>
                    {params.row.duration}
                </RowWrapper>
            ),
        },
        {
            field: 'items',
            headerName: 'SONGS COUNT',
            flex: 0.4,
            minWidth: 80,
            renderCell: (params: { row: PlaylistRow }) => (
                <RowWrapper row={params.row} onOpen={handleEditPlaylistClick}>
                    {params.row.items}
                </RowWrapper>
            ),
        },
        {
            field: 'actions',
            headerName: '',
            flex: 0.7,
            minWidth: 180,
            sortable: false,
            renderCell: (params: { row: PlaylistRow }) => (
                <Box sx={{ display: 'flex', justifyContent: 'flex-start', gap: 0.5 }}>
                    <PlayStopButton
                        target={{ playlistId: params.row.id }}
                        onPlay={() => handlePlayPlaylistClick(params.row)}
                        sx={{ minWidth: 0, padding: '6px', '& .MuiButton-startIcon': { m: 0 } }}
                    />
                    <Button
                        aria-label="edit"
                        startIcon={<EditIcon />}
                        onClick={() => handleEditPlaylistClick(params.row.id)}
                        size="small"
                        sx={{ minWidth: 0, padding: '6px', '& .MuiButton-startIcon': { m: 0 } }}
                    />
                    <Button
                        aria-label="clone"
                        startIcon={<ContentCopyIcon />}
                        onClick={() => clonePlaylist(params.row.id)}
                        size="small"
                        color="primary"
                        sx={{ minWidth: 0, padding: '6px', '& .MuiButton-startIcon': { m: 0 } }}
                    />
                    <Button
                        aria-label="delete"
                        startIcon={<DeleteIcon />}
                        color="error"
                        onClick={() => handleDeleteClick(params.row.id)}
                        size="small"
                        sx={{ minWidth: 0, padding: '6px', '& .MuiButton-startIcon': { m: 0 } }}
                    />
                </Box>
            ),
        },
    ];

    const handleSearchChange = (value: string) => {
        // Low priority: the table re-render must not block the next keystroke.
        startTransition(() => setSearchQuery(value));
    };
    const handleCreatePlaylistClick = () => {
        navigate(`${routeBase}${ROUTES.CREATE_EDIT_PLAYLIST}/-1`); // -1 means "new" — back-end picks a real id on save.
    };

    // Durations walk every song of every playlist, so they are not recomputed per keystroke.
    const allRows = useMemo<PlaylistRow[]>(() => {
        const calculatePlaylistDuration = (playlist: PlaylistRecord): number => {
            if (!playlist?.items) return 0;

            return getPlaylistDurationMS(sequenceData ?? [], playlist, []).totalMS / 1000;
        };

        return playlistRecords.map((playlist: PlaylistRecord) => ({
            id: playlist.id,
            title: playlist.title,
            tags: toPascalCase(playlist.tags),
            duration: formatDuration(calculatePlaylistDuration(playlist)),
            items: playlist.items.length,
        }));
    }, [playlistRecords, sequenceData]);

    // Filter by both title and tags
    const rows = useMemo(() => {
        return allRows.filter((playlist) => {
            const matchesTitle = playlist.title.toLowerCase().includes(searchQuery.toLowerCase());

            // Tag filtering logic
            let matchesTags = true;
            if (selectedFilterTags.length > 0) {
                // Check if playlist has ANY of the selected tags
                matchesTags = selectedFilterTags.some((filterTag) =>
                    playlist.tags.toLowerCase().includes(filterTag.toLowerCase()),
                );
            } else if (tagInputValue) {
                // If there's tag input text but no selected tags, search for partial matches
                matchesTags = playlist.tags.toLowerCase().includes(tagInputValue.toLowerCase());
            }

            return matchesTitle && matchesTags;
        });
    }, [allRows, searchQuery, selectedFilterTags, tagInputValue]);

    const handleClose = () => {
        setOpenDialog(false);
        setSelectedPlaylistId(null);
    };

    const handleDeleteClick = (playlistId: string) => {
        setSelectedPlaylistId(playlistId);
        setOpenDialog(true);
    };

    const dialogContent = (
        <Box
            sx={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
            }}
        >
            <Typography>{`Are you sure you want to delete this playlist?`}</Typography>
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
                <Button type="button" variant="outlined" color="secondary" onClick={handleClose}>
                    Cancel
                </Button>
            </Box>
        </Box>
    );

    return (
        <Box
            sx={{
                height: '100vh',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
            }}
        >
            <Box sx={{ padding: 2, flexShrink: 0 }}>
                <PageHeader heading={title} children={statusArea} />
            </Box>

            <Card
                sx={{
                    marginX: 2,
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden', // Prevent card scrolling
                }}
            >
                <Box
                    sx={{
                        padding: 2,
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 2,
                        flexShrink: 0, // Keep search controls static
                    }}
                >
                    <Box sx={{ display: 'flex', gap: 2, flex: 1 }}>
                        <TextField
                            size={'small'}
                            id="outlined-search"
                            label={`Search By Playlist Title`}
                            type="search"
                            onChange={(e) => handleSearchChange(e.target.value)}
                        />
                        <Autocomplete
                            multiple
                            size="small"
                            options={availableTags}
                            value={selectedFilterTags}
                            onInputChange={(_, newInputValue) => {
                                startTransition(() => setTagInputValue(newInputValue));
                            }}
                            onChange={(_, newValue) => {
                                setSelectedFilterTags(newValue);
                                if (newValue.length > 0) {
                                    setTagInputValue('');
                                }
                            }}
                            renderInput={(params) => <TextField {...params} placeholder="Filter by tags" />}
                            sx={{ minWidth: 250 }}
                        />
                    </Box>

                    <Button
                        size={'small'}
                        sx={{ pt: 1, pb: 1 }}
                        className="letter-spacing"
                        variant={'contained'}
                        onClick={handleCreatePlaylistClick}
                    >
                        Create Playlist
                    </Button>
                </Box>

                <Box
                    sx={{
                        flex: 1,
                        overflow: 'auto',
                        padding: 2,
                    }}
                >
                    <PlaylistTable rows={rows} columns={columns} getRowId={(row: PlaylistRow) => row.id} />
                </Box>
            </Card>
            <Dialog open={openDialog} onClose={handleClose}>
                <DialogTitle>
                    <Typography variant="h5">Confirm Delete Playlist </Typography>
                    <Divider />
                </DialogTitle>
                <DialogContent>{dialogContent}</DialogContent>
            </Dialog>
        </Box>
    );
}
