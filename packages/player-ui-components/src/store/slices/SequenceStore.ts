import { ActionReducerMapBuilder, createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { BatchImportSummary, SequenceRecord, SongCheckRequest, SongCheckWarning } from '@ezplayer/ezplayer-core';
import { DataStorageAPI } from '../api/DataStorageAPI';

export interface SequenceState {
    sequenceData?: SequenceRecord[];
    tags: string[];
    loading: boolean;
    error?: string;
}

/** Derive the unique tag set from a sequence list. Used in three places — keep
 *  in one helper so the access path (`entry.settings?.tags`) only lives once. */
function tagsFromSequences(records: SequenceRecord[]): string[] {
    return [...new Set(records.flatMap((entry) => entry.settings?.tags || []))];
}

export function createSongSlice(extraReducers: (builder: ActionReducerMapBuilder<SequenceState>) => void) {
    const initialSongState: SequenceState = {
        sequenceData: undefined,
        tags: [],
        loading: false,
        error: undefined,
    };

    return createSlice({
        name: 'sequences',
        initialState: initialSongState,
        reducers: {
            setSequenceData: (state: SequenceState, action: PayloadAction<SequenceRecord[]>) => {
                state.sequenceData = action.payload;
                state.tags = tagsFromSequences(action.payload);
            },
            setSequenceTags: (state: SequenceState, action: PayloadAction<string[]>) => {
                state.tags = action.payload;
            },
        },
        extraReducers,
    });
}

export const fetchSequences = createAsyncThunk<SequenceRecord[], void, { extra: DataStorageAPI }>(
    'sequences/fetchSeqeuences',
    async (_, { extra }) => {
        const response = await extra.getCloudSequences();
        return response;
    },
);

export const postSequenceData = createAsyncThunk<SequenceRecord[], SequenceRecord[], { extra: DataStorageAPI }>(
    'sequences/postSequenceData',
    async (sequenceData: SequenceRecord[], { extra }) => {
        const response = await extra.postCloudSequences(sequenceData);
        return response;
    },
);

/** List file names already on the player (empty when unsupported). */
export const listShowFiles = createAsyncThunk<string[], string, { extra: DataStorageAPI }>(
    'sequences/listShowFiles',
    async (dir, { extra }) => {
        if (!extra.listShowFiles) return [];
        return await extra.listShowFiles(dir);
    },
);

/** Server-side autodetect for an fseq already on the player. */
export const autodetectShowSequence = createAsyncThunk<
    { audioFile?: string; imageFile?: string; detectedTitle?: string; detectedArtist?: string; durationSecs?: number },
    string,
    { extra: DataStorageAPI }
>('sequences/autodetectShowSequence', async (fseqName, { extra }) => {
    if (!extra.autodetectShowSequence) return {};
    return await extra.autodetectShowSequence(fseqName);
});

/** Layout and duration warnings for a song (empty when unsupported). */
export const checkSongFiles = createAsyncThunk<SongCheckWarning[], SongCheckRequest, { extra: DataStorageAPI }>(
    'sequences/checkSongFiles',
    async (req, { extra }) => {
        if (!extra.checkSongFiles) return [];
        return await extra.checkSongFiles(req);
    },
);

/** Tag metadata for an audio file already on the player. */
export const extractShowAudioMetadata = createAsyncThunk<
    { title?: string; artist?: string; imageFile?: string },
    string,
    { extra: DataStorageAPI }
>('sequences/extractShowAudioMetadata', async (audioName, { extra }) => {
    if (!extra.extractShowAudioMetadata) return {};
    return await extra.extractShowAudioMetadata(audioName);
});

/** Bulk-import fseq files already on the player (web/LAN). Pass
 *  `allowExistingAudio: true` for the existing-files variant so show-folder
 *  audio (root or subdirectory) may satisfy imports. */
export const batchImportShowSequences = createAsyncThunk<
    BatchImportSummary,
    { fseqNames: string[]; companionAudioNames?: string[]; allowExistingAudio?: boolean },
    { extra: DataStorageAPI }
>('sequences/batchImportShowSequences', async ({ fseqNames, companionAudioNames, allowExistingAudio }, { extra }) => {
    if (!extra.batchImportShowSequences) {
        throw new Error('This player connection does not support bulk import');
    }
    return await extra.batchImportShowSequences(fseqNames, companionAudioNames ?? [], allowExistingAudio);
});

const emptyImportSummary = (): BatchImportSummary => ({
    total: 0,
    imported: 0,
    failed: 0,
    successes: [],
    failures: [],
});

/** Bulk upload: put files on the player, then import `importFseqNames` (or
 *  every uploaded FSEQ when omitted). LAN does it in one request; a backend
 *  with only per-file upload and the no-upload import gets the same result
 *  from those two calls. */
export const batchUploadImportShowSequences = createAsyncThunk<
    BatchImportSummary,
    {
        files: Array<{ name: string; data: Blob }>;
        companionAudioNames?: string[];
        /** Exact show-folder FSEQs to import after the upload; empty stores only. */
        importFseqNames?: string[];
        onProgress?: (loaded: number, total: number) => void;
    },
    { extra: DataStorageAPI }
>(
    'sequences/batchUploadImportShowSequences',
    async ({ files, companionAudioNames, importFseqNames, onProgress }, { extra }) => {
        const companions = companionAudioNames ?? [];
        const importExisting = async (names: string[]) => {
            if (!names.length) return emptyImportSummary();
            if (!extra.batchImportShowSequences) {
                throw new Error('This player connection does not support bulk import');
            }
            return await extra.batchImportShowSequences(names, companions);
        };
        if (!files.length) return importExisting(importFseqNames ?? []);
        if (extra.batchUploadImportShowSequences) {
            return await extra.batchUploadImportShowSequences(files, companions, importFseqNames, onProgress);
        }
        if (!extra.uploadShowFile) {
            throw new Error('This player connection does not support file upload');
        }
        const total = files.reduce((n, f) => n + f.data.size, 0);
        let done = 0;
        for (const f of files) {
            await extra.uploadShowFile(f.name, f.data, (loaded) => onProgress?.(done + loaded, total));
            done += f.data.size;
            onProgress?.(done, total);
        }
        const toImport =
            importFseqNames ?? files.filter((f) => f.name.toLowerCase().endsWith('.fseq')).map((f) => f.name);
        const summary = await importExisting(toImport);
        return { ...summary, uploadedFiles: files.map((f) => f.name) };
    },
);

/** True when the connected backing store can receive file uploads (web/LAN
 *  file-management API). Electron's renderer works with local paths instead. */
export function canUploadShowFiles(extra: DataStorageAPI): boolean {
    return typeof extra.uploadShowFile === 'function';
}

/** Upload files into the player's show folder (dialog-free remote add-song
 *  flow). No-op entries are allowed so callers can pass optional files. */
export const uploadShowFiles = createAsyncThunk<
    void,
    Array<{ name: string; data: Blob; onProgress?: (loaded: number, total: number) => void } | undefined>,
    { extra: DataStorageAPI }
>('sequences/uploadShowFiles', async (files, { extra }) => {
    if (!extra.uploadShowFile) {
        throw new Error('This player connection does not support file upload');
    }
    for (const f of files) {
        if (f) await extra.uploadShowFile(f.name, f.data, f.onProgress);
    }
});

const sequenceSlice = createSongSlice((builder) => {
    builder
        .addCase(fetchSequences.pending, (state) => {
            state.loading = true;
        })
        .addCase(fetchSequences.fulfilled, (state, action) => {
            state.loading = false;
            state.sequenceData = action.payload;
            state.tags = tagsFromSequences(action.payload);
        })
        .addCase(fetchSequences.rejected, (state, action) => {
            state.loading = false;
            state.error = action.error.message;
        })
        .addCase(postSequenceData.pending, (state) => {
            state.loading = true;
        })
        .addCase(postSequenceData.fulfilled, (state, action) => {
            state.loading = false;
            state.sequenceData = action.payload;
            state.tags = tagsFromSequences(action.payload);
        })
        .addCase(postSequenceData.rejected, (state, action) => {
            state.loading = false;
            state.error = action.error.message;
        });
});

export const { setSequenceData, setSequenceTags } = sequenceSlice.actions;
export default sequenceSlice.reducer;
