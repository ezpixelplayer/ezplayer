import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { KnownController, PlaybackSettings } from '@ezplayer/ezplayer-core';

// Controller reads resolve when a test says so, and never touch the network.
const probe = vi.hoisted(() => ({
    pending: [] as ((result: { success: boolean; error?: string; report?: unknown; noWebService?: boolean }) => void)[],
    options: [] as ({ expectController?: boolean } | undefined)[],
}));

vi.mock('@ezplayer/epp-controllers', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@ezplayer/epp-controllers')>();
    return {
        ...actual,
        probeController: vi.fn((_ip: string, _proxy: string | undefined, opts?: { expectController?: boolean }) => {
            probe.options.push(opts);
            return new Promise((resolve) => probe.pending.push(resolve));
        }),
    };
});

const {
    cancelQueuedAutomaticReads,
    dispatchControllerCommand,
    setControllerDataHold,
    getControllerOpsState,
    hasRunningControllerOps,
    loadControllerRecords,
    resetControllerOps,
    setContentSource,
    setKnownControllers,
} = await import('./controller-ops.js');

/** Start a status read against a never-scanned address; returns its settle promise. */
function startRead(address: string): Promise<unknown> {
    return dispatchControllerCommand({ cmd: 'status', id: `${address}|direct`, address, depth: 'full' }, 'lan').catch(
        (e: Error) => e,
    );
}

/** Start a status read the player asked for itself. */
function startAutomaticRead(address: string): Promise<unknown> {
    return dispatchControllerCommand({ cmd: 'status', id: `${address}|direct`, address, depth: 'full' }, 'auto').catch(
        (e: Error) => e,
    );
}

/** Settle the oldest pending read, once the probe has been called (it starts
 *  after the op takes its slot, a microtask after the command). */
async function settleRead(result: { success: boolean; error?: string; noWebService?: boolean }): Promise<void> {
    await vi.waitFor(() => expect(probe.pending.length).toBeGreaterThan(0));
    probe.pending.shift()!(result);
}

/** Wait until the probe for the latest read has been called. */
const probeCalled = (count: number) => vi.waitFor(() => expect(probe.options.length).toBeGreaterThanOrEqual(count));

const opsFor = (target: string) => Object.values(getControllerOpsState().operations).filter((o) => o.target === target);

beforeEach(() => {
    probe.pending.length = 0;
    probe.options.length = 0;
    setKnownControllers([]);
    resetControllerOps();
});

describe('dismiss', () => {
    it('removes a failed operation from the shared state', async () => {
        const done = startRead('10.9.0.1');
        await settleRead({ success: false, error: 'boom' });
        await done;
        const [failed] = opsFor('10.9.0.1|direct');
        expect(failed).toMatchObject({ status: 'error', error: 'boom' });

        await dispatchControllerCommand({ cmd: 'dismiss', opId: failed.id }, 'lan');
        expect(opsFor('10.9.0.1|direct')).toEqual([]);
        // Another client dismissing the same failure is not an error.
        await expect(dispatchControllerCommand({ cmd: 'dismiss', opId: failed.id }, 'cloud')).resolves.toBeUndefined();
    });

    it('refuses to dismiss an operation that is still running', async () => {
        const done = startRead('10.9.0.2');
        const [running] = opsFor('10.9.0.2|direct');
        await expect(dispatchControllerCommand({ cmd: 'dismiss', opId: running.id }, 'lan')).rejects.toThrow(
            /has not finished/,
        );
        await settleRead({ success: false, error: 'late' });
        await done;
    });
});

describe('reset', () => {
    it('tracks whether any controller operation is running', async () => {
        expect(hasRunningControllerOps()).toBe(false);
        const done = startRead('10.9.0.3');
        expect(hasRunningControllerOps()).toBe(true);
        await settleRead({ success: false, error: 'x' });
        await done;
        expect(hasRunningControllerOps()).toBe(false);
    });

    it('clears devices and finished operations but lets running ones finish', async () => {
        const first = startRead('10.9.0.4');
        await settleRead({ success: false, error: 'old failure' });
        await first;
        const second = startRead('10.9.0.5');

        resetControllerOps();

        const state = getControllerOpsState();
        expect(state.devices).toEqual({});
        expect(opsFor('10.9.0.4|direct')).toEqual([]);
        expect(opsFor('10.9.0.5|direct')).toMatchObject([{ status: 'running' }]);

        await settleRead({ success: false, error: 'finished after reset' });
        await second;
        expect(opsFor('10.9.0.5|direct')).toMatchObject([{ status: 'error', error: 'finished after reset' }]);
    });
});

describe('history per controller', () => {
    it('keeps only the latest result of a kind for each controller', async () => {
        for (const error of ['first', 'second']) {
            const done = startRead('10.9.0.6');
            await settleRead({ success: false, error });
            await done;
        }
        const other = startRead('10.9.0.7');
        await settleRead({ success: false, error: 'other controller' });
        await other;

        expect(opsFor('10.9.0.6|direct')).toMatchObject([{ status: 'error', error: 'second' }]);
        expect(opsFor('10.9.0.7|direct')).toMatchObject([{ status: 'error', error: 'other controller' }]);
    });

    it('lets a newer successful read replace an older failure', async () => {
        const failed = startRead('10.9.0.8');
        await settleRead({ success: false, error: 'timed out' });
        await failed;
        const ok = startRead('10.9.0.8');
        // An ordinary host finishes as done, which is enough to replace the failure.
        await settleRead({ success: false, noWebService: true, error: 'no web service' });
        await ok;
        expect(opsFor('10.9.0.8|direct')).toMatchObject([{ status: 'done' }]);
    });
});

describe('ping answers but no web service', () => {
    it('is not a failure when nothing says a controller is at the address', async () => {
        const done = startRead('10.9.0.9');
        await probeCalled(1);
        expect(probe.options.at(-1)?.expectController).toBe(false);
        await settleRead({ success: false, noWebService: true, error: '10.9.0.9 answers ping but nothing answers' });
        await done;
        expect(opsFor('10.9.0.9|direct')).toMatchObject([{ status: 'done' }]);
        expect(getControllerOpsState().devices['10.9.0.9|direct']).toMatchObject({
            error: '10.9.0.9 answers ping but nothing answers',
        });
    });

    it('expects a controller where xLights names one at the address', async () => {
        setKnownControllers([
            { name: 'Tree', address: '10.9.0.10', vendor: 'Falcon', model: 'F16V4', active: true, source: 'xlights' },
        ]);
        const done = startRead('10.9.0.10');
        await probeCalled(1);
        expect(probe.options.at(-1)?.expectController).toBe(true);
        await settleRead({ success: false, error: 'web service did not answer within 30 s' });
        await done;
        expect(opsFor('10.9.0.10|direct')).toMatchObject([{ status: 'error' }]);
    });
});

describe('queue', () => {
    const statusOf = (n: number) => opsFor(`10.9.1.${n}|direct`)[0]?.status;

    it('runs eight reads at a time and queues the rest', async () => {
        const done = Array.from({ length: 10 }, (_, i) => startRead(`10.9.1.${i}`));
        expect(Array.from({ length: 10 }, (_, i) => statusOf(i))).toEqual([
            ...Array<string>(8).fill('running'),
            'queued',
            'queued',
        ]);
        await vi.waitFor(() => expect(probe.pending.length).toBe(8));

        // A read finishing hands its slot to the oldest queued read.
        await settleRead({ success: false, error: 'first done' });
        await vi.waitFor(() => expect(statusOf(8)).toBe('running'));
        expect(statusOf(9)).toBe('queued');

        for (let i = 0; i < 9; i++) await settleRead({ success: false, error: 'done' });
        await Promise.all(done);
        expect(hasRunningControllerOps()).toBe(false);
    });

    it('drops queued reads on reset and on cancel, without starting them', async () => {
        const done = Array.from({ length: 10 }, (_, i) => startRead(`10.9.1.${i}`));
        const queued = opsFor('10.9.1.9|direct')[0];
        expect(queued.status).toBe('queued');
        await dispatchControllerCommand({ cmd: 'cancel', opId: queued.id }, 'lan');
        expect(opsFor('10.9.1.9|direct')).toMatchObject([{ status: 'cancelled' }]);

        resetControllerOps();
        expect(opsFor('10.9.1.8|direct')).toEqual([]);
        expect(hasRunningControllerOps()).toBe(true); // the eight running ones finish

        for (let i = 0; i < 8; i++) await settleRead({ success: false, error: 'done' });
        await Promise.all(done);
        // The cancelled and reset reads never reached the controller.
        expect(probe.options.length).toBe(8);
        expect(hasRunningControllerOps()).toBe(false);
    });
});

describe('a distribution that cannot start', () => {
    // Nothing to send is an ordinary outcome: it arrives as an empty report
    // with a note, not as an error.
    const distribute = (checkOnly = false) =>
        dispatchControllerCommand({ cmd: 'distribute', ...(checkOnly ? { checkOnly: true } : {}) }, 'lan');
    const distributeOps = () =>
        Object.values(getControllerOpsState().operations).filter((o) => o.kind === 'distribute');
    const lastReport = () => getControllerOpsState().contentDist?.lastReport;

    it('reports having no show rather than throwing', async () => {
        await expect(distribute()).resolves.toBeUndefined();
        expect(distributeOps().map((o) => o.status)).toEqual(['done']);
        expect(distributeOps()[0].error).toBeUndefined();
        expect(lastReport()?.note).toMatch(/No show is open/);
        expect(lastReport()?.targets).toEqual([]);
        expect(lastReport()?.totals.planned).toBe(0);
    });

    it('reports an empty show rather than throwing', async () => {
        setContentSource(() => ({ sequences: [], idle: true }));
        await expect(distribute(true)).resolves.toBeUndefined();
        expect(distributeOps().map((o) => o.status)).toEqual(['done']);
        // No layout and no scan: the note says there is nobody to send to.
        expect(lastReport()?.note).toMatch(/No controllers are known yet/);
        // A check says so, so the dialog it opens reads as a check.
        expect(lastReport()?.checkOnly).toBe(true);
    });

    it('says when no card player is there to take a schedule', async () => {
        setContentSource(() => ({ sequences: [], idle: true }));
        await expect(
            dispatchControllerCommand({ cmd: 'distribute', scheduleOnly: true }, 'lan'),
        ).resolves.toBeUndefined();
        expect(distributeOps().map((o) => o.status)).toEqual(['done']);
        expect(lastReport()?.note).toMatch(/No controller in this show is a Player that runs from its own card/);
    });

    it('keeps the last real report when an automatic look finds nothing to do', async () => {
        // An automatic run with nothing to do leaves the last real report alone.
        await expect(distribute()).resolves.toBeUndefined();
        const first = lastReport();
        expect(first?.note).toBeTruthy();
        await expect(dispatchControllerCommand({ cmd: 'distribute' }, 'auto')).resolves.toBeUndefined();
        expect(lastReport()).toEqual(first);
    });
});

describe('automatic reads', () => {
    it('drops the queued ones when playback starts, keeping the running ones', async () => {
        const done = Array.from({ length: 10 }, (_, i) => startAutomaticRead(`10.9.2.${i}`));
        await vi.waitFor(() => expect(probe.pending.length).toBe(8));

        // Eight are with the controllers already; the last two never start.
        expect(cancelQueuedAutomaticReads()).toBe(2);
        expect(opsFor('10.9.2.8|direct')).toMatchObject([{ status: 'cancelled' }]);
        expect(opsFor('10.9.2.9|direct')).toMatchObject([{ status: 'cancelled' }]);
        expect(opsFor('10.9.2.0|direct')).toMatchObject([{ status: 'running' }]);

        for (let i = 0; i < 8; i++) await settleRead({ success: false, error: 'done' });
        await Promise.all(done);
        expect(probe.options.length).toBe(8);
        expect(hasRunningControllerOps()).toBe(false);
    });

    it('does not count as a reason to refuse what the user asked for', async () => {
        const auto = Array.from({ length: 2 }, (_, i) => startAutomaticRead(`10.9.5.${i}`));
        await vi.waitFor(() => expect(probe.pending.length).toBe(2));

        // Running automatic reads: a reload the user asked for goes ahead.
        expect(hasRunningControllerOps()).toBe(true);
        expect(hasRunningControllerOps({ ignoreAutomatic: true })).toBe(false);

        // A read the user asked for still holds it off.
        const user = startRead('10.9.5.9');
        await vi.waitFor(() => expect(probe.pending.length).toBe(3));
        expect(hasRunningControllerOps({ ignoreAutomatic: true })).toBe(true);

        for (let i = 0; i < 3; i++) await settleRead({ success: false, error: 'done' });
        await Promise.all([...auto, user]);
        expect(hasRunningControllerOps()).toBe(false);
    });

    it('leaves a read the user asked for queued', async () => {
        const auto = Array.from({ length: 8 }, (_, i) => startAutomaticRead(`10.9.3.${i}`));
        await vi.waitFor(() => expect(probe.pending.length).toBe(8));
        const mine = startRead('10.9.3.9');
        expect(opsFor('10.9.3.9|direct')).toMatchObject([{ status: 'queued' }]);

        expect(cancelQueuedAutomaticReads()).toBe(0);
        expect(opsFor('10.9.3.9|direct')).toMatchObject([{ status: 'queued' }]);

        for (let i = 0; i < 9; i++) await settleRead({ success: false, error: 'done' });
        await Promise.all([...auto, mine]);
    });
});

describe('a record edit', () => {
    it('re-judges the mode at once and reads the controller again', async () => {
        await loadControllerRecords(await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-')));
        setKnownControllers([
            {
                name: 'K',
                address: '10.0.0.9',
                active: true,
                enableState: 'enabled',
                vendor: 'KulpLights',
                source: 'xlights',
            },
        ]);
        const read = startRead('10.0.0.9');
        await vi.waitFor(() => expect(probe.pending.length).toBeGreaterThan(0));
        // An FPP in player mode is taking the show's data, as the layout wants.
        probe.pending.shift()!({ success: true, report: { ip: '10.0.0.9', driverType: 'FPP', mode: 'player' } });
        await read;
        const id = '10.0.0.9|direct';
        expect(getControllerOpsState().devices[id].modeDrift).toBeUndefined();

        await dispatchControllerCommand({ cmd: 'record', name: 'K', patch: { active: 'remote' } }, 'lan');
        expect(getControllerOpsState().devices[id].modeDrift).toMatch(/as a remote, but it reports "player"/);
        // The device is read again, as the player does on its own.
        await probeCalled(2);
        expect(opsFor(id).some((o) => o.kind === 'status' && o.origin === 'auto')).toBe(true);
    });
});

describe('a read that ends after a distribution', () => {
    it('keeps the content status the distribution left on the row', async () => {
        // In the show as a remote: only a host the show sends to carries a content status.
        await loadControllerRecords(await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-')));
        setKnownControllers([
            { name: 'R', address: '10.0.0.5', active: true, enableState: 'enabled', role: 'remote', source: 'xlights' },
        ]);
        const id = '10.0.0.5|direct';
        const read = startRead('10.0.0.5');
        await vi.waitFor(() => expect(probe.pending.length).toBeGreaterThan(0));

        // While the controller is still being read, a distribution finishes and
        // records what the device now holds.
        const state = getControllerOpsState();
        const contentStatus = {
            checkedAt: new Date().toISOString(),
            current: 1,
            missing: 0,
            missingBytes: 0,
            failed: 0,
        };
        state.devices[id] = { ...state.devices[id], contentStatus };

        probe.pending.shift()!({ success: true, report: { ip: '10.0.0.5', driverType: 'FPP', mode: 'remote' } });
        await read;
        expect(state.devices[id]).toMatchObject({ driverType: 'FPP', contentStatus });
    });
});

describe('the send-from address on a record', () => {
    it("sits beside the layout's, and an empty one clears it", async () => {
        await loadControllerRecords(await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-')));
        setKnownControllers([
            {
                name: 'K',
                address: '10.0.0.9',
                active: true,
                enableState: 'enabled',
                forceLocalIP: '10.0.0.42',
                source: 'xlights',
            },
        ]);
        await dispatchControllerCommand({ cmd: 'record', name: 'K', patch: { forceLocalIP: ' 10.0.0.7 ' } }, 'lan');
        expect(getControllerOpsState().known?.[0]).toMatchObject({
            forceLocalIP: '10.0.0.42',
            forceLocalIPOverride: '10.0.0.7',
        });
        await dispatchControllerCommand({ cmd: 'record', name: 'K', patch: { forceLocalIP: '' } }, 'lan');
        expect(getControllerOpsState().known?.[0].forceLocalIPOverride).toBeUndefined();
        expect(getControllerOpsState().known?.[0].forceLocalIP).toBe('10.0.0.42');
    });
});

describe('holding data while a controller is read', () => {
    /** Records hold/release pairs the way the playback worker would see them. */
    function recordHolds() {
        const events: string[] = [];
        setControllerDataHold((address: string) => {
            events.push(`hold ${address}`);
            return () => events.push(`release ${address}`);
        });
        return events;
    }

    afterEach(() => {
        // Leave the hook inert for the other suites.
        setControllerDataHold(() => undefined);
    });

    it('holds for the read and releases after it', async () => {
        const events = recordHolds();
        const done = startRead('10.9.4.1');
        await probeCalled(1);
        expect(events).toEqual(['hold 10.9.4.1']);

        await settleRead({ success: true });
        await done;
        expect(events).toEqual(['hold 10.9.4.1', 'release 10.9.4.1']);
    });

    it('releases when the read fails', async () => {
        const events = recordHolds();
        const done = startRead('10.9.4.2');
        await probeCalled(1);
        await settleRead({ success: false, error: 'refused' });
        await done;
        expect(events).toEqual(['hold 10.9.4.2', 'release 10.9.4.2']);
    });

    it('holds only the controller being read', async () => {
        const events = recordHolds();
        const a = startRead('10.9.4.3');
        const b = startRead('10.9.4.4');
        await probeCalled(2);
        expect(events).toEqual(['hold 10.9.4.3', 'hold 10.9.4.4']);

        await settleRead({ success: true });
        await settleRead({ success: true });
        await Promise.all([a, b]);
        expect(events.filter((e) => e.startsWith('release')).sort()).toEqual(['release 10.9.4.3', 'release 10.9.4.4']);
    });
});

describe('holding data under every name a controller goes by', () => {
    afterEach(() => {
        setControllerDataHold(() => undefined);
    });

    it('also holds the address xLights gives a controller it names by hostname', async () => {
        const events: string[] = [];
        setControllerDataHold((address: string) => {
            events.push(`hold ${address}`);
            return () => events.push(`release ${address}`);
        });
        setKnownControllers([
            { name: 'K', address: 'f48.local', active: true, enableState: 'enabled', source: 'xlights' },
        ]);

        // The first read learns the hostname...
        const first = startRead('10.9.4.5');
        await probeCalled(1);
        expect(events).toEqual(['hold 10.9.4.5']);
        await settleRead({
            success: true,
            report: { ip: '10.9.4.5', driverType: 'Falcon', hostname: 'f48.local' },
        } as never);
        await first;

        // ...so the next one holds the show's name for the device too.
        const second = startRead('10.9.4.5');
        await probeCalled(2);
        expect(events.slice(2)).toEqual(['hold 10.9.4.5', 'hold f48.local']);
        await settleRead({ success: true, report: { ip: '10.9.4.5', driverType: 'Falcon' } } as never);
        await second;
        expect(events.slice(4).sort()).toEqual(['release 10.9.4.5', 'release f48.local']);
    });
});

describe('the port-settings choice on a record', () => {
    it("sits beside the layout's flag, and an empty one clears it", async () => {
        await loadControllerRecords(await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-')));
        setKnownControllers([
            {
                name: 'K',
                address: '10.0.0.9',
                active: true,
                enableState: 'enabled',
                fullxLightsControl: true,
                source: 'xlights',
            },
        ]);
        await dispatchControllerCommand({ cmd: 'record', name: 'K', patch: { portSettings: 'controller' } }, 'lan');
        expect(getControllerOpsState().known?.[0]).toMatchObject({
            fullxLightsControl: true,
            portSettingsOverride: 'controller',
        });
        await dispatchControllerCommand({ cmd: 'record', name: 'K', patch: { portSettings: '' } }, 'lan');
        expect(getControllerOpsState().known?.[0].portSettingsOverride).toBeUndefined();
        expect(getControllerOpsState().known?.[0].fullxLightsControl).toBe(true);
    });
});

describe('a record read back from its file', () => {
    it('keeps the port-settings and card choices across a restart', async () => {
        const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-'));
        await loadControllerRecords(dir);
        setKnownControllers([
            {
                name: 'K',
                address: '10.0.0.41',
                active: true,
                enableState: 'enabled',
                vendor: 'HinksPix',
                source: 'xlights',
            },
        ]);
        await dispatchControllerCommand(
            {
                cmd: 'record',
                name: 'K',
                patch: { portSettings: 'controller', cardSchedule: 'always', cardFolder: ' D:\\ ' },
            },
            'lan',
        );
        const saved = { portSettingsOverride: 'controller', cardSchedule: 'always', cardFolder: 'D:\\' };
        expect(getControllerOpsState().known?.[0]).toMatchObject(saved);
        // The same folder opened again, as at the next start.
        await loadControllerRecords(dir);
        expect(getControllerOpsState().known?.[0]).toMatchObject(saved);
    });
});

describe('what a reconfigure does with the settings a model leaves unset', () => {
    const tree: KnownController = {
        name: 'K',
        address: '10.0.0.21',
        active: true,
        enableState: 'enabled',
        defaultBrightness: 40,
        defaultGamma: 2.2,
        modelIntents: [{ name: 'Tree', controllerPort: 1, protocol: 'ws2811', startChannel: 1, nodeCount: 50 }],
        source: 'xlights',
    };

    /** Reconfigures the strings of a controller and returns the port config the driver was handed. */
    async function reconfigure(
        known: KnownController,
        settings: Partial<PlaybackSettings>,
        fullControl?: boolean,
    ): Promise<{ brightness?: number; gamma?: number; colorOrder?: string }[]> {
        await loadControllerRecords(await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-ops-')));
        setKnownControllers([known]);
        setContentSource(() => ({ sequences: [], settings: settings as PlaybackSettings, idle: true }));
        const id = '10.0.0.21|direct';
        const read = startRead('10.0.0.21');
        await settleRead({ success: true, report: { ip: '10.0.0.21', driverType: 'Falcon' } } as never);
        await read;
        const written: unknown[] = [];
        const driver = {
            supportsPlayerMode: false,
            setOutputs: async (ports: unknown) => {
                written.push(ports);
                return { success: true };
            },
            applyConfig: async () => ({ success: true }),
        };
        const upload = dispatchControllerCommand(
            { cmd: 'upload', id, scope: 'strings', ...(fullControl !== undefined ? { fullControl } : {}) },
            'lan',
        );
        await vi.waitFor(() => expect(probe.pending.length).toBeGreaterThan(0));
        probe.pending.shift()!({ success: true, driver, report: { ip: '10.0.0.21', driverType: 'Falcon' } } as never);
        // The read-back after the write is not what is under test.
        await vi.waitFor(() => expect(probe.pending.length).toBeGreaterThan(0));
        probe.pending.shift()!({ success: false, error: 'not read back' });
        await upload;
        return written[0] as { brightness?: number; gamma?: number; colorOrder?: string }[];
    }

    it("stamps the controller's defaults when xLights has Full xLights Control on", async () => {
        const ports = await reconfigure({ ...tree, fullxLightsControl: true }, {});
        expect(ports[0]).toMatchObject({ brightness: 40, gamma: 2.2, colorOrder: 'RGB' });
    });

    it('leaves them alone when the flag is off', async () => {
        const ports = await reconfigure(tree, {});
        expect(ports[0].brightness).toBeUndefined();
        expect(ports[0].colorOrder).toBeUndefined();
    });

    it('lets the record and the player setting overrule the flag', async () => {
        const kept = await reconfigure({ ...tree, fullxLightsControl: true, portSettingsOverride: 'controller' }, {});
        expect(kept[0].brightness).toBeUndefined();
        const stamped = await reconfigure(tree, { managePortSettings: 'all' });
        expect(stamped[0].brightness).toBe(40);
        const none = await reconfigure({ ...tree, fullxLightsControl: true }, { managePortSettings: 'none' });
        expect(none[0].brightness).toBeUndefined();
    });

    it('lets the request itself say', async () => {
        const kept = await reconfigure({ ...tree, fullxLightsControl: true }, {}, false);
        expect(kept[0].brightness).toBeUndefined();
        const stamped = await reconfigure(tree, {}, true);
        expect(stamped[0].brightness).toBe(40);
    });
});

describe('stampPlayerWired', () => {
    it('says "no nulls, forward" for strings the player wires and leaves the others unsaid', async () => {
        const { stampPlayerWired } = await import('./controller-ops');
        const intent = (name: string, playerWired?: boolean) => ({
            name,
            controllerPort: 1,
            protocol: 'ws2811',
            startChannel: 1,
            nodeCount: 5,
            ...(playerWired ? { playerWired } : {}),
        });
        interface S {
            models: { name: string }[];
            nullPixels?: number;
            endNullPixels?: number;
            reverse?: boolean;
            zigZag?: number;
            isDummy?: boolean;
        }
        const vs = (...names: string[]): S => ({ models: names.map((name) => ({ name })) });
        const ports: (S & { virtualStrings?: S[] })[] = [
            { ...vs(), virtualStrings: [vs('A', 'B'), vs('B')] },
            { ...vs(), virtualStrings: [vs('X'), { ...vs('A'), nullPixels: 2 }] },
            { ...vs('B') },
        ];
        stampPlayerWired(ports, [intent('A', true), intent('B', true), intent('X')]);
        expect(ports[0].virtualStrings!.map((s) => [s.nullPixels, s.endNullPixels, s.reverse])).toEqual([
            [0, 0, false],
            [0, 0, false],
        ]);
        expect(ports[0]).toMatchObject({ nullPixels: 0, endNullPixels: 0, reverse: false, zigZag: 0 });
        expect(ports[0].virtualStrings![0].zigZag).toBe(0);
        // X is as xLights has it: nothing said, so the controller keeps its own.  What is said stays.
        expect(ports[1].virtualStrings![0].nullPixels).toBeUndefined();
        expect(ports[1].virtualStrings![0].zigZag).toBeUndefined();
        expect(ports[1].virtualStrings![1]).toMatchObject({ nullPixels: 2, endNullPixels: 0, reverse: false });
        expect(ports[1].nullPixels).toBeUndefined();
        expect(ports[2]).toMatchObject({ nullPixels: 0, reverse: false });
    });
});
