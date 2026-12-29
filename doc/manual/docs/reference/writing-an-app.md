---
sidebar_position: 4
title: Writing an App
---

# Writing an App

:::note
Requires EZPlayer 0.7 or later.
:::

An app is a program the player installs, starts and supervises. For what apps are and how a show owner
sets them up, see [Apps](../advanced/apps.md).

The player offers a small HTTP interface for apps. See the [Apps API](./api.md#player-apps-apiezpapps)
for the manifest format, the environment an app gets, events in, status out, documents and the page SDK.
The tetris example in the source tree, `apps-examples/tetris/`, uses all of it in a few hundred lines.

Node apps don't have to write the glue themselves. The player writes an **app library** into the show folder
every time the show loads, so apps always use the version that matches the running player. There's nothing
to build or update:

```js
import { pathToFileURL } from 'node:url';
const ezp = await import(pathToFileURL(process.env.EZP_APP_LIB).href);
const settings = ezp.settings((raw) => ({ model: String(raw.model ?? '') }));
await settings.start();
ezp.events((ev) => game.handle(ev.data));
await ezp.loop(async () => {
    if (!lit) return false;
    tree ??= await ezp.lease({ target: settings.value.model, name: 'My Game' });
    paint(tree.payload, tree.width, tree.height);
    if (!(await tree.send())) tree = undefined;
    return true;
});
```

The library covers the settings document, events from visitors, status, stored documents, overlay leases on
any model or submodel, who is present, the audio analysis feed, and a frame loop that runs at the frame rate
you set. The tree decorator example is built on it. You can read the same text at `/apps/_app.mjs`. Settings
pages also get a shared model picker.

An app paints the lights through an [overlay lease](./api.md#overlay-leases-apiezpoverlays):

- A game takes an **exclusive** lease on its model. While it holds it, no other game can use that model. A
  game that tries is told who has it ("Front Tree is in use by Race Front Tree"), so two instances pointed
  at the same tree never paint over each other. Hold the lease only while something is on the lights, and
  release it between games.
- A background effect takes a **layer** instead. It blends over whatever is there and blocks nothing.
- An effect that covers most of the display doesn't need to send pixels at all. A **pattern lease** names
  a program (a flashlight beam, a shockwave, fire, snow) that the player works out for every light from its
  position and the time, on the GPU if there is one. The app only updates a few values as things move.
  The `tag-the-monsters` example sweeps a wand's beam this way, and `wand-sim` stands in for the wand's base
  station by sending poses to the show inputs.

Apps can also take input from buttons and sensors, or send input to other apps. See
[Show inputs](../advanced/apps.md#show-inputs) for how an owner wires them up, and
[Show inputs](./api.md#show-inputs) in the API reference for the requests.
