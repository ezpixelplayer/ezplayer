/** The web UI from a browser in another time zone than the player's.
 *
 *  The schedule is written on the player's wall clock, so the calendar and the
 *  timeline have to show the player's days and hours whatever zone the browser is
 *  in. The player runs as if in Los Angeles and the browser as if in Auckland, 21
 *  hours ahead: for most of the day the two are not even on the same date. */

import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { epochFromWallTime, wallTimeAt } from '@ezplayer/ezplayer-core';
import { probePage } from '../harness/browser.js';
import { startEzPlayer, type EzPlayerProc } from '../harness/ezplayer-proc.js';
import { FppClient } from '../harness/fpp-client.js';
import { buildFseq } from '../fixtures/fseq.js';
import { createFixtureShow, type FixtureShow } from '../fixtures/showfolder.js';

const PLAYER_ZONE = 'America/Los_Angeles';
const BROWSER_ZONE = 'Pacific/Auckland';
const MINUTE = 60_000;

let show: FixtureShow;
let app: EzPlayerProc;
let shots: string;
/** The player's calendar day when the schedule was posted, and the show's start that day. */
let today: { year: number; month: number; day: number };
let showStart: number;

const p2 = (n: number) => String(n).padStart(2, '0');
const ymd = (d: { year: number; month: number; day: number }) => `${d.year}-${p2(d.month)}-${p2(d.day)}`;

beforeAll(async () => {
    shots = await fsp.mkdtemp(path.join(os.tmpdir(), 'ezp-tz-shots-'));
    show = await createFixtureShow({ channels: 150 });
    app = await startEzPlayer(show.dir, { timeZone: PLAYER_ZONE });
    const fpp = new FppClient(app.base);
    await fpp.upload('sequences', 'Sched.fseq', buildFseq({ channels: 150, frames: 100, value: 77 }));
    const pl = await fpp.putPlaylist('Nightly', {
        name: 'Nightly',
        mainPlaylist: [{ type: 'sequence', sequenceName: 'Sched.fseq' }],
    });
    expect(pl.status).toBe(200);

    // Noon to one on the player's today, whatever day that is anywhere else.
    today = wallTimeAt(Date.now(), PLAYER_ZONE);
    showStart = epochFromWallTime({ ...today, hour: 12, minute: 0, second: 0 }, PLAYER_ZONE);
    const put = await fpp.putSchedule([
        {
            enabled: 1,
            day: 7,
            playlist: 'Nightly',
            startTime: '12:00:00',
            endTime: '13:00:00',
            startDate: ymd(today),
            endDate: ymd(today),
            repeat: 1,
            stopType: 0,
        },
    ]);
    expect(put.status).toBe(200);
});

afterAll(async () => {
    await app?.stop();
    await show?.cleanup();
});

describe('web UI from another time zone', () => {
    it('the player and the browser are in different zones', async () => {
        const time = (await (await fetch(`${app.base}/api/ezp/time`)).json()) as { timeZone: string };
        expect(time.timeZone).toBe(PLAYER_ZONE);
        const page = await probePage<string>({ url: app.base, timeZone: BROWSER_ZONE, script: 'document.title' });
        expect(page.zone).toBe(BROWSER_ZONE);
    });

    it('the stored schedule names its day', async () => {
        const native = await new FppClient(app.base).currentShow();
        expect(native.schedule.map((s: { day?: string }) => s.day)).toEqual([ymd(today)]);
    });

    it('the calendar shows the schedule on the player day', async () => {
        const page = await probePage<{ date: string; text: string }[]>({
            url: `${app.base}/schedule`,
            timeZone: BROWSER_ZONE,
            waitFor: '[data-date]',
            screenshot: path.join(shots, 'schedule.png'),
            script: `[...document.querySelectorAll('[data-date]')].map((e) => ({ date: e.dataset.date, text: e.textContent }))`,
        });
        expect(page.found).toBe(true);
        const withShow = page.value.filter((c) => c.text.includes('Nightly')).map((c) => c.date);
        expect(withShow).toEqual([ymd(today)]);
    });

    it('the timeline places the schedule and "now" on the player clock', async () => {
        interface Box {
            text: string;
            left: number;
        }
        const page = await probePage<{ minor: Box[]; bars: Box[]; now: number[]; at: number }>({
            url: `${app.base}/player`,
            timeZone: BROWSER_ZONE,
            waitFor: '.vis-item.vis-range',
            screenshot: path.join(shots, 'player.png'),
            script: `(() => {
                const box = (e) => ({ text: e.textContent, left: e.getBoundingClientRect().left });
                return {
                    minor: [...document.querySelectorAll('.vis-time-axis .vis-text.vis-minor')].map(box),
                    bars: [...document.querySelectorAll('.vis-item.vis-range')].map(box),
                    now: [...document.querySelectorAll('.vis-current-time')].map((e) => e.getBoundingClientRect().left),
                    at: Date.now(),
                };
            })()`,
        });
        expect(page.found).toBe(true);
        const { minor, bars, now, at } = page.value;

        // Hour labels along the axis give the scale and what the axis reads at any x.
        const labels = minor
            .filter((l) => /^\d\d:\d\d$/.test(l.text) && l.left > 0)
            .map((l) => ({ left: l.left, minutes: Number(l.text.slice(0, 2)) * 60 + Number(l.text.slice(3)) }))
            .sort((a, b) => a.left - b.left);
        expect(labels.length).toBeGreaterThan(2);
        const step = (labels[1].minutes - labels[0].minutes + 1440) % 1440;
        const pxPerMinute = (labels[1].left - labels[0].left) / step;
        const axisMinutesAt = (x: number) =>
            (((labels[0].minutes + (x - labels[0].left) / pxPerMinute) % 1440) + 1440) % 1440;
        const apart = (a: number, b: number) => Math.min((a - b + 1440) % 1440, (b - a + 1440) % 1440);

        // "Now" sits where the axis reads the player's wall clock.
        expect(now.length).toBe(1);
        const playerNow = wallTimeAt(at, PLAYER_ZONE);
        expect(apart(axisMinutesAt(now[0]), playerNow.hour * 60 + playerNow.minute)).toBeLessThan(5);

        // The show starts where the axis reads 12:00, and as far from "now" as it really is.
        const bar = bars.find((b) => b.text.includes('Nightly'));
        expect(bar).toBeDefined();
        expect(apart(axisMinutesAt(bar!.left), 12 * 60)).toBeLessThan(5);
        const minutesFromNow = (bar!.left - now[0]) / pxPerMinute;
        expect(Math.abs(minutesFromNow - (showStart - at) / MINUTE)).toBeLessThan(5);
    });
});
