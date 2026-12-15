import { describe, expect, it } from 'vitest';
import type { AppsState } from '@ezplayer/ezplayer-core';
import { APP_DEFAULTS } from '@ezplayer/ezplayer-core';
import { AppsApiDeps, AppsRuntime } from './apps-api';

function runtime(mappings: AppsState['inputMappings']) {
    const apps: AppsState = {
        apps: [],
        instances: [],
        defaultSchedule: [],
        defaults: APP_DEFAULTS,
        inputMappings: mappings,
    };
    const deps: AppsApiDeps = {
        appsCommand: async () => apps,
        sawStatus: () => undefined,
        getState: (key) => (key === 'apps' ? (apps as never) : undefined),
        setState: () => undefined,
    };
    return new AppsRuntime(deps);
}

const entry = {
    appId: 'g',
    appDir: '',
    dataDir: '',
    inputs: ['pose'],
    token: 't',
    running: true,
    exposure: 'public' as const,
    title: 'Game',
};

describe('recent show inputs', () => {
    it('remembers every post, mapped or not, newest first with a value preview', () => {
        const rt = runtime([{ source: 'wand-sim', name: 'pose', instance: 'game', input: 'pose' }]);
        rt.setInstances({ game: entry });
        const wand = { instance: 'wand', title: 'Wand Simulator' };
        expect(rt.input('button', 'start', undefined, { address: '10.0.0.5' })).toBe(0);
        expect(rt.input('wand-sim', 'pose', { x: 1, z: 2, yaw: 0, pitch: 10, on: true }, wand)).toBe(1);
        expect(rt.input('wand-sim', 'pose', { x: 1.5, z: 2, yaw: 0, pitch: 10, on: true }, wand)).toBe(1);
        const recent = rt.recentInputs();
        expect(recent.map((r) => `${r.source}/${r.name}`)).toEqual(['wand-sim/pose', 'button/start']);
        expect(recent[0].count).toBe(2);
        expect(recent[0].delivered).toBe(1);
        expect(recent[0].lastValue).toBe('{"x":1.5,"z":2,"yaw":0,"pitch":10,"on":true}');
        expect(recent[0].shape).toBe('object');
        expect(recent[0].sender).toEqual(wand);
        expect(recent[1].sender).toEqual({ address: '10.0.0.5' });
        // Posts by an instance count as inputs it sent; a board's do not count for anyone.
        expect(rt.takeTraffic()).toEqual({ wand: { requests: 0, events: 0, sent: 2 } });
        expect(recent[1].delivered).toBe(0);
        expect(recent[1].lastValue).toBeUndefined();
        expect(recent[1].shape).toBe('none');
    });

    it('keeps only the newest fifty and trims long values', () => {
        const rt = runtime([]);
        for (let i = 0; i < 60; ++i) rt.input('board', `b${i}`, 'x'.repeat(200));
        const recent = rt.recentInputs();
        expect(recent).toHaveLength(50);
        expect(recent[0].name).toBe('b59');
        expect(recent[49].name).toBe('b10');
        expect(recent[0].lastValue!.length).toBe(60);
        expect(recent[0].shape).toBe('text');
    });
});

describe('visitor presence', () => {
    it('tells the app who arrived and who left, without rate limits', () => {
        const rt = runtime([]);
        rt.setInstances({ game: entry });
        const t0 = 1_000_000;
        rt.touch('game', 'phone-a', 'lan', t0);
        rt.touch('game', 'phone-a', 'lan', t0 + 3000);
        rt.touch('game', 'phone-b', 'cloud', t0 + 4000);
        expect(rt.clients('game').map((c) => c.client)).toEqual(['phone-a', 'phone-b']);
        const events = rt.feed('game').after(0);
        expect(events.map((e) => [e.source, e.client, (e.data as { state: string }).state])).toEqual([
            ['player', 'phone-a', 'here'],
            ['player', 'phone-b', 'here'],
        ]);
        rt.sweepPresenceAt(t0 + 23_500);
        expect(rt.clients('game').map((c) => c.client)).toEqual(['phone-b']);
        const gone = rt.feed('game').after(2);
        expect(gone).toHaveLength(1);
        expect(gone[0].data).toEqual({ type: 'ezp.presence', state: 'gone', source: 'lan' });
    });
});
