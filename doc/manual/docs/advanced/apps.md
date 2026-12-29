---
sidebar_position: 5
title: Apps
---

# Apps

:::note
Requires EZPlayer 0.7 or later.
:::

Apps are programs that run with the player to give it new capabilities.  Apps might:
- Give your visitors something to do, like play a game on a matrix from their phones
- Create effects for your show, such as maintaining a message and animation on a sign board
- Gather inputs to send to other apps, triggering events
- Allow automation of the show, or integration with other systems

While you can run programs that integrate with EZPlayer without using the "apps" feature, apps have several advantages:
- The player makes sure the app is running at the right time
- The player and cloud infrastructure make it easy to serve the app to your viewers
- Apps offer convenient installation and reuse
- The app's environment makes it trivial to find the player and call its APIs

You control all of them from the **Apps** tile in [Settings](../settings/overview.md).

![The Apps window](/img/apps-list.png)

**Want to get going?** Start with one of these:

- [Add a game or other app to your show](../guides/add-an-app.md): pick an app, turn it on, try it on your phone.
- [Let visitors use an app over the internet](../guides/apps-from-the-cloud.md): make it work through your
  EZRGB show page.

This page explains how apps work, so you can set them up the way you want.

## Apps and instances

An **app** is the program itself. An **instance** is one copy of it that you have added to your show,
with its own name and settings. You can add several copies of the same app, for example a message board on
each of two matrices, or a game on each of two trees.

The instance's name becomes its web address: `/apps/<name>/`. "Front Tree" becomes `/apps/front-tree/`.

Each line on the Apps window is one instance. It has:

- an **Enabled** switch,
- a **start or stop** button,
- a **gear** for its settings and log,
- **sliders** that open the app's own settings page, if it has one,
- an **eye** that opens the page visitors see,
- a **trash can**.

Under the name, one label tells you what it's doing: **Disabled**, **Running as scheduled**,
**Stopped as scheduled**, **Running temporarily**, **Stopped temporarily** or **Failed**. A second
label says who can reach it.

### Enabled versus Start and Stop

These two are easy to mix up:

- **Enabled** means "run this whenever the schedule allows, starting with the show." A new instance is
  **off** until you switch it on.
- **Start** and **Stop** work right now and don't touch the switch. A stopped app stays stopped, and a
  started one keeps running, until you restart the player or the schedule next changes what the app
  should do. After that, the switch and the schedule are back in charge.
- If an app shows **Failed**, pressing **Start** tries it again.

## Settings for one instance

Click the gear. Text boxes save when you click away from them. Choices save as soon as you pick them.

![Settings for one instance](/img/apps-instance-settings.png)

- **Name** and **description** shown to visitors. Use the description to say where to go, like "Tetris on
  the big tree by the nutcracker". Left blank, the app's own wording is used.
- **Who can reach it:**
    - **Public**: listed on your show page and open over the internet.
    - **Unlisted**: open over the internet to anyone with the link, but not listed.
    - **Local only**: only on your home network. The cloud says "only at the show." Good for an app you
      run in person, like a selfie board you carry around.
- **Availability schedule**: use the default, or give this instance its own time windows.
- **Event rate limit**: how many taps per minute the instance accepts from all phones together.
- **Inputs**: buttons or sensors that can drive the app. See [Show inputs](#show-inputs).
- A **startup report**: which runtime was used, the port, when it started and the last lines it printed.
  Look here first if an app fails.

Visitors open the app at `http://<player>:3000/apps/<name>/` on your home network, and through your show
page over the internet when the app is **Public** or **Unlisted**. The app's own data, such as scores and
uploads, is kept in `<show folder>/apps-data/<name>/`. Installing the app again keeps it.

## Installing apps

Click **Install or update apps**. The list shows what's already installed (with **Update** and a trash can)
and what you could install, with **Install**. You can search by name.

![Install or update apps](/img/apps-install.png)

Apps come from:

- **Example apps**: the samples that ship with the player.
- **Contributed apps**: the community's [ezplayer-contrib](https://github.com/ezpixelplayer/ezplayer-contrib)
  repository. You can type a **branch** to try unreleased work. Blank means the released apps.
- **A folder** on the player computer that has an `ezapp.json` in it.
- **A link** to a GitHub repository (a `/tree/<branch>` link picks that branch) or a `.tar.gz` file. It must
  start with `https`. Every app found there is installed.

Installing an app that's already installed replaces it. Its instances stop, the app is swapped, and they
start again. **Update** fetches the app again from where it came from. The trash can uninstalls it; its
instances stay on the list, marked as missing, until you remove them.

:::warning
Apps run with the same permissions as the player itself. Install only apps you trust.
:::

### Python and other runtimes

- **JavaScript** apps use the player's own Node. You don't need to install anything.
- **Python** apps need Python 3 on the player computer. Install it from python.org (on Windows, tick
  "Add python.exe to PATH") or enter its location under **Runtimes** in **Options**. The Raspberry Pi image
  already has it.
- Some apps are ready-to-run programs. They run as they are on the systems their description lists.

## Schedules

You can limit when apps run. Outside its time windows an app is stopped and shows **Stopped as
scheduled**. Visitors see "not available right now", and the show page doesn't list it. When nothing is
running, the show page says so.

Click **Options** in the Apps window to set:

- **Defaults for apps**: the frame rate and idle time every app is told to use. 20 or 40 fps line up with
  most sequences. The idle time is how long an app waits without visitors before it gives the display back.
- **Availability schedule**: the default time windows every instance follows.

Each instance can follow this default or have its own windows. No time windows at all means always.

![App options](/img/apps-options.png)

## Activity

**Activity** on the Apps window shows how much each app has been used: how long it ran, how long it was
actually lighting things up or playing sound, and how many visitors and taps it had. Removed instances are
included. It's measured by the player, so every app is counted the same way. The numbers survive restarts.
**Reset** clears them. Time while the computer sleeps isn't counted.

![App activity](/img/apps-activity.png)

## Show inputs

A button or sensor can drive an app as though a visitor tapped a phone. Boards that can call a web address
when a button is pressed (Falcon and FPP controllers can) send a request to:

```
POST http://<player>:3000/api/ezp/inputs/<source>/<name>
```

You choose both words. `source` says who is sending, such as a board's name. `name` says which button or
value. An app lists the inputs it understands, and each instance's settings show them under **Inputs**. For
each one you pick what drives it, either a feed the player has heard from, or you type `source/name`.

The easiest way to set it up is to press the button once first, so the player has heard it. A feed is
only offered if what it sends fits the input:

- a plain press or an on/off goes to an `event` or `value` input,
- a number goes to a `value` input,
- a piece of text goes to a `text` input,
- a structured value, such as a wand position, goes to an `object` input.

**Options → Inputs** shows the other side: everything that has sent something lately, its last value, who
sent it, and which instances are listening. You can use **Send to** to connect one that nobody listens to
yet.

## Writing an app

This part is for programmers.

The player offers a small HTTP interface for apps. See the [Apps API](../reference/api.md#player-apps-apiezpapps)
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

An app paints the lights through an [overlay lease](../reference/api.md#overlay-leases-apiezpoverlays):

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
