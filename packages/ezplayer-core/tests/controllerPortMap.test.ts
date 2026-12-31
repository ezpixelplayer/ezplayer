import { describe, it, expect } from 'vitest';
import {
    buildPortMap,
    nodeCountLabel,
    portIntentFromModelIntents,
    expandIntentStrings,
    getPortSR,
} from '../src/util/controllerPortMap';
import { reconcilePorts } from '../src/util/controllerReconcile';
import type { ControllerModelIntent, ControllerPort } from '../src/types/ControllerOps';

/** Minimal rich model intent. */
function mi(partial: Partial<ControllerModelIntent> & { name: string; controllerPort: number }): ControllerModelIntent {
    return { protocol: 'ws2811', startChannel: 1, nodeCount: 0, ...partial };
}

describe('portIntentFromModelIntents', () => {
    it('spreads a 3-string model across 3 ports with per-port pixel shares', () => {
        const out = portIntentFromModelIntents([
            mi({
                name: 'Mega',
                controllerPort: 2,
                startChannel: 1,
                nodeCount: 350,
                stringStartChannels: [1, 301, 751],
                stringNodeCounts: [100, 150, 100],
            }),
        ]);
        expect(out.map((p) => p.port)).toEqual([2, 3, 4]);
        expect(out.map((p) => p.pixels)).toEqual([100, 150, 100]);
        for (const p of out) expect(p.models).toEqual(['Mega']);
        expect(out.map((p) => p.modelLabels)).toEqual([['Mega [1/3]'], ['Mega [2/3]'], ['Mega [3/3]']]);
        expect(out[0].protocol).toBe('ws2811');
    });

    it("gives each port its first string's absolute start channel", () => {
        const out = portIntentFromModelIntents([
            mi({
                name: 'Mega',
                controllerPort: 2,
                startChannel: 1,
                nodeCount: 350,
                stringStartChannels: [1, 301, 751],
                stringNodeCounts: [100, 150, 100],
            }),
        ]);
        expect(out.map((p) => p.startChannel)).toEqual([1, 301, 751]);
    });

    it('lists every model landing on a port, in chain order, with the port pixel sum', () => {
        const out = portIntentFromModelIntents([
            mi({
                name: 'Mega',
                controllerPort: 2,
                startChannel: 1,
                nodeCount: 300,
                stringStartChannels: [1, 301, 601],
                stringNodeCounts: [100, 100, 100],
            }),
            mi({ name: 'Arch', controllerPort: 3, startChannel: 901, nodeCount: 50 }),
        ]);
        const p3 = out.find((p) => p.port === 3)!;
        expect(p3.models).toEqual(['Mega', 'Arch']); // string 2 of Mega chains before Arch
        expect(p3.modelLabels).toEqual(['Mega [2/3]', 'Arch']);
        expect(p3.pixels).toBe(150);
    });

    it('keeps an SR cascade-on-port model on ONE physical port across slots A/B/C', () => {
        const out = portIntentFromModelIntents([
            mi({
                name: 'Spinner',
                controllerPort: 8,
                startChannel: 1,
                nodeCount: 90,
                smartRemote: 1,
                srCascadeOnPort: true,
                srMaxCascade: 3,
                stringStartChannels: [1, 91, 181],
                stringNodeCounts: [30, 30, 30],
            }),
        ]);
        expect(out).toHaveLength(1);
        expect(out[0].port).toBe(8);
        expect(out[0].models).toEqual(['Spinner']); // once, not three times
        expect(out[0].modelLabels).toEqual(['Spinner [1,2,3/3 ABC]']);
        expect(out[0].pixels).toBe(90);
    });

    it('walks an SR cascade across the 4-port bank (one string per port, same slot)', () => {
        const out = portIntentFromModelIntents([
            mi({
                name: 'Icicles',
                controllerPort: 1,
                startChannel: 1,
                nodeCount: 200,
                smartRemote: 1,
                srMaxCascade: 1,
                stringStartChannels: [1, 151, 301, 451],
                stringNodeCounts: [50, 50, 50, 50],
            }),
        ]);
        expect(out.map((p) => p.port)).toEqual([1, 2, 3, 4]);
        expect(out.map((p) => p.pixels)).toEqual([50, 50, 50, 50]);
        expect(out[1].modelLabels).toEqual(['Icicles [2/4 A]']);
    });

    it('annotates a whole single-string model on an SR slot with just the letter', () => {
        const out = portIntentFromModelIntents([
            mi({ name: 'Star', controllerPort: 5, startChannel: 1, nodeCount: 25, smartRemote: 2 }),
        ]);
        expect(out).toEqual([
            { port: 5, models: ['Star'], modelLabels: ['Star [B]'], pixels: 25, protocol: 'ws2811', startChannel: 1 },
        ]);
    });

    it('agrees with expandIntentStrings/getPortSR on placement (same cascade rules)', () => {
        const intents = [
            mi({
                name: 'Mega',
                controllerPort: 2,
                startChannel: 1,
                nodeCount: 300,
                stringStartChannels: [1, 301, 601],
                stringNodeCounts: [100, 100, 100],
            }),
        ];
        const strings = expandIntentStrings(intents);
        const ports = portIntentFromModelIntents(intents).map((p) => p.port);
        expect([...new Set(strings.map((s) => s.port))].sort((a, b) => a - b)).toEqual(ports);
        expect(getPortSR(3, 2, 0, false, 1)).toEqual({ port: 4, smartRemote: 0 });
    });
});

describe('buildPortMap rows and serial ports', () => {
    it('draws every fitted pixel port, starting at 1, even past the last used one', () => {
        const map = buildPortMap([mi({ name: 'Arch', controllerPort: 25, nodeCount: 50 })], undefined, undefined, {
            pixelPortCount: 32,
        });
        expect(map.rows.map((r) => r.port)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
        expect(map.rows[24].intendedPixels).toBe(50);
        expect(map.rows[0].intendedPixels).toBeUndefined();
        expect(map.serial).toEqual([]);
    });

    it('still extends past the fitted count when intent or device use a higher port', () => {
        const map = buildPortMap(undefined, undefined, [{ port: 40, pixels: 10 }], { pixelPortCount: 32 });
        expect(map.rows.length).toBe(40);
    });

    it('lists serial ports separately with channels, intent vs device', () => {
        const map = buildPortMap(undefined, undefined, undefined, {
            serialPortCount: 2,
            serialIntent: [
                {
                    port: 1,
                    models: ['PAR 1', 'PAR 2'],
                    channels: 20,
                    startChannel: 1001,
                    protocol: 'dmx',
                    modelChannels: [
                        { name: 'PAR 1', startChannel: 1001, channels: 10 },
                        { name: 'PAR 2', startChannel: 1011, channels: 10 },
                    ],
                },
            ],
            serialActual: [{ port: 1, protocol: 'dmx', channels: 16 }],
        });
        expect(map.rows).toEqual([]);
        expect(map.serial.map((s) => s.port)).toEqual([1, 2]);
        expect(map.serial[0]).toMatchObject({
            models: ['PAR 1', 'PAR 2'],
            startChannel: 1001,
            intendedChannels: 20,
            actualChannels: 16,
            drift: true, // device short of the 20 channels xLights needs
        });
        // DMX addresses are relative to the port's first channel.
        expect(map.serial[0].modelChannels.map((m) => [m.name, m.address])).toEqual([
            ['PAR 1', 1],
            ['PAR 2', 11],
        ]);
        expect(map.serial[1]).toMatchObject({ models: [], drift: false });
    });

    it('does not flag serial drift before the device has been read, and tolerates padding', () => {
        const intent = [{ port: 1, models: ['PAR'], channels: 10 }];
        expect(buildPortMap(undefined, undefined, undefined, { serialIntent: intent }).serial[0].drift).toBe(false);
        expect(
            buildPortMap(undefined, undefined, undefined, {
                serialIntent: intent,
                serialActual: [{ port: 1, channels: 16 }],
            }).serial[0].drift,
        ).toBe(false);
    });
});

describe('single-channel nodes', () => {
    // An AC receiver port of thirteen one-channel nodes, then an ordinary
    // string. The controller holds the thirteen as five three-channel pixels.
    const layout = [
        mi({ name: 'Star', controllerPort: 1, startChannel: 1, nodeCount: 1, channels: 1, channelsPerPixel: 1 }),
        mi({ name: 'Outlets', controllerPort: 1, startChannel: 2, nodeCount: 4, channels: 4, channelsPerPixel: 1 }),
        mi({ name: 'Windows', controllerPort: 1, startChannel: 6, nodeCount: 8, channels: 8, channelsPerPixel: 1 }),
        mi({ name: 'Globes', controllerPort: 5, startChannel: 14, nodeCount: 50, channels: 150, channelsPerPixel: 3 }),
    ];
    const device: ControllerPort[] = [
        { port: 1, pixels: 5, startChannel: 1, endChannel: 15, colorOrder: 'RGB' },
        { port: 5, pixels: 50, startChannel: 14, endChannel: 163, colorOrder: 'RGB' },
    ];

    it('are counted in channels beside pixels', () => {
        const intent = portIntentFromModelIntents(layout);
        expect(intent.map((p) => [p.port, p.pixels, p.channels])).toEqual([
            [1, 13, 13],
            [5, 50, 150],
        ]);
    });

    it('agree with a controller that holds them as three-channel pixels', () => {
        const rows = reconcilePorts(portIntentFromModelIntents(layout), device);
        expect(rows.map((r) => [r.port, r.drift, r.actualChannels])).toEqual([
            [1, 'ok', 15],
            [5, 'ok', 150],
        ]);
        const map = buildPortMap(layout, undefined, device);
        expect(map.rows.filter((r) => r.drift)).toEqual([]);
        expect(map.rows[0]).toMatchObject({
            intendedPixels: 13,
            intendedChannels: 13,
            actualPixels: 5,
            actualChannels: 15,
        });
        expect(map.boxes.find((b) => b.model === 'Outlets')).toMatchObject({ totalPixels: 4, totalChannels: 4 });
    });

    it('still show a port holding the wrong count', () => {
        const short = [{ ...device[0], pixels: 4 }, device[1]];
        expect(reconcilePorts(portIntentFromModelIntents(layout), short)[0].drift).toBe('count');
        expect(buildPortMap(layout, undefined, short).rows[0].drift).toBe(true);
    });

    it('read as nodes, while three- and four-channel lights read as pixels', () => {
        expect(nodeCountLabel(13, 13)).toBe('13 nodes · 13 ch');
        expect(nodeCountLabel(1, 1)).toBe('1 node · 1 ch');
        expect(nodeCountLabel(50, 150)).toBe('50 px · 150 ch');
        expect(nodeCountLabel(10, 40)).toBe('10 px · 40 ch');
        expect(nodeCountLabel(50)).toBe('50 px');
    });
});

describe('port settings in the intent', () => {
    it("carries the first string's color order, brightness and gamma onto the port", () => {
        const out = portIntentFromModelIntents([
            mi({ name: 'Arch', controllerPort: 1, startChannel: 301, nodeCount: 50, brightness: 80 }),
            mi({ name: 'Tree', controllerPort: 1, startChannel: 1, nodeCount: 100, colorOrder: 'GRB', gamma: 2.2 }),
            mi({ name: 'Star', controllerPort: 2, startChannel: 1000, nodeCount: 10 }),
        ]);
        expect(out[0]).toMatchObject({ port: 1, colorOrder: 'GRB', gamma: 2.2 });
        expect(out[0].brightness).toBeUndefined();
        expect(out[1].colorOrder).toBeUndefined();
        expect(expandIntentStrings([mi({ name: 'Arch', controllerPort: 1, brightness: 80 })])[0].brightness).toBe(80);
    });
});

describe('a port with a grouped model', () => {
    const intents = [
        mi({ name: 'A', controllerPort: 1, startChannel: 1, nodeCount: 5, channels: 15 }),
        mi({ name: 'G', controllerPort: 1, startChannel: 16, nodeCount: 2, channels: 6, groupCount: 3 }),
    ];
    const device = (pixels: number): ControllerPort[] => [{ port: 1, pixels, startChannel: 1 }];

    it('says how many pixels it lights as well as how many it has', () => {
        expect(portIntentFromModelIntents(intents)[0]).toMatchObject({ pixels: 7, litPixels: 11 });
        expect(portIntentFromModelIntents([intents[0]])[0].litPixels).toBeUndefined();
    });

    it('agrees with a device that counts either way, and with no other count', () => {
        const intent = portIntentFromModelIntents(intents);
        expect(reconcilePorts(intent, device(7))[0].drift).toBe('ok');
        expect(reconcilePorts(intent, device(11))[0].drift).toBe('ok');
        expect(reconcilePorts(intent, device(9))[0].drift).toBe('count');
    });

    it('holds a string the player wires to no nulls on the controller', () => {
        const wired = portIntentFromModelIntents([{ ...intents[0], playerWired: true }]);
        expect(wired[0]).toMatchObject({ nullPixels: 0, endNullPixels: 0 });
        const have: ControllerPort[] = [{ port: 1, pixels: 5, startChannel: 1, nullPixels: 2 }];
        expect(reconcilePorts(wired, have, undefined, undefined, { check: 'specified' })[0].drift).toBe('settings');
        expect(
            reconcilePorts(portIntentFromModelIntents([intents[0]]), have, undefined, undefined, {
                check: 'specified',
            })[0].drift,
        ).toBe('ok');
    });
});
