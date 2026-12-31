/**
 * Where each model on a controller's ports sits in that controller's channels,
 * worked out from the wiring alone: which port, which smart remote, what
 * follows what.
 *
 * This is the layout xLights gives a controller it manages ("auto layout"):
 * the same grouping, the same order, the same quirks.  A controller laid out
 * here from an unchanged show therefore gets the channels its xLights files
 * already have, so it does not matter which of the two configured it.  After
 * a rewire the same rules lay out the new wiring.
 *
 * Follows ModelManager::ReworkStartChannel in xLights.
 */

/** A model on a controller port, as much as the layout needs of it. */
export interface PortModel {
    name: string;
    /** Protocol on the port as xLights has it: 'ws2811', 'DMX-Pro', 'LED Panel Matrix'... */
    protocol: string;
    /** 1-based port. */
    port: number;
    smartRemote?: number;
    /**
     * Most receivers the port's chain may have; 1 when absent, as in xLights,
     * which sorts a model limited to one after those allowed more.
     */
    srMaxCascade?: number;
    /** '>Name' when the model follows another on its port; '' or 'Beginning' when it leads. */
    chain?: string;
    /** Channels the model takes on the wire, from its first node's to its last's. */
    channels: number;
    /** Serial ports: the model's first channel on the port, 1-based; 1 when absent, as in xLights. */
    dmxChannel?: number;
}

export interface ControllerLayoutOptions {
    /** The controller wants its serial ports after its pixel ports (HinksPix). */
    dmxAfterPixels?: boolean;
    /**
     * Set to the universe size on an E1.31 / Art-Net controller whose serial
     * ports each take whole universes.
     */
    fullUniverseForDmx?: number;
}

export interface ControllerLayout {
    /** First channel of each model, 1-based from the controller's own first channel. */
    starts: Record<string, number>;
    /** Channels the controller needs: at least 1. */
    channels: number;
    /** Models in channel order of their groups, as laid out. */
    order: string[];
    /** A second model on an LED panel port: xLights takes it off the controller. */
    dropped: string[];
}

const SERIAL_PROTOCOLS = new Set([
    'dmx',
    'dmx512',
    'dmx-open',
    'opendmx',
    'dmx-pro',
    'lor',
    'lor enhanced',
    'renard',
    'genericserial',
    'pixelnet',
    'pixelnet-lynx',
    'pixelnet-open',
]);
const PANEL_PROTOCOLS = new Set([
    'LED Panel Matrix',
    'LED Panel Matrix - Hat/Cap/Cape',
    'LED Panel Matrix - ColorLight',
]);

export type PortProtocolKind = 'pixel' | 'serial' | 'panel' | 'other';

/** How a port protocol is laid out.  'other' (PWM and anything unknown to both lists) goes the serial way. */
export function portProtocolKind(protocol: string): PortProtocolKind {
    if (PANEL_PROTOCOLS.has(protocol)) return 'panel';
    if (protocol === 'Virtual Matrix') return 'pixel';
    const p = protocol.toLowerCase();
    if (SERIAL_PROTOCOLS.has(p)) return 'serial';
    if (p === 'pwm') return 'other';
    return 'pixel';
}

const two = (n: number) => String(n).padStart(2, '0');
const leads = (m: PortModel) => !m.chain || m.chain === 'Beginning';
const follows = (m: PortModel, last: string) => m.chain === last || m.chain === '>' + last;
const dmxOf = (m: PortModel) => m.dmxChannel ?? 1;

/** Byte order, as std::map<std::string> keeps its keys. */
function byBytes(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Lay out one controller.  Only models with a port and a protocol take part;
 * the rest keep whatever channels they have.
 */
export function layoutControllerChannels(models: PortModel[], opts: ControllerLayoutOptions = {}): ControllerLayout {
    const serialPrefix = opts.dmxAfterPixels ? 'zzz' : '';
    // xLights walks its models by name, and its groups by a text key: protocol first, then port, then receiver.
    const groups = new Map<string, PortModel[]>();
    for (const m of [...models].sort((a, b) => byBytes(a.name, b.name))) {
        if (m.port === 0 || !m.protocol) continue;
        const kind = portProtocolKind(m.protocol);
        const sr = (m.smartRemote ?? 0) + ((m.srMaxCascade ?? 1) === 1 ? 200 : 0);
        const key = (
            kind === 'pixel' && m.protocol !== 'Virtual Matrix'
                ? `${m.protocol}:${two(m.port)}:${two(sr)}`
                : `${serialPrefix}${m.protocol}:${two(m.port)}`
        ).toLowerCase();
        groups.set(key, [...(groups.get(key) ?? []), m]);
    }

    const starts: Record<string, number> = {};
    const order: string[] = [];
    const dropped: string[] = [];
    let ch = 1;
    for (const key of [...groups.keys()].sort(byBytes)) {
        const rest = [...groups.get(key)!];
        const names = new Set(rest.map((m) => m.name));
        // A model chained to one that is not on the port leads; with no leader at all, the first one does.
        const list = rest.map((m) => (!leads(m) && !names.has(m.chain!.slice(1)) ? { ...m, chain: '' } : m));
        if (!list.some(leads)) list[0] = { ...list[0], chain: '' };

        const kind = portProtocolKind(list[0].protocol);
        const sorted: PortModel[] = [];
        let last = '';
        const chstart = ch;

        if (kind === 'pixel') {
            while (list.length) {
                const i = list.findIndex((m) => (leads(m) && last === '') || follows(m, last));
                if (i < 0) {
                    // The chain is broken: the rest go in as they come.
                    sorted.push(...list.splice(0));
                    break;
                }
                last = list[i].name;
                sorted.push(...list.splice(i, 1));
            }
        } else if (kind === 'panel') {
            sorted.push(...list.splice(0));
        } else {
            // Serial ports go by the channel each model is given on the port, or by chain.
            const maxdmx = Math.max(512, ...list.map(dmxOf));
            for (let dmx = 1; list.length && dmx <= maxdmx; ++dmx) {
                const i = list.findIndex((m) => (leads(m) && dmxOf(m) === dmx) || (last !== '' && follows(m, last)));
                if (i < 0) continue;
                last = list[i].name;
                sorted.push(...list.splice(i, 1));
            }
            sorted.push(...list.splice(0));
        }

        sorted.forEach((m, idx) => {
            if (kind === 'pixel') {
                if (follows(m, last) || (leads(m) && last === '')) {
                    starts[m.name] = ch;
                    ch += m.channels;
                } else {
                    // A leader, or a model whose chain is broken: back at the port's first channel, over what is there.
                    starts[m.name] = chstart;
                    ch = Math.max(ch, chstart + m.channels);
                }
                last = m.name;
                order.push(m.name);
            } else if (kind === 'panel') {
                if (!leads(m)) {
                    dropped.push(m.name);
                    return;
                }
                starts[m.name] = chstart;
                ch = Math.max(ch, chstart + m.channels);
                last = m.name;
                order.push(m.name);
            } else {
                const dmx = dmxOf(m);
                if (idx === 0 && opts.fullUniverseForDmx) ch += dmx - 1;
                if (last !== '' && dmx === 0 && follows(m, last)) {
                    starts[m.name] = ch;
                    ch += m.channels;
                } else {
                    const at = chstart + dmx - 1;
                    starts[m.name] = at;
                    ch = Math.max(ch, at + m.channels);
                }
                last = m.name;
                order.push(m.name);
                const uni = opts.fullUniverseForDmx;
                if (uni && idx === sorted.length - 1 && (ch - 1) % uni !== 0) ch += uni - ((ch - 1) % uni);
            }
        });
    }
    return { starts, channels: Math.max(1, ch - 1), order, dropped };
}

/** Channels an E1.31 / Art-Net controller is given for a layout: whole universes of one size. */
export function roundToUniverses(channels: number, universeSize: number): number {
    if (universeSize <= 0) return channels;
    return Math.ceil(channels / universeSize) * universeSize;
}
