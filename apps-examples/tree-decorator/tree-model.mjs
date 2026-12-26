// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/**
 * The tree and its ornaments for the Tree Decorator app: what visitors may do to it (apply), how it is
 * saved (snapshot / load) and how it is painted onto a grid model (render). No player access here.
 *
 * Ornaments are stored as 0..1 positions over the model's buffer and sized as a fraction of its width, so
 * any buffer works. In the "tree" shape the outline is a triangle with a trunk in a virtual 300 x 400
 * space; in the "fill" shape the whole buffer is the tree (for models that already look like one).
 */

// ---- The tree and its ornaments ----

const VW = 300;
const VH = 400;
const APEX = [150, 40];
const BASE_Y = 350;
const HALF_BASE = 120;
const TRUNK = { x0: 130, x1: 170, y0: BASE_Y, y1: 390 };
const TRUNK_COLOR = [96, 56, 24];
export const DEFAULT_TREE_COLOR = '#1f9d4a';
export const DEFAULT_STAR_COLOR = '#ffd23a';
const TREE_BRIGHTNESS = 0.6;
export const SHAPES_OF_TREE = ['tree', 'fill'];

/** Ornament diameter as a fraction of the buffer width (never under one pixel); the page uses the same. */
export const ORNAMENT_SIZE = { small: 1 / 12, medium: 1 / 8, large: 1 / 5 };
export const ORNAMENT_GLOWS = ['none', 'steady', 'twinkle'];
const HEX = /^#[0-9a-f]{6}$/i;

export const ornamentRadius = (size, width) => Math.max(1, width * ORNAMENT_SIZE[size]) / 2;
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const towardsWhite = (c, k) => c.map((v) => v + (255 - v) * k);

function inTree(x, y) {
    if (y < APEX[1] || y > BASE_Y) return false;
    return Math.abs(x - APEX[0]) <= ((y - APEX[1]) / (BASE_Y - APEX[1])) * HALF_BASE;
}

function inPoly(pts, u, v) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Distance from (u, v) to the polyline, and how far along it (0..1) the nearest point is. */
function nearPolyline(pts, u, v) {
    const lens = [];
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
const STAR = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? 0.42 : 1;
    return [r * Math.cos(a), r * Math.sin(a)];
});
const SNOW = [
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
const CANE = [
    [-0.4, 0.95],
    [-0.4, -0.35],
    ...Array.from({ length: 13 }, (_, i) => {
        const a = Math.PI - (i * Math.PI) / 12;
        return [0.4 * Math.cos(a), -0.35 - 0.4 * Math.sin(a)];
    }),
    [0.4, -0.1],
];
const bellHalfWidth = (v) =>
    v < -0.2 ? 0.55 * Math.sqrt(Math.max(0, 1 - ((v + 0.2) / 0.7) ** 2)) : 0.55 + 0.4 * ((v + 0.2) / 0.75) ** 2;
const ribbonFor = (c) => (c[0] > 200 && c[1] > 150 && c[2] < 120 ? [255, 255, 255] : [255, 200, 40]);

/** The color at (u, v) of an ornament, or null where it is not. */
const SHAPES = {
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
export const TOPPER = { id: 0, shape: 'star', size: 'medium', glow: 'steady', x: 0.5, y: 34 / VH };

/**
 * Audio reactivity, all neutral. brightness is a factor (clamped to 0.4..1.6), sparkle the fraction of
 * pixels flipped white this frame, shake 0..1 of SHAKE_MAX ornament radii, flash 0..1 toward white.
 */
export const NO_FX = {
    tree: { brightness: 1, sparkle: 0 },
    decorations: { brightness: 1, shake: 0 },
    star: { brightness: 1, sparkle: 0, flash: 0 },
};
/**
 * Whether the tree should be lit, and whether it should be cleared, from what is going on around it.
 * Lit while a visitor has the page open or within idleMs of the last activity (a change, an arrival, a
 * departure); cleared when nobody has been around for resetMs. 0 for either means never.
 */
export function attention({ now, visitors, lastActivity, idleMs, resetMs }) {
    if (visitors > 0) return { lit: true, clear: false };
    const quiet = now - lastActivity;
    return { lit: idleMs <= 0 || quiet <= idleMs, clear: resetMs > 0 && quiet > resetMs };
}

const WHITE = [255, 255, 255];
const SHAKE_MAX = 0.35; // of an ornament's radius
const SHAKE_HOLD = 2; // frames an ornament keeps one jitter, so it vibrates rather than blurs
const brightnessOf = (fx) => clamp(fx.brightness, 0.4, 1.6);

/** Brightness factor of an ornament from its glow. */
function glowOf(d, tMs) {
    if (d.glow === 'twinkle') return 0.55 + 0.45 * Math.sin(tMs / 250 + d.id * 1.7);
    return d.glow === 'steady' ? 1 : 0.8;
}

export class Tree {
    color = DEFAULT_TREE_COLOR;
    starColor = DEFAULT_STAR_COLOR;
    decorations = [];
    nextId = 1;
    max = 40;
    /** 'tree': triangle outline with a trunk; 'fill': the whole buffer. A setting, not part of the snapshot. */
    shape = 'tree';
    /** Per ornament id, the jitter in use while shaking: { dx, dy } in -1..1 and how many frames it has shown. */
    jitters = new Map();

    load(saved) {
        const s = saved;
        if (!s || typeof s !== 'object') return;
        if (HEX.test(s.treeColor ?? '')) this.color = s.treeColor.toLowerCase();
        if (HEX.test(s.starColor ?? '')) this.starColor = s.starColor.toLowerCase();
        if (Array.isArray(s.decorations)) {
            this.decorations = s.decorations
                .map((d) => this.clean(d, d?.id ?? 0))
                .filter((d) => d !== null && Number.isInteger(d.id) && d.id > 0);
        }
        this.nextId = Math.max(Number(s.nextId) || 1, 1 + this.decorations.reduce((m, d) => Math.max(m, d.id), 0));
    }

    /** A well-formed ornament from untrusted input, or null. */
    clean(d, id) {
        if (!d || typeof d.shape !== 'string' || !Object.hasOwn(SHAPES, d.shape)) return null;
        if (typeof d.color !== 'string' || !HEX.test(d.color)) return null;
        const x = Number(d.x);
        const y = Number(d.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return {
            id,
            shape: d.shape,
            color: d.color.toLowerCase(),
            size: typeof d.size === 'string' && Object.hasOwn(ORNAMENT_SIZE, d.size) ? d.size : 'medium',
            glow: ORNAMENT_GLOWS.includes(d.glow) ? d.glow : 'none',
            x: clamp01(x),
            y: clamp01(y),
        };
    }

    /** Apply one visitor event; returns true when the tree changed. */
    apply(data) {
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
            case 'starColor':
                if (typeof data.color !== 'string' || !HEX.test(data.color)) return false;
                this.starColor = data.color.toLowerCase();
                return true;
            case 'clear':
                this.decorations = [];
                this.color = DEFAULT_TREE_COLOR;
                this.starColor = DEFAULT_STAR_COLOR;
                return true;
            default:
                return false;
        }
    }

    snapshot() {
        return { treeColor: this.color, starColor: this.starColor, decorations: this.decorations, nextId: this.nextId };
    }

    /** Nothing a visitor has done is left: what `clear` leaves behind. */
    get bare() {
        return (
            this.decorations.length === 0 && this.color === DEFAULT_TREE_COLOR && this.starColor === DEFAULT_STAR_COLOR
        );
    }

    /** Whether buffer pixel (px, py) of w x h is tree, trunk or dark, for the current shape. */
    pixelOf(px, py, w, h) {
        if (this.shape === 'fill') return 'tree';
        const x = ((px + 0.5) / w) * VW;
        const y = ((py + 0.5) / h) * VH;
        if (inTree(x, y)) return 'tree';
        if (x >= TRUNK.x0 && x <= TRUNK.x1 && y >= TRUNK.y0 && y <= TRUNK.y1) return 'trunk';
        return '';
    }

    /** The star's color right now: its brightness and beat flash applied. */
    starRgb(fx) {
        const c = hexToRgb(this.starColor).map((v) => Math.min(255, v * brightnessOf(fx)));
        return fx.flash > 0 ? towardsWhite(c, clamp(fx.flash, 0, 1)) : c;
    }

    /** Paint every node of a star model the star color (a 'nodes' lease payload), with the star's fx. */
    renderStar(out, fx = NO_FX.star, random = Math.random) {
        const c = this.starRgb(fx);
        for (let i = 0; i + 2 < out.length; i += 3) {
            const s = fx.sparkle > 0 && random() < fx.sparkle ? WHITE : c;
            out[i] = s[0];
            out[i + 1] = s[1];
            out[i + 2] = s[2];
        }
    }

    /**
     * Paint the tree (top row first) into an RGB payload for a w x h buffer. `fx` is the audio reactivity
     * per target (see NO_FX); `random` feeds the sparkle and shake, so a test can pin them down.
     */
    render(out, w, h, tMs, withTopper = true, fx = NO_FX, random = Math.random) {
        out.fill(0);
        const tree = hexToRgb(this.color).map((c) => c * TREE_BRIGHTNESS * brightnessOf(fx.tree));
        const set = (px, py, c, k = 1) => {
            const i = (py * w + px) * 3;
            out[i] = Math.min(255, c[0] * k);
            out[i + 1] = Math.min(255, c[1] * k);
            out[i + 2] = Math.min(255, c[2] * k);
        };
        const sparkle = fx.tree.sparkle;
        for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
                const kind = this.pixelOf(px, py, w, h);
                if (!kind) continue;
                if (sparkle > 0 && random() < sparkle) set(px, py, WHITE);
                else if (kind === 'tree') set(px, py, tree);
                else set(px, py, TRUNK_COLOR);
            }
        }
        const topper = { ...TOPPER, color: this.starColor };
        const shake = clamp(fx.decorations.shake, 0, 1);
        if (!(shake > 0)) this.jitters.clear();
        else
            for (const id of this.jitters.keys())
                if (!this.decorations.some((d) => d.id === id)) this.jitters.delete(id);
        for (const d of withTopper ? [topper, ...this.decorations] : this.decorations) {
            // Ornaments are round in buffer pixels, whatever the buffer's aspect.
            const r = ornamentRadius(d.size, w);
            const isTopper = d === topper;
            // A shaking ornament jitters up to SHAKE_MAX of its radius, in steps held a couple of frames; its stored position never moves.
            let j = null;
            if (shake > 0 && !isTopper) {
                j = this.jitters.get(d.id);
                if (!j || j.frames >= SHAKE_HOLD)
                    this.jitters.set(d.id, (j = { dx: random() * 2 - 1, dy: random() * 2 - 1, frames: 0 }));
                j.frames++;
            }
            const amp = j ? SHAKE_MAX * r * shake : 0;
            const cx = d.x * w + (j ? j.dx * amp : 0);
            const cy = d.y * h + (j ? j.dy * amp : 0);
            const color = isTopper ? this.starRgb(fx.star) : hexToRgb(d.color);
            const k = glowOf(d, tMs) * (isTopper ? 1 : brightnessOf(fx.decorations));
            const x0 = Math.max(0, Math.floor(cx - r) - 1);
            const x1 = Math.min(w - 1, Math.ceil(cx + r) + 1);
            const y0 = Math.max(0, Math.floor(cy - r) - 1);
            const y1 = Math.min(h - 1, Math.ceil(cy + r) + 1);
            for (let py = y0; py <= y1; py++) {
                for (let px = x0; px <= x1; px++) {
                    const u = (px + 0.5 - cx) / r;
                    const v = (py + 0.5 - cy) / r;
                    if (Math.abs(u) > 1 || Math.abs(v) > 1) continue;
                    const c = SHAPES[d.shape](u, v, color);
                    if (c) set(px, py, c, k);
                }
            }
            // A small ornament on a coarse buffer can fall between pixel centers; always light the one it is on.
            set(Math.min(w - 1, Math.floor(cx)), Math.min(h - 1, Math.floor(cy)), color, k);
        }
    }
}
