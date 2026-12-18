import { useSyncExternalStore } from 'react';

/** Bounds and default for the jukebox's minimum song card width, in CSS pixels. */
export const JUKEBOX_CARD_MIN_WIDTH = { min: 120, max: 360, step: 10, default: 180 } as const;

/**
 * The narrowest a song card gets on the jukebox screen; the grid fits as many
 * columns as that allows. A per-device display preference, like the theme and
 * the UI scale: kept in this browser's localStorage, not in the show's settings.
 */
const STORAGE_KEY = 'jukeboxCardMinWidth';

const listeners = new Set<() => void>();

function clampWidth(n: number): number {
    if (!Number.isFinite(n)) return JUKEBOX_CARD_MIN_WIDTH.default;
    return Math.min(JUKEBOX_CARD_MIN_WIDTH.max, Math.max(JUKEBOX_CARD_MIN_WIDTH.min, Math.round(n)));
}

function readWidth(): number {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw == null ? JUKEBOX_CARD_MIN_WIDTH.default : clampWidth(Number(raw));
    } catch {
        return JUKEBOX_CARD_MIN_WIDTH.default;
    }
}

export function setJukeboxCardMinWidth(width: number): void {
    try {
        localStorage.setItem(STORAGE_KEY, String(clampWidth(width)));
    } catch {
        // Storage unavailable (private mode, quota): the width stays at its default.
    }
    listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
    // `storage` fires for changes made in other windows of the same device.
    const onStorage = (e: StorageEvent) => {
        if (e.key === null || e.key === STORAGE_KEY) listener();
    };
    listeners.add(listener);
    window.addEventListener('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
    };
}

/** This device's minimum jukebox card width, re-rendering when it changes. */
export function useJukeboxCardMinWidth(): number {
    return useSyncExternalStore(subscribe, readWidth, () => JUKEBOX_CARD_MIN_WIDTH.default);
}
