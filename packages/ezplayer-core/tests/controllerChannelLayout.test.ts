import { describe, expect, it } from 'vitest';
import {
    layoutControllerChannels,
    portProtocolKind,
    roundToUniverses,
    type PortModel,
} from '../src/util/controllerChannelLayout';

const px = (name: string, port: number, channels: number, p: Partial<PortModel> = {}): PortModel => ({
    name,
    protocol: 'ws2811',
    port,
    channels,
    ...p,
});
const dmx = (
    name: string,
    port: number,
    channels: number,
    dmxChannel: number,
    p: Partial<PortModel> = {},
): PortModel => ({
    name,
    protocol: 'DMX-Pro',
    port,
    channels,
    dmxChannel,
    ...p,
});

describe('portProtocolKind', () => {
    it('sorts protocols into the ways they are laid out', () => {
        expect(portProtocolKind('ws2811')).toBe('pixel');
        expect(portProtocolKind('Virtual Matrix')).toBe('pixel');
        expect(portProtocolKind('DMX-Open')).toBe('serial');
        expect(portProtocolKind('LOR')).toBe('serial');
        expect(portProtocolKind('LED Panel Matrix')).toBe('panel');
        expect(portProtocolKind('PWM')).toBe('other');
    });
});

describe('layoutControllerChannels', () => {
    it('lays ports end to end, each port in chain order', () => {
        const l = layoutControllerChannels([
            px('Star', 2, 150),
            px('Topper', 1, 30, { chain: '>Tree' }),
            px('Tree', 1, 300),
            px('Loose', 0, 99),
        ]);
        expect(l.starts).toEqual({ Tree: 1, Topper: 301, Star: 331 });
        expect(l.order).toEqual(['Tree', 'Topper', 'Star']);
        expect(l.channels).toBe(480);
    });

    it('is one channel when nothing is on a port', () => {
        expect(layoutControllerChannels([px('Loose', 0, 99)]).channels).toBe(1);
    });

    it('puts smart remotes of a port in order, a port limited to one receiver after the others', () => {
        const l = layoutControllerChannels([
            px('B', 1, 30, { smartRemote: 2, srMaxCascade: 2 }),
            px('A', 1, 30, { smartRemote: 1, srMaxCascade: 2 }),
            px('Only', 1, 30, { smartRemote: 1, srMaxCascade: 1 }),
            px('C', 2, 30),
        ]);
        expect(l.order).toEqual(['A', 'B', 'Only', 'C']);
    });

    it('takes a missing receiver limit as 1, as xLights does', () => {
        const l = layoutControllerChannels([
            px('Second', 1, 30, { smartRemote: 2 }),
            px('First', 1, 30, { smartRemote: 1, srMaxCascade: 1 }),
        ]);
        expect(l.order).toEqual(['First', 'Second']);
    });

    it('orders groups by protocol name before port, so serial ports come ahead of ws2811', () => {
        const models = [
            px('Arch', 1, 150),
            dmx('Par1', 2, 10, 1),
            dmx('Par2', 2, 10, 11),
            px('Strip', 2, 60, { protocol: 'apa102' }),
        ];
        const l = layoutControllerChannels(models);
        expect(l.starts).toEqual({ Strip: 1, Par1: 61, Par2: 71, Arch: 81 });
        // HinksPix: serial after pixels.
        const h = layoutControllerChannels(models, { dmxAfterPixels: true });
        expect(h.starts).toEqual({ Strip: 1, Arch: 61, Par1: 211, Par2: 221 });
    });

    it('places serial models at their channel on the port, gaps and all, and chains the ones without one', () => {
        const l = layoutControllerChannels([
            dmx('Head', 1, 16, 33),
            dmx('Fog', 1, 2, 1),
            dmx('Tail', 1, 4, 0, { chain: '>Head' }),
        ]);
        expect(l.starts).toEqual({ Fog: 1, Head: 33, Tail: 49 });
        expect(l.channels).toBe(52);
    });

    it('gives a serial port whole universes when the controller needs that', () => {
        const l = layoutControllerChannels([dmx('Fog', 1, 2, 5), px('Arch', 1, 150)], { fullUniverseForDmx: 510 });
        // The port's first model is not at channel 1; the port still ends on a universe boundary.
        expect(l.starts.Fog).toBe(5);
        expect(l.starts.Arch).toBe(511);
    });

    it('starts a second leader of a port over the first, as xLights does', () => {
        const l = layoutControllerChannels([px('A', 1, 150), px('B', 1, 60), px('C', 1, 30, { chain: '>A' })]);
        expect(l.starts).toEqual({ A: 1, C: 151, B: 1 });
        expect(l.channels).toBe(180);
    });

    it('treats a model chained to something off the port as a leader', () => {
        const l = layoutControllerChannels([px('A', 1, 150, { chain: '>Gone' }), px('B', 1, 60, { chain: '>A' })]);
        expect(l.starts).toEqual({ A: 1, B: 151 });
    });

    it('keeps one model on an LED panel port', () => {
        const l = layoutControllerChannels([
            px('Panel', 1, 12288, { protocol: 'LED Panel Matrix' }),
            px('Extra', 1, 300, { protocol: 'LED Panel Matrix', chain: '>Panel' }),
        ]);
        expect(l.starts).toEqual({ Panel: 1 });
        expect(l.dropped).toEqual(['Extra']);
    });
});

describe('roundToUniverses', () => {
    it('rounds up to whole universes', () => {
        expect(roundToUniverses(64, 510)).toBe(510);
        expect(roundToUniverses(1020, 510)).toBe(1020);
        expect(roundToUniverses(1021, 510)).toBe(1530);
        expect(roundToUniverses(64, 0)).toBe(64);
    });
});
