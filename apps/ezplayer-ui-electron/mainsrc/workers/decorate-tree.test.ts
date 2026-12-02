import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DecorateTreeRuntime, Tree } from './decorate-tree.js';
import type { OverlayCommand, OverlayResult } from './overlaytypes.js';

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
});

describe('DecorateTreeRuntime', () => {
    let dir: string;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decorate-'));
    });
    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function setup() {
        const calls: OverlayCommand[] = [];
        const overlay = async (cmd: OverlayCommand): Promise<OverlayResult> => {
            calls.push(cmd);
            if (cmd.op === 'targets')
                return { ok: true, targets: [{ model: 'Tree', width: 10, height: 20 }] as never, layoutVersion: 1 };
            if (cmd.op === 'open')
                return {
                    ok: true,
                    udpPort: 0,
                    lease: { id: 7, token: 9, model: 'Tree', width: 10, height: 20, frameBytes: 600 } as never,
                };
            return { ok: true };
        };
        const runtime = new DecorateTreeRuntime({ overlay, getShowFolder: () => dir });
        return { runtime, calls };
    }

    it('does nothing until switched on', () => {
        const { runtime, calls } = setup();
        expect(runtime.status().phase).toBe('off');
        runtime.event(star);
        expect(runtime.status().decorations).toHaveLength(0);
        expect(calls).toHaveLength(0);
    });

    it('lights the model once there is something on the tree, and keeps it across a restart', async () => {
        const { runtime, calls } = setup();
        runtime.setConfig({ enabled: true, model: 'Tree', fps: 30 });
        runtime.event(star);
        runtime.start();
        await new Promise((r) => setTimeout(r, 300));
        expect(runtime.status().phase).toBe('lit');
        expect(calls.some((c) => c.op === 'open')).toBe(true);
        const frame = calls.find((c) => c.op === 'frame');
        expect(frame).toMatchObject({ id: 7, token: 9 });
        await runtime.stop();
        expect(calls.at(-1)).toMatchObject({ op: 'close', id: 7 });

        const again = setup().runtime;
        expect(again.status().decorations).toHaveLength(1);
        expect(again.status().config).toMatchObject({ enabled: true, model: 'Tree' });
    });

    it('lets the model go when switched off', async () => {
        const { runtime, calls } = setup();
        runtime.setConfig({ enabled: true, model: 'Tree', fps: 30 });
        runtime.event(star);
        runtime.start();
        await new Promise((r) => setTimeout(r, 200));
        runtime.setConfig({ enabled: false });
        await new Promise((r) => setTimeout(r, 200));
        await runtime.stop();
        expect(calls.some((c) => c.op === 'close')).toBe(true);
        expect(runtime.status().phase).toBe('off');
    });
});
