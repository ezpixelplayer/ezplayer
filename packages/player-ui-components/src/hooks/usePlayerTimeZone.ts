import { foreignTimeZone } from '@ezplayer/ezplayer-core';
import { isElectron } from '@ezplayer/shared-ui-components';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useApiBase } from '../util/ApiBaseProvider';
import { playerWallDate, playerZoneSuffix } from '../util/playerZone';

/** The origin player-side API paths hang off: the cloud proxy prefix, or this page's own. */
export function resolveApiBaseUrl(apiBase: string): string | undefined {
    const trimmed = apiBase.replace(/\/+$/, '');
    if (trimmed) return trimmed;
    if (typeof window !== 'undefined') return window.location.origin.replace(/\/+$/, '');
    return undefined;
}

const RETRY_MS = 15_000;

// One answer per player, shared by every component that asks.
const zones = new Map<string, string>();
const asking = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Record the zone a player reported; also fed by the clock sync, which asks the same endpoint. */
export function notePlayerTimeZone(baseUrl: string, timeZone: string): void {
    if (zones.get(baseUrl) === timeZone) return;
    zones.set(baseUrl, timeZone);
    for (const l of listeners) l();
}

function ask(baseUrl: string): void {
    if (zones.has(baseUrl) || asking.has(baseUrl)) return;
    asking.add(baseUrl);
    void fetch(`${baseUrl}/api/ezp/time`)
        .then((r) => (r.ok ? r.json() : undefined))
        .then((data: { timeZone?: unknown } | undefined) => {
            if (typeof data?.timeZone === 'string') notePlayerTimeZone(baseUrl, data.timeZone);
        })
        .catch(() => undefined)
        .finally(() => {
            asking.delete(baseUrl);
            if (!zones.has(baseUrl) && listeners.size > 0) setTimeout(() => ask(baseUrl), RETRY_MS);
        });
}

/**
 * The player's IANA time zone when it differs from this app/browser's, else undefined.
 */
export function usePlayerTimeZone(): string | undefined {
    const apiBase = useApiBase();
    const baseUrl = isElectron() ? undefined : resolveApiBaseUrl(apiBase);
    useEffect(() => {
        if (baseUrl) ask(baseUrl);
    }, [baseUrl]);
    const zone = useSyncExternalStore(
        subscribe,
        () => (baseUrl ? zones.get(baseUrl) : undefined),
        () => undefined,
    );
    return foreignTimeZone(zone);
}

export interface PlayerClock {
    /** `at` is epoch ms or an ISO string. */
    dateTime: (at: number | string) => string;
    time: (at: number | string) => string;
}

/** Writes instants as the player's wall clock reads, in this browser's locale, naming the zone when it is not the browser's. */
export function usePlayerClock(): PlayerClock {
    const timeZone = usePlayerTimeZone();
    return useMemo(() => {
        const ms = (at: number | string) => (typeof at === 'string' ? Date.parse(at) : at);
        const zone = (at: number | string) => playerZoneSuffix(ms(at), timeZone);
        return {
            dateTime: (at) => playerWallDate(ms(at), timeZone).toLocaleString() + zone(at),
            time: (at) => playerWallDate(ms(at), timeZone).toLocaleTimeString() + zone(at),
        };
    }, [timeZone]);
}
