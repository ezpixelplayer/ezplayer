import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type {
    AppDefaults,
    AppInputMapping,
    AppInstanceRecord,
    CloudPollScheduleEntry,
    InstalledApp,
} from '@ezplayer/ezplayer-core';
import { APP_DEFAULTS } from '@ezplayer/ezplayer-core';
import { APPS_LIB_MJS } from './apps-lib.js';
import { atomicWriteFile } from '../data/atomicWrite.js';
import { settingsPath } from '../data/SettingsDir.js';
import { APP_NAME_RE, MANIFEST_FILE, parseManifest } from './apps-manifest.js';

/** Packages live here, visible to the owner like any other show content. */
export const APPS_DIR = 'apps';
/** Each instance's documents, outside the packages so a reinstall keeps them. */
export const APPS_DATA_DIR = 'apps-data';

export interface AppsFile {
    instances: AppInstanceRecord[];
    defaultSchedule: CloudPollScheduleEntry[];
    defaults: AppDefaults;
    pythonPath?: string;
    inputMappings: AppInputMapping[];
}

const EMPTY: AppsFile = { instances: [], defaultSchedule: [], defaults: { ...APP_DEFAULTS }, inputMappings: [] };

/** Clean copy of the owner's app defaults; anything missing or off the scale is the built-in value. */
export function cleanDefaults(raw: Partial<AppDefaults> | undefined, base: AppDefaults = APP_DEFAULTS): AppDefaults {
    const num = (v: unknown, lo: number, hi: number, dflt: number) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
    };
    return {
        fps: num(raw?.fps, 5, 60, base.fps),
        idleMinutes: num(raw?.idleMinutes, 0, 1440, base.idleMinutes),
    };
}

/** Where the player keeps the app library for processes to import; `_lib` has no manifest, so the scan skips it. */
export function appLibPath(showFolder: string): string {
    return path.join(appsDir(showFolder), '_lib', 'app.mjs');
}

/** Write the library the player ships, so every process imports this player's version. */
export async function writeAppLib(showFolder: string): Promise<void> {
    const file = appLibPath(showFolder);
    try {
        if ((await fsp.readFile(file, 'utf8')) === APPS_LIB_MJS) return;
    } catch {
        /* not there yet */
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await atomicWriteFile(file, APPS_LIB_MJS);
}

export function appsFilePath(showFolder: string): string {
    return settingsPath(showFolder, 'apps.json');
}

export function appsDir(showFolder: string): string {
    return path.join(showFolder, APPS_DIR);
}

export function appDataDir(showFolder: string, instance: string): string {
    return path.join(showFolder, APPS_DATA_DIR, instance);
}

export async function loadAppsFile(showFolder: string): Promise<AppsFile> {
    try {
        const raw = JSON.parse(await fsp.readFile(appsFilePath(showFolder), 'utf8')) as Partial<AppsFile>;
        return {
            instances: Array.isArray(raw.instances)
                ? raw.instances.filter(validInstance).map((i) => ({
                      ...i,
                      // Anything but the two narrower choices means public.
                      exposure: i.exposure === 'unlisted' || i.exposure === 'local' ? i.exposure : undefined,
                  }))
                : [],
            defaultSchedule: Array.isArray(raw.defaultSchedule) ? raw.defaultSchedule : [],
            defaults: cleanDefaults(raw.defaults),
            pythonPath: typeof raw.pythonPath === 'string' && raw.pythonPath !== '' ? raw.pythonPath : undefined,
            inputMappings: Array.isArray(raw.inputMappings) ? raw.inputMappings : [],
        };
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            console.error('[apps] apps.json unreadable, starting empty:', err);
        }
        return { ...EMPTY, instances: [], defaultSchedule: [], defaults: { ...APP_DEFAULTS }, inputMappings: [] };
    }
}

export async function saveAppsFile(showFolder: string, file: AppsFile): Promise<void> {
    await atomicWriteFile(appsFilePath(showFolder), JSON.stringify(file, null, 2));
}

function validInstance(i: unknown): i is AppInstanceRecord {
    const r = i as AppInstanceRecord;
    return typeof r?.name === 'string' && APP_NAME_RE.test(r.name) && typeof r.appId === 'string';
}

/** Every directory under `<show>/apps` with a manifest, parsed or with its error. */
export async function scanInstalledApps(showFolder: string): Promise<InstalledApp[]> {
    const root = appsDir(showFolder);
    let names: string[];
    try {
        names = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
        return [];
    }
    const out: InstalledApp[] = [];
    for (const name of names.sort()) {
        const dir = path.join(root, name);
        const file = path.join(dir, MANIFEST_FILE);
        if (!fs.existsSync(file)) continue;
        let source: InstalledApp['source'];
        let installedAt: number | undefined;
        try {
            const rec = JSON.parse(await fsp.readFile(path.join(dir, '.ezapp-source.json'), 'utf8'));
            if (rec?.source?.kind) source = rec.source;
            if (typeof rec?.installedAt === 'number') installedAt = rec.installedAt;
        } catch {
            /* dropped in by hand: no source to update from */
        }
        try {
            const manifest = parseManifest(JSON.parse(await fsp.readFile(file, 'utf8')));
            if (manifest.id !== name) throw new Error(`id "${manifest.id}" does not match the directory name`);
            out.push({ id: name, dir, manifest, source, installedAt });
        } catch (err) {
            out.push({ id: name, dir, error: (err as Error).message, source, installedAt });
        }
    }
    return out;
}
