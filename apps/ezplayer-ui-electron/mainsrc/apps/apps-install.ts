import fs, { promises as fsp } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { app } from 'electron';
import type { AppCatalogEntry, AppInstallSource, AppManifest } from '@ezplayer/ezplayer-core';
import { MANIFEST_FILE, parseManifest } from './apps-manifest.js';
import { appsDir } from './apps-store.js';
import { readTar, type TarEntry } from './tar-extract.js';

/** The curated source: every app in the contrib repository, from `main` unless another branch is named. */
export function contribTarball(branch?: string): string {
    const b = (branch ?? '').trim() || 'main';
    if (!/^[\w.\-/]+$/.test(b) || b.includes('..')) throw new Error('branch: letters, digits, dots, dashes, slashes');
    return `https://github.com/ezpixelplayer/ezplayer-contrib/archive/refs/heads/${b}.tar.gz`;
}

/** Written into each installed package so `update` knows where it came from. */
export const SOURCE_FILE = '.ezapp-source.json';

const MAX_DOWNLOAD = 64 * 1024 * 1024;
const MAX_EXTRACTED = 256 * 1024 * 1024;
const MAX_FILE = 32 * 1024 * 1024;

export interface InstallResult {
    installed: string[];
    skipped: string[];
}

export interface InstallOptions {
    /** Install only these app ids; the rest of the source is left alone. */
    only?: string[];
    /** Called before an app's directory is replaced, so its processes can be stopped first. */
    beforeReplace?: (appId: string) => Promise<void>;
}

/** The example apps shipped with the player: beside the repo in development, in resources when packaged. */
export function examplesDir(): string | undefined {
    const candidates = app.isPackaged
        ? [path.join(process.resourcesPath, 'apps-examples')]
        : [path.resolve(app.getAppPath(), '..', '..', 'apps-examples'), path.resolve(process.cwd(), 'apps-examples')];
    return candidates.find((d) => fs.existsSync(path.join(d)));
}

/** The example folders that hold a manifest, each with its parsed manifest or its error. */
async function exampleFolders(): Promise<{ dir: string; manifest?: AppManifest; error?: string }[]> {
    const dir = examplesDir();
    if (!dir) throw new Error('no example apps are bundled with this player');
    const out: { dir: string; manifest?: AppManifest; error?: string }[] = [];
    for (const d of (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory())) {
        const from = path.join(dir, d.name);
        if (!fs.existsSync(path.join(from, MANIFEST_FILE))) continue;
        try {
            out.push({
                dir: from,
                manifest: parseManifest(JSON.parse(await fsp.readFile(path.join(from, MANIFEST_FILE), 'utf8'))),
            });
        } catch (err) {
            out.push({ dir: from, error: (err as Error).message });
        }
    }
    return out;
}

/** Install from a folder, a tarball or GitHub URL, the contrib repository or the bundled examples. */
export async function installApps(
    showFolder: string,
    source: AppInstallSource,
    opts: InstallOptions = {},
): Promise<InstallResult> {
    const wanted = (id: string) => !opts.only || opts.only.includes(id);
    switch (source.kind) {
        case 'folder':
            return { installed: [await installFolder(showFolder, source.path, source, opts)], skipped: [] };
        case 'url':
            return installTarball(showFolder, await tarballUrlFor(source.url), source, opts);
        case 'contrib':
            return installTarball(showFolder, contribTarball(source.branch), source, opts);
        case 'examples': {
            const result: InstallResult = { installed: [], skipped: [] };
            for (const e of await exampleFolders()) {
                if (e.manifest && !wanted(e.manifest.id)) continue;
                try {
                    if (e.error) throw new Error(e.error);
                    // Each example records its own folder, so Update fetches just that one again.
                    result.installed.push(
                        await installFolder(showFolder, e.dir, { kind: 'folder', path: e.dir }, opts),
                    );
                } catch (err) {
                    result.skipped.push(`${path.basename(e.dir)}: ${(err as Error).message}`);
                }
            }
            return result;
        }
    }
}

/** What a source offers, without installing anything. */
export async function readCatalog(source: AppInstallSource): Promise<AppCatalogEntry[]> {
    const entry = (m: AppManifest): AppCatalogEntry => ({
        id: m.id,
        name: m.name,
        version: m.version,
        description: m.description,
        icon: m.icon,
        runtime: m.runtime,
        source,
    });
    switch (source.kind) {
        case 'folder': {
            const m = parseManifest(JSON.parse(await fsp.readFile(path.join(source.path, MANIFEST_FILE), 'utf8')));
            return [entry(m)];
        }
        case 'examples':
            return (await exampleFolders()).flatMap((e) => (e.manifest ? [entry(e.manifest)] : []));
        case 'url':
        case 'contrib': {
            const url = source.kind === 'url' ? await tarballUrlFor(source.url) : contribTarball(source.branch);
            return (await downloadPackage(url)).manifests.flatMap((m) => (m.manifest ? [entry(m.manifest)] : []));
        }
    }
}

/** A `.tar.gz` link as given, or the archive of a GitHub repository page (`/tree/<branch>` honored). */
export async function tarballUrlFor(url: string): Promise<string> {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:') throw new Error('app packages are downloaded over https only');
    if (/\.(tar\.gz|tgz)$/i.test(u.pathname)) return u.toString();
    if (u.hostname === 'github.com') {
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length >= 2) {
            const [owner, repoRaw] = parts;
            const repo = repoRaw.replace(/\.git$/, '');
            const branch = parts[2] === 'tree' && parts[3] ? parts.slice(3).join('/') : undefined;
            const archive = (b: string) => `https://github.com/${owner}/${repo}/archive/refs/heads/${b}.tar.gz`;
            if (branch) return archive(branch);
            // No branch in the link: the default is usually main, sometimes still master.
            for (const b of ['main', 'master']) {
                const head = await fetch(archive(b), {
                    method: 'HEAD',
                    redirect: 'follow',
                    signal: AbortSignal.timeout(20_000),
                });
                if (head.ok) return archive(b);
            }
            throw new Error(`${owner}/${repo} has neither a main nor a master branch`);
        }
    }
    throw new Error('give a .tar.gz link or a GitHub repository address');
}

async function recordSource(dest: string, source: AppInstallSource): Promise<void> {
    await fsp.writeFile(path.join(dest, SOURCE_FILE), JSON.stringify({ source, installedAt: Date.now() }, null, 2));
}

async function installFolder(
    showFolder: string,
    src: string,
    source: AppInstallSource,
    opts: InstallOptions,
): Promise<string> {
    const from = path.resolve(src);
    const manifest = parseManifest(JSON.parse(await fsp.readFile(path.join(from, MANIFEST_FILE), 'utf8')));
    const dest = path.join(appsDir(showFolder), manifest.id);
    if (path.resolve(from) === path.resolve(dest)) return manifest.id; // already in place
    await opts.beforeReplace?.(manifest.id);
    await replaceDir(dest, async (tmp) => {
        await fsp.cp(from, tmp, {
            recursive: true,
            // A development checkout may carry these; the package does not need them.
            filter: (p) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(path.relative(from, p)),
        });
        await recordSource(tmp, source);
    });
    return manifest.id;
}

interface PackageManifest {
    /** The directory in the archive, `.` at its top. */
    root: string;
    manifest?: AppManifest;
    error?: string;
}

/** A downloaded archive: its entries and every top-most directory holding a manifest, one app each. */
async function downloadPackage(url: string): Promise<{ entries: TarEntry[]; manifests: PackageManifest[] }> {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
    const gz = Buffer.from(await res.arrayBuffer());
    if (gz.length > MAX_DOWNLOAD) throw new Error('package is larger than 64 MB');
    const tar = gz[0] === 0x1f && gz[1] === 0x8b ? gunzipSync(gz, { maxOutputLength: MAX_EXTRACTED }) : gz;

    const entries = [...readTar(tar)];
    const files = entries.filter((e) => e.type === 'file' && path.posix.basename(e.path) === MANIFEST_FILE);
    if (files.length === 0) throw new Error(`no ${MANIFEST_FILE} in the package`);
    const manifests: PackageManifest[] = [];
    for (const m of files) {
        const root = path.posix.dirname(m.path);
        // Manifests nested inside another app's tree belong to that app's files, not to us.
        if (files.some((o) => o !== m && `${root}/`.startsWith(`${path.posix.dirname(o.path)}/`))) continue;
        try {
            manifests.push({ root, manifest: parseManifest(JSON.parse(m.data.toString('utf8'))) });
        } catch (err) {
            manifests.push({ root, error: (err as Error).message });
        }
    }
    return { entries, manifests };
}

async function installTarball(
    showFolder: string,
    url: string,
    source: AppInstallSource,
    opts: InstallOptions,
): Promise<InstallResult> {
    const { entries, manifests } = await downloadPackage(url);
    const installed: string[] = [];
    const skipped: string[] = [];
    for (const m of manifests) {
        const { root } = m;
        if (!m.manifest) {
            skipped.push(`${root}: ${m.error}`);
            continue;
        }
        const id = m.manifest.id;
        if (opts.only && !opts.only.includes(id)) continue;
        const prefix = root === '.' ? '' : `${root}/`;
        const dest = path.join(appsDir(showFolder), id);
        await opts.beforeReplace?.(id);
        await replaceDir(dest, async (tmp) => {
            let total = 0;
            for (const e of entries) {
                if (!e.path.startsWith(prefix) || e.path === root) continue;
                const rel = e.path.slice(prefix.length);
                if (rel === '' || rel.split('/').includes('..')) continue;
                const target = path.join(tmp, ...rel.split('/'));
                if (e.type === 'dir') {
                    await fsp.mkdir(target, { recursive: true });
                } else {
                    if (e.data.length > MAX_FILE) throw new Error(`${rel} is larger than 32 MB`);
                    total += e.data.length;
                    if (total > MAX_EXTRACTED) throw new Error('package unpacks to more than 256 MB');
                    await fsp.mkdir(path.dirname(target), { recursive: true });
                    await fsp.writeFile(target, e.data, { mode: e.mode & 0o111 ? 0o755 : 0o644 });
                }
            }
            await recordSource(tmp, source);
        });
        installed.push(id);
    }
    return { installed, skipped };
}

/** Build the new contents beside the target, then swap, so a failed install leaves the old app. */
async function replaceDir(dest: string, fill: (tmp: string) => Promise<void>): Promise<void> {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.installing`;
    const old = `${dest}.previous`;
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.rm(old, { recursive: true, force: true });
    try {
        await fill(tmp);
        try {
            await fsp.rename(dest, old);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        await fsp.rename(tmp, dest);
        await fsp.rm(old, { recursive: true, force: true });
    } catch (err) {
        await fsp.rm(tmp, { recursive: true, force: true });
        throw err;
    }
}

export async function uninstallApp(showFolder: string, appId: string): Promise<void> {
    await fsp.rm(path.join(appsDir(showFolder), appId), { recursive: true, force: true });
}
