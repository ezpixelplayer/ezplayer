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
    ignoredSequenceModels,
    isNeutralTweak,
    NEUTRAL_COLOR_TEMP_K,
    normalizeActiveTest,
    normalizeTestTweakDoc,
    planChunkWiring,
    resolveTestTargets,
    tweakedModelNames,
    type ActiveTest,
    type ControllerModelIntent,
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
import { colorTemperatureScale, type OutputModelAdjust } from '@ezplayer/epp';
import type { XlControllerInfo, XlModelChannelInfo } from 'xllayoutcalcs';
import type { PixelPipeline } from './pixelpipeline';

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

const EMPTY_PLAN: WiringPlan = { overridden: [], strings: [], problems: [], resized: [] };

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
export function wiringModelsFrom(models: XlModelChannelInfo[], controllers: XlControllerInfo[]): WiringModel[] {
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
            return {
                name: m.name,
                controller: carrier?.name ?? m.controllerName ?? '',
                nodeCount: m.nodeCount,
                channelsPerNode: cpn,
                spans: wireSpansOf(m, perString),
            };
        });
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
        // Black pixels are the player's: to the controller the piece is one plain string, as long as all of it.
        const positions = (s.nullBefore ?? 0) + s.nodeCount + (s.nullAfter ?? 0);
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
        delete intent.smartRemote;
        if (s.smartRemote > 0) intent.smartRemote = s.smartRemote;
        const arr = byController.get(s.controller) ?? [];
        arr.push(intent);
        byController.set(s.controller, arr);
    }
}

export interface TestTweakHooks {
    log: (level: 'info' | 'warn' | 'error', msg: string) => void;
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
                  wiringModelsFrom(this.models, this.controllers),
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
        rewriteIntentsForPlan(byController, this.plan, this.models, baseIntentOf);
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
            strings: this.plan.strings,
            skipModels: this.plan.overridden,
            ignoreSequence: ignoredSequenceModels(this.doc),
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
            rewired: this.plan.overridden,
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
