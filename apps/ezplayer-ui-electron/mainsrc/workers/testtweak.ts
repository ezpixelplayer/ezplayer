/*
 * Test + Tweak, playback-worker side: owns the show's tweak document
 * (<showFolder>/.ezplayer/testtweak.json), turns it into output trims and
 * wiring for the pixel pipeline and into upload intents for the controllers,
 * and runs the test pattern.
 */

import fsp from 'fs/promises';
import * as path from 'path';
import {
    effectiveTweak,
    emptyTestTweakDoc,
    getPortSR,
    ignoredSequenceModels,
    isNeutralTweak,
    modelSpreadsAcrossPorts,
    NEUTRAL_COLOR_TEMP_K,
    normalizeActiveTest,
    normalizeTestTweakDoc,
    planChunkWiring,
    resolveTestTargets,
    tweakedModelNames,
    type ActiveTest,
    type ControllerModelIntent,
    type ModelPortChunk,
    type TestTweakDoc,
    type TestTweakSnapshot,
    type TestTweakStatus,
    type SpareChannels,
    type TweakControllerInfo,
    type TweakModelInfo,
    type WiringModel,
    type WiringPlan,
    type XlWireRun,
    type XlModelGroup,
} from '@ezplayer/ezplayer-core';
import { colorTemperatureScale, type ControllerSideSettings, type OutputModelAdjust } from '@ezplayer/epp';
import type { XlControllerInfo, XlModelChannelInfo } from 'xllayoutcalcs';
import type { PixelPipeline, WiredRun } from './pixelpipeline';

export type TestTweakCommand =
    /** `xlGroups` adds the show's xLights model groups to the answer. */
    | { op: 'get'; xlGroups?: boolean }
    /** Replace the whole document. */
    | { op: 'setDoc'; doc: unknown }
    /** Start, or replace, the running test. */
    | { op: 'start'; test: unknown }
    | { op: 'stop' };

export type TestTweakResult = ({ ok: true } & TestTweakSnapshot) | { ok: false; error: string };

export const TEST_TWEAK_FILE = 'testtweak.json';

const EMPTY_PLAN: WiringPlan = { overridden: [], carried: [], strings: [], problems: [], resized: [] };

function channelsPerNode(m: XlModelChannelInfo): number {
    return m.nodeCount > 0 ? Math.max(1, Math.round(m.channelCount / m.nodeCount)) : 3;
}

/**
 * A model's location on the data line (wire), used fto size controller ports.
 * A Custom model whose data grid skips node numbers keeps node N
 * at start + (N-1) * channels per node, so a skipped number is a position the
 * port still clocks out (as 0s): the wire is longer than the model's node
 * count, and starts lower when a string's first number is one of the skipped.
 * Every model has its own node count from its own start channel.
 */
export function wireExtentOf(m: XlModelChannelInfo): {
    startChannel: number;
    nodeCount: number;
    channels: number;
    /** Positions per physical string, the skipped ones included. */
    stringNodeCounts: number[];
    /** The wire has positions the model has no node for. */
    skips: boolean;
} {
    const wire = m.stringWireNodeCounts;
    const skips =
        !!wire && wire.length === m.stringNodeCounts.length && wire.some((n, i) => n !== m.stringNodeCounts[i]);
    if (!skips) {
        return {
            startChannel: m.startChannel,
            nodeCount: m.nodeCount,
            channels: m.channelCount,
            stringNodeCounts: m.stringNodeCounts,
            skips: false,
        };
    }
    const nodeCount = wire.reduce((a, n) => a + n, 0);
    return {
        startChannel: Math.min(m.startChannel, ...m.stringStartChannels),
        nodeCount,
        channels: nodeCount * channelsPerNode(m),
        stringNodeCounts: wire,
        skips: true,
    };
}

/** 'GRB' and the like from a plain three-color string type's channel offsets. */
function stringOrderOf(m: XlModelChannelInfo): string | undefined {
    if (!m.simple || !m.rgbOffsets) return undefined;
    const o: string[] = [];
    o[m.rgbOffsets.r] = 'R';
    o[m.rgbOffsets.g] = 'G';
    o[m.rgbOffsets.b] = 'B';
    const s = o.join('');
    return s.length === 3 ? s : undefined;
}

/** The output settings a document asks for, by model, leaving out the models it sets nothing on. */
export function adjustFromDoc(doc: TestTweakDoc): Record<string, OutputModelAdjust> {
    const out: Record<string, OutputModelAdjust> = {};
    for (const name of tweakedModelNames(doc)) {
        const e = effectiveTweak(doc, name);
        if (isNeutralTweak(e)) continue;
        const a: OutputModelAdjust = {};
        if (e.colorOrder) a.colorOrder = e.colorOrder;
        // A value set here takes the place of the layout's, so 1 and 100% are passed on like any other.
        if (e.gamma !== undefined) a.gamma = e.gamma;
        if (e.brightness !== undefined) a.brightness = e.brightness;
        if (e.colorTempK !== undefined && e.colorTempK !== NEUTRAL_COLOR_TEMP_K)
            a.gain = colorTemperatureScale(e.colorTempK);
        out[name] = a;
    }
    return out;
}

/** Where each model sits in channel space, for the wiring planner. */
export function wiringModelsFrom(
    models: XlModelChannelInfo[],
    controllers: XlControllerInfo[],
    xlChunks: Map<string, ModelPortChunk[]> = xlChunksFrom(models),
): WiringModel[] {
    return models
        .filter((m) => m.nodeCount > 0 && m.channelCount > 0)
        .map((m) => {
            const cpn = channelsPerNode(m);
            // The controller that carries the model's channels, whatever the model says it is plugged into.
            const carrier = controllers.find(
                (c) => m.startChannel >= c.startChannel && m.startChannel < c.startChannel + c.maxChannels,
            );
            const perString =
                m.stringStartChannels.length > 1 && m.stringStartChannels.length === m.stringNodeCounts.length
                    ? m.stringNodeCounts.reduce((a, n) => a + n, 0) === m.nodeCount
                    : false;
            const xl = xlChunks.get(m.name);
            return {
                name: m.name,
                controller: carrier?.name ?? m.controllerName ?? '',
                nodeCount: m.nodeCount,
                channelsPerNode: cpn,
                spans: wireSpansOf(m, perString),
                ...(xl ? { xlChunks: xl } : {}),
                ...(groupCountOf(m) > 1 ? { groupCount: groupCountOf(m) } : {}),
            };
        });
}

/** On a controller port at all; the caller's test narrows it to pixel ports. */
const onAPort = (m: XlModelChannelInfo) => !!m.controllerName && m.controllerPort > 0;

/**
 * Every pixel-port model's xLights wiring as chunks, so the planner can lay a
 * model out again without the document saying anything about it.
 *
 * A chunk's position number is its string's place on the port in the layout
 * (10 for the lowest start channel, 20 for the next).  The controller
 * connection's null pixels and reversal become the chunk's own, which the
 * player then does: a string moved or split by the plan cannot leave them to
 * the controller.  So do its zig-zag, as chunks that run backwards, and its
 * grouping: a skipped position of a grouped model is as many black pixels as
 * a node is lit ones.
 */
export function xlChunksFrom(
    models: XlModelChannelInfo[],
    onPixelPort: (m: XlModelChannelInfo) => boolean = onAPort,
): Map<string, ModelPortChunk[]> {
    interface WireString {
        model: string;
        key: string;
        channel: number;
        chunks: ModelPortChunk[];
    }
    const strings: WireString[] = [];
    for (const m of models) {
        if (!(m.nodeCount > 0 && m.channelCount > 0) || !onAPort(m) || !onPixelPort(m)) continue;
        const cc = m.controllerConnection;
        const holey = wireExtentOf(m).skips;
        const perString =
            m.stringStartChannels.length > 1 &&
            m.stringStartChannels.length === m.stringNodeCounts.length &&
            m.stringNodeCounts.reduce((a, n) => a + n, 0) === m.nodeCount;
        const spans = wireSpansOf(m, perString);
        const runsOf: XlWireRun[][] = (holey && xlWireOf(m)) || spans.map((s) => [{ nodeCount: s.nodeCount }]);
        // A model xLights wires as one line keeps all its strings on its own port, as one string to the controller.
        const spreads = modelSpreadsAcrossPorts(m.displayAs);
        const wires = spreads ? runsOf : [runsOf.flat()];
        const group = groupCountOf(m);
        // Zig-zag folds are counted in pixels; one that cuts a node's repeats in two is left alone.
        const fold = cc?.zigZag && cc.zigZag > 1 && cc.zigZag % group === 0 ? cc.zigZag / group : 0;
        let node = 0;
        wires.forEach((runs, i) => {
            const at = spreads
                ? getPortSR(
                      i + 1,
                      m.controllerPort,
                      cc?.smartRemote ?? 0,
                      cc?.srCascadeOnPort ?? false,
                      cc?.srMaxCascade ?? 1,
                  )
                : { port: m.controllerPort, smartRemote: cc?.smartRemote ?? 0 };
            // The string as positions on the wire: runs of nodes, and the positions between them that have none.
            let wire: WireItem[] = [];
            for (const r of runs) {
                if (r.nullBefore) wire.push({ count: r.nullBefore });
                if (r.nodeCount > 0) wire.push({ node, count: r.nodeCount });
                if (r.nullAfter) wire.push({ count: r.nullAfter });
                node += r.nodeCount;
            }
            // As a controller does them: the folds first, then the whole string turned round.
            if (fold) wire = zigZagWire(wire, fold);
            if (cc?.reverse) wire = reverseWire(wire);
            const chunks: ModelPortChunk[] = [];
            let lead = 0;
            for (const w of joinWire(wire)) {
                if (w.node === undefined) {
                    // A node position repeats like any other, so a skipped one is that many black pixels.
                    const black = w.count * group;
                    const prev = chunks[chunks.length - 1];
                    if (prev) prev.nullAfter = (prev.nullAfter ?? 0) + black;
                    else lead += black;
                    continue;
                }
                chunks.push({
                    nodeStart: w.node,
                    nodeCount: w.count,
                    controller: m.controllerName!,
                    port: at.port,
                    order: 0,
                    ...(at.smartRemote ? { smartRemote: at.smartRemote } : {}),
                    ...(lead ? { nullBefore: lead } : {}),
                    ...(w.reverse ? { reverse: true } : {}),
                });
                lead = 0;
            }
            if (!chunks.length) return;
            const first = chunks[0];
            const last = chunks[chunks.length - 1];
            if (cc?.nullNodes) first.nullBefore = (first.nullBefore ?? 0) + cc.nullNodes;
            if (cc?.endNullNodes) last.nullAfter = (last.nullAfter ?? 0) + cc.endNullNodes;
            strings.push({
                model: m.name,
                key: `${m.controllerName}\u0000${at.port}\u0000${at.smartRemote}`,
                channel: spans[i]?.channel ?? m.startChannel,
                chunks,
            });
        });
    }
    strings.sort((a, b) => a.key.localeCompare(b.key) || a.channel - b.channel || a.model.localeCompare(b.model));
    const out = new Map<string, ModelPortChunk[]>();
    let key: string | undefined;
    let place = 0;
    for (const s of strings) {
        place = s.key === key ? place + 1 : 1;
        key = s.key;
        // Runs of one string share its place, in wire order; more than ten are fitted in between.
        const n = s.chunks.length;
        s.chunks.forEach((c, j) => (c.order = 10 * place + (n <= 10 ? j : Math.round((9000 * j) / (n - 1)) / 1000)));
        out.set(s.model, [...(out.get(s.model) ?? []), ...s.chunks]);
    }
    return out;
}

/** A stretch of a string's wire: `count` nodes from `node`, or that many positions with no node. */
interface WireItem {
    node?: number;
    count: number;
    /** The nodes go out last to first. */
    reverse?: boolean;
}

function reverseWire(wire: WireItem[]): WireItem[] {
    return [...wire].reverse().map((w) => (w.node === undefined ? w : { ...w, reverse: !w.reverse }));
}

/** Turn every second stretch of `fold` positions round; a short last stretch is left as it is. */
function zigZagWire(wire: WireItem[], fold: number): WireItem[] {
    const total = wire.reduce((a, w) => a + w.count, 0);
    if (fold >= total) return wire;
    const out: WireItem[] = [];
    let rest = wire.map((w) => ({ ...w }));
    for (let at = 0, n = 0; at < total; at += fold, ++n) {
        // Cut the next stretch off the front.
        const part: WireItem[] = [];
        let need = Math.min(fold, total - at);
        while (need > 0) {
            const w = rest[0];
            const take = Math.min(need, w.count);
            part.push({ ...w, count: take });
            if (take === w.count) rest = rest.slice(1);
            else rest[0] = { ...w, count: w.count - take, ...(w.node === undefined ? {} : { node: w.node + take }) };
            need -= take;
        }
        out.push(...(n % 2 && at + fold <= total ? reverseWire(part) : part));
    }
    return out;
}

/** Put back together what a fold cut without turning: neighbours that carry on from one another. */
function joinWire(wire: WireItem[]): WireItem[] {
    const out: WireItem[] = [];
    for (const w of wire) {
        const p = out[out.length - 1];
        const follows =
            p &&
            (w.node === undefined
                ? p.node === undefined
                : p.node !== undefined &&
                  !!p.reverse === !!w.reverse &&
                  (w.reverse ? w.node + w.count === p.node : p.node + p.count === w.node));
        if (!follows) out.push({ ...w });
        else {
            if (w.reverse) p.node = w.node;
            p.count += w.count;
        }
    }
    return out;
}

/** Pixels the controller connection gives each node. */
function groupCountOf(m: XlModelChannelInfo): number {
    const g = m.controllerConnection?.groupCount;
    return g !== undefined && g > 1 ? Math.floor(g) : 1;
}

/**
 * The per-string settings a model's controller applies in the xLights layout,
 * which the player takes over when it wires the model: what the controller
 * connection sets, else the controller's default where xLights manages every
 * setting of that controller.  One left out is not known here (the controller
 * keeps whatever it has), so it is left with the controller.
 */
export interface ControllerSettingsOfModel {
    /** Percent. */
    brightness?: number;
    gamma?: number;
    colorOrder?: string;
    groupCount?: number;
}

export function controllerSettingsOf(
    m: XlModelChannelInfo,
    controllers: XlControllerInfo[],
): ControllerSettingsOfModel {
    const cc = m.controllerConnection;
    const ctrl = controllers.find((c) => c.name === m.controllerName);
    const managed = !!ctrl?.fullxLightsControl;
    const out: ControllerSettingsOfModel = {};
    const brightness = cc?.brightness ?? (managed ? (ctrl?.defaultBrightnessUnderFullControl ?? 100) : undefined);
    const gamma = cc?.gamma ?? (managed ? (ctrl?.defaultGammaUnderFullControl ?? 1) : undefined);
    const colorOrder = cc?.colorOrder ?? (managed ? 'RGB' : undefined);
    if (brightness !== undefined) out.brightness = brightness;
    if (gamma !== undefined) out.gamma = gamma;
    if (colorOrder !== undefined) out.colorOrder = colorOrder;
    if (cc?.groupCount !== undefined || managed) out.groupCount = groupCountOf(m);
    return out;
}

/** The part of those the player has work to do for: nothing for 100%, gamma 1 and RGB. */
export function controllerSideOf(
    m: XlModelChannelInfo,
    controllers: XlControllerInfo[],
): ControllerSideSettings | undefined {
    const s = controllerSettingsOf(m, controllers);
    const out: ControllerSideSettings = {};
    if (s.brightness !== undefined && s.brightness !== 100)
        out.brightness = Math.min(1, Math.max(0, s.brightness / 100));
    if (s.gamma !== undefined && s.gamma > 0 && s.gamma !== 1) out.gamma = s.gamma;
    if (s.colorOrder && s.colorOrder.toUpperCase() !== 'RGB') out.colorOrder = s.colorOrder.toUpperCase();
    return Object.keys(out).length ? out : undefined;
}

/** The channels a model's wire takes up, by string; the skipped positions of a holey Custom model included. */
function wireSpansOf(
    m: XlModelChannelInfo,
    perString: boolean,
): { nodeStart: number; nodeCount: number; channel: number }[] {
    if (wireExtentOf(m).skips) {
        let at = 0;
        return m.stringWireNodeCounts
            .map((n, i) => {
                const s = { nodeStart: at, nodeCount: n, channel: m.stringStartChannels[i] };
                at += n;
                return s;
            })
            .filter((s) => s.nodeCount > 0);
    }
    if (!perString) return [{ nodeStart: 0, nodeCount: m.nodeCount, channel: m.startChannel }];
    let node = 0;
    return m.stringNodeCounts.map((n, i) => {
        const s = { nodeStart: node, nodeCount: n, channel: m.stringStartChannels[i] };
        node += n;
        return s;
    });
}

/**
 * Channels of each controller that no model's wire uses: room for black
 * pixels the player adds, and for strings moved in from another controller.
 */
export function spareChannelsFrom(models: XlModelChannelInfo[], controllers: XlControllerInfo[]): SpareChannels {
    const used: [number, number][] = [];
    for (const m of models) {
        if (m.channelCount > 0) used.push([m.startChannel, m.startChannel + m.channelCount]);
        if (!(m.nodeCount > 0 && m.channelCount > 0)) continue;
        const cpn = channelsPerNode(m);
        const perString =
            m.stringStartChannels.length > 1 &&
            m.stringStartChannels.length === m.stringNodeCounts.length &&
            m.stringNodeCounts.reduce((a, n) => a + n, 0) === m.nodeCount;
        for (const s of wireSpansOf(m, perString)) used.push([s.channel, s.channel + s.nodeCount * cpn]);
    }
    used.sort((a, b) => a[0] - b[0]);
    const out: SpareChannels = {};
    for (const c of controllers) {
        const end = c.startChannel + c.maxChannels;
        const free: { channel: number; count: number }[] = [];
        let at = c.startChannel;
        for (const [lo, hi] of used) {
            if (hi <= at) continue;
            if (lo >= end) break;
            if (lo > at) free.push({ channel: at, count: lo - at });
            at = Math.max(at, hi);
        }
        if (at < end) free.push({ channel: at, count: end - at });
        if (free.length) out[c.name] = free;
    }
    return out;
}

/** A holey Custom model's strings as runs of nodes with the skipped positions around them. */
export function xlWireOf(m: XlModelChannelInfo): XlWireRun[][] | undefined {
    const runs = m.stringWireRuns;
    if (!runs || !wireExtentOf(m).skips) return undefined;
    return runs.map((string, i) => {
        const out: XlWireRun[] = [];
        let at = 0;
        string.forEach((r, j) => {
            const gap = r.offset - at;
            // The gap before the first run leads it; every later gap trails the run before.
            if (gap > 0 && j === 0) out.push({ nodeCount: r.nodeCount, nullBefore: gap });
            else {
                if (gap > 0) out[out.length - 1].nullAfter = gap;
                out.push({ nodeCount: r.nodeCount });
            }
            at = r.offset + r.nodeCount;
        });
        const tail = (m.stringWireNodeCounts[i] ?? at) - at;
        if (tail > 0 && out.length) out[out.length - 1].nullAfter = tail;
        return out;
    });
}

/**
 * Rewrite per-controller upload intents for the models a wiring plan
 * overrides: their xLights intent goes, and each planned string becomes an
 * intent of its own on its port, at the channels the plan gave it.
 */
export function rewriteIntentsForPlan(
    byController: Map<string, ControllerModelIntent[]>,
    plan: WiringPlan,
    models: XlModelChannelInfo[],
    baseIntentOf: (m: XlModelChannelInfo) => ControllerModelIntent,
    controllers: XlControllerInfo[] = [],
): void {
    if (!plan.overridden.length) return;
    const overridden = new Set(plan.overridden);
    for (const [name, intents] of byController) {
        byController.set(
            name,
            intents.filter((i) => !overridden.has(i.name)),
        );
    }
    const byName = new Map(models.map((m) => [m.name, m]));
    for (const s of plan.strings) {
        const m = byName.get(s.model);
        if (!m) continue;
        const cpn = channelsPerNode(m);
        const base = baseIntentOf(m);
        // Black pixels and a node's repeats are the player's: to the controller the piece is one plain string, as long as all of it.
        const positions = (s.nullBefore ?? 0) + s.nodeCount * (s.groupCount ?? 1) + (s.nullAfter ?? 0);
        const intent: ControllerModelIntent = {
            ...base,
            controllerPort: s.port,
            protocol: base.protocol || 'ws2811',
            startChannel: s.channel,
            nodeCount: positions,
            channels: positions * cpn,
            channelsPerPixel: cpn,
        };
        // The chunk is one string on one port: the model's own spread and cascade no longer apply.
        delete intent.stringStartChannels;
        delete intent.stringNodeCounts;
        delete intent.stringChannels;
        delete intent.srCascadeOnPort;
        delete intent.srMaxCascade;
        delete intent.nullPixels;
        delete intent.endNullPixels;
        delete intent.reverse;
        delete intent.zigZag;
        // ...and the upload has to say so, or the controller keeps the nulls and direction it had there.
        intent.playerWired = true;
        // The settings the player applies for the model are neutral on the controller; the rest stay the controller's own.
        const mine = controllerSettingsOf(m, controllers);
        delete intent.brightness;
        delete intent.gamma;
        delete intent.colorOrder;
        delete intent.groupCount;
        if (mine.brightness !== undefined) intent.brightness = 100;
        if (mine.gamma !== undefined) intent.gamma = 1;
        if (mine.colorOrder !== undefined) intent.colorOrder = 'RGB';
        if (mine.groupCount !== undefined) intent.groupCount = 1;
        delete intent.smartRemote;
        if (s.smartRemote > 0) intent.smartRemote = s.smartRemote;
        const arr = byController.get(s.controller) ?? [];
        arr.push(intent);
        byController.set(s.controller, arr);
    }
}

export interface TestTweakHooks {
    log: (level: 'info' | 'warn' | 'error', msg: string) => void;
    /** Whether a model on a controller port is on a pixel port (not serial, not a matrix).  Every one is when absent. */
    onPixelPort?: (m: XlModelChannelInfo) => boolean;
    /** The wiring plan changed: upload intents need rebuilding and republishing. */
    onWiringChanged: () => void;
}

export class TestTweakService {
    doc: TestTweakDoc = emptyTestTweakDoc();
    plan: WiringPlan = EMPTY_PLAN;
    private revision = 0;
    private showFolder?: string;
    private models: XlModelChannelInfo[] = [];
    private controllers: XlControllerInfo[] = [];
    private xlGroups: XlModelGroup[] = [];
    private xlChunks = new Map<string, ModelPortChunk[]>();
    private pipeline?: PixelPipeline;
    private active?: ActiveTest;

    constructor(private readonly hooks: TestTweakHooks) {}

    private file(): string | undefined {
        return this.showFolder ? path.join(this.showFolder, '.ezplayer', TEST_TWEAK_FILE) : undefined;
    }

    /** Read the show's document. A missing file is an empty document; an unreadable one is reported and left on disk. */
    async load(showFolder: string): Promise<void> {
        if (showFolder !== this.showFolder) {
            this.active = undefined;
            this.showFolder = showFolder;
        }
        this.doc = emptyTestTweakDoc();
        const file = this.file()!;
        try {
            this.doc = normalizeTestTweakDoc(JSON.parse(await fsp.readFile(file, 'utf8')));
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
                this.hooks.log(
                    'warn',
                    `[testtweak] ${file} could not be read (${(e as Error).message}); starting with no tweaks`,
                );
            }
        }
        ++this.revision;
    }

    private async save(): Promise<void> {
        const file = this.file();
        if (!file) throw new Error('no show folder');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(this.doc, null, 2), 'utf8');
        await fsp.rename(tmp, file);
    }

    /** The show as just parsed from the xLights files. */
    setShow(models: XlModelChannelInfo[], controllers: XlControllerInfo[], xlGroups: XlModelGroup[] = []): void {
        this.models = models;
        this.controllers = controllers;
        this.xlGroups = xlGroups;
        this.xlChunks = xlChunksFrom(models, this.hooks.onPixelPort);
        this.replan();
    }

    /** Model types and xLights groups, for other listings of the show's models (the overlay targets). */
    showModels(): { types: Map<string, string>; groups: XlModelGroup[] } {
        return { types: new Map(this.models.map((m) => [m.name, m.displayAs])), groups: this.xlGroups };
    }

    private replan(): boolean {
        const before = JSON.stringify([this.plan.overridden, this.plan.strings]);
        this.plan = this.models.length
            ? planChunkWiring(
                  this.doc,
                  wiringModelsFrom(this.models, this.controllers, this.xlChunks),
                  spareChannelsFrom(this.models, this.controllers),
                  this.controllers.map((c) => ({
                      name: c.name,
                      startChannel: c.startChannel,
                      channels: c.maxChannels,
                  })),
              )
            : EMPTY_PLAN;
        return before !== JSON.stringify([this.plan.overridden, this.plan.strings]);
    }

    /** Channels a controller needs when the wiring puts more on it than the xLights layout gives it. */
    resizedChannels(controller: string): number | undefined {
        return this.plan.resized.find((r) => r.controller === controller)?.channels;
    }

    /** Hook for the intent builders: apply the current plan to a controller-name map of intents. */
    rewriteIntents(
        byController: Map<string, ControllerModelIntent[]>,
        baseIntentOf: (m: XlModelChannelInfo) => ControllerModelIntent,
    ): void {
        rewriteIntentsForPlan(byController, this.plan, this.models, baseIntentOf, this.controllers);
    }

    /** A pipeline was built (or torn down): give it the trims, the wiring and any running test. */
    attach(pipeline: PixelPipeline | undefined): void {
        this.pipeline = pipeline;
        if (!pipeline) return;
        this.applyOutputs();
        if (this.active) this.runActive();
    }

    private applyOutputs(): void {
        this.pipeline?.configureOutputs({
            adjust: adjustFromDoc(this.doc),
            strings: this.wiredRuns(),
            skipModels: this.plan.overridden,
            ignoreSequence: ignoredSequenceModels(this.doc),
        });
    }

    /** The plan's strings with what the player now does for each model in place of its controller. */
    private wiredRuns(): WiredRun[] {
        const byName = new Map(this.models.map((m) => [m.name, m]));
        const sides = new Map<string, ControllerSideSettings | undefined>();
        return this.plan.strings.map((s) => {
            if (!sides.has(s.model)) {
                const m = byName.get(s.model);
                sides.set(s.model, m && controllerSideOf(m, this.controllers));
            }
            const side = sides.get(s.model);
            return side ? { ...s, controllerSide: side } : s;
        });
    }

    /** (Re)start the active test on the current pipeline; clears it when nothing can be painted. */
    private runActive(): string[] {
        const p = this.pipeline;
        const t = this.active;
        if (!p || !t) return [];
        const names = resolveTestTargets(this.doc, t.targets, p.testableModels());
        const painted = p.startTest(names, t.pattern, { ttlMs: t.ttlMs });
        if (!painted.length) this.active = undefined;
        return painted;
    }

    private status(): TestTweakStatus {
        const running = this.pipeline?.testModels();
        // The pipeline ends a test by itself when its time is up. With no pipeline (a restart) the test is kept to resume.
        if (this.pipeline && !running) this.active = undefined;
        const known = new Set(this.models.map((m) => m.name));
        const named = new Set<string>(tweakedModelNames(this.doc));
        for (const g of this.doc.groups) for (const m of g.models) named.add(m);
        const unknown = this.models.length ? [...named].filter((n) => !known.has(n)).sort() : [];
        return {
            ...(this.active && running ? { active: this.active, activeModels: running } : {}),
            ...(unknown.length ? { unknownModels: unknown } : {}),
        };
    }

    private modelInfo(): TweakModelInfo[] {
        const testable = this.pipeline ? new Set(this.pipeline.testableModels()) : undefined;
        return this.models
            .filter((m) => m.nodeCount > 0)
            .map((m) => {
                const cc = m.controllerConnection;
                const info: TweakModelInfo = {
                    name: m.name,
                    type: m.displayAs,
                    nodeCount: m.nodeCount,
                    channelsPerNode: channelsPerNode(m),
                    startChannel: m.startChannel,
                    pixel: testable ? testable.has(m.name) : channelsPerNode(m) >= 3,
                    stringNodeCounts: m.stringNodeCounts?.length ? m.stringNodeCounts : [m.nodeCount],
                    controller: m.controllerName ?? '',
                    port: m.controllerPort ?? 0,
                };
                const xlWire = xlWireOf(m);
                if (xlWire) info.xlWire = xlWire;
                const xlChunks = this.xlChunks.get(m.name);
                if (xlChunks) info.xlChunks = xlChunks;
                const subs = this.pipeline?.subModelCount(m.name);
                if (subs) info.subModels = subs;
                if (cc?.smartRemote) info.smartRemote = cc.smartRemote;
                if (m.controllerProtocol) info.protocol = m.controllerProtocol;
                const order = stringOrderOf(m);
                if (order) info.xlStringOrder = order;
                // The pipeline's curve where there is one: it has per-color curves averaged in.
                const curve = this.pipeline?.dimmingCurve(m.name) ?? m;
                if (typeof curve.gamma === 'number' && curve.gamma > 0) info.xlDimGamma = curve.gamma;
                if (typeof curve.brightness === 'number')
                    info.xlDimBrightness = Math.round(curve.brightness * 1000) / 10;
                if ('perColor' in curve && curve.perColor) info.xlDimPerColor = true;
                if (cc?.colorOrder) info.xlColorOrder = cc.colorOrder;
                if (cc?.brightness !== undefined) info.xlBrightness = cc.brightness;
                if (cc?.gamma !== undefined) info.xlGamma = cc.gamma;
                if (groupCountOf(m) > 1) info.xlGroupCount = groupCountOf(m);
                return info;
            })
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    }

    private controllerInfo(): TweakControllerInfo[] {
        return this.controllers.map((c) => ({
            name: c.name,
            ...(c.address ? { address: c.address } : {}),
            startChannel: c.startChannel,
            channels: c.maxChannels,
        }));
    }

    snapshot(): TestTweakSnapshot {
        return {
            doc: this.doc,
            status: this.status(),
            models: this.modelInfo(),
            controllers: this.controllerInfo(),
            problems: this.plan.problems,
            rewired: this.plan.overridden.filter((n) => !this.plan.carried.includes(n)),
            ...(this.plan.carried.length ? { carried: this.plan.carried } : {}),
            ...(this.plan.resized.length ? { resized: this.plan.resized } : {}),
            revision: this.revision,
        };
    }

    async command(cmd: TestTweakCommand): Promise<TestTweakResult> {
        try {
            switch (cmd.op) {
                case 'get':
                    if (cmd.xlGroups) return { ok: true, ...this.snapshot(), xlGroups: this.xlGroups };
                    break;
                case 'setDoc': {
                    if (!this.showFolder) return { ok: false, error: 'no show folder' };
                    this.doc = normalizeTestTweakDoc(cmd.doc);
                    ++this.revision;
                    await this.save();
                    const rewired = this.replan();
                    this.applyOutputs();
                    if (rewired) {
                        this.hooks.log(
                            'info',
                            `[testtweak] wiring overrides now cover ${this.plan.overridden.length} model(s)`,
                        );
                        this.hooks.onWiringChanged();
                    }
                    // Group membership may have changed under a running test.
                    if (this.active) this.runActive();
                    break;
                }
                case 'start': {
                    const test = normalizeActiveTest(cmd.test);
                    if (!test) return { ok: false, error: 'bad test: a pattern with a known kind is required' };
                    if (!this.pipeline) return { ok: false, error: 'player not running' };
                    const wasRunning = !!this.active;
                    this.active = test;
                    const painted = this.runActive();
                    if (!painted.length) {
                        this.pipeline.stopTest();
                        return { ok: false, error: 'the targets contain no pixel models of this show' };
                    }
                    if (!wasRunning)
                        this.hooks.log('info', `[testtweak] test ${test.pattern.kind} on ${painted.length} model(s)`);
                    break;
                }
                case 'stop': {
                    this.active = undefined;
                    if (this.pipeline?.stopTest()) this.hooks.log('info', '[testtweak] test stopped');
                    break;
                }
                default:
                    return { ok: false, error: 'unknown op' };
            }
            return { ok: true, ...this.snapshot() };
        } catch (e) {
            return { ok: false, error: (e as Error).message };
        }
    }
}
