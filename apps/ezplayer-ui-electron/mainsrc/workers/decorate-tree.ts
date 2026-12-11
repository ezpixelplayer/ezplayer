// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/*
 * Decorate the Tree: a game built into the player.
 *
 * Visitors open /decorate/ on the player, hang ornaments on a picture of a tree and recolor it; the tree is
 * painted into an overlay lease on a grid model the owner picks in Settings. The decorations and the owner's
 * choices live in <show folder>/.ezplayer/decorate-tree.json.
 *
 * The tree is drawn in a 300 x 400 space (the visitor page uses the same one); ornaments are stored as 0..1
 * positions in it, so any grid size works.
 */

import fs from 'node:fs';
import path from 'node:path';
import type Koa from 'koa';
import type Router from '@koa/router';
import type { OverlayLeaseInfo } from '@ezplayer/epp';
import type { OverlayCommand, OverlayResult } from './overlaytypes.js';
import { DECORATE_TREE_PAGE } from './decorate-tree-page.js';

// ---- The tree and its ornaments ----

const VW = 300;
const VH = 400;
const APEX: [number, number] = [150, 40];
const BASE_Y = 350;
const HALF_BASE = 120;
const TRUNK = { x0: 130, x1: 170, y0: BASE_Y, y1: 390 };
const TRUNK_COLOR: Rgb = [96, 56, 24];
export const DEFAULT_TREE_COLOR = '#1f9d4a';
const TREE_BRIGHTNESS = 0.6;

type Rgb = [number, number, number];
type Pt = [number, number];

export const ORNAMENT_RADIUS = { small: 16, medium: 24, large: 34 } as const;
export type OrnamentSize = keyof typeof ORNAMENT_RADIUS;
export const ORNAMENT_GLOWS = ['none', 'steady', 'twinkle'] as const;
export type OrnamentGlow = (typeof ORNAMENT_GLOWS)[number];
const HEX = /^#[0-9a-f]{6}$/i;

export interface Ornament {
    id: number;
    shape: string;
    color: string;
    size: OrnamentSize;
    glow: OrnamentGlow;
    /** 0..1 across and down the tree picture. */
    x: number;
    y: number;
}

const hexToRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function inTree(x: number, y: number): boolean {
    if (y < APEX[1] || y > BASE_Y) return false;
    return Math.abs(x - APEX[0]) <= ((y - APEX[1]) / (BASE_Y - APEX[1])) * HALF_BASE;
}

function inPoly(pts: Pt[], u: number, v: number): boolean {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Distance from (u, v) to the polyline, and how far along it (0..1) the nearest point is. */
function nearPolyline(pts: Pt[], u: number, v: number): { d: number; t: number } {
    const lens: number[] = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
        const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        lens.push(l);
        total += l;
    }
    let best = Infinity;
    let bestT = 0;
    let done = 0;
    for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1];
        const [bx, by] = pts[i];
        const dx = bx - ax;
        const dy = by - ay;
        const k = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy || 1)));
        const d = Math.hypot(u - (ax + k * dx), v - (ay + k * dy));
        if (d < best) {
            best = d;
            bestT = (done + k * lens[i - 1]) / total;
        }
        done += lens[i - 1];
    }
    return { d: best, t: bestT };
}

// Shapes live in a unit space (-1..1, y down), scaled by the ornament's radius.
const STAR: Pt[] = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 0.42 : 1;
    return [r * Math.cos(a), r * Math.sin(a)] as Pt;
});
const SNOW: Pt[][] = [
    [
        [0, -0.95],
        [0, 0.95],
    ],
    [
        [-0.82, -0.475],
        [0.82, 0.475],
    ],
    [
        [-0.82, 0.475],
        [0.82, -0.475],
    ],
];
const CANE: Pt[] = [
    [-0.4, 0.95],
    [-0.4, -0.35],
    ...Array.from({ length: 13 }, (_, i) => {
        const a = Math.PI - (i * Math.PI) / 12;
        return [0.4 * Math.cos(a), -0.35 - 0.4 * Math.sin(a)] as Pt;
    }),
    [0.4, -0.1],
];
const bellHalfWidth = (v: number) =>
    v < -0.2 ? 0.55 * Math.sqrt(Math.max(0, 1 - ((v + 0.2) / 0.7) ** 2)) : 0.55 + 0.4 * ((v + 0.2) / 0.75) ** 2;
const ribbonFor = (c: Rgb): Rgb => (c[0] > 200 && c[1] > 150 && c[2] < 120 ? [255, 255, 255] : [255, 200, 40]);

/** The color at (u, v) of an ornament, or null where it is not. */
const SHAPES: Record<string, (u: number, v: number, c: Rgb) => Rgb | null> = {
    bauble: (u, v, c) => (u * u + v * v <= 1 ? c : null),
    star: (u, v, c) => (inPoly(STAR, u, v) ? c : null),
    heart: (u, v, c) => {
        const x = u * 1.15;
        const y = -v * 1.15 + 0.15;
        return (x * x + y * y - 1) ** 3 - x * x * y ** 3 <= 0 ? c : null;
    },
    present: (u, v, c) => {
        const ribbon = ribbonFor(c);
        if ((u + 0.3) ** 2 + (v + 0.65) ** 2 <= 0.09 || (u - 0.3) ** 2 + (v + 0.65) ** 2 <= 0.09) return ribbon;
        if (Math.abs(u) > 0.8 || v < -0.45 || v > 0.85) return null;
        return Math.abs(u) < 0.14 || Math.abs(v - 0.2) < 0.14 ? ribbon : c;
    },
    bell: (u, v, c) => {
        if (u * u + (v - 0.78) ** 2 <= 0.04) return [255, 255, 255];
        if (v < -0.9 || v > 0.55) return null;
        return Math.abs(u) <= bellHalfWidth(v) ? c : null;
    },
    snowflake: (u, v, c) => (SNOW.some((seg) => nearPolyline(seg, u, v).d <= 0.13) ? c : null),
    cane: (u, v, c) => {
        const { d, t } = nearPolyline(CANE, u, v);
        if (d > 0.17) return null;
        return Math.floor(t * 7) % 2 === 0 ? c : [255, 255, 255];
    },
};

const MAX_ID = 1_000_000_000;

/** The star on top of the tree: always there, painted under the visitors' ornaments. The page draws the same one. */
const TOPPER_RADIUS = 20;
const TOPPER: Ornament = {
    id: 0,
    shape: 'star',
    color: '#ffd23a',
    size: 'large',
    glow: 'steady',
    x: 150 / VW,
    y: 34 / VH,
};

export class Tree {
    color = DEFAULT_TREE_COLOR;
    decorations: Ornament[] = [];
    nextId = 1;
    max = 40;

    load(saved: unknown): void {
        const s = saved as { treeColor?: string; decorations?: unknown[]; nextId?: number } | null;
        if (!s || typeof s !== 'object') return;
        if (HEX.test(s.treeColor ?? '')) this.color = s.treeColor!.toLowerCase();
        if (Array.isArray(s.decorations)) {
            this.decorations = s.decorations
                .map((d) => this.clean(d as Record<string, unknown>, (d as { id?: number })?.id ?? 0))
                .filter((d): d is Ornament => d !== null && Number.isInteger(d.id) && d.id > 0);
        }
        this.nextId = Math.max(Number(s.nextId) || 1, 1 + this.decorations.reduce((m, d) => Math.max(m, d.id), 0));
    }

    /** A well-formed ornament from untrusted input, or null. */
    private clean(d: Record<string, unknown> | null | undefined, id: number): Ornament | null {
        if (!d || typeof d.shape !== 'string' || !Object.hasOwn(SHAPES, d.shape)) return null;
        if (typeof d.color !== 'string' || !HEX.test(d.color)) return null;
        const x = Number(d.x);
        const y = Number(d.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return {
            id,
            shape: d.shape,
            color: d.color.toLowerCase(),
            size: typeof d.size === 'string' && Object.hasOwn(ORNAMENT_RADIUS, d.size) ? (d.size as OrnamentSize) : 'medium',
            glow: ORNAMENT_GLOWS.includes(d.glow as OrnamentGlow) ? (d.glow as OrnamentGlow) : 'none',
            x: clamp01(x),
            y: clamp01(y),
        };
    }

    /** Apply one visitor event; returns true when the tree changed. */
    apply(data: Record<string, unknown>): boolean {
        switch (data.type) {
            case 'add': {
                if (this.decorations.length >= this.max) return false;
                const d = this.clean(data, this.nextId);
                if (!d) return false;
                this.nextId = this.nextId >= MAX_ID ? 1 : this.nextId + 1;
                this.decorations.push(d);
                return true;
            }
            case 'remove': {
                const n = this.decorations.length;
                this.decorations = this.decorations.filter((d) => d.id !== data.id);
                return this.decorations.length !== n;
            }
            case 'update': {
                const i = this.decorations.findIndex((d) => d.id === data.id);
                if (i < 0) return false;
                const merged = this.clean({ ...this.decorations[i], ...data }, this.decorations[i].id);
                if (!merged) return false;
                this.decorations[i] = merged;
                return true;
            }
            case 'move': {
                const d = this.decorations.find((o) => o.id === data.id);
                if (!d || !Number.isFinite(Number(data.x)) || !Number.isFinite(Number(data.y))) return false;
                d.x = clamp01(Number(data.x));
                d.y = clamp01(Number(data.y));
                return true;
            }
            case 'treeColor':
                if (typeof data.color !== 'string' || !HEX.test(data.color)) return false;
                this.color = data.color.toLowerCase();
                return true;
            case 'clear':
                this.decorations = [];
                this.color = DEFAULT_TREE_COLOR;
                return true;
            default:
                return false;
        }
    }

    snapshot() {
        return { treeColor: this.color, decorations: this.decorations, nextId: this.nextId };
    }

    /** Paint just the star, filling a w x h grid (for a model of its own). */
    renderStar(out: Uint8Array, w: number, h: number): void {
        out.fill(0);
        const color = hexToRgb(TOPPER.color);
        for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
                const c = SHAPES.star(((px + 0.5) / w) * 2 - 1, ((py + 0.5) / h) * 2 - 1, color);
                if (!c) continue;
                const i = (py * w + px) * 3;
                out[i] = c[0];
                out[i + 1] = c[1];
                out[i + 2] = c[2];
            }
        }
    }

    /** Paint the tree (top row first) into an RGB payload for a w x h grid. */
    render(out: Uint8Array, w: number, h: number, tMs: number, withTopper = true): void {
        out.fill(0);
        const tree = hexToRgb(this.color).map((c) => c * TREE_BRIGHTNESS) as Rgb;
        const set = (px: number, py: number, c: Rgb, k = 1) => {
            const i = (py * w + px) * 3;
            out[i] = c[0] * k;
            out[i + 1] = c[1] * k;
            out[i + 2] = c[2] * k;
        };
        for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
                const x = ((px + 0.5) / w) * VW;
                const y = ((py + 0.5) / h) * VH;
                if (inTree(x, y)) set(px, py, tree);
                else if (x >= TRUNK.x0 && x <= TRUNK.x1 && y >= TRUNK.y0 && y <= TRUNK.y1) set(px, py, TRUNK_COLOR);
            }
        }
        for (const d of withTopper ? [TOPPER, ...this.decorations] : this.decorations) {
            const r = d === TOPPER ? TOPPER_RADIUS : ORNAMENT_RADIUS[d.size];
            const cx = d.x * VW;
            const cy = d.y * VH;
            const color = hexToRgb(d.color);
            const k =
                d.glow === 'twinkle' ? 0.55 + 0.45 * Math.sin(tMs / 250 + d.id * 1.7) : d.glow === 'steady' ? 1 : 0.8;
            const x0 = Math.max(0, Math.floor(((cx - r) / VW) * w) - 1);
            const x1 = Math.min(w - 1, Math.ceil(((cx + r) / VW) * w) + 1);
            const y0 = Math.max(0, Math.floor(((cy - r) / VH) * h) - 1);
            const y1 = Math.min(h - 1, Math.ceil(((cy + r) / VH) * h) + 1);
            for (let py = y0; py <= y1; py++) {
                for (let px = x0; px <= x1; px++) {
                    const u = (((px + 0.5) / w) * VW - cx) / r;
                    const v = (((py + 0.5) / h) * VH - cy) / r;
                    if (Math.abs(u) > 1 || Math.abs(v) > 1) continue;
                    const c = SHAPES[d.shape](u, v, color);
                    if (c) set(px, py, c, k);
                }
            }
            // A small ornament on a coarse grid can fall between pixel centers; always light the one it is on.
            set(Math.min(w - 1, Math.floor((cx / VW) * w)), Math.min(h - 1, Math.floor((cy / VH) * h)), color, k);
        }
    }
}

// ---- Owner's choices ----

export interface DecorateConfig {
    /** Off by default: the game does nothing, and never touches the matrix, until the owner turns it on. */
    enabled: boolean;
    model: string;
    /** Optional: a model of its own for the star. Empty keeps the star on top of the tree. */
    starModel: string;
    fps: number;
    /** Minutes without a change before the model goes back to the show; 0 keeps the tree lit. */
    idleMinutes: number;
    maxDecorations: number;
}

const DEFAULT_CONFIG: DecorateConfig = { enabled: false, model: '', starModel: '', fps: 15, idleMinutes: 15, maxDecorations: 40 };

const num = (v: unknown, lo: number, hi: number, dflt: number): number => {
    const n = Number(v);
    return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : dflt));
};

function cleanConfig(c: Partial<DecorateConfig> | undefined, base: DecorateConfig): DecorateConfig {
    return {
        enabled: typeof c?.enabled === 'boolean' ? c.enabled : base.enabled,
        model: typeof c?.model === 'string' ? c.model.trim() : base.model,
        starModel: typeof c?.starModel === 'string' ? c.starModel.trim() : base.starModel,
        fps: Math.round(num(c?.fps ?? base.fps, 5, 30, base.fps)),
        idleMinutes: Math.round(num(c?.idleMinutes ?? base.idleMinutes, 0, 240, base.idleMinutes)),
        maxDecorations: Math.round(num(c?.maxDecorations ?? base.maxDecorations, 5, 100, base.maxDecorations)),
    };
}

// ---- Runtime ----

export interface DecorateDeps {
    overlay(cmd: OverlayCommand): Promise<OverlayResult>;
    getShowFolder(): string | undefined;
}

export interface DecorateStatus {
    enabled: boolean;
    model: string;
    /** 'off': not enabled or no model; 'lit': painting the model; 'resting': decorations kept, model is the show's. */
    phase: 'off' | 'lit' | 'resting';
    treeColor: string;
    decorations: Ornament[];
    max: number;
    message: string;
    config: DecorateConfig;
}

export class DecorateTreeRuntime {
    private readonly tree = new Tree();
    private config: DecorateConfig = { ...DEFAULT_CONFIG };
    private loadedFrom: string | undefined;
    private lightsOn = false;
    private lastActivity = Date.now();
    private lease: OverlayLeaseInfo | undefined;
    private payload: Uint8Array | undefined;
    private seq = 1;
    private starLease: OverlayLeaseInfo | undefined;
    private starPayload: Uint8Array | undefined;
    private starSeq = 1;
    private lastStarTry = 0;
    private leaseError = '';
    private starError = '';
    private lastLeaseTry = 0;
    private dirtySave = false;
    private timer: NodeJS.Timeout | undefined;
    private busy = false;
    private stopped = false;
    private events: number[] = [];

    constructor(private readonly deps: DecorateDeps) {}

    start(): void {
        if (this.timer || this.busy) return; // already running
        this.stopped = false;
        const loop = async () => {
            if (this.stopped) return;
            const t0 = Date.now();
            if (!this.busy) {
                this.busy = true;
                try {
                    await this.tick(t0);
                } catch (e) {
                    console.error('[decorate-tree] tick failed:', e);
                } finally {
                    this.busy = false;
                }
            }
            this.timer = setTimeout(loop, Math.max(20, 1000 / this.config.fps - (Date.now() - t0)));
        };
        void loop();
    }

    async stop(): Promise<void> {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        await this.releaseLease();
        this.save();
    }

    // ---- State files ----

    private file(): string | undefined {
        const folder = this.deps.getShowFolder();
        return folder ? path.join(folder, '.ezplayer', 'decorate-tree.json') : undefined;
    }

    /** Loads the saved tree and choices when the show folder is known or has changed. */
    private ensureLoaded(): void {
        const folder = this.deps.getShowFolder();
        if (folder === this.loadedFrom) return;
        this.loadedFrom = folder;
        this.tree.decorations = [];
        this.tree.color = DEFAULT_TREE_COLOR;
        this.config = { ...DEFAULT_CONFIG };
        const file = this.file();
        if (!file) return;
        try {
            const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { config?: Partial<DecorateConfig> } & Record<string, unknown>;
            this.config = cleanConfig(saved.config, DEFAULT_CONFIG);
            this.tree.load(saved);
        } catch {
            /* nothing saved yet */
        }
        this.tree.max = this.config.maxDecorations;
        this.lightsOn = this.tree.decorations.length > 0;
        this.lastActivity = Date.now();
    }

    private save(): void {
        const file = this.file();
        if (!file) return;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tmp = `${file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ config: this.config, ...this.tree.snapshot() }));
            fs.renameSync(tmp, file);
            this.dirtySave = false;
        } catch (e) {
            console.error('[decorate-tree] could not save:', e);
        }
    }

    // ---- Public face ----

    status(): DecorateStatus {
        this.ensureLoaded();
        const c = this.config;
        const off = !c.enabled || !c.model;
        return {
            enabled: c.enabled,
            model: c.model,
            phase: off ? 'off' : this.lease ? 'lit' : 'resting',
            treeColor: this.tree.color,
            decorations: this.tree.decorations,
            max: this.tree.max,
            message: !c.enabled
                ? 'Decorate the Tree is switched off.'
                : !c.model
                  ? 'Not set up yet: the owner needs to pick a model in Settings.'
                  : this.leaseError && this.lightsOn && !this.lease
                    ? this.leaseError
                    : this.starError && this.lightsOn && this.starModelInUse() && !this.starLease
                      ? this.starError
                      : !this.lightsOn && this.tree.decorations.length
                      ? 'The lights are resting. Add or change something to light the tree again.'
                      : '',
            config: c,
        };
    }

    /** One visitor change. Cheap flood guard: at most 1200 a minute from everyone together. */
    event(data: unknown): DecorateStatus {
        this.ensureLoaded();
        const now = Date.now();
        this.events = this.events.filter((t) => now - t < 60_000);
        if (this.config.enabled && this.events.length < 1200 && data && typeof data === 'object') {
            this.events.push(now);
            if (this.tree.apply(data as Record<string, unknown>)) {
                this.lightsOn = true;
                this.lastActivity = now;
                this.dirtySave = true;
            }
        }
        return this.status();
    }

    setConfig(patch: Partial<DecorateConfig>): DecorateStatus {
        this.ensureLoaded();
        this.config = cleanConfig(patch, this.config);
        this.tree.max = this.config.maxDecorations;
        this.dirtySave = true;
        if (!this.config.enabled) this.lightsOn = false;
        else if (this.tree.decorations.length) {
            this.lightsOn = true;
            this.lastActivity = Date.now();
        }
        this.lastLeaseTry = 0;
        this.lastStarTry = 0;
        this.save();
        return this.status();
    }

    // ---- Painting ----

    private async releaseLease(): Promise<void> {
        const l = this.lease;
        this.lease = undefined;
        this.payload = undefined;
        if (l) await this.deps.overlay({ op: 'close', id: l.id, token: l.token }).catch(() => undefined);
        await this.releaseStarLease();
    }

    private async releaseStarLease(): Promise<void> {
        const l = this.starLease;
        this.starLease = undefined;
        this.starPayload = undefined;
        if (l) await this.deps.overlay({ op: 'close', id: l.id, token: l.token }).catch(() => undefined);
    }

    /** The star's own model, when one is chosen and it is not the tree's model. */
    private starModelInUse(): string {
        const c = this.config;
        return c.starModel && c.starModel !== c.model ? c.starModel : '';
    }

    private async openStarLease(): Promise<void> {
        const model = this.starModelInUse();
        const targets = await this.deps.overlay({ op: 'targets' });
        if (!targets.ok || !('targets' in targets)) throw new Error(targets.ok ? 'no targets' : targets.error);
        const target = targets.targets.find((t) => t.model === model);
        if (!target || !target.width || !target.height) {
            throw new Error(`"${model}" is not a model that can take an overlay`);
        }
        const res = await this.deps.overlay({
            op: 'open',
            request: {
                name: 'Decorate the Tree (star)',
                mode: 'exclusive',
                model: target.model,
                format: 'grid',
                width: target.width,
                height: target.height,
                blend: 'replace',
                ttlMs: 10_000,
            },
        });
        if (!res.ok || !('lease' in res)) throw new Error(res.ok ? 'no lease' : res.error);
        this.starLease = res.lease;
        this.starPayload = new Uint8Array(res.lease.frameBytes);
        this.starSeq = 1;
    }

    private async openLease(): Promise<void> {
        const targets = await this.deps.overlay({ op: 'targets' });
        if (!targets.ok || !('targets' in targets)) throw new Error(targets.ok ? 'no targets' : targets.error);
        const target = targets.targets.find((t) => t.model === this.config.model);
        if (!target) throw new Error(`"${this.config.model}" is not a model that can take an overlay`);
        if (!target.width || !target.height || target.width < 3 || target.height < 5) {
            throw new Error(`"${this.config.model}" is too small for a tree (needs at least 3x5)`);
        }
        const res = await this.deps.overlay({
            op: 'open',
            request: {
                name: 'Decorate the Tree',
                mode: 'exclusive',
                model: target.model,
                format: 'grid',
                width: target.width,
                height: target.height,
                blend: 'replace',
                ttlMs: 10_000,
            },
        });
        if (!res.ok || !('lease' in res)) throw new Error(res.ok ? 'no lease' : res.error);
        this.lease = res.lease;
        this.payload = new Uint8Array(res.lease.frameBytes);
        this.seq = 1;
    }

    private async tick(now: number): Promise<void> {
        this.ensureLoaded();
        const c = this.config;

        const idleMs = c.idleMinutes * 60_000;
        if (this.lightsOn && idleMs > 0 && now - this.lastActivity > idleMs) this.lightsOn = false;

        const lit = c.enabled && c.model !== '' && this.lightsOn;
        if (this.lease && (!lit || this.lease.model !== c.model)) await this.releaseLease();
        if (lit && !this.lease && now - this.lastLeaseTry > 5000) {
            this.lastLeaseTry = now;
            try {
                await this.openLease();
                this.leaseError = '';
            } catch (e) {
                this.leaseError = `Could not light the tree: ${(e as Error).message}`;
            }
        }
        if (this.lease && this.payload) {
            this.tree.render(this.payload, this.lease.width, this.lease.height, now, !this.starLease);
            const res = await this.deps.overlay({
                op: 'frame',
                id: this.lease.id,
                token: this.lease.token,
                seq: this.seq++,
                data: this.payload,
            });
            // The lease is gone (expired, or the show was reloaded); open a fresh one next time.
            if (!res.ok) this.lease = undefined;
        }

        // The star's own model, if one is chosen: lit and released along with the tree.
        const starModel = this.starModelInUse();
        const starLit = lit && starModel !== '';
        if (this.starLease && (!starLit || this.starLease.model !== starModel)) await this.releaseStarLease();
        if (starLit && !this.starLease && now - this.lastStarTry > 5000) {
            this.lastStarTry = now;
            try {
                await this.openStarLease();
                this.starError = '';
            } catch (e) {
                this.starError = `Could not light the star: ${(e as Error).message}`;
            }
        }
        if (this.starLease && this.starPayload) {
            this.tree.renderStar(this.starPayload, this.starLease.width, this.starLease.height);
            const res = await this.deps.overlay({
                op: 'frame',
                id: this.starLease.id,
                token: this.starLease.token,
                seq: this.starSeq++,
                data: this.starPayload,
            });
            if (!res.ok) this.starLease = undefined;
        }
        if (this.dirtySave) this.save();
    }
}

// ---- HTTP ----

/** Visitor page and API. The page is public like app pages; the config route is for the owner's Settings tile. */
export function registerDecorateRoutes(router: Router, runtime: DecorateTreeRuntime): void {
    const page = (ctx: Koa.Context) => {
        ctx.type = 'text/html; charset=utf-8';
        ctx.set('Cache-Control', 'no-store');
        ctx.body = DECORATE_TREE_PAGE;
    };
    router.get('/decorate/', page);
    router.get('/decorate', (ctx) => ctx.redirect('/decorate/'));

    router.get('/api/ezp/decorate', (ctx) => {
        ctx.set('Cache-Control', 'no-store');
        ctx.body = runtime.status();
    });
    router.post('/api/ezp/decorate/event', (ctx) => {
        ctx.body = runtime.event(ctx.request.body);
    });
    router.put('/api/ezp/decorate/config', (ctx) => {
        const body = ctx.request.body;
        if (!body || typeof body !== 'object') {
            ctx.status = 400;
            ctx.body = { error: 'expected a settings object' };
            return;
        }
        ctx.body = runtime.setConfig(body as Partial<DecorateConfig>);
    });
}
