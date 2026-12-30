import { describe, it, expect } from 'vitest';
import {
    reconcileControllers,
    reconcilePorts,
    reconcileSerialPorts,
    hasExtraConfig,
    hasPortDrift,
    portDriftSeverity,
    reconcileInputs,
    dropUnusedTrailingOutputs,
    growOutputs,
    overlayHealth,
    healthNeedsAttention,
    applyOverrides,
    ipInCidr,
    findOffNetworkControllers,
    intendedPortSettings,
    portSettingsDrift,
} from '../src/util/controllerReconcile';
import {
    contentRoleOf,
    effectiveForceLocalIP,
    managesPortSettings,
    portSettingsCheck,
} from '../src/types/ControllerOps';
import type {
    KnownController,
    DiscoveredController,
    EzpControllerRecord,
    ControllerGridRow,
    ControllerNetwork,
} from '../src/types/ControllerOps';

const now = '2026-01-01T00:00:00.000Z';

/** Minimal scanned device. */
function dev(partial: Partial<DiscoveredController> & { ip: string }): DiscoveredController {
    return {
        id: `${partial.ip}|direct`,
        source: { via: 'direct' },
        seenAt: now,
        ...partial,
    };
}

function known(partial: Partial<KnownController> & { name: string }): KnownController {
    return { source: 'xlights', ...partial };
}

describe('reconcileControllers', () => {
    it('marks a known record present when its IP address matches a scan', () => {
        const rows = reconcileControllers(
            [known({ name: 'Roof', address: '192.168.1.50', model: 'F48V4' })],
            [dev({ ip: '192.168.1.50', driverType: 'Falcon', model: 'F48V4' })],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].state).toBe('present');
        expect(rows[0].name).toBe('Roof');
        expect(rows[0].device?.ip).toBe('192.168.1.50');
    });

    it('matches by hostname when the address is a host, not an IP', () => {
        const rows = reconcileControllers(
            [known({ name: 'Arch', address: 'arch-lab' })],
            [dev({ ip: '192.168.1.51', hostname: 'Arch-Lab' })], // case-insensitive
        );
        expect(rows[0].state).toBe('present');
        expect(rows[0].device?.ip).toBe('192.168.1.51');
    });

    it('marks a known record absent when nothing on the network matches', () => {
        const rows = reconcileControllers(
            [known({ name: 'Garage', address: '192.168.1.99' })],
            [dev({ ip: '192.168.1.50' })],
        );
        expect(rows[0].state).toBe('absent');
        expect(rows[0].device).toBeUndefined();
    });

    it('carries the layout protocol, which is how a player-only entry is known', () => {
        // "Player Only" is the protocol xLights writes for a box that plays
        // its own copy; without it on the row, nothing downstream can tell
        // that entry from an ordinary xLights-Only remote.
        const rows = reconcileControllers(
            [known({ name: 'fpp4-lab', address: '192.168.1.23', protocol: 'Player Only', enableState: 'xlightsOnly' })],
            [],
        );
        expect(rows[0].protocol).toBe('Player Only');
        expect(contentRoleOf(rows[0])).toBe('player');
    });

    it('marks a record with no address absent (unjoinable)', () => {
        const rows = reconcileControllers([known({ name: 'Planned' })], [dev({ ip: '192.168.1.50' })]);
        const planned = rows.find((r) => r.name === 'Planned');
        expect(planned?.state).toBe('absent');
    });

    it('emits an unregistered ghost for a scanned device matching no record', () => {
        const rows = reconcileControllers([], [dev({ ip: '192.168.1.77', driverType: 'WLED', model: 'QuinLED' })]);
        expect(rows).toHaveLength(1);
        expect(rows[0].state).toBe('unregistered');
        expect(rows[0].name).toBeUndefined();
        expect(rows[0].key).toContain('192.168.1.77');
        expect(rows[0].model).toBe('QuinLED');
    });

    it('absorbs a same-IP proxy duplicate into the one present record (no phantom ghost)', () => {
        const direct: DiscoveredController = dev({ ip: '192.168.1.50' });
        const viaProxy: DiscoveredController = {
            id: '192.168.1.50|via:10.0.0.1',
            ip: '192.168.1.50',
            source: { via: 'fpp-proxy', proxy: '10.0.0.1' },
            seenAt: now,
        };
        const rows = reconcileControllers([known({ name: 'Roof', address: '192.168.1.50' })], [direct, viaProxy]);
        expect(rows.filter((r) => r.state === 'unregistered')).toHaveLength(0);
        expect(rows.filter((r) => r.state === 'present')).toHaveLength(1);
    });

    it('produces the full mixed set: present + absent + unregistered', () => {
        const rows = reconcileControllers(
            [known({ name: 'Roof', address: '192.168.1.50' }), known({ name: 'Garage', address: '192.168.1.99' })],
            [dev({ ip: '192.168.1.50' }), dev({ ip: '192.168.1.200' })],
        );
        const byState = (s: string) => rows.filter((r) => r.state === s).length;
        expect(byState('present')).toBe(1);
        expect(byState('absent')).toBe(1);
        expect(byState('unregistered')).toBe(1);
    });
});

describe('reconcilePorts', () => {
    it('ok when intended and actual pixel counts match on a port', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Tree'], pixels: 50 }],
            [{ port: 1, model: 'Tree', pixels: 50 }],
        );
        expect(rows).toEqual([
            {
                port: 1,
                intendedModels: ['Tree'],
                intendedPixels: 50,
                actualModel: 'Tree',
                actualModels: ['Tree'],
                missingModels: [],
                extraModels: [],
                actualPixels: 50,
                actualChannels: 150,
                drift: 'ok',
                severity: 'ok',
            },
        ]);
    });

    it('compares multi-model ports as sets: order-insensitive, case-preserving', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Arch', 'Tree'], modelLabels: ['Arch [A]', 'Tree [B]'], pixels: 80 }],
            [{ port: 1, models: ['tree', 'Arch'], pixels: 80 }],
        );
        expect(rows[0].drift).toBe('ok');
        expect(rows[0].intendedModelLabels).toEqual(['Arch [A]', 'Tree [B]']);
        expect(rows[0].actualModels).toEqual(['tree', 'Arch']);
        expect(rows[0].actualModel).toBe('tree + Arch'); // joined back-compat display
        expect(rows[0].missingModels).toEqual([]);
        expect(rows[0].extraModels).toEqual([]);
    });

    it('reports per-model set drift: missing on the device, extra on the device', () => {
        const rows = reconcilePorts(
            [{ port: 2, models: ['Tree', 'Star'], pixels: 100 }],
            [{ port: 2, models: ['Tree', 'Stale'], pixels: 100 }],
        );
        expect(rows[0].missingModels).toEqual(['Star']);
        expect(rows[0].extraModels).toEqual(['Stale']);
        expect(rows[0].drift).toBe('ok'); // pixels still the drift yardstick
    });

    it('matches "-str-N" suffixed device names against the bare intent name', () => {
        // Multi-string models upload as "<model>-str-<n>"; those must not read
        // as missing+extra when the bare model is intended on the port.
        const rows = reconcilePorts(
            [{ port: 1, models: ['Matrix'], pixels: 100 }],
            [{ port: 1, models: ['Matrix-str-2'], pixels: 100 }],
        );
        expect(rows[0].missingModels).toEqual([]);
        expect(rows[0].extraModels).toEqual([]);
        expect(rows[0].drift).toBe('ok');
    });

    it('falls back to the single joined model string when no models array is given', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Tree'], pixels: 50 }],
            [{ port: 1, model: 'Tree', pixels: 50 }],
        );
        expect(rows[0].actualModels).toEqual(['Tree']);
        expect(rows[0].actualModel).toBe('Tree');
    });

    it('leaves the model-set diff unset when the device reports no model names', () => {
        const rows = reconcilePorts([{ port: 1, models: ['Tree'], pixels: 50 }], [{ port: 1, pixels: 50 }]);
        expect(rows[0].actualModels).toBeUndefined();
        expect(rows[0].missingModels).toBeUndefined();
        expect(rows[0].extraModels).toBeUndefined();
    });

    it('marks every device model extra on an unexpected port', () => {
        const rows = reconcilePorts([], [{ port: 7, models: ['Old1', 'Old2'], pixels: 100 }]);
        expect(rows[0].drift).toBe('unexpected');
        expect(rows[0].actualModels).toEqual(['Old1', 'Old2']);
        expect(rows[0].extraModels).toEqual(['Old1', 'Old2']);
        expect(rows[0].actualModel).toBe('Old1 + Old2');
    });

    it('missing when xLights expects a port the controller has empty', () => {
        const rows = reconcilePorts([{ port: 3, models: ['Arch'], pixels: 30 }], [{ port: 3, pixels: 0 }]);
        expect(rows[0].drift).toBe('missing');
        expect(rows[0].intendedPixels).toBe(30);
        expect(rows[0].actualPixels).toBe(0);
    });

    it('missing when the controller has no entry for an intended port at all', () => {
        const rows = reconcilePorts([{ port: 5, models: ['X'], pixels: 10 }], []);
        expect(rows[0].drift).toBe('missing');
    });

    it('unexpected when the controller has pixels xLights assigns nowhere', () => {
        const rows = reconcilePorts([], [{ port: 7, model: 'stale', pixels: 100 }]);
        expect(rows[0].drift).toBe('unexpected');
        expect(rows[0].intendedModels).toEqual([]);
    });

    it('count when both present but pixel counts differ', () => {
        const rows = reconcilePorts([{ port: 1, models: ['Tree'], pixels: 50 }], [{ port: 1, pixels: 100 }]);
        expect(rows[0].drift).toBe('count');
    });

    it('sorts by port and hasPortDrift flags a conflict', () => {
        const rows = reconcilePorts(
            [
                { port: 2, models: ['B'], pixels: 20 },
                { port: 1, models: ['A'], pixels: 10 },
            ],
            [
                { port: 1, pixels: 10 },
                { port: 2, pixels: 99 },
            ],
        );
        expect(rows.map((r) => r.port)).toEqual([1, 2]);
        expect(hasPortDrift(rows)).toBe(true);
        expect(
            hasPortDrift([{ port: 1, intendedModels: ['A'], intendedPixels: 10, actualPixels: 10, drift: 'ok' }]),
        ).toBe(false);
    });
});

describe('overlayHealth', () => {
    it('overlays live health onto a row matched by IP address', () => {
        const rows = reconcileControllers(
            [{ name: 'Roof', address: '192.168.1.50', source: 'xlights' }],
            [{ id: '192.168.1.50|direct', ip: '192.168.1.50', source: { via: 'direct' }, seenAt: now }],
        );
        const [row] = overlayHealth(rows, [
            {
                name: 'Roof',
                address: '192.168.1.50',
                connectivity: 'Up',
                pingSummary: '9 out of 10 pings',
                status: 'open',
            },
        ]);
        expect(row.health?.connectivity).toBe('Up');
        expect(row.health?.pingSummary).toBe('9 out of 10 pings');
        expect(healthNeedsAttention(row.health)).toBe(false);
    });

    it('matches by name when the address does not line up, and flags Down as attention', () => {
        const rows = reconcileControllers([{ name: 'Garage', address: '10.0.0.9', source: 'xlights' }], []);
        const [row] = overlayHealth(rows, [{ name: 'Garage', connectivity: 'Down', errors: ['no route'] }]);
        expect(row.health?.connectivity).toBe('Down');
        expect(healthNeedsAttention(row.health)).toBe(true);
    });

    it('promotes a known absent record to present when it pings Up (scan-independent liveness)', () => {
        const rows = reconcileControllers([{ name: 'Roof', address: '192.168.1.50', source: 'xlights' }], []);
        expect(rows[0].state).toBe('absent'); // no scan device
        const [row] = overlayHealth(rows, [
            { name: 'Roof', address: '192.168.1.50', connectivity: 'Up', pingSummary: '10 of 10' },
        ]);
        expect(row.state).toBe('present');
        expect(row.health?.connectivity).toBe('Up');
    });

    it('does not promote a Down or Pending absent record, nor an unregistered ghost', () => {
        const known = reconcileControllers([{ name: 'Garage', address: '10.0.0.9', source: 'xlights' }], []);
        expect(overlayHealth(known, [{ name: 'Garage', connectivity: 'Pending' }])[0].state).toBe('absent');
        const ghost = reconcileControllers([], [dev({ ip: '10.0.0.9' })]);
        expect(overlayHealth(ghost, [{ address: '10.0.0.9', connectivity: 'Up' }])[0].state).toBe('unregistered');
    });

    it('leaves rows unchanged when nothing matches or statuses are empty', () => {
        const rows = reconcileControllers([{ name: 'X', address: '1.2.3.4', source: 'xlights' }], []);
        expect(overlayHealth(rows, [])).toBe(rows);
        expect(
            overlayHealth(rows, [{ name: 'Other', address: '9.9.9.9', connectivity: 'Up' }])[0].health,
        ).toBeUndefined();
    });
});

function rec(partial: Partial<EzpControllerRecord> & { name: string }): EzpControllerRecord {
    return { ...partial };
}

describe('applyOverrides', () => {
    it('passes an untouched xLights controller through unchanged', () => {
        const xl = [known({ name: 'Roof', address: '192.168.1.50' })];
        expect(applyOverrides(xl, [])).toEqual(xl);
    });

    it('overrides address/active on a matching record and marks provenance both', () => {
        const out = applyOverrides(
            [known({ name: 'Roof', address: '192.168.1.50', active: true })],
            [rec({ name: 'Roof', address: '192.168.1.60', active: false })],
        );
        expect(out).toHaveLength(1);
        expect(out[0].address).toBe('192.168.1.60');
        expect(out[0].active).toBe(false);
        expect(out[0].source).toBe('both');
    });

    it('associate: an address-only record binds the xLights controller to a found IP', () => {
        const out = applyOverrides([known({ name: 'Roof' })], [rec({ name: 'Roof', address: '192.168.1.70' })]);
        expect(out[0].address).toBe('192.168.1.70');
        expect(out[0].source).toBe('both');
    });

    it('lets the record choose the address the data is sent from', () => {
        const xl = [known({ name: 'Roof', address: '10.0.0.50', forceLocalIP: '10.0.0.42' })];
        expect(effectiveForceLocalIP(applyOverrides(xl, [])[0])).toBe('10.0.0.42');
        const out = applyOverrides(xl, [rec({ name: 'Roof', forceLocalIP: '10.0.0.7' })]);
        expect(out[0]).toMatchObject({ forceLocalIP: '10.0.0.42', forceLocalIPOverride: '10.0.0.7' });
        expect(effectiveForceLocalIP(out[0])).toBe('10.0.0.7');
        expect(effectiveForceLocalIP({})).toBeUndefined();
    });

    it('soft-deletes: a record with deleted drops the controller from the set', () => {
        const out = applyOverrides(
            [known({ name: 'Roof', address: '1.1.1.1' }), known({ name: 'Garage', address: '2.2.2.2' })],
            [rec({ name: 'Roof', deleted: true })],
        );
        expect(out.map((k) => k.name)).toEqual(['Garage']);
    });

    it('adds an own record (no xLights backing) as an ezp-sourced known', () => {
        const out = applyOverrides([], [rec({ name: 'Spare', address: '192.168.1.80', own: true })]);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ name: 'Spare', address: '192.168.1.80', active: true, source: 'ezp' });
    });

    it('promote: an own record from a ghost is added; an unrelated xLights one stays', () => {
        const out = applyOverrides(
            [known({ name: 'Roof', address: '192.168.1.50' })],
            [rec({ name: 'New Prop', address: '192.168.1.90', own: true })],
        );
        expect(out.map((k) => k.name).sort()).toEqual(['New Prop', 'Roof']);
        expect(out.find((k) => k.name === 'New Prop')?.source).toBe('ezp');
        expect(out.find((k) => k.name === 'Roof')?.source).toBe('xlights');
    });

    it('does not resurrect a soft-deleted own record', () => {
        const out = applyOverrides([], [rec({ name: 'Gone', own: true, deleted: true })]);
        expect(out).toHaveLength(0);
    });
});

describe('how much a drift matters', () => {
    // The false alarms from the lab: a Falcon carrying strings on ports this
    // show does not use, and a HinksPix with a DMX port xLights never mentions.
    // Nothing is sent to either, so neither is a reason to warn.
    it('does not call leftover Falcon strings a conflict', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Tree'], pixels: 50 }],
            [
                { port: 1, model: 'Tree', pixels: 50 },
                { port: 9, model: 'LastYear', pixels: 100 },
                { port: 10, model: 'AlsoLastYear', pixels: 100 },
            ],
        );
        expect(rows.map((r) => [r.port, r.drift, r.severity])).toEqual([
            [1, 'ok', 'ok'],
            [9, 'unexpected', 'extra'],
            [10, 'unexpected', 'extra'],
        ]);
        expect(hasPortDrift(rows)).toBe(false);
        // Still reported -- quietly, on its own channel.
        expect(hasExtraConfig(rows)).toBe(true);
    });

    it('does not call a HinksPix serial port xLights omits a conflict', () => {
        const rows = reconcileSerialPorts(
            [{ port: 1, models: ['PAR'], channels: 20, protocol: 'dmx' }],
            [
                { port: 1, protocol: 'dmx', channels: 512 },
                { port: 2, protocol: 'dmx', channels: 512 },
            ],
        );
        expect(rows.map((r) => [r.port, r.severity])).toEqual([
            [1, 'ok'],
            [2, 'extra'],
        ]);
        expect(hasPortDrift(rows)).toBe(false);
        expect(hasExtraConfig(rows)).toBe(true);
    });

    it('still conflicts on config that contradicts the show', () => {
        const short = reconcilePorts([{ port: 1, models: ['Tree'], pixels: 50 }], [{ port: 1, pixels: 20 }]);
        expect(short[0].severity).toBe('conflict');
        const absent = reconcilePorts([{ port: 3, models: ['Arch'], pixels: 30 }], []);
        expect(absent[0].severity).toBe('conflict');
        expect(hasPortDrift(short) && hasPortDrift(absent)).toBe(true);
    });

    it('treats a leftover WLED bus as a conflict, because it moves the others', () => {
        // WLED maps channels onto LEDs by each bus's own range, so a bus we did
        // not configure overlaps the ones we did and the board lights the wrong
        // pixels. Everywhere else an unused output is inert.
        const actual = [
            { port: 1, model: 'Tree', pixels: 50 },
            { port: 4, model: 'stale', pixels: 100 },
        ];
        const intent = [{ port: 1, models: ['Tree'], pixels: 50 }];
        expect(reconcilePorts(intent, actual, undefined, 'WLED')[1].severity).toBe('conflict');
        expect(reconcilePorts(intent, actual, undefined, 'Falcon')[1].severity).toBe('extra');
        expect(hasPortDrift(reconcilePorts(intent, actual, undefined, 'WLED'))).toBe(true);
    });

    it('weighs a kind on its own when no row carries a severity', () => {
        expect(portDriftSeverity('ok')).toBe('ok');
        expect(portDriftSeverity('unexpected')).toBe('extra');
        expect(portDriftSeverity('missing')).toBe('conflict');
        expect(portDriftSeverity('count')).toBe('conflict');
        expect(portDriftSeverity('start')).toBe('conflict');
        // A row built by hand (a test, an older payload) falls back to the kind.
        expect(hasPortDrift([{ drift: 'count' }])).toBe(true);
        expect(hasPortDrift([{ drift: 'unexpected' }])).toBe(false);
    });
});

describe('growOutputs', () => {
    it('lengthens a DDP block', () => {
        const ddp = [{ type: 'ddp', universe: 1, startChannel: 101, channels: 450, keepChannelNumbers: true }];
        expect(growOutputs(ddp, 600)).toEqual([{ ...ddp[0], channels: 600 }]);
    });

    it('adds universes numbered on from the last, of its size', () => {
        const e131 = [
            { type: 'e131', universe: 10, startChannel: 1, channels: 510 },
            { type: 'e131', universe: 11, startChannel: 511, channels: 510 },
        ];
        expect(growOutputs(e131, 1021)).toEqual([
            ...e131,
            { type: 'e131', universe: 12, startChannel: 1021, channels: 510 },
        ]);
        expect(growOutputs(e131, 2040)?.map((o) => [o.universe, o.startChannel])).toEqual([
            [10, 1],
            [11, 511],
            [12, 1021],
            [13, 1531],
        ]);
    });

    it('leaves outputs that already hold the channels', () => {
        const ddp = [{ type: 'ddp', startChannel: 1, channels: 450 }];
        expect(growOutputs(ddp, 450)).toBe(ddp);
        expect(growOutputs(ddp, 0)).toBe(ddp);
        expect(growOutputs(undefined, 100)).toBeUndefined();
    });
});

describe('dropUnusedTrailingOutputs', () => {
    const outputs = [
        { type: 'e131', universe: 1, startChannel: 1, channels: 510 },
        { type: 'e131', universe: 2, startChannel: 511, channels: 48 },
        { type: 'e131', universe: 3, startChannel: 559, channels: 510 },
    ];

    it('drops the universes no model on the controller reaches', () => {
        const kept = dropUnusedTrailingOutputs(outputs, [
            { startChannel: 1, channels: 510 },
            { startChannel: 511, channels: 48 },
        ]);
        expect(kept?.map((o) => o.universe)).toEqual([1, 2]);
    });

    it('keeps a universe a model only starts in', () => {
        const kept = dropUnusedTrailingOutputs(outputs, [{ startChannel: 400, channels: 160 }]);
        expect(kept?.map((o) => o.universe)).toEqual([1, 2, 3]);
    });

    it('keeps everything when no model says where the channels end', () => {
        expect(dropUnusedTrailingOutputs(outputs, [])).toBe(outputs);
        expect(dropUnusedTrailingOutputs(outputs, [{ channels: 3 }, { startChannel: 1 }])).toBe(outputs);
        expect(dropUnusedTrailingOutputs(undefined, [{ startChannel: 1, channels: 3 }])).toBeUndefined();
    });

    it('leaves a DDP block alone', () => {
        const ddp = [{ type: 'ddp', startChannel: 1, channels: 6000 }];
        expect(dropUnusedTrailingOutputs(ddp, [{ startChannel: 1, channels: 30 }])).toEqual(ddp);
    });
});

describe('reconcileInputs', () => {
    const e131 = (universe: number, channels = 510, startChannel = 1) => ({
        type: 'e131',
        universe,
        startChannel,
        channels,
    });

    it('no drift when the device matches the intended universe map', () => {
        const r = reconcileInputs([e131(100), e131(101), e131(102)], {
            protocol: 'e131',
            universes: [
                { universe: 100, channels: 510 },
                { universe: 101, channels: 510 },
                { universe: 102, channels: 510 },
            ],
        });
        expect(r.drift).toBe(false);
        expect(r.notes).toEqual([]);
    });

    it('flags missing and resized universes, and reports extra ones apart', () => {
        const r = reconcileInputs([e131(100), e131(101)], {
            protocol: 'e131',
            universes: [
                { universe: 100, channels: 512 },
                { universe: 7, channels: 510 },
            ],
        });
        expect(r.drift).toBe(true);
        expect(r.notes.join(' | ')).toContain('missing on device: 101');
        expect(r.notes.join(' | ')).toContain('universe 100 size: xLights 510 vs device 512');
        // A universe nobody sends to is not a misconfiguration, so it is
        // reported without counting as drift.
        expect(r.notes.join(' | ')).not.toContain('not in xLights');
        expect(r.extraNotes.join(' | ')).toContain('not in xLights: 7');
    });

    it('does not call a device listening wider than the show drift', () => {
        const r = reconcileInputs([e131(100)], {
            protocol: 'e131',
            universes: [
                { universe: 100, channels: 510 },
                { universe: 7, channels: 510 },
            ],
        });
        expect(r.drift).toBe(false);
        expect(r.notes).toEqual([]);
        expect(r.extraNotes).toEqual(['universes not in xLights: 7']);
    });

    it('protocol mismatch short-circuits the finer checks', () => {
        const r = reconcileInputs([e131(1)], { protocol: 'ddp', startChannel: 999 });
        expect(r.drift).toBe(true);
        expect(r.notes).toHaveLength(1);
        expect(r.notes[0]).toContain('protocol');
    });

    it('treats E1.31 aliases as the same protocol', () => {
        const r = reconcileInputs([{ type: 'E131', universe: 5, startChannel: 1, channels: 510 }], {
            protocol: 'e1.31',
            universes: [{ universe: 5, channels: 510 }],
        });
        expect(r.drift).toBe(false);
    });

    it('DDP tolerates device start of 1 or the absolute start, flags others', () => {
        const intent = [{ type: 'ddp', startChannel: 5001, channels: 3000 }];
        expect(reconcileInputs(intent, { protocol: 'ddp', startChannel: 1 }).drift).toBe(false);
        expect(reconcileInputs(intent, { protocol: 'ddp', startChannel: 5001 }).drift).toBe(false);
        const bad = reconcileInputs(intent, { protocol: 'ddp', startChannel: 777 });
        expect(bad.drift).toBe(true);
        expect(bad.notes[0]).toContain('DDP start');
    });

    it('DDP flags only a too-small device channel window', () => {
        const intent = [{ type: 'ddp', startChannel: 1, channels: 3000 }];
        expect(reconcileInputs(intent, { protocol: 'ddp', startChannel: 1, channelCount: 3000 }).drift).toBe(false);
        expect(reconcileInputs(intent, { protocol: 'ddp', startChannel: 1, channelCount: 6000 }).drift).toBe(false);
        const small = reconcileInputs(intent, { protocol: 'ddp', startChannel: 1, channelCount: 300 });
        expect(small.drift).toBe(true);
        expect(small.notes[0]).toContain('DDP channels');
    });

    it('partial devices compare only the first universe and size', () => {
        const intent = [e131(100), e131(101), e131(102)];
        expect(
            reconcileInputs(intent, {
                universes: [{ universe: 100, channels: 510 }],
                partial: true,
            }).drift,
        ).toBe(false);
        const wrong = reconcileInputs(intent, {
            universes: [{ universe: 55, channels: 512 }],
            partial: true,
        });
        expect(wrong.drift).toBe(true);
        expect(wrong.notes.join(' | ')).toContain('start universe');
    });

    it('an unread device or an empty intent never alarms', () => {
        expect(reconcileInputs([e131(1)], undefined).drift).toBe(false);
        expect(reconcileInputs([], { protocol: 'e131' }).drift).toBe(false);
        expect(reconcileInputs(undefined, { protocol: 'e131' }).drift).toBe(false);
        // Device that reports no protocol and no map (nothing to contradict).
        expect(reconcileInputs([e131(1)], {}).drift).toBe(false);
    });
});

describe('ipInCidr', () => {
    it('matches inside and rejects outside a /24', () => {
        expect(ipInCidr('192.168.1.77', '192.168.1.0/24')).toBe(true);
        expect(ipInCidr('192.168.2.10', '192.168.1.0/24')).toBe(false);
    });
    it('handles wider masks and the /0 catch-all', () => {
        expect(ipInCidr('10.200.3.4', '10.0.0.0/8')).toBe(true);
        expect(ipInCidr('11.0.0.1', '10.0.0.0/8')).toBe(false);
        expect(ipInCidr('8.8.8.8', '0.0.0.0/0')).toBe(true);
    });
    it('is false for malformed input rather than throwing', () => {
        expect(ipInCidr('lights.local', '192.168.1.0/24')).toBe(false);
        expect(ipInCidr('192.168.1.5', 'garbage')).toBe(false);
        expect(ipInCidr('192.168.1.5', '192.168.1.0/40')).toBe(false);
        expect(ipInCidr('300.1.1.1', '192.168.1.0/24')).toBe(false);
    });
});

describe('findOffNetworkControllers', () => {
    const nets: ControllerNetwork[] = [{ name: 'eth0', address: '192.168.1.5', network: '192.168.1.0/24' }];
    const row = (p: Partial<ControllerGridRow> & { name: string }): ControllerGridRow => ({
        key: p.name,
        state: 'absent',
        active: true,
        ...p,
    });

    it('flags an absent, enabled controller whose address is on no host network', () => {
        const out = findOffNetworkControllers([row({ name: 'Front Yard', address: '192.168.2.10' })], nets);
        expect(out).toEqual([
            { network: '192.168.2.0/24', example: { name: 'Front Yard', address: '192.168.2.10' }, others: 0 },
        ]);
    });

    it('groups by /24 with the lowest address as the example and counts the rest', () => {
        const out = findOffNetworkControllers(
            [
                row({ name: 'Roof', address: '192.168.2.40' }),
                row({ name: 'Front Yard', address: '192.168.2.10' }),
                row({ name: 'Garage', address: '192.168.2.20' }),
                row({ name: 'Barn', address: '10.0.0.9' }),
            ],
            nets,
        );
        expect(out).toEqual([
            { network: '10.0.0.0/24', example: { name: 'Barn', address: '10.0.0.9' }, others: 0 },
            { network: '192.168.2.0/24', example: { name: 'Front Yard', address: '192.168.2.10' }, others: 2 },
        ]);
    });

    it('ignores on-subnet, present, ping-Up, disabled, xlightsOnly, hostname, and addressless rows', () => {
        const out = findOffNetworkControllers(
            [
                row({ name: 'OnNet', address: '192.168.1.40' }),
                row({ name: 'Present', address: '192.168.2.1', state: 'present' }),
                row({ name: 'Routed', address: '10.0.0.1', health: { connectivity: 'Up' } }),
                row({ name: 'Off', address: '10.0.0.2', active: false }),
                row({ name: 'Off2', address: '10.0.0.3', enableState: 'disabled' }),
                row({ name: 'XL', address: '10.0.0.4', enableState: 'xlightsOnly' }),
                row({ name: 'ByName', address: 'lights.local' }),
                row({ name: 'NoAddr' }),
                row({ name: 'Ghost', address: '10.0.0.5', state: 'unregistered' }),
            ],
            nets,
        );
        expect(out).toEqual([]);
    });

    it('is silent when the host networks are unknown', () => {
        expect(findOffNetworkControllers([row({ name: 'A', address: '192.168.2.10' })], [])).toEqual([]);
    });

    it('respects wider host masks', () => {
        const wide: ControllerNetwork[] = [{ name: 'eth0', address: '10.1.2.3', network: '10.0.0.0/8' }];
        expect(findOffNetworkControllers([row({ name: 'A', address: '10.9.9.9' })], wide)).toEqual([]);
    });
});

describe('unreachable devices and Down pings', () => {
    it('a record whose device has gone unreachable is absent but keeps its last-known device', () => {
        const d = dev({ ip: '10.0.0.7', driverType: 'FPP', unreachable: true, pixelPorts: [{ port: 1, pixels: 50 }] });
        const rows = reconcileControllers([known({ name: 'A', address: '10.0.0.7' })], [d]);
        expect(rows[0].state).toBe('absent');
        expect(rows[0].device).toBe(d);
        // the unreachable device is not re-listed as a ghost.
        expect(rows.length).toBe(1);
    });

    it('an unregistered ghost that has gone unreachable is dropped from the grid', () => {
        const rows = reconcileControllers([], [dev({ ip: '10.0.0.9', driverType: 'WLED', unreachable: true })]);
        expect(rows).toEqual([]);
    });

    it('a present record that pings Down becomes absent (stale scan result)', () => {
        const rows: ControllerGridRow[] = [
            { key: 'A', state: 'present', name: 'A', address: '10.0.0.7', device: dev({ ip: '10.0.0.7' }) },
        ];
        const out = overlayHealth(rows, [{ name: 'A', address: '10.0.0.7', connectivity: 'Down' }]);
        expect(out[0].state).toBe('absent');
        expect(out[0].health?.connectivity).toBe('Down');
    });

    it('applyOverrides carries the record fps override next to the xLights max fps', () => {
        const out = applyOverrides(
            [known({ name: 'A', address: '10.0.0.7', maxFps: 40 })],
            [{ name: 'A', fpsOverride: 25 }],
        );
        expect(out[0].maxFps).toBe(40);
        expect(out[0].fpsOverride).toBe(25);
        const rows = reconcileControllers(out, []);
        expect(rows[0].maxFps).toBe(40);
        expect(rows[0].fpsOverride).toBe(25);
    });
});

describe('reconcileSerialPorts', () => {
    const intent = [{ port: 1, models: ['PAR 1', 'PAR 2'], channels: 20, protocol: 'dmx' }];

    it('ok when the device carries at least the intended channels', () => {
        const rows = reconcileSerialPorts(intent, [{ port: 1, protocol: 'dmx', channels: 64 }]);
        expect(rows).toEqual([
            {
                port: 1,
                intendedModels: ['PAR 1', 'PAR 2'],
                intendedChannels: 20,
                intendedProtocol: 'dmx',
                actualModel: undefined,
                actualChannels: 64,
                actualProtocol: 'dmx',
                drift: 'ok',
                severity: 'ok',
            },
        ]);
    });

    it('count when the device carries fewer channels, missing when it has none, unexpected when only the device has one', () => {
        expect(reconcileSerialPorts(intent, [{ port: 1, channels: 10 }])[0].drift).toBe('count');
        expect(reconcileSerialPorts(intent, [])[0].drift).toBe('missing');
        expect(reconcileSerialPorts(intent, [{ port: 1, channels: 0 }])[0].drift).toBe('missing');
        const rows = reconcileSerialPorts(undefined, [{ port: 2, channels: 16, protocol: 'dmx' }]);
        expect(rows.map((r) => [r.port, r.drift])).toEqual([[2, 'unexpected']]);
    });

    // A Falcon describes its serial output by protocol and start channel only.
    const addressed = [{ ...intent[0], startChannel: 1001 }];

    it('takes a port the device describes without a channel count as present', () => {
        const rows = reconcileSerialPorts(addressed, [{ port: 1, protocol: 'dmx', startChannel: 1001 }]);
        expect(rows[0]).toMatchObject({ drift: 'ok', actualProtocol: 'dmx', actualChannels: undefined });
        expect(reconcileSerialPorts(undefined, [{ port: 1, protocol: 'dmx', startChannel: 1 }])[0].drift).toBe(
            'unexpected',
        );
    });

    it('flags a start channel that puts the frame somewhere else', () => {
        const rows = reconcileSerialPorts(addressed, [{ port: 1, protocol: 'dmx', startChannel: 1010, channels: 512 }]);
        expect(rows[0]).toMatchObject({ drift: 'start', intendedStart: 1001, actualStart: 1010 });
    });

    it('accepts a start counted from the controller, or given by universe', () => {
        expect(reconcileSerialPorts(addressed, [{ port: 1, protocol: 'dmx', startChannel: 1 }], 1001)[0].drift).toBe(
            'ok',
        );
        expect(
            reconcileSerialPorts(addressed, [{ port: 1, protocol: 'dmx', startChannel: 1, universe: 3 }])[0].drift,
        ).toBe('ok');
    });

    it('flags another protocol family, but not another spelling of the same one', () => {
        const rows = reconcileSerialPorts(addressed, [{ port: 1, protocol: 'renard', startChannel: 1001 }]);
        expect(rows[0]).toMatchObject({ drift: 'settings', settingsNotes: ['protocol renard (xLights dmx)'] });
        const open = [{ ...addressed[0], protocol: 'DMX-Open' }];
        expect(reconcileSerialPorts(open, [{ port: 1, protocol: 'dmx', startChannel: 1001 }])[0].drift).toBe('ok');
    });
});

describe('reconcilePorts start channels', () => {
    // K32_EYard on the show network: counts right, every port 89 channels low.
    const intent = [
        { port: 1, models: ['Lamppost'], pixels: 300, startChannel: 892867 },
        { port: 3, models: ['Bat'], pixels: 74, startChannel: 894667 },
    ];
    const CONTROLLER_START = 892867;

    it('accepts ports at their intended absolute start', () => {
        const rows = reconcilePorts(
            intent,
            [
                { port: 1, pixels: 300, startChannel: 892867 },
                { port: 3, pixels: 74, startChannel: 894667 },
            ],
            CONTROLLER_START,
        );
        expect(rows.map((r) => r.drift)).toEqual(['ok', 'ok']);
        expect(hasPortDrift(rows)).toBe(false);
    });

    it('flags a board whose strings start at the wrong channel', () => {
        const rows = reconcilePorts(
            intent,
            [
                { port: 1, pixels: 300, startChannel: 892778 },
                { port: 3, pixels: 74, startChannel: 894578 },
            ],
            CONTROLLER_START,
        );
        expect(rows.map((r) => r.drift)).toEqual(['start', 'start']);
        expect(rows[0]).toMatchObject({ intendedStart: 892867, actualStart: 892778 });
        expect(hasPortDrift(rows)).toBe(true);
    });

    it('accepts controller-relative numbering (HinksPix-style)', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Roof'], pixels: 100, startChannel: 11043 }],
            [{ port: 1, pixels: 100, startChannel: 1 }],
            11043,
        );
        expect(rows[0].drift).toBe('ok');
    });

    it('accepts only the absolute frame when the controller start is unknown', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Roof'], pixels: 100, startChannel: 11043 }],
            [{ port: 1, pixels: 100, startChannel: 1 }],
        );
        expect(rows[0].drift).toBe('start');
    });

    it('reports a count difference ahead of a start difference', () => {
        const rows = reconcilePorts(intent.slice(0, 1), [{ port: 1, pixels: 250, startChannel: 1 }], CONTROLLER_START);
        expect(rows[0].drift).toBe('count');
        expect(rows[0].intendedStart).toBeUndefined();
    });

    it('does not compare a start within a universe (AlphaPix-style)', () => {
        const rows = reconcilePorts(
            [{ port: 2, models: ['Arch'], pixels: 50, startChannel: 11193 }],
            [{ port: 2, pixels: 50, startChannel: 1, universe: 12 }],
            11043,
        );
        expect(rows[0].drift).toBe('ok');
    });

    it('does not compare starts either side leaves unreported', () => {
        const rows = reconcilePorts(
            [{ port: 1, models: ['Tree'], pixels: 50 }],
            [{ port: 1, pixels: 50, startChannel: 99 }],
            CONTROLLER_START,
        );
        expect(rows[0].drift).toBe('ok');
    });
});

describe('who owns the port settings a model leaves unset', () => {
    it('follows the player setting when it names every controller or none', () => {
        expect(managesPortSettings('all', { fullxLightsControl: false, portSettingsOverride: 'controller' })).toBe(
            true,
        );
        expect(managesPortSettings('none', { fullxLightsControl: true, portSettingsOverride: 'managed' })).toBe(false);
    });

    it('otherwise follows the record, then the xLights flag, then leaves them alone', () => {
        expect(managesPortSettings('controller', { fullxLightsControl: false, portSettingsOverride: 'managed' })).toBe(
            true,
        );
        expect(managesPortSettings(undefined, { fullxLightsControl: true, portSettingsOverride: 'controller' })).toBe(
            false,
        );
        expect(managesPortSettings(undefined, { fullxLightsControl: true })).toBe(true);
        expect(managesPortSettings(undefined, {})).toBe(false);
    });

    it('compares everything when managed, what the layout sets when not, and nothing when the record says so', () => {
        expect(portSettingsCheck(undefined, { fullxLightsControl: true })).toBe('all');
        expect(portSettingsCheck(undefined, { fullxLightsControl: false })).toBe('specified');
        expect(portSettingsCheck('none', {})).toBe('specified');
        expect(portSettingsCheck('none', { portSettingsOverride: 'controller' })).toBe('none');
        expect(portSettingsCheck('all', { portSettingsOverride: 'controller' })).toBe('all');
    });

    it('holds an unset setting to the controller default only when every setting is managed', () => {
        expect(
            intendedPortSettings({ brightness: 60 }, { check: 'all', defaultBrightness: 40, defaultGamma: 2.2 }),
        ).toEqual({
            colorOrder: 'RGB',
            brightness: 60,
            gamma: 2.2,
            nullPixels: 0,
            endNullPixels: 0,
        });
        expect(intendedPortSettings({}, { check: 'all' })).toEqual({
            colorOrder: 'RGB',
            brightness: 100,
            gamma: 1.0,
            nullPixels: 0,
            endNullPixels: 0,
        });
        expect(intendedPortSettings({ brightness: 60 }, { check: 'specified', defaultGamma: 2.2 })).toEqual({
            brightness: 60,
        });
        expect(intendedPortSettings({ brightness: 60 }, { check: 'none' })).toEqual({});
    });

    it('names each setting that differs, ignoring case and a tenth of gamma', () => {
        expect(
            portSettingsDrift(
                { colorOrder: 'GRB', brightness: 100, gamma: 2.2 },
                { colorOrder: 'grb', brightness: 100, gamma: 2.24 },
            ),
        ).toEqual([]);
        expect(
            portSettingsDrift(
                { colorOrder: 'GRB', brightness: 100, gamma: 2.2 },
                { colorOrder: 'RGB', brightness: 40, gamma: 1 },
            ),
        ).toEqual(['color order RGB (xLights GRB)', 'brightness 40% (xLights 100%)', 'gamma 1 (xLights 2.2)']);
        // A side that says nothing about a setting is not compared on it.
        expect(portSettingsDrift({ brightness: 100 }, { colorOrder: 'RGB' })).toEqual([]);
    });
});

describe('reconcilePorts settings drift', () => {
    const intent = [{ port: 1, models: ['Tree'], pixels: 50, brightness: 60 }];
    const dim = [{ port: 1, model: 'Tree', pixels: 50, colorOrder: 'GRB', brightness: 40, gamma: 1.0 }];

    it('is not looked for unless asked', () => {
        expect(reconcilePorts(intent, dim)[0].drift).toBe('ok');
    });

    it('flags a managed port lit differently from what the show wants', () => {
        const rows = reconcilePorts(intent, dim, undefined, undefined, { check: 'all', defaultGamma: 2.2 });
        expect(rows[0]).toMatchObject({
            drift: 'settings',
            severity: 'conflict',
            intendedSettings: { colorOrder: 'RGB', brightness: 60, gamma: 2.2 },
            actualSettings: { colorOrder: 'GRB', brightness: 40, gamma: 1.0 },
            settingsNotes: ['color order GRB (xLights RGB)', 'brightness 40% (xLights 60%)', 'gamma 1 (xLights 2.2)'],
        });
        expect(hasPortDrift(rows)).toBe(true);
    });

    it('holds an unmanaged port only to the settings the layout sets', () => {
        const rows = reconcilePorts(intent, dim, undefined, undefined, { check: 'specified', defaultGamma: 2.2 });
        expect(rows[0].drift).toBe('settings');
        expect(rows[0].settingsNotes).toEqual(['brightness 40% (xLights 60%)']);
        const bright = [{ ...dim[0], brightness: 60 }];
        expect(reconcilePorts(intent, bright, undefined, undefined, { check: 'specified' })[0].drift).toBe('ok');
    });

    it('leaves a port alone when the record leaves it to the controller', () => {
        expect(reconcilePorts(intent, dim, undefined, undefined, { check: 'none' })[0].drift).toBe('ok');
    });

    it('says nothing about a setting the device does not report', () => {
        const mute = [{ port: 1, model: 'Tree', pixels: 50 }];
        expect(reconcilePorts(intent, mute, undefined, undefined, { check: 'all' })[0].drift).toBe('ok');
    });

    it('accepts either step a fixed-gamma device can land on for a value between them', () => {
        const steps = [1.0, 2.0, 2.3, 2.5, 2.8, 3.0];
        const wants21 = [{ port: 1, models: ['Tree'], pixels: 50, gamma: 2.1 }];
        const at = (gamma: number) => [{ port: 1, model: 'Tree', pixels: 50, gamma }];
        const check = (gamma: number, gammaSteps?: number[]) =>
            reconcilePorts(wants21, at(gamma), undefined, undefined, { check: 'specified', gammaSteps })[0];
        expect(check(2.0, steps).drift).toBe('ok');
        expect(check(2.3, steps).drift).toBe('ok');
        expect(check(2.5, steps)).toMatchObject({ drift: 'settings', settingsNotes: ['gamma 2.5 (xLights 2.1)'] });
        // Without steps, only the value itself will do.
        expect(check(2.0).drift).toBe('settings');
        expect(check(2.1).drift).toBe('ok');
    });

    it('holds null pixels to the layout, or to none when every setting is managed', () => {
        const want100 = [{ port: 1, models: ['Arch'], pixels: 50, nullPixels: 100 }];
        const bare = [{ port: 1, models: ['Arch'], pixels: 50 }];
        const at = (nullPixels: number) => [{ port: 1, model: 'Arch', pixels: 50, nullPixels }];
        expect(reconcilePorts(want100, at(100), undefined, undefined, { check: 'specified' })[0].drift).toBe('ok');
        expect(reconcilePorts(want100, at(0), undefined, undefined, { check: 'specified' })[0]).toMatchObject({
            drift: 'settings',
            settingsNotes: ['null pixels 0 (xLights 100)'],
        });
        // A count set by hand on the controller is left alone...
        expect(reconcilePorts(bare, at(100), undefined, undefined, { check: 'specified' })[0].drift).toBe('ok');
        // ...unless every setting is managed, when a reconfigure would clear it.
        expect(reconcilePorts(bare, at(100), undefined, undefined, { check: 'all' })[0]).toMatchObject({
            drift: 'settings',
            settingsNotes: ['null pixels 100 (xLights 0)'],
        });
        expect(portSettingsDrift({ endNullPixels: 2 }, { endNullPixels: 0 })).toEqual([
            'end null pixels 0 (xLights 2)',
        ]);
    });

    it('reports a wrong pixel count ahead of wrong settings', () => {
        const short = [{ ...dim[0], pixels: 20 }];
        const rows = reconcilePorts(intent, short, undefined, undefined, { check: 'all' });
        expect(rows[0].drift).toBe('count');
        expect(rows[0].settingsNotes).toBeUndefined();
    });
});

describe('port settings on records and rows', () => {
    it('carries the record choice beside the xLights flag', () => {
        const out = applyOverrides(
            [known({ name: 'Roof', address: '10.0.0.50', fullxLightsControl: true, defaultBrightness: 40 })],
            [rec({ name: 'Roof', portSettings: 'controller' })],
        );
        expect(out[0]).toMatchObject({ fullxLightsControl: true, portSettingsOverride: 'controller' });
        expect(managesPortSettings(undefined, out[0])).toBe(false);
        expect(applyOverrides([], [rec({ name: 'Own', portSettings: 'managed' })])[0].portSettingsOverride).toBe(
            'managed',
        );
    });

    it('puts the flag, the choice and the defaults on the grid row', () => {
        const rows = reconcileControllers(
            [
                known({
                    name: 'Roof',
                    address: '10.0.0.50',
                    fullxLightsControl: true,
                    portSettingsOverride: 'managed',
                    defaultBrightness: 40,
                    defaultGamma: 2.2,
                }),
            ],
            [],
        );
        expect(rows[0]).toMatchObject({
            fullxLightsControl: true,
            portSettingsOverride: 'managed',
            defaultBrightness: 40,
            defaultGamma: 2.2,
        });
    });
});
