/*
 * Output Map: per output, a compiled program that encodes a canonical frame
 * into that output's wire buffer (its own contiguous address space).  Color
 * order, gamma, brightness, RGBW, grouping, reversal and null pixels all live
 * here, so the controller can be the lowest common denominator.
 */

import { DisplayLayout, LayoutModel, NodeCodec, fnv1a } from './Layout';
import { X_MEANING_WHITE } from './FramePool';

export type OutputPolicy = 'controller' | 'player' | 'intent';

/** A run of one model's nodes placed at a wire offset: the port-map form. */
export interface OutputSegmentSpec {
    model: string;
    /** First node of the model (xLights node order) in this segment. */
    nodeStart: number;
    nodeCount: number;
    /** Wire byte offset of the segment's first pixel (after nullBefore). */
    dstOffset: number;
    /** Wire color order, e.g. 'GRB'; the model's own string type when absent. */
    colorOrder?: string;
    gamma?: number;
    brightness?: number;
    /** Each node repeated this many times on the wire. */
    groupCount?: number;
    reverse?: boolean;
    /** Black pixels emitted before / after the run. */
    nullBefore?: number;
    nullAfter?: number;
    /**
     * What a controller would have done to the data it was sent, done here instead, under
     * either sending policy: its color order as a swap over the order the data is in, and
     * its gamma and brightness as a second curve.  Takes the place of the controller
     * connection's settings (`colorOrder`, `gamma` and `brightness` above included).
     */
    controllerSide?: ControllerSideSettings;
}

/** A controller's per-string settings, as the player applies them when it takes them over. */
export interface ControllerSideSettings {
    /** The controller's color order: 'GRB' sends the data's first channel second. */
    colorOrder?: string;
    gamma?: number;
    /** 0..1. */
    brightness?: number;
}

export interface OutputSpec {
    id: string;
    /** Channel-space range this output carries; wire offset = channel - channelStart. */
    channelStart: number;
    channelCount: number;
    /**
     * 'controller' (default) sends what the renderer wrote: the model's own dimming curve and string
     * type color order, leaving the controller connection's settings to the controller.  'player'
     * applies the controller connection's gamma, brightness and color order here as well.  'intent'
     * is the frame as it is, in string type order with no curve at all: the export the previews
     * read, which are told there is nothing to undo.
     */
    policy?: OutputPolicy;
    /** Explicit segments replace the channel-range derivation for pixel models. */
    segments?: OutputSegmentSpec[];
    /**
     * Segments laid over the channel-range derivation: the models they name
     * are placed by them, everything else still follows the range.  Ignored
     * when `segments` is set.
     */
    place?: OutputSegmentSpec[];
    /** Models the channel-range derivation leaves out, because they are wired somewhere else. */
    skipModels?: string[];
    /**
     * Wire byte ranges that goes out as 0s (not covered by model data).
     */
    clear?: { dstOffset: number; count: number }[];
    /**
     * Output settings by model name that take the place of the model's own (its dimming curve
     * and string type color order), under either policy: the tweak layer.
     */
    adjust?: Record<string, OutputModelAdjust>;
}

/**
 * A model's output settings as set in the player.  Each one given replaces what the
 * layout has for the model; each one left out keeps the layout's.
 */
export interface OutputModelAdjust {
    /** Wire order of the color channels, e.g. 'GRB'; replaces the string type's order. */
    colorOrder?: string;
    /** Replaces the gamma of the model's dimming curve. */
    gamma?: number;
    /** 0..1; replaces the brightness of the model's dimming curve. */
    brightness?: number;
    /** Per-channel scale (r, g, b), each 0..1: white balance. */
    gain?: [number, number, number];
}

export const OUT_RAW = 1;
export const OUT_RGB = 2;
export const OUT_RGBW = 3;
export const OUT_MONO = 4;

/** Ints per op: kind, src, dst, count, cpn, r, g, b, w, lut (red or mono), permOff, mono, modelBase, dstStep, repeat, partial(skipFirst | dropLast<<16), lutG, lutB, lutW */
export const OUT_OP_INTS = 19;
const O_KIND = 0;
const O_SRC = 1;
const O_DST = 2;
const O_COUNT = 3;
const O_CPN = 4;
const O_R = 5;
const O_G = 6;
const O_B = 7;
const O_W = 8;
const O_LUT = 9;
const O_PERM = 10;
/** For OUT_MONO: canonical component (0..2) that carries the value, and wire channel offset in O_R. */
const O_MONO_SRC = 11;
const O_MODEL_BASE = 12;
const O_DST_STEP = 13;
const O_REPEAT = 14;
const O_PARTIAL = 15;
const O_LUT_G = 16;
const O_LUT_B = 17;
const O_LUT_W = 18;

export interface CompiledOutput {
    id: string;
    wireBytes: number;
    ops: Int32Array;
    luts: Uint8Array;
    perms: Int32Array;
    policy: OutputPolicy;
}

export interface OutputMap {
    id: number;
    layoutVersion: number;
    pixelStride: number;
    outputs: CompiledOutput[];
}

/** Forward LUT: gamma curve, then brightness scale, as xLights and FPP do it. */
export function buildForwardLut(gamma: number, brightness: number, out: Uint8Array, off = 0): void {
    const g = gamma > 0 ? gamma : 1;
    const b = brightness >= 0 ? brightness : 1;
    for (let i = 0; i < 256; ++i) {
        const v = Math.round(255 * b * Math.pow(i / 255, g));
        out[off + i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
}

class OutBuilder {
    ops: number[] = [];
    luts: number[] = [];
    perms: number[] = [];
    lutCache = new Map<string, number>();
    permCache = new Map<Int32Array, number>();

    lutFor(gamma: number | undefined, brightness: number | undefined): number {
        const g = gamma ?? 1;
        const b = brightness ?? 1;
        if (g === 1 && b === 1) return -1;
        const key = `${g}/${b}`;
        const hit = this.lutCache.get(key);
        if (hit !== undefined) return hit;
        const idx = this.luts.length / 256;
        const tmp = new Uint8Array(256);
        buildForwardLut(g, b, tmp);
        for (let i = 0; i < 256; ++i) this.luts.push(tmp[i]);
        this.lutCache.set(key, idx);
        return idx;
    }

    permFor(perm: Int32Array | undefined): number {
        if (!perm) return -1;
        const hit = this.permCache.get(perm);
        if (hit !== undefined) return hit;
        const off = this.perms.length;
        for (let i = 0; i < perm.length; ++i) this.perms.push(perm[i]);
        this.permCache.set(perm, off);
        return off;
    }

    push(vals: number[]) {
        if (vals.length !== OUT_OP_INTS) throw new Error('bad op');
        for (const v of vals) this.ops.push(v);
    }
}

/** Wire offsets for a color order string like 'GRB' over a node of cpn channels. */
function wireOffsets(codec: NodeCodec, colorOrder: string | undefined): { r: number; g: number; b: number; w: number } {
    if (!colorOrder) return { r: codec.r, g: codec.g, b: codec.b, w: codec.w };
    const order = colorOrder.toUpperCase();
    const r = order.indexOf('R');
    const g = order.indexOf('G');
    const b = order.indexOf('B');
    const w = order.indexOf('W');
    if (r < 0 || g < 0 || b < 0) return { r: codec.r, g: codec.g, b: codec.b, w: codec.w };
    if (w < 0 && codec.w >= 0 && order.length === 3) {
        // A three-letter order on a node with a white channel permutes the color slots and leaves white where it is.
        const slots = [codec.r, codec.g, codec.b].sort((x, y) => x - y);
        return { r: slots[r], g: slots[g], b: slots[b], w: codec.w };
    }
    return { r, g, b, w: w >= 0 ? w : codec.w };
}

function monoComponent(codec: NodeCodec): number {
    if (codec.tintR === 255) return 0;
    if (codec.tintG === 255) return 1;
    return 2;
}

interface NodeSeg {
    lm: LayoutModel;
    /** First model node (xLights order). */
    node0: number;
    count: number;
    dst: number;
    dstStep: number;
    repeat: number;
    skipFirst: number;
    dropLast: number;
    colorOrder?: string;
    gamma?: number;
    brightness?: number;
    controllerSide?: ControllerSideSettings;
}

/**
 * A controller's color order applied over wire offsets: the controller takes the channels
 * it is sent as R, G, B and puts each where its own order says, so the value at slot k
 * moves to the slot of "RGB"[k] in that order.  White stays where it is.
 */
function swapOffsets(wo: { r: number; g: number; b: number; w: number }, order: string | undefined): { r: number; g: number; b: number; w: number } {
    const o = (order ?? '').toUpperCase();
    if (o.length !== 3 || o === 'RGB' || [...'RGB'].some((c) => !o.includes(c))) return wo;
    const slots = [wo.r, wo.g, wo.b].sort((x, y) => x - y);
    const move = (at: number) => slots[o.indexOf('RGB'[slots.indexOf(at)])];
    return { r: move(wo.r), g: move(wo.g), b: move(wo.b), w: wo.w };
}

function positive(v: number | undefined): number | undefined {
    return v !== undefined && Number.isFinite(v) && v > 0 ? v : undefined;
}

function validGain(g: [number, number, number] | undefined): [number, number, number] {
    if (!g || g.length !== 3) return [1, 1, 1];
    const c = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);
    return [c(g[0]), c(g[1]), c(g[2])];
}

function emitNodeSeg(b: OutBuilder, layout: DisplayLayout, s: NodeSeg, policy: OutputPolicy, adj?: OutputModelAdjust) {
    const lm = s.lm;
    const codec = lm.codec;
    const player = policy === 'player';
    // The wire carries the string type's order unless a profile says otherwise. The controller connection's
    // order is the controller's to apply (a swap on top of this), so only the player policy applies it here.
    const side = policy === 'intent' ? undefined : s.controllerSide;
    const wo = side
        ? swapOffsets(wireOffsets(codec, adj?.colorOrder), side.colorOrder)
        : wireOffsets(
              codec,
              policy === 'intent' ? undefined : adj?.colorOrder || s.colorOrder || (player ? lm.outputColorOrder : undefined),
          );
    // The model's curve is the layout's dimming curve, which the frames had undone on the way in, unless a
    // profile replaces it. The player policy then runs the controller connection's curve after it:
    // ((v^g1)*b1)^g2*b2 = v^(g1*g2) * b1^g2 * b2.
    const intent = policy === 'intent';
    const g1 = intent ? 1 : (positive(adj?.gamma) ?? positive(lm.gamma) ?? 1);
    const b1 = intent ? 1 : adj?.brightness !== undefined ? Math.min(1, Math.max(0, adj.brightness)) : (lm.brightness ?? 1);
    const g2 = side ? (positive(side.gamma) ?? 1) : player ? (positive(s.gamma ?? lm.outputGamma) ?? 1) : 1;
    const b2 = side ? Math.min(1, Math.max(0, side.brightness ?? 1)) : player ? (s.brightness ?? lm.outputBrightness ?? 1) : 1;
    const gamma = g1 * g2;
    const bright = Math.pow(b1, g2) * b2;
    const gain = validGain(intent ? undefined : adj?.gain);
    // White and single-color channels take the brightness without the color balance.
    const lutW = b.lutFor(gamma, bright);
    const mono = codec.kind === 'mono';
    const lut = mono ? lutW : b.lutFor(gamma, bright * gain[0]);
    const lutG = mono ? lutW : b.lutFor(gamma, bright * gain[1]);
    const lutB = mono ? lutW : b.lutFor(gamma, bright * gain[2]);
    const permOff = lm.perm ? b.permFor(lm.perm) + s.node0 : -1;
    const white = layout.pixelStride === 4 && layout.xMeaning === X_MEANING_WHITE;
    let kind = OUT_RGB;
    let monoSrc = 0;
    if (codec.kind === 'rgbw') kind = white ? OUT_RGBW : OUT_RGB;
    else if (mono) {
        kind = OUT_MONO;
        monoSrc = monoComponent(codec);
    }
    const r = kind === OUT_MONO ? codec.mono : wo.r;
    b.push([
        kind,
        lm.nodeStart + s.node0,
        s.dst,
        s.count,
        codec.channelsPerNode,
        r,
        wo.g,
        wo.b,
        wo.w,
        lut,
        permOff,
        monoSrc,
        lm.nodeStart,
        s.dstStep,
        s.repeat,
        (s.skipFirst & 0xffff) | (s.dropLast << 16),
        lutG,
        lutB,
        lutW,
    ]);
}

/** Derive segments for a controller that carries a channel range of the layout. */
function segmentsFromRange(b: OutBuilder, layout: DisplayLayout, S: number, E: number, policy: OutputPolicy, adjust?: Record<string, OutputModelAdjust>, skip?: Set<string>, clear?: { dstOffset: number; count: number }[]) {
    for (const lm of layout.models) {
        if (lm.nodeStart < 0 || skip?.has(lm.name)) continue;
        const cpn = lm.codec.channelsPerNode;
        for (const run of lm.runs) {
            const cs = run.channelStart;
            const ce = cs + run.nodeCount * cpn;
            const lo = Math.max(cs, S);
            const hi = Math.min(ce, E);
            if (hi <= lo) continue;
            const firstNode = Math.floor((lo - cs) / cpn);
            const skipFirst = lo - cs - firstNode * cpn;
            const lastNode = Math.ceil((hi - cs) / cpn) - 1;
            const dropLast = (lastNode + 1) * cpn - (hi - cs);
            emitNodeSeg(
                b,
                layout,
                {
                    lm,
                    node0: run.nodeStart + firstNode,
                    count: lastNode - firstNode + 1,
                    dst: lo - S - skipFirst,
                    dstStep: cpn,
                    repeat: 1,
                    skipFirst,
                    dropLast,
                },
                policy,
                adjust?.[lm.name],
            );
        }
    }
    const holes = (clear ?? [])
        .filter((c) => c.count > 0)
        .map((c) => [S + c.dstOffset, S + c.dstOffset + c.count])
        .sort((x, y) => x[0] - y[0]);
    for (const span of layout.rawSpans) {
        const lo = Math.max(span.channelStart, S);
        const hi = Math.min(span.channelStart + span.count, E);
        if (hi <= lo) continue;
        // Emit the span around the cleared ranges.
        let at = lo;
        const emit = (to: number) => {
            if (to > at) b.push([OUT_RAW, layout.rawOffset + span.rawOffset + (at - span.channelStart), at - S, to - at, 1, 0, 0, 0, 0, -1, -1, 0, 0, 1, 1, 0, -1, -1, -1]);
        };
        for (const [h0, h1] of holes) {
            if (h1 <= at) continue;
            if (h0 >= hi) break;
            emit(Math.min(h0, hi));
            at = Math.max(at, Math.min(h1, hi));
        }
        emit(hi);
    }
}

export function compileOutputMap(layout: DisplayLayout, specs: OutputSpec[]): OutputMap {
    const outputs: CompiledOutput[] = [];
    for (const spec of specs) {
        const b = new OutBuilder();
        const policy = spec.policy ?? 'controller';
        let wireBytes = spec.channelCount;
        const explicit = spec.segments ?? spec.place;
        if (!spec.segments) {
            const skip = new Set<string>(spec.skipModels ?? []);
            for (const seg of spec.place ?? []) skip.add(seg.model);
            segmentsFromRange(b, layout, spec.channelStart, spec.channelStart + spec.channelCount, policy, spec.adjust, skip.size ? skip : undefined, spec.clear);
        }
        if (explicit) {
            for (const seg of explicit) {
                const lm = layout.models.find((m) => m.name === seg.model);
                if (!lm || lm.nodeStart < 0) continue;
                const cpn = lm.codec.channelsPerNode;
                const n = Math.max(0, Math.min(seg.nodeCount, lm.nodeCount - seg.nodeStart));
                if (n <= 0) continue;
                const repeat = Math.max(1, seg.groupCount ?? 1);
                const dst0 = seg.dstOffset + (seg.nullBefore ?? 0) * cpn;
                const bytes = n * repeat * cpn;
                wireBytes = Math.max(wireBytes, dst0 + bytes + (seg.nullAfter ?? 0) * cpn);
                emitNodeSeg(
                    b,
                    layout,
                    {
                        lm,
                        node0: seg.nodeStart,
                        count: n,
                        dst: seg.reverse ? dst0 + bytes - cpn * repeat : dst0,
                        dstStep: seg.reverse ? -cpn * repeat : cpn * repeat,
                        repeat,
                        skipFirst: 0,
                        dropLast: 0,
                        colorOrder: seg.colorOrder,
                        gamma: seg.gamma,
                        brightness: seg.brightness,
                        controllerSide: seg.controllerSide,
                    },
                    policy,
                    spec.adjust?.[lm.name],
                );
            }
        }
        if (spec.segments) {
            // Raw channels still come through by range.
            const E = spec.channelStart + spec.channelCount;
            for (const span of layout.rawSpans) {
                const lo = Math.max(span.channelStart, spec.channelStart);
                const hi = Math.min(span.channelStart + span.count, E);
                if (hi <= lo) continue;
                b.push([OUT_RAW, layout.rawOffset + span.rawOffset + (lo - span.channelStart), lo - spec.channelStart, hi - lo, 1, 0, 0, 0, 0, -1, -1, 0, 0, 1, 1, 0, -1, -1, -1]);
            }
        }
        outputs.push({
            id: spec.id,
            wireBytes,
            ops: Int32Array.from(b.ops),
            luts: Uint8Array.from(b.luts),
            perms: Int32Array.from(b.perms),
            policy,
        });
    }
    const map: OutputMap = { id: 0, layoutVersion: layout.layoutVersion, pixelStride: layout.pixelStride, outputs };
    map.id = fnv1a(JSON.stringify(specs) + ':' + layout.layoutVersion);
    return map;
}

const scratch = new Uint8Array(64);

/** Encode one canonical frame into an output's wire buffer (zeroed first). */
export function applyOutput(out: CompiledOutput, stride: number, frame: Uint8Array, frameBase: number, wire: Uint8Array): void {
    const ops = out.ops;
    const luts = out.luts;
    const perms = out.perms;
    wire.fill(0, 0, out.wireBytes);
    for (let o = 0; o < ops.length; o += OUT_OP_INTS) {
        const kind = ops[o + O_KIND];
        const count = ops[o + O_COUNT];
        if (kind === OUT_RAW) {
            const s = frameBase + ops[o + O_SRC];
            wire.set(frame.subarray(s, s + count), ops[o + O_DST]);
            continue;
        }
        const cpn = ops[o + O_CPN];
        const ro = ops[o + O_R];
        const go = ops[o + O_G];
        const bo = ops[o + O_B];
        const wo = ops[o + O_W];
        const lut = ops[o + O_LUT];
        const lutOff = lut >= 0 ? lut * 256 : -1;
        const lutG = ops[o + O_LUT_G];
        const lutB = ops[o + O_LUT_B];
        const lutW = ops[o + O_LUT_W];
        const lutOffG = lutG >= 0 ? lutG * 256 : -1;
        const lutOffB = lutB >= 0 ? lutB * 256 : -1;
        const lutOffW = lutW >= 0 ? lutW * 256 : -1;
        const permOff = ops[o + O_PERM];
        const srcNode0 = ops[o + O_SRC];
        const modelBase = ops[o + O_MODEL_BASE];
        const dstStep = ops[o + O_DST_STEP];
        const repeat = ops[o + O_REPEAT];
        const partial = ops[o + O_PARTIAL];
        const skipFirst = partial & 0xffff;
        const dropLast = partial >>> 16;
        const monoSrc = ops[o + O_MONO_SRC];
        let d = ops[o + O_DST];
        for (let i = 0; i < count; ++i, d += dstStep) {
            const s = frameBase + (permOff >= 0 ? modelBase + perms[permOff + i] : srcNode0 + i) * stride;
            const isPartial = (i === 0 && skipFirst > 0) || (i === count - 1 && dropLast > 0);
            const target = isPartial ? scratch : wire;
            const td = isPartial ? 0 : d;
            if (isPartial) scratch.fill(0, 0, cpn);
            if (kind === OUT_MONO) {
                let v = frame[s + monoSrc];
                if (lutOff >= 0) v = luts[lutOff + v];
                target[td + ro] = v;
            } else {
                let r = frame[s];
                let g = frame[s + 1];
                let bl = frame[s + 2];
                if (lutOff >= 0) r = luts[lutOff + r];
                if (lutOffG >= 0) g = luts[lutOffG + g];
                if (lutOffB >= 0) bl = luts[lutOffB + bl];
                target[td + ro] = r;
                target[td + go] = g;
                target[td + bo] = bl;
                if (kind === OUT_RGBW && wo >= 0) {
                    let w = frame[s + 3];
                    if (lutOffW >= 0) w = luts[lutOffW + w];
                    target[td + wo] = w;
                }
            }
            if (isPartial) {
                const from = i === 0 ? skipFirst : 0;
                const to = i === count - 1 ? cpn - dropLast : cpn;
                for (let k = from; k < to; ++k) wire[d + k] = scratch[k];
            }
            for (let rep = 1; rep < repeat; ++rep) {
                wire.copyWithin(d + rep * cpn, d, d + cpn);
            }
        }
    }
}
