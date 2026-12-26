// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

// Tests for the Tree Decorator app's tree model (apps-examples/tree-decorator/tree-model.mjs).
import { describe, expect, it } from 'vitest';
import { Tree, NO_FX, attention, ornamentRadius } from '../../../../apps-examples/tree-decorator/tree-model.mjs';

const star = { type: 'add', shape: 'star', color: '#2f7bff', size: 'large', glow: 'none', x: 0.5, y: 0.2 };

describe('Tree', () => {
    it('adds, updates, moves and removes ornaments', () => {
        const t = new Tree();
        expect(t.apply(star)).toBe(true);
        expect(t.apply({ ...star, shape: 'present' })).toBe(true);
        const [a, b] = t.decorations;
        expect(a.id).not.toBe(b.id);
        expect(t.apply({ type: 'update', id: a.id, color: '#ffffff', size: 'small' })).toBe(true);
        expect(t.decorations[0]).toMatchObject({ color: '#ffffff', size: 'small', shape: 'star' });
        expect(t.apply({ type: 'move', id: a.id, x: 2, y: -1 })).toBe(true);
        expect(t.decorations[0]).toMatchObject({ x: 1, y: 0 });
        expect(t.apply({ type: 'remove', id: a.id })).toBe(true);
        expect(t.decorations.map((d) => d.id)).toEqual([b.id]);
    });

    it('rejects bad input', () => {
        const t = new Tree();
        expect(t.apply({ ...star, shape: 'toString' })).toBe(false);
        expect(t.apply({ ...star, color: 'red' })).toBe(false);
        expect(t.apply({ ...star, x: 'left' })).toBe(false);
        expect(t.apply({ type: 'treeColor', color: 'green' })).toBe(false);
        expect(t.apply({ type: 'remove', id: 99 })).toBe(false);
        expect(t.apply({ type: 'bogus' })).toBe(false);
        expect(t.decorations).toHaveLength(0);
    });

    it('stops at the maximum', () => {
        const t = new Tree();
        t.max = 2;
        expect(t.apply(star)).toBe(true);
        expect(t.apply(star)).toBe(true);
        expect(t.apply(star)).toBe(false);
    });

    it('recolors the tree and clears', () => {
        const t = new Tree();
        t.apply(star);
        expect(t.apply({ type: 'treeColor', color: '#A855FF' })).toBe(true);
        expect(t.color).toBe('#a855ff');
        t.apply({ type: 'clear' });
        expect(t.decorations).toHaveLength(0);
        expect(t.color).toBe('#1f9d4a');
    });

    it('paints ornaments onto a grid, and an ornament lights at least one pixel', () => {
        const t = new Tree();
        t.apply({ ...star, size: 'small', shape: 'bauble', color: '#ff0000', x: 0.5, y: 0.7 });
        const w = 8;
        const h = 12;
        const out = new Uint8Array(w * h * 3);
        t.render(out, w, h, 0);
        let red = 0;
        let green = 0;
        for (let i = 0; i < out.length; i += 3) {
            if (out[i] > 150 && out[i + 1] === 0) red++;
            if (out[i + 1] > out[i] && out[i + 1] > out[i + 2]) green++;
        }
        expect(red).toBeGreaterThan(0);
        expect(green).toBeGreaterThan(0);
        expect(out[0] + out[1] + out[2]).toBe(0); // the corner is dark
    });

    it('always paints a gold star on top of the tree', () => {
        const w = 10;
        const h = 20;
        const out = new Uint8Array(w * h * 3);
        new Tree().render(out, w, h, 0);
        // Rows 0..2 hold the star (y 0..60 of 400); the tree itself starts lower.
        let gold = 0;
        for (let y = 0; y < 3; y++)
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 3;
                if (out[i] > 200 && out[i + 1] > 150 && out[i + 2] < 120) gold++;
            }
        expect(gold).toBeGreaterThan(0);
    });

    it('survives a save and load', () => {
        const t = new Tree();
        t.apply(star);
        t.apply({ type: 'treeColor', color: '#ffffff' });
        const copy = new Tree();
        copy.load(JSON.parse(JSON.stringify(t.snapshot())));
        expect(copy.decorations).toEqual(t.decorations);
        expect(copy.color).toBe('#ffffff');
        copy.apply(star);
        expect(new Set(copy.decorations.map((d) => d.id)).size).toBe(2);
    });

    it('recolors the star, keeps it through a save and load, and paints a star model with it', () => {
        const t = new Tree();
        expect(t.apply({ type: 'starColor', color: 'gold' })).toBe(false);
        expect(t.apply({ type: 'starColor', color: '#2F7BFF' })).toBe(true);
        expect(t.starColor).toBe('#2f7bff');
        expect(t.snapshot().starColor).toBe('#2f7bff');
        const copy = new Tree();
        copy.load(JSON.parse(JSON.stringify(t.snapshot())));
        expect(copy.starColor).toBe('#2f7bff');
        const nodes = new Uint8Array(5 * 3);
        copy.renderStar(nodes);
        expect(Array.from(nodes.subarray(12))).toEqual([0x2f, 0x7b, 0xff]);
        copy.apply({ type: 'clear' });
        expect(copy.starColor).toBe('#ffd23a');
    });

    it('fills every pixel in the fill shape', () => {
        const t = new Tree();
        t.shape = 'fill';
        const w = 7;
        const h = 9;
        const out = new Uint8Array(w * h * 3);
        t.render(out, w, h, 0, false);
        for (let i = 0; i < out.length; i += 3) expect(out[i + 1]).toBeGreaterThan(0);
        expect(t.pixelOf(0, 0, w, h)).toBe('tree');
        t.shape = 'tree';
        expect(t.pixelOf(0, 0, w, h)).toBe('');
    });

    it('sizes ornaments by the buffer width', () => {
        expect(ornamentRadius('large', 100)).toBe(10);
        expect(ornamentRadius('medium', 100)).toBe(6.25);
        expect(ornamentRadius('small', 6)).toBe(0.5); // never under one pixel across
        const lit = (w) => {
            const t = new Tree();
            t.shape = 'fill';
            t.apply({ type: 'treeColor', color: '#000000' });
            t.apply({ ...star, shape: 'bauble', size: 'large', color: '#ffffff', x: 0.5, y: 0.5 });
            const out = new Uint8Array(w * w * 3);
            t.render(out, w, w, 0, false);
            let n = 0;
            for (let i = 0; i < out.length; i += 3) if (out[i] > 0) n++;
            return n;
        };
        // A large bauble is a fifth of the width across, so its pixel count grows with the square of the width.
        expect(lit(50)).toBeGreaterThan(lit(25) * 3);
        expect(lit(25)).toBeGreaterThan(lit(10) * 4);
        expect(lit(5)).toBe(1);
    });

    describe('audio fx', () => {
        const fx = (patch) => ({
            tree: { ...NO_FX.tree, ...patch.tree },
            decorations: { ...NO_FX.decorations, ...patch.decorations },
            star: { ...NO_FX.star, ...patch.star },
        });
        const filled = (color = '#ffffff') => {
            const t = new Tree();
            t.shape = 'fill';
            t.apply({ type: 'treeColor', color });
            return t;
        };
        const paint = (t, w, h, f, random) => {
            const out = new Uint8Array(w * h * 3);
            t.render(out, w, h, 1234, false, f, random);
            return out;
        };
        const cycle = (values) => {
            let i = 0;
            return () => values[i++ % values.length];
        };

        it('renders the same with NO_FX as with no fx at all', () => {
            const t = new Tree();
            t.apply({ ...star, glow: 'twinkle' });
            const a = new Uint8Array(20 * 30 * 3);
            const b = new Uint8Array(20 * 30 * 3);
            t.render(a, 20, 30, 777);
            t.render(b, 20, 30, 777, true, NO_FX, () => {
                throw new Error('random must not be drawn without fx');
            });
            expect(b).toEqual(a);
            const s1 = new Uint8Array(9);
            const s2 = new Uint8Array(9);
            t.renderStar(s1);
            t.renderStar(s2, NO_FX.star);
            expect(s2).toEqual(s1);
        });

        it('sparkle flips the given fraction of pixels white', () => {
            // Every fourth draw is under 0.25, so exactly a quarter of the pixels sparkle.
            const out = paint(filled('#204080'), 20, 20, fx({ tree: { sparkle: 0.25 } }), cycle([0.1, 0.3, 0.5, 0.7]));
            let white = 0;
            for (let i = 0; i < out.length; i += 3)
                if (out[i] === 255 && out[i + 1] === 255 && out[i + 2] === 255) white++;
            expect(white).toBe(100);
            const nodes = new Uint8Array(8 * 3);
            new Tree().renderStar(nodes, { ...NO_FX.star, sparkle: 0.5 }, cycle([0.2, 0.8]));
            expect(Array.from(nodes.subarray(0, 6))).toEqual([255, 255, 255, 0xff, 0xd2, 0x3a]);
        });

        it('shake moves an ornament by at most 0.35 of its radius, holding each jitter for two frames', () => {
            const t = filled('#000000');
            t.apply({ ...star, shape: 'bauble', size: 'large', color: '#ffffff', x: 0.5, y: 0.5 });
            const w = 40;
            const r = ornamentRadius('large', w); // 4 px
            const centroid = (out) => {
                let n = 0;
                let sx = 0;
                let sy = 0;
                for (let i = 0; i < out.length; i += 3) {
                    if (!out[i]) continue;
                    n++;
                    sx += ((i / 3) % w) + 0.5;
                    sy += Math.floor(i / 3 / w) + 0.5;
                }
                return [sx / n, sy / n];
            };
            const still = centroid(paint(t, w, w, NO_FX));
            const pushed = centroid(paint(t, w, w, fx({ decorations: { shake: 1 } }), () => 1));
            expect(pushed[0] - still[0]).toBeGreaterThan(r * 0.2);
            expect(pushed[0] - still[0]).toBeLessThanOrEqual(r * 0.35 + 0.5);
            expect(pushed[1] - still[1]).toBeGreaterThan(r * 0.2);
            expect(pushed[1] - still[1]).toBeLessThanOrEqual(r * 0.35 + 0.5);
            expect(t.decorations[0]).toMatchObject({ x: 0.5, y: 0.5 });
            // The jitter from the first frame (random = 1) is held for a second frame, then a new one is drawn.
            const t2 = filled('#000000');
            t2.apply({ ...star, shape: 'bauble', size: 'large', color: '#ffffff', x: 0.5, y: 0.5 });
            let draws = 0;
            const counting = () => {
                draws++;
                return 0;
            };
            const first = paint(t2, w, w, fx({ decorations: { shake: 1 } }), counting);
            expect(draws).toBe(2);
            const second = paint(t2, w, w, fx({ decorations: { shake: 1 } }), counting);
            expect(draws).toBe(2);
            expect(second).toEqual(first);
            paint(t2, w, w, fx({ decorations: { shake: 1 } }), counting);
            expect(draws).toBe(4);
            paint(t2, w, w, NO_FX, counting);
            expect(t2.jitters.size).toBe(0); // forgotten once the shaking stops
        });

        it('throb scales the tree, the ornaments and the star within 0.4x..1.6x', () => {
            const t = filled('#ffffff');
            expect(paint(t, 4, 4, NO_FX)[0]).toBe(153); // 255 * 0.6
            expect(paint(t, 4, 4, fx({ tree: { brightness: 1.6 } }))[0]).toBe(244);
            expect(paint(t, 4, 4, fx({ tree: { brightness: 0 } }))[0]).toBe(61); // never dark
            expect(paint(t, 4, 4, fx({ tree: { brightness: 9 } }))[0]).toBe(244);
            t.apply({ type: 'treeColor', color: '#000000' });
            t.apply({ ...star, shape: 'bauble', size: 'large', color: '#808080', glow: 'steady', x: 0.5, y: 0.5 });
            const at = (f) => Math.max(...paint(t, 20, 20, f));
            expect(at(NO_FX)).toBe(0x80);
            expect(at(fx({ decorations: { brightness: 1.6 } }))).toBe(204);
            expect(at(fx({ tree: { brightness: 1.6 } }))).toBe(0x80); // the tree's throb leaves the ornaments alone
            const nodes = new Uint8Array(3);
            t.apply({ type: 'starColor', color: '#808080' });
            t.renderStar(nodes, { ...NO_FX.star, brightness: 0.6 });
            expect(nodes[0]).toBe(76);
            t.renderStar(nodes, { ...NO_FX.star, flash: 1 });
            expect(Array.from(nodes)).toEqual([255, 255, 255]);
        });
    });
});

describe('attention', () => {
    const MIN = 60_000;
    const base = { idleMs: 15 * MIN, resetMs: 60 * MIN };
    const at = (minutesQuiet, extra = {}) =>
        attention({ now: 1000 * MIN, visitors: 0, lastActivity: (1000 - minutesQuiet) * MIN, ...base, ...extra });

    it('stays lit while a page is open, however long ago anything happened', () => {
        expect(at(500, { visitors: 1 })).toEqual({ lit: true, clear: false });
    });

    it('rests after the idle time and clears after the reset time', () => {
        expect(at(0)).toEqual({ lit: true, clear: false });
        expect(at(15)).toEqual({ lit: true, clear: false });
        expect(at(16)).toEqual({ lit: false, clear: false });
        expect(at(60)).toEqual({ lit: false, clear: false });
        expect(at(61)).toEqual({ lit: false, clear: true });
    });

    it('knows when the tree is bare, so clearing happens once', () => {
        const t = new Tree();
        expect(t.bare).toBe(true);
        t.apply({ type: 'treeColor', color: '#112233' });
        expect(t.bare).toBe(false);
        t.apply({ type: 'clear' });
        expect(t.bare).toBe(true);
    });

    it('treats 0 as never', () => {
        expect(at(5000, { idleMs: 0 })).toEqual({ lit: true, clear: true });
        expect(at(5000, { resetMs: 0 })).toEqual({ lit: false, clear: false });
    });
});
