/** A non-blocking hint that a song's files may not belong together or to this layout. */
export interface SongCheckWarning {
    kind: 'channels' | 'duration';
    message: string;
}

/** What to check: a saved song by id, with any newly chosen files overriding its own. */
export interface SongCheckRequest {
    id?: string;
    fseq?: string;
    audio?: string;
}

/** Channels an FSEQ addresses: its channel count, or for a sparse file the end of its last range. */
export interface FseqChannelExtent {
    channels: number;
    sparse: boolean;
}

export interface FseqChannelHeader {
    channels: number;
    nsparseranges?: number;
    /** 0-based start channels. Only the first nsparseranges entries are the file's own. */
    chranges?: readonly { startch: number; chcount: number }[];
}

export function fseqChannelExtent(h: FseqChannelHeader): FseqChannelExtent | undefined {
    const n = h.nsparseranges ?? 0;
    if (n > 0) {
        const end = (h.chranges ?? []).slice(0, n).reduce((m, r) => Math.max(m, r.startch + r.chcount), 0);
        return end > 0 ? { channels: end, sparse: true } : undefined;
    }
    return h.channels > 0 ? { channels: h.channels, sparse: false } : undefined;
}

/**
 * A dense file should span the layout exactly; a sparse one may cover any part of it.
 * Matching counts do not prove the layout is right. Nothing when either side is unknown.
 */
export function checkSongChannels(
    fseq: FseqChannelExtent | undefined,
    layoutChannels: number | undefined,
): SongCheckWarning | undefined {
    if (!fseq || !layoutChannels || !(layoutChannels > 0)) return undefined;
    const n = fseq.channels.toLocaleString('en-US');
    const l = layoutChannels.toLocaleString('en-US');
    if (fseq.sparse) {
        if (fseq.channels <= layoutChannels) return undefined;
        return {
            kind: 'channels',
            message: `Possible layout mismatch: this sequence reaches channel ${n}, but the current layout has ${l}. It may have been made for a different layout.`,
        };
    }
    if (fseq.channels === layoutChannels) return undefined;
    return {
        kind: 'channels',
        message: `Possible layout mismatch: this sequence has ${n} channels, but the current layout has ${l}. It may have been made for a different layout.`,
    };
}

/** Differences under this many seconds, or this share of the longer one, are normal (encoder padding, rounding). */
const MIN_DIFF_SECS = 3;
const MIN_DIFF_RATIO = 0.02;

function fmtSecs(secs: number): string {
    const m = Math.floor(secs / 60);
    return `${m}:${(secs - m * 60).toFixed(1).padStart(4, '0')}`;
}

/** Nothing when either length is unknown. */
export function checkSongDuration(
    audioSecs: number | undefined,
    seqSecs: number | undefined,
): SongCheckWarning | undefined {
    if (!audioSecs || !seqSecs || !(audioSecs > 0) || !(seqSecs > 0)) return undefined;
    const diff = Math.abs(audioSecs - seqSecs);
    if (diff <= Math.max(MIN_DIFF_SECS, MIN_DIFF_RATIO * Math.max(audioSecs, seqSecs))) return undefined;
    return {
        kind: 'duration',
        message: `Possible duration mismatch: the audio is ${fmtSecs(audioSecs)} but the sequence is ${fmtSecs(seqSecs)}. They may not belong together.`,
    };
}

export function checkSong(facts: {
    fseq?: FseqChannelExtent;
    layoutChannels?: number;
    audioSecs?: number;
    seqSecs?: number;
}): SongCheckWarning[] {
    const out: SongCheckWarning[] = [];
    const ch = checkSongChannels(facts.fseq, facts.layoutChannels);
    if (ch) out.push(ch);
    const dur = checkSongDuration(facts.audioSecs, facts.seqSecs);
    if (dur) out.push(dur);
    return out;
}
