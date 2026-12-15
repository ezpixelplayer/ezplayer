import { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';
import {
    Button,
    IconButton,
    Tooltip,
    Typography,
    Popover,
    useTheme,
    useMediaQuery,
    Autocomplete,
    TextField,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import { Box } from '../box/Box';
import { MusicNote, Lightbulb } from '@mui/icons-material';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import VolumeOffIcon from '@mui/icons-material/VolumeOff';
import SettingsRounded from '@mui/icons-material/SettingsRounded';
import { useNavigate } from 'react-router-dom';
import { PLAYBACKSETTINGS } from '../../constants/routes';
import { JUKEBOX_SETTINGS_SECTION_KEY } from '../playback-settings/sections/JukeboxSettings';
import { PageHeader, isElectron } from '@ezplayer/shared-ui-components';
import { useDispatch, useSelector } from 'react-redux';
import { AppDispatch, RootState } from '../../store/Store';
import { callImmediateCommand } from '../../store/slices/RuntimeStore';
import { SearchBar } from './SearchBar';
import { SortDropdown } from './SortDropdown';
import { SongCard } from './SongCard';
import { PlaylistDropdown } from './PlaylistDropdown';
import type { PlaylistRecord, PlaylistItem } from '@ezplayer/ezplayer-core';
import { isSequencePlayable } from '@ezplayer/ezplayer-core';
import { useImageUrl } from '../../util/imageUtils';
import { QueueAndControlStack } from '../player/QueueAndControlStack';
import { isSongAllowedForJukebox } from '../../services/jukeboxFilter';
import { useJukeboxCardMinWidth } from '../../services/jukeboxCardWidth';
import { deriveAudioStreamOptions, useAudioListenSession } from '../../audio';
import { useFrameServerUrl } from '../../hooks/useFrameServerUrl';

interface Song {
    isMusical: boolean;
    title: string;
    artist: string;
    vendor: string;
    urlPart: string;
    id: string;
    artwork?: string;
    localImagePath?: string;
    playlistIds?: string[];
    tags?: string[];
}

/** Cards mounted at a time on the jukebox screen; more follow as the list is scrolled. */
const SONG_PAGE_SIZE = 60;

const NO_TAGS: string[] = [];

const SORT_OPTIONS = [
    { value: 'artist', label: 'Artist' },
    { value: 'title', label: 'Title' },
];

interface SequenceItem {
    id: string;
    work?: {
        music_url?: string;
        title?: string;
        artist?: string;
        artwork?: string;
    };
    files?: {
        fseq?: string;
        thumb?: string;
    };
    settings?: {
        tags?: string[];
    };
    sequence?: {
        vendor?: string;
    };
    deleted?: boolean;
    render_enabled?: boolean;
}

export interface JukeboxAreaProps {
    onInteract?: () => void;
}

export function uuidv4(): string {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID();
    }

    // RFC 4122 v4 fallback
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    return [...bytes].map((b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0')).join('');
}

// New component to handle thumbnail display with fallback
function SongThumbnail({
    id,
    artwork,
    localImagePath,
    isMusical,
    size,
    theme,
}: {
    id?: string;
    artwork?: string;
    localImagePath?: string;
    isMusical: boolean;
    size: string;
    theme: Theme;
}) {
    const [imageError, setImageError] = useState(false);
    const [imageLoading, setImageLoading] = useState(true);

    // Local image takes priority where available; on cloud the URL routes
    // through the HTTP-over-WS proxy (apiBase from context).
    const imageUrl = useImageUrl(id, artwork, localImagePath);

    // Force re-render when image changes by using the imageUrl as a dependency
    const imageKey = useMemo(() => `thumb-${imageUrl}`, [imageUrl]);

    // Reset error state when image URL changes
    useEffect(() => {
        if (imageUrl) {
            setImageError(false);
            setImageLoading(true);
        }
    }, [imageUrl]);

    // If no image URL or image failed to load, show icon
    if (!imageUrl || imageError) {
        return isMusical ? (
            <MusicNote
                sx={{
                    display: 'block',
                    width: size,
                    height: size,
                    objectFit: 'contain',
                    color: theme.palette.primary.main,
                }}
                viewBox="0 0 24 24"
            />
        ) : (
            <Lightbulb
                sx={{
                    display: 'block',
                    width: size,
                    height: size,
                    objectFit: 'contain',
                    color: theme.palette.secondary.main,
                }}
                viewBox="0 0 24 24"
            />
        );
    }

    // Show artwork thumbnail
    return (
        <Box
            sx={{
                position: 'relative',
                width: size,
                height: size,
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
            }}
        >
            {imageLoading && (
                <Box
                    sx={{
                        position: 'absolute',
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        width: '100%',
                        height: '100%',
                        zIndex: 1,
                    }}
                >
                    {isMusical ? (
                        <MusicNote
                            sx={{
                                width: size,
                                height: size,
                                color: theme.palette.primary.main,
                                opacity: 0.5,
                            }}
                            viewBox="0 0 24 24"
                        />
                    ) : (
                        <Lightbulb
                            sx={{
                                width: size,
                                height: size,
                                color: theme.palette.secondary.main,
                                opacity: 0.5,
                            }}
                            viewBox="0 0 24 24"
                        />
                    )}
                </Box>
            )}
            <img
                key={imageKey} // Force re-render when image changes
                src={imageUrl}
                alt="Song artwork"
                onLoad={() => setImageLoading(false)}
                onError={() => {
                    setImageError(true);
                    setImageLoading(false);
                }}
                style={{
                    width: size,
                    height: size,
                    objectFit: 'cover',
                    borderRadius: '8px',
                    display: imageLoading ? 'none' : 'block',
                }}
            />
        </Box>
    );
}

export function JukeboxArea({ onInteract }: JukeboxAreaProps) {
    const [index, setIndex] = useState(0);
    const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
    const theme = useTheme();
    const sequenceData = useSelector((state: RootState) => state.sequences.sequenceData);
    const jukeboxSettings = useSelector((state: RootState) => state.playbackSettings.settings.jukebox);

    // Media queries for responsive design
    const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
    const isTablet = useMediaQuery(theme.breakpoints.between('sm', 'md'));

    // Transform sequenceData into the format needed for the jukebox
    const songs =
        sequenceData
            ?.filter(
                (s: SequenceItem) =>
                    isSequencePlayable(s) &&
                    isSongAllowedForJukebox({
                        songTags: s.settings?.tags,
                        excludedTags: jukeboxSettings?.excludedTags,
                        includedTags: jukeboxSettings?.includedTags,
                    }),
            )
            .map((song: SequenceItem) => ({
                isMusical: song.work?.music_url ? true : false,
                title: song.work?.title || '',
                artist: song.work?.artist || '',
                urlPart: song.files?.fseq || '', // Using fseq file name as the URL part
                id: song.id,
                artwork: song.work?.artwork, // Add artwork field
                localImagePath: song.files?.thumb, // Add local image path field
                vendor: song.sequence?.vendor || '',
            })) || [];

    const song: Song | undefined = songs[index];
    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const dispatch = useDispatch<AppDispatch>();

    useEffect(() => {
        onInteract?.();

        return () => {
            if (timeoutRef.current) {
                clearTimeout(timeoutRef.current);
                timeoutRef.current = null;
            }
        };
    }, [index, onInteract]);

    const playSong = async () => {
        if (!song?.id) return;
        onInteract?.();
        await dispatch(
            callImmediateCommand({
                command: 'playsong',
                songId: song.id,
                immediate: true,
                priority: 5,
                requestId: uuidv4(),
                source: 'jukebox',
            }),
        ).unwrap();
    };

    // Calculate responsive sizes
    const getIconSize = () => {
        if (isMobile) return '180px';
        if (isTablet) return '240px';
        return '300px';
    };

    const getIconContainerSize = () => {
        if (isMobile) return '160px';
        if (isTablet) return '220px';
        return '300px';
    };

    return (
        <Box
            sx={{
                display: 'flex',
                flexDirection: 'column',
                flexGrow: 1,
                height: '100%',
                position: 'relative', // Add relative positioning
                overflow: 'hidden', // Prevent overflow
            }}
        >
            {/* Icon Container - Fixed Position */}
            <Box
                sx={{
                    position: 'absolute', // Position absolutely
                    top: isMobile ? '10%' : '12%', // Position higher to avoid text overlap
                    left: '50%', // Center horizontally
                    transform: 'translateX(-50%)', // Center the element
                    width: getIconContainerSize(),
                    height: getIconContainerSize(),
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    border: '2px solid white',
                    borderRadius: '12px',
                    zIndex: 1, // Ensure it stays above other elements
                    marginBottom: '20px', // Add more space below
                }}
            >
                <SongThumbnail
                    artwork={song?.artwork}
                    localImagePath={song?.localImagePath}
                    isMusical={song?.isMusical || false}
                    size={getIconSize()}
                    theme={theme}
                />
            </Box>

            {/* Content Container - Below Icon */}
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    height: '100%',
                    paddingBottom: isMobile ? '10px' : '20px',
                    marginTop: isMobile ? '220px' : isTablet ? '300px' : '380px', // Increased margin to avoid overlap
                    position: 'relative', // Add relative positioning
                    zIndex: 2, // Ensure content is above the icon
                }}
            >
                {/* Song Title (Large) */}
                <Typography
                    variant="h3"
                    sx={{
                        fontSize: isMobile ? '1.5rem' : isTablet ? '1.8rem' : '2rem',
                        fontWeight: 'bold',
                        marginBottom: isMobile ? 0.5 : 1,
                        color: theme.palette.primary.main,
                        textAlign: 'center',
                        maxWidth: '90%',
                        margin: '0 auto',
                        wordWrap: 'break-word',
                        position: 'relative', // Add relative positioning
                        zIndex: 2, // Ensure text is above the icon
                    }}
                >
                    {song?.title}
                </Typography>

                {/* Artist Name (Slightly Smaller) */}
                <Typography
                    variant="h4"
                    sx={{
                        fontSize: isMobile ? '1.2rem' : isTablet ? '1.4rem' : '1.5rem',
                        marginBottom: isMobile ? '10px' : '20px',
                        color: theme.palette.primary.dark,
                        textAlign: 'center',
                        maxWidth: '90%',
                        wordWrap: 'break-word',
                        position: 'relative', // Add relative positioning
                        zIndex: 2, // Ensure text is above the icon
                    }}
                >
                    {song?.artist}
                    {song?.vendor ? ` (${song.vendor})` : ''}
                </Typography>

                {/* Control Buttons */}
                <Box
                    sx={{
                        display: 'flex',
                        gap: isMobile ? 1 : 2,
                        justifyContent: 'center',
                        width: '100%',
                        maxWidth: isMobile ? '100%' : '600px',
                        margin: '0 auto',
                        padding: isMobile ? '0 10px' : 0,
                    }}
                >
                    <Button
                        variant="contained"
                        color="secondary"
                        sx={{
                            fontSize: isMobile ? '1.5rem' : '2rem',
                            padding: isMobile ? '5px 15px' : '10px 20px',
                            height: isMobile ? '50px' : '60px',
                            minWidth: isMobile ? '70px' : '100px',
                            flex: '0 0 auto',
                        }}
                        onClick={() => {
                            setIndex((prev: number) => (prev === 0 ? songs.length - 1 : prev - 1));
                            onInteract?.();
                        }}
                    >
                        ⬅️
                    </Button>

                    <Button
                        variant="contained"
                        color="primary"
                        sx={{
                            fontSize: isMobile ? '1.8rem' : '2.3rem',
                            padding: isMobile ? '5px 15px' : '10px 30px',
                            height: isMobile ? '50px' : '60px',
                            minWidth: isMobile ? '120px' : '150px',
                            flex: '0 0 auto',
                        }}
                        onClick={playSong}
                    >
                        ▶ Play
                    </Button>

                    <Button
                        variant="contained"
                        color="secondary"
                        sx={{
                            fontSize: isMobile ? '1.5rem' : '2rem',
                            padding: isMobile ? '5px 15px' : '10px 20px',
                            height: isMobile ? '50px' : '60px',
                            minWidth: isMobile ? '70px' : '100px',
                            flex: '0 0 auto',
                        }}
                        onClick={() => {
                            setIndex((prev: number) => (prev + 1) % songs.length);
                            onInteract?.();
                        }}
                    >
                        ➡️
                    </Button>
                </Box>
            </Box>

            {/* Popover Logo (Screensaver) */}
            <Popover
                open={Boolean(anchorEl)}
                anchorEl={document.body}
                onClose={() => setAnchorEl(null)}
                anchorOrigin={{
                    vertical: 'top',
                    horizontal: 'left',
                }}
                transformOrigin={{
                    vertical: 'top',
                    horizontal: 'left',
                }}
                slotProps={{
                    paper: {
                        sx: {
                            width: '100vw',
                            height: '100vh',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                        },
                    },
                }}
                onClick={() => setAnchorEl(null)} // Dismiss on click
            >
                <Box sx={{ padding: 2 }}>
                    <img
                        src="/ezplay.png"
                        alt="Jukebox Logo"
                        onClick={() => setAnchorEl(null)} // Dismiss on click
                        style={{
                            height: '90vh', // Makes the image fill the viewport height
                            width: 'auto', // Maintains aspect ratio
                            maxWidth: '90vw', // Prevents overflow on wider screens
                            objectFit: 'contain', // Ensures the entire image fits within the screen
                            cursor: 'pointer',
                        }}
                    />
                </Box>
            </Popover>
        </Box>
    );
}

export function JukeboxFullScreen() {
    const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
    const theme = useTheme();

    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null); // Store timeout reference

    const resetScreensaver = () => {
        if (timeoutRef.current) {
            clearTimeout(timeoutRef.current); // Clear any existing timeout
        }
        timeoutRef.current = setTimeout(() => {
            setAnchorEl(document.body); // Show screensaver
        }, 30000);
    };

    useEffect(() => {
        resetScreensaver(); // Set up the initial timeout when screen loads

        return () => {
            if (timeoutRef.current) {
                clearTimeout(timeoutRef.current); // Cleanup on unmount
            }
            timeoutRef.current = null;
        };
    }); // Reset timeout when song changes

    return (
        <Box
            sx={{
                position: 'fixed', // Ensures no extra height
                top: 0,
                left: 0,
                width: '100vw',
                height: '100vh',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                backgroundColor: theme.palette.background.paper,
                color: theme.palette.divider,
                textAlign: 'center',
                overflow: 'hidden', // Extra safety against unwanted scrollbars
                padding: theme.spacing(2), // Use theme spacing for consistency
                boxSizing: 'border-box', // Ensures padding doesn't affect width/height
            }}
        >
            <JukeboxArea onInteract={resetScreensaver} />

            {/* Popover Logo (Screensaver) */}
            <Popover
                open={Boolean(anchorEl)}
                anchorEl={document.body}
                onClose={() => setAnchorEl(null)}
                anchorOrigin={{
                    vertical: 'top',
                    horizontal: 'left',
                }}
                transformOrigin={{
                    vertical: 'top',
                    horizontal: 'left',
                }}
                slotProps={{
                    paper: {
                        sx: {
                            width: '100vw',
                            height: '100vh',
                            display: 'flex',
                            justifyContent: 'center',
                            alignItems: 'center',
                        },
                    },
                }}
                onClick={() => setAnchorEl(null)} // Dismiss on click
            >
                <Box sx={{ padding: 2 }}>
                    <img
                        src="/ezplay.png"
                        alt="Jukebox Logo"
                        onClick={() => setAnchorEl(null)} // Dismiss on click
                        style={{
                            height: '90vh', // Makes the image fill the viewport height
                            width: 'auto', // Maintains aspect ratio
                            maxWidth: '90vw', // Prevents overflow on wider screens
                            objectFit: 'contain', // Ensures the entire image fits within the screen
                            cursor: 'pointer',
                        }}
                    />
                </Box>
            </Popover>
        </Box>
    );
}

export function JukeboxScreen({
    title,
    statusArea,
    allowStopControls = true,
    showSettingsLink = true,
}: {
    title: string;
    statusArea: React.ReactNode[];
    /** Allow End/Abort playback controls. False in kiosk so a public display can't stop the show. */
    allowStopControls?: boolean;
    /** Show the gear that opens the jukebox settings. False in kiosk, which has no Settings screen. */
    showSettingsLink?: boolean;
}) {
    const navigate = useNavigate();
    const theme = useTheme();
    const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
    const dispatch = useDispatch<AppDispatch>();

    // Audio stream toggle — useful for testing audio-only over the cloud
    // bridge without pixel-frame polling competing for bandwidth.
    const { url: frameServerUrl } = useFrameServerUrl();
    const { active: audioEnabled, toggle: toggleAudio } = useAudioListenSession(
        deriveAudioStreamOptions(frameServerUrl, 'EZPlayer jukebox'),
    );
    const sequenceData = useSelector((state: RootState) => state.sequences.sequenceData) as SequenceItem[] | undefined;
    const jukeboxSettings = useSelector((state: RootState) => state.playbackSettings.settings.jukebox);
    const cardMinWidth = useJukeboxCardMinWidth();
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState('artist');
    const [selectedPlaylist, setSelectedPlaylist] = useState('all');
    const [selectedFilterTags, setSelectedFilterTags] = useState<string[]>([]);
    const [tagInputValue, setTagInputValue] = useState('');
    // Typing stays responsive: the list catches up with the text a beat later.
    const deferredSearchQuery = useDeferredValue(searchQuery);
    const deferredTagInput = useDeferredValue(tagInputValue);

    // Selectors return store references only. A selector that builds a new
    // array re-renders this screen, and every card on it, on each status push.
    const availableTags = useSelector((state: RootState) => state.sequences.tags) ?? NO_TAGS;
    const playlistRecords = useSelector((state: RootState) => state.playlists.playlists);

    const playlists = useMemo(
        () => playlistRecords.map((playlist: PlaylistRecord) => ({ id: playlist.id, name: playlist.title })),
        [playlistRecords],
    );

    // Transform sequenceData into songs, filtering by playlist if needed
    const songs = useMemo(() => {
        const allSongs =
            sequenceData
                ?.filter(
                    (s: SequenceItem) =>
                        isSequencePlayable(s) &&
                        isSongAllowedForJukebox({
                            songTags: s.settings?.tags,
                            excludedTags: jukeboxSettings?.excludedTags,
                            includedTags: jukeboxSettings?.includedTags,
                        }),
                )
                .map((song: SequenceItem): Song => ({
                    isMusical: song.work?.music_url ? true : false,
                    title: song.work?.title || '',
                    artist: song.work?.artist || '',
                    urlPart: song.files?.fseq || '',
                    id: song.id,
                    artwork: song.work?.artwork,
                    localImagePath: song.files?.thumb,
                    vendor: song.sequence?.vendor || '',
                    tags: song.settings?.tags,
                })) || [];

        if (selectedPlaylist === 'all') {
            return allSongs;
        }

        // Filter songs to only those in the selected playlist
        const playlistItems = playlistRecords.find((p: PlaylistRecord) => p.id === selectedPlaylist)?.items ?? [];
        const playlistSongIds = new Set(playlistItems.map((item: PlaylistItem) => item.id));
        return allSongs.filter((song) => playlistSongIds.has(song.id));
    }, [sequenceData, selectedPlaylist, playlistRecords, jukeboxSettings?.excludedTags, jukeboxSettings?.includedTags]);

    // Filter and sort songs
    const filteredAndSortedSongs = useMemo(() => {
        const query = deferredSearchQuery.toLowerCase();
        const tagQuery = deferredTagInput.toLowerCase();
        return songs
            .filter((song) => {
                // Text search filter for title/artist
                const matchesSearch =
                    !query || song.title.toLowerCase().includes(query) || song.artist.toLowerCase().includes(query);
                if (!matchesSearch) return false;

                // Tag filter - if no tags selected and no input, show all songs
                const songTags = song.tags ?? NO_TAGS;
                if (selectedFilterTags.length > 0) {
                    // If tags are selected, check if song has any of those tags
                    return selectedFilterTags.some((tag) => songTags.includes(tag));
                }
                if (tagQuery) {
                    // If no tags selected but there's input text, filter by that text
                    return songTags.some((tag) => tag.toLowerCase().includes(tagQuery));
                }
                return true;
            })
            .sort((a, b) => {
                switch (sortBy) {
                    case 'artist':
                        return a.artist.localeCompare(b.artist);
                    case 'title':
                        return a.title.localeCompare(b.title);
                    default:
                        return 0;
                }
            });
    }, [songs, deferredSearchQuery, sortBy, selectedFilterTags, deferredTagInput]);

    // Only the first page of cards is mounted; more are added as the end of
    // the list scrolls into reach. Narrowing the list starts again from one page.
    const [visibleCount, setVisibleCount] = useState(SONG_PAGE_SIZE);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const moreRef = useRef<HTMLDivElement | null>(null);
    const totalCount = filteredAndSortedSongs.length;

    useEffect(() => {
        setVisibleCount(SONG_PAGE_SIZE);
    }, [deferredSearchQuery, sortBy, selectedPlaylist, selectedFilterTags, deferredTagInput]);

    useEffect(() => {
        const sentinel = moreRef.current;
        if (!sentinel || visibleCount >= totalCount) return;
        if (typeof IntersectionObserver === 'undefined') {
            setVisibleCount(totalCount);
            return;
        }
        // Re-created after each page, so a page that does not fill the view asks for the next one.
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((e) => e.isIntersecting)) {
                    setVisibleCount((n) => Math.min(n + SONG_PAGE_SIZE, totalCount));
                }
            },
            { root: scrollRef.current, rootMargin: '800px 0px' },
        );
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [visibleCount, totalCount]);

    const visibleSongs = useMemo(
        () => filteredAndSortedSongs.slice(0, visibleCount),
        [filteredAndSortedSongs, visibleCount],
    );

    // One stable button set for every card, so a memoized card re-renders only for its own changes.
    const songButtons = useMemo(() => {
        const handlePlay = async (songId: string) => {
            await dispatch(
                callImmediateCommand({
                    command: 'playsong',
                    songId,
                    immediate: true,
                    priority: 5,
                    requestId: uuidv4(),
                    source: 'jukebox',
                }),
            ).unwrap();
        };

        const handleStop = async (requestId: string) => {
            await dispatch(callImmediateCommand({ command: 'deleterequest', requestId })).unwrap();
        };

        const handleQueue = async (songId: string) => {
            await dispatch(
                callImmediateCommand({
                    command: 'playsong',
                    songId,
                    immediate: false,
                    priority: 5,
                    requestId: uuidv4(),
                    source: 'jukebox',
                }),
            ).unwrap();
        };

        return [
            {
                label: 'Play',
                action: handlePlay,
                variant: 'contained' as const,
                color: 'primary' as const,
                // Stopping a request is an operator control; a kiosk only starts them.
                whenPlaying: allowStopControls
                    ? { label: 'Stop', action: handleStop, color: 'error' as const }
                    : undefined,
            },
            {
                label: 'Queue',
                action: handleQueue,
                variant: 'outlined' as const,
                color: 'primary' as const,
            },
        ];
    }, [dispatch, allowStopControls]);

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
                <PageHeader
                    heading={title}
                    children={[
                        ...statusArea,
                        ...(showSettingsLink
                            ? [
                                  <Tooltip key="jukebox-settings" title="Jukebox settings">
                                      <IconButton
                                          size="small"
                                          aria-label="Jukebox settings"
                                          onClick={() =>
                                              navigate(`${PLAYBACKSETTINGS}?section=${JUKEBOX_SETTINGS_SECTION_KEY}`)
                                          }
                                      >
                                          <SettingsRounded />
                                      </IconButton>
                                  </Tooltip>,
                              ]
                            : []),
                        ...(!isElectron()
                            ? [
                                  <Tooltip key="audio-toggle" title={audioEnabled ? 'Mute audio' : 'Play audio'}>
                                      <IconButton
                                          size="small"
                                          onClick={toggleAudio}
                                          color={audioEnabled ? 'primary' : 'default'}
                                      >
                                          {audioEnabled ? <VolumeUpIcon /> : <VolumeOffIcon />}
                                      </IconButton>
                                  </Tooltip>,
                              ]
                            : []),
                    ]}
                />
            </Box>
            <Box
                ref={scrollRef}
                sx={{
                    flexGrow: 1,
                    padding: isMobile ? 1 : 2,
                    overflow: 'auto',
                }}
            >
                {/* Playback Queue Card */}
                <QueueAndControlStack allowStopControls={allowStopControls} />

                {/* Search and Sort Controls */}
                <Box
                    sx={{
                        mb: 3,
                        display: 'flex',
                        gap: '16px',
                        alignItems: 'center',
                        flexWrap: { xs: 'wrap', md: 'nowrap' },
                        '& .MuiFormControl-root': {
                            margin: 0,
                            width: '100%',
                        },
                        '& .MuiOutlinedInput-root': {
                            margin: 0,
                        },
                    }}
                >
                    <Box
                        sx={{
                            width: { xs: '100%', md: '220px' },
                            margin: '0 !important',
                        }}
                    >
                        <PlaylistDropdown
                            value={selectedPlaylist}
                            onChange={setSelectedPlaylist}
                            playlists={playlists}
                            label="Filter by Playlist"
                        />
                    </Box>
                    <Box
                        sx={{
                            width: { xs: '100%', md: '220px' },
                            margin: '0 !important',
                        }}
                    >
                        <Autocomplete
                            multiple
                            size="small"
                            options={availableTags}
                            value={selectedFilterTags}
                            inputValue={tagInputValue}
                            onInputChange={(_, newInputValue) => {
                                setTagInputValue(newInputValue);
                            }}
                            onChange={(_, newValue) => {
                                setSelectedFilterTags(newValue);
                                if (newValue.length > 0) {
                                    setTagInputValue('');
                                }
                            }}
                            renderInput={(params) => (
                                <TextField
                                    {...params}
                                    placeholder="Filter by tags"
                                    sx={{
                                        '& .MuiInputBase-root': {
                                            padding: '2px 8px',
                                        },
                                    }}
                                />
                            )}
                        />
                    </Box>
                    <Box
                        sx={{
                            width: { xs: '100%', md: '220px' },
                            margin: '0 !important',
                        }}
                    >
                        <SearchBar
                            value={searchQuery}
                            onChange={setSearchQuery}
                            placeholder="Search by name or artist"
                        />
                    </Box>
                    <Box
                        sx={{
                            width: { xs: '100%', md: '220px' },
                            margin: '0 !important',
                        }}
                    >
                        <SortDropdown value={sortBy} onChange={setSortBy} options={SORT_OPTIONS} label="Sort by" />
                    </Box>
                </Box>

                {/* Songs Grid */}
                <Box
                    sx={{
                        display: 'grid',
                        // As many columns as fit at the minimum card width (a per-device preference),
                        // sized by the list's own width rather than the window's.
                        gridTemplateColumns: `repeat(auto-fill, minmax(min(${cardMinWidth}px, 100%), 1fr))`,
                        gap: 2,
                    }}
                >
                    {visibleSongs.map((song: Song, index: number) => (
                        <SongCard
                            key={`${song.id}-${index}`}
                            id={song.id}
                            title={song.title}
                            artist={song.artist}
                            vendor={song.vendor}
                            artwork={song.artwork}
                            localImagePath={song.localImagePath}
                            buttons={songButtons}
                        />
                    ))}
                </Box>
                {visibleCount < totalCount && (
                    <Box ref={moreRef} sx={{ py: 3, textAlign: 'center' }}>
                        <Typography variant="body2" color="text.secondary">
                            Showing {visibleCount} of {totalCount} songs. Scroll for more, or search to narrow the list.
                        </Typography>
                        <Button size="small" sx={{ mt: 1 }} onClick={() => setVisibleCount(totalCount)}>
                            Show all
                        </Button>
                    </Box>
                )}
            </Box>
        </Box>
    );
}
