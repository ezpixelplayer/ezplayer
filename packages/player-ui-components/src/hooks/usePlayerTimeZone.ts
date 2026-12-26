import { foreignTimeZone } from '@ezplayer/ezplayer-core';
import { isElectron } from '@ezplayer/shared-ui-components';
import { useEffect, useSyncExternalStore } from 'react';
import { useApiBase } from '../util/ApiBaseProvider';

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
 * The player's IANA time zone when it differs from this browser's, else undefined.
 * Undefined also until the player has answered, and always in the desktop app, which
 * runs on the player. Pass it to the schedule and wall-clock helpers, which read
 * undefined as "the browser's own zone".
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
