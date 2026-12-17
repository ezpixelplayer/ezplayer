// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { Model3DData } from '../../types/model3d';
import { Preview3D } from './Preview3D';

vi.mock('./Viewer3D', () => ({
    Viewer3D: ({ points }: { points: unknown[] }) => <div data-testid="points">{points.length}</div>,
}));
vi.mock('./Viewer2D', () => ({ Viewer2D: () => null }));
vi.mock('./webglSupport', async (original) => ({
    ...(await original<typeof import('./webglSupport')>()),
    probeWebGLSupport: () => ({ supported: true }),
}));

const modelData = {
    points: ['Arch', 'Ghost'].map((name) => ({ id: name, x: 0, y: 0, z: 0, metadata: { modelName: name } })),
    metadata: {
        models: [
            { name: 'Arch', pointCount: 1, layoutGroup: 'Default' },
            { name: 'Ghost', pointCount: 1, layoutGroup: 'Halloween' },
        ],
    },
} as Model3DData;
const layoutSettings = { layoutGroups: [{ name: 'Halloween' }] };

const open = (openOnAllModels: boolean) => {
    const store = configureStore({ reducer: { auth: () => ({ showDirectory: '/show' }) } });
    render(
        <Provider store={store}>
            <Preview3D
                mode="embedded"
                modelData={modelData}
                layoutSettings={layoutSettings}
                viewObjects={[]}
                movingHeadFixtures={[]}
                openOnAllModels={openOnAllModels}
            />
        </Provider>,
    );
    return screen.getByTestId('points').textContent;
};
const saved = () => JSON.parse(localStorage.getItem('previewSettings') ?? '{}').previewSelection;

describe('Preview3D opening selection', () => {
    beforeEach(() => localStorage.clear());
    afterEach(cleanup);

    it('opens on the Default preview', () => {
        expect(open(false)).toBe('1');
        expect(saved()).toBe('default');
    });

    it('openOnAllModels shows everything and leaves the saved choice alone', () => {
        localStorage.setItem('previewSettings', JSON.stringify({ previewSelection: 'group:Halloween' }));
        expect(open(true)).toBe('2');
        expect(saved()).toBe('group:Halloween');
    });
});
