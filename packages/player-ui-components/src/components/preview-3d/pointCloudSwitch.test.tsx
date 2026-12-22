// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { act, createRoot, extend, type ReconcilerRoot } from '@react-three/fiber';
import type { Point3D } from '../../types/model3d';
import { Optimized2DPointCloud } from './Viewer2D';
import { OptimizedPointCloud } from './Viewer3D';

extend(THREE);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const model = (name: string, count: number): Point3D[] =>
    Array.from({ length: count }, (_, i) => ({ id: `${name}-${i}`, x: i, y: 0, z: 0, metadata: { modelName: name } }));

const tree = model('Tree', 3);
const ghost = model('Ghost', 2);
const santa = model('Santa', 4);
const elf = model('Elf', 2);

const fakeRenderer = () =>
    ({
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        shadowMap: {},
        xr: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    }) as unknown as THREE.WebGLRenderer;

describe.each([
    ['3D', (points: Point3D[]) => <OptimizedPointCloud points={points} />],
    ['2D', (points: Point3D[]) => <Optimized2DPointCloud points={points} viewPlane="xy" />],
])('%s point cloud', (_name, cloud) => {
    let root: ReconcilerRoot<HTMLCanvasElement>;
    let scene: THREE.Scene;

    /** Total points drawn, across every model in the scene. */
    const show = async (points: Point3D[]) => {
        await act(async () => {
            scene = root.render(cloud(points)).getState().scene;
        });
        const drawn: number[] = [];
        scene.traverse((o) => {
            if (o instanceof THREE.Points) drawn.push(o.geometry.getAttribute('position').count);
        });
        return drawn;
    };

    beforeEach(() => {
        root = createRoot(document.createElement('canvas'));
        root.configure({
            gl: fakeRenderer(),
            frameloop: 'never',
            size: { width: 100, height: 100, top: 0, left: 0 },
        });
    });
    afterEach(async () => {
        await act(async () => root.unmount());
    });

    it('draws the new points on every switch', async () => {
        expect(await show([...tree, ...ghost, ...santa])).toEqual([3, 2, 4]);
        expect(await show([...tree, ...ghost])).toEqual([3, 2]);
        expect(await show([...tree, ...santa])).toEqual([3, 4]);
        expect(await show([...tree, ...ghost, ...santa])).toEqual([3, 2, 4]);
    });

    it('draws the new points when the count is unchanged', async () => {
        await show(ghost);
        const before = scene.getObjectByProperty('type', 'Points');
        await show(elf);
        expect(scene.getObjectByProperty('type', 'Points')).not.toBe(before);
    });
});
