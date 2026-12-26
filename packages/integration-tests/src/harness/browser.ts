/** A browser on the player's web UI, in a time zone of the test's choosing. */

import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { electronBinary } from './ezplayer-proc.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface ProbeOptions {
    url: string;
    /** IANA zone the browser runs in, as on a visitor's machine set to it. */
    timeZone?: string;
    /** Wait until this selector matches (or give up after 45 s) before running the script. */
    waitFor?: string;
    /** Page script: an expression whose value is returned (JSON-cloneable). */
    script: string;
    /** Save a PNG of the page here. */
    screenshot?: string;
}

export interface ProbeResult<T> {
    /** The zone the page saw. */
    zone: string;
    /** Whether `waitFor` matched. */
    found: boolean;
    value: T;
}

/** Load a page in a fresh browser window, run `script` in it, and return its value. */
export async function probePage<T>(opts: ProbeOptions): Promise<ProbeResult<T>> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-probe-'));
    const scriptFile = path.join(dir, 'script.js');
    const outFile = path.join(dir, 'out.json');
    await fsp.writeFile(scriptFile, opts.script);
    try {
        const child = spawn(
            electronBinary(),
            [
                ...(process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : []),
                path.join(here, 'browser-probe.cjs'),
                `--user-data-dir=${path.join(dir, 'udd')}`,
            ],
            {
                stdio: 'ignore',
                env: {
                    ...process.env,
                    EZP_PROBE_URL: opts.url,
                    EZP_PROBE_SCRIPT: scriptFile,
                    EZP_PROBE_OUT: outFile,
                    EZP_PROBE_WAIT_FOR: opts.waitFor ?? '',
                    EZP_PROBE_SHOT: opts.screenshot ?? '',
                    ...(opts.timeZone ? { TZ: opts.timeZone } : {}),
                },
            },
        );
        const timer = setTimeout(() => child.kill(), 80_000);
        await new Promise<void>((resolve) => child.once('exit', () => resolve()));
        clearTimeout(timer);
        const out = JSON.parse(await fsp.readFile(outFile, 'utf8')) as ProbeResult<T> & { error?: string };
        if (out.error) throw new Error(`page probe failed: ${out.error}`);
        return out;
    } finally {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}
