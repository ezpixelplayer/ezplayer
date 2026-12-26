// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

/**
 * Tree Decorator, an EZPlayer app built on the player's app library.
 *
 * Visitors open the app's page on their phone, hang ornaments on a picture of a tree and recolor it;
 * their changes arrive here as app events. The tree is painted into an overlay lease on the render
 * buffer of the model the owner picks in the app settings (and, optionally, the star onto every node of
 * a model of its own). The tree lights up when a visitor opens the page or changes something and the
 * leases are released, so the show owns the models again, once the pages are closed and the player's
 * idle time has passed; the decorations are kept and light up again with the next visitor. After the
 * owner's "clear after" time with nobody around, the tree is cleared for the next one. With audio
 * reactivity on, the player's audio analysis moves the lights with the show.
 *
 * Settings come from the instance's private data key "settings", the tree from the key "tree".
 */

import { pathToFileURL } from 'node:url';
import { Tree, DEFAULT_TREE_COLOR, DEFAULT_STAR_COLOR, SHAPES_OF_TREE, NO_FX, attention } from './tree-model.mjs';

if (!process.env.EZP_APP_LIB) {
    console.error('This app needs a newer player: EZP_APP_LIB is not set.');
    process.exit(1);
}
const ezp = await import(pathToFileURL(process.env.EZP_APP_LIB).href);

const FALLBACK_GRID = { width: 24, height: 32 }; // the page's preview until the model's buffer is known
const NOT_SET_UP = 'Not set up yet: the owner needs to pick a model in the app settings.';
const SPARKLE_MAX = 1 / 16; // never more than this fraction of pixels flipped white
const SMOOTH_MS = 100; // the drives follow the audio with this time constant, so starts and stops are not steps

/** The audio settings with the defaults filled in; an old `audio: true` is "on, defaults". */
function cleanAudio(a) {
    const o = a && typeof a === 'object' ? a : {};
    const bool = (v, d) => (typeof v === 'boolean' ? v : d);
    return {
        on: a === true || o.on === true,
        throb: {
            tree: bool(o.throb?.tree, true),
            star: bool(o.throb?.star, true),
            decorations: bool(o.throb?.decorations, false),
        },
        sparkle: { tree: bool(o.sparkle?.tree, true), star: bool(o.sparkle?.star, false) },
        shake: bool(o.shake, true),
        flash: bool(o.flash, true),
    };
}

/** The owner's settings, cleaned up. Old fps/idleMinutes keys are ignored: those are the player's defaults now. */
const settings = ezp.settings((s) => ({
    model: typeof s.model === 'string' ? s.model.trim() : '',
    starModel: typeof s.starModel === 'string' ? s.starModel.trim() : '',
    shape: SHAPES_OF_TREE.includes(s.shape) ? s.shape : 'tree',
    audio: cleanAudio(s.audio),
    maxDecorations: Math.round(ezp.num(s.maxDecorations, 5, 100, 40)),
    resetMinutes: Math.round(ezp.num(s.resetMinutes, 0, 1440, 60)),
}));

const tree = new Tree();
const audio = ezp.audio();
let lastActivity = Date.now(); // the last change, arrival or departure; saved with the tree so a restart does not reset it
let treeLease;
let starLease;
let leaseError = '';
let starError = '';
let lastLeaseTry = 0;
let lastStarTry = 0;
let flashAt = -Infinity; // when the last audio onset was seen
const drives = { throb: 0, sparkle: 0, shake: 0, mix: 0, at: 0 }; // smoothed; mix is how much the audio has a say
let grid = { ...FALLBACK_GRID, name: '' }; // the tree model's buffer, for the page's preview
let dirty = false;
let lastSave = 0;

const config = () => settings.value;
const configured = () => !settings.error && config().model !== '';
const starModelInUse = () => (config().starModel && config().starModel !== config().model ? config().starModel : '');

const saveTree = async () => {
    const doc = { ...tree.snapshot(), max: config().maxDecorations, lastActivity };
    if (await ezp.docs.put('private', 'tree', doc)) dirty = false;
};
const touch = () => {
    lastActivity = Date.now();
    dirty = true;
};
const release = async (l) => l?.close();

// The page previews at the model's resolution even while the lights rest, so the buffer is looked up
// whenever the model changes; a lease, when open, is the authority.
async function refreshGrid() {
    if (treeLease) {
        grid = { width: treeLease.width, height: treeLease.height, name: treeLease.target };
        return;
    }
    const name = config().model;
    if (grid.name === name) return;
    try {
        const t = await ezp.target(name);
        grid = { ...(t?.buffer ?? FALLBACK_GRID), name };
    } catch {
        /* the player is away; try again with the next settings check */
    }
}

/** The mean of bands lo..hi of a frame, 0..1. */
function bandMean(f, lo, hi) {
    let t = 0;
    for (let i = lo; i <= hi; i++) t += ezp.num(f.bands?.[i], 0, 1, 0);
    return t / (hi - lo + 1);
}

/** The fraction of n pixels to flip white: about the same count on a dense matrix as on a strand tree. */
const sparkleFraction = (drive, n) => (n > 0 ? Math.min(SPARKLE_MAX, Math.round(drive * 0.32 * Math.sqrt(n)) / n) : 0);

/**
 * Turn the audio frame playing now into what each part of the tree does: shake follows the lows, throb
 * the mids, sparkle the highs. Drives are smoothed, and fade to neutral when nothing is heard.
 */
function fxNow(now, a) {
    const f = audio.hearing ? audio.frameFor(now) : null;
    const heard = !!f && !f.neutral;
    if (heard && f.onset) flashAt = now;
    const k = 1 - Math.exp(-(now - drives.at) / SMOOTH_MS);
    const ease = (from, to) => from + (to - from) * k;
    drives.shake = ease(drives.shake, heard ? bandMean(f, 0, 1) : 0);
    drives.throb = ease(drives.throb, heard ? bandMean(f, 2, 5) : 0);
    drives.sparkle = ease(drives.sparkle, heard ? bandMean(f, 6, 7) : 0);
    drives.mix = ease(drives.mix, heard ? 1 : 0);
    drives.at = now;
    if (drives.mix < 0.005) return NO_FX;
    const brightness = 1 + drives.mix * (0.4 + 1.2 * drives.throb - 1);
    const sparkle = drives.mix * drives.sparkle;
    const flash = a.flash ? Math.max(0, 1 - (now - flashAt) / 200) : 0;
    return {
        tree: {
            brightness: a.throb.tree ? brightness : 1,
            sparkle: a.sparkle.tree && treeLease ? sparkleFraction(sparkle, treeLease.width * treeLease.height) : 0,
        },
        decorations: {
            brightness: a.throb.decorations ? brightness : 1,
            shake: a.shake ? drives.mix * drives.shake : 0,
        },
        star: {
            brightness: a.throb.star ? brightness : 1,
            sparkle: a.sparkle.star && starLease ? sparkleFraction(sparkle, starLease.nodeCount) : 0,
            flash,
        },
    };
}

/** One frame: keep the leases in step with the settings and the idle rule, paint, save, publish. */
async function step(now) {
    const c = config();
    tree.max = c.maxDecorations;
    tree.shape = c.shape;

    const { lit: wanted, clear } = attention({
        now,
        visitors: ezp.presence.clients.size,
        lastActivity,
        idleMs: ezp.defaults.idleMinutes * 60_000,
        resetMs: c.resetMinutes * 60_000,
    });
    // Clearing is not activity: the bare tree must not light up for it.
    if (clear && !tree.bare) {
        tree.apply({ type: 'clear' });
        dirty = true;
    }

    // The tree's model: lit while someone is around, released otherwise.
    const lit = configured() && wanted;
    if (treeLease && (!lit || treeLease.lost || treeLease.target !== c.model)) {
        await release(treeLease);
        treeLease = undefined;
    }
    if (lit && !treeLease && now - lastLeaseTry > 5000) {
        lastLeaseTry = now;
        try {
            treeLease = await ezp.lease({ target: c.model, format: 'buffer', name: 'Decorate the Tree' });
            await refreshGrid();
            leaseError = '';
        } catch (e) {
            leaseError = `Could not light the tree: ${e.message}`;
        }
    }

    // Audio only costs anything while the tree is lit and the owner asked for it.
    if (c.audio.on && treeLease) {
        if (audio.state === 'off') audio.start();
    } else if (audio.state !== 'off') audio.stop();
    const fx = fxNow(now, c.audio);

    if (treeLease) {
        tree.render(treeLease.payload, treeLease.width, treeLease.height, now, !starLease, fx);
        await treeLease.send();
    }

    // The star's own model, if one is chosen: lit and released along with the tree.
    const starModel = starModelInUse();
    const starLit = lit && starModel !== '';
    if (starLease && (!starLit || starLease.lost || starLease.target !== starModel)) {
        await release(starLease);
        starLease = undefined;
    }
    if (starLit && !starLease && now - lastStarTry > 5000) {
        lastStarTry = now;
        try {
            starLease = await ezp.lease({ target: starModel, format: 'nodes', name: 'Decorate the Tree (star)' });
            starError = '';
        } catch (e) {
            starError = `Could not light the star: ${e.message}`;
        }
    }
    if (starLease) {
        tree.renderStar(starLease.payload, fx.star);
        await starLease.send();
    }

    if (dirty && now - lastSave > 1000) {
        lastSave = now;
        await saveTree();
    }

    const on = configured();
    await ezp.publishStatus({
        phase: !on ? 'off' : treeLease ? 'lit' : 'resting',
        treeColor: tree.color ?? DEFAULT_TREE_COLOR,
        starColor: tree.starColor ?? DEFAULT_STAR_COLOR,
        decorations: tree.decorations,
        max: tree.max,
        grid: { width: grid.width, height: grid.height, shape: tree.shape },
        // No per-frame numbers here: every status change makes the pages re-render.
        audio: {
            state: !c.audio.on ? 'off' : audio.state === 'off' ? 'connecting' : audio.state,
            hearing: audio.hearing,
        },
        message: !on
            ? settings.error || NOT_SET_UP
            : leaseError && lit && !treeLease
              ? leaseError
              : starError && lit && starModelInUse() && !starLease
                ? starError
                : !lit
                  ? 'The lights are resting. Add or change something to light the tree again.'
                  : '',
    });
    return !!treeLease;
}

// Settings first, so the first visitor changes are not dropped as "not set up".
const saved = await ezp.docs.get('private', 'tree').catch(() => null);
tree.load(saved);
// A tree saved before the rule has no timestamp: count it as just gone idle, so a restart does not light it.
lastActivity = Number(saved?.lastActivity) || Date.now() - ezp.defaults.idleMinutes * 60_000;
await settings.start();
settings.onChange(() => void refreshGrid());
await refreshGrid();
// Arrivals and departures count as activity; pages open across a restart are picked up here.
ezp.presence.onJoin(touch);
ezp.presence.onLeave(touch);
ezp.events((ev) => {
    if (configured() && ev.data && typeof ev.data === 'object' && tree.apply(ev.data)) touch();
});
await ezp.presence.load();

await ezp.loop(step);
await release(treeLease);
await release(starLease);
if (dirty) await saveTree();
process.exit(0);
