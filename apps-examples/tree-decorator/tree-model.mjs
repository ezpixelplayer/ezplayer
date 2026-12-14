// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/**
 * The tree and its ornaments for the Tree Decorator app: what visitors may do to it (apply), how it is
 * saved (snapshot / load) and how it is painted onto a grid model (render). No player access here.
 *
 * The tree is drawn in a 300 x 400 space (the visitor page uses the same one); ornaments are stored as
 * 0..1 positions in it, so any grid size works.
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
const TREE_BRIGHTNESS = 0.6;

export const ORNAMENT_RADIUS = { small: 16, medium: 24, large: 34 };
export const ORNAMENT_GLOWS = ['none', 'steady', 'twinkle'];
const HEX = /^#[0-9a-f]{6}$/i;

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const clamp01 = (n) => Math.min(1, Math.max(0, n));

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
const TOPPER_RADIUS = 20;
const TOPPER = {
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
    decorations = [];
    nextId = 1;
    max = 40;

    load(saved) {
        const s = saved;
        if (!s || typeof s !== 'object') return;
        if (HEX.test(s.treeColor ?? '')) this.color = s.treeColor.toLowerCase();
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
            size: typeof d.size === 'string' && Object.hasOwn(ORNAMENT_RADIUS, d.size) ? d.size : 'medium',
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
    renderStar(out, w, h) {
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
    render(out, w, h, tMs, withTopper = true) {
        out.fill(0);
        const tree = hexToRgb(this.color).map((c) => c * TREE_BRIGHTNESS);
        const set = (px, py, c, k = 1) => {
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

