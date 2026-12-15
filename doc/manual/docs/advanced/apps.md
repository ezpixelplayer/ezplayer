---
sidebar_position: 5
title: Apps
---

# Apps

:::note
Requires EZPlayer 0.7 or later.
:::

Apps are small programs that run next to the player and add something visitors can do: play a
game on a matrix from their phone, send a message to a cube of panels, light up a prop with an
effect. The player installs them into the show folder, starts them, serves their pages, keeps their
data and hands them the taps from visitors' phones. You manage all of it from the **Apps** tile of the
[Settings](../settings/overview.md) screen.

## Apps and instances

An **app** is a package: a folder in `<show folder>/apps/<id>/` with an `ezapp.json` file that says what
to run and which pages it has. An **instance** is one configured copy of an app, with its own name. Two
instances of the same app are fine: a message board on each of two matrices, or a game on two trees.
The instance name is part of its page address, `/apps/<name>/`.

The Apps card is the list of instances. Each row has the instance's name, an **enabled** switch, a
**start or stop** button, its **settings and log** (the gear), the app's own settings page when it has
one (the sliders), its **visitors' page** (the eye), and a trash can. Under the name a pill
says what it is doing: **Disabled**, **Running as scheduled**, **Stopped as scheduled**, **Running
temporarily**, **Stopped temporarily**, or **Failed**; a second pill says who can reach it.

- **Enabled** is the owner's intent: run whenever the schedule allows, starting with the show.
- **Start** and **Stop** are temporary. They do not touch the switch. A stopped instance stays stopped,
  and a started one keeps running, until the player restarts or the schedule next changes what the
  instance should be doing; then the switch and the schedule are back in charge. Pressing Start on an
  instance that failed tries it again.

Each instance's **settings** (the gear) hold:

- its **name** and **description** shown to visitors. The description is the place to say where to go:
  "Tetris on the big tree by the nutcracker". Blank uses the app's own words.
- **who can reach it**: **Public** is listed on the show page and open through the cloud; **Unlisted**
  is open through the cloud to anyone with the link but not listed; **Local only** is the home network
  only, and the cloud answers "only at the show". Local only is for an app you run for visitors in
  person, such as a selfie board you walk around with.
- its **availability schedule**: the default (under Options) or its own time windows.
- its **event rate limit**, and the **inputs** it accepts (see below).
- the app's version, links to the app's own settings page and the visitors' page, and the **startup
  report**: which runtime was used, the port it was given, when it started, when its first status
  arrived, and the last lines it printed.

The visitors' page is at `http://<player>:3000/apps/<name>/` on the home network, and through the
show's cloud page when the show page lists apps. The instance's own **data** lives under
`<show folder>/apps-data/<name>/`, which a reinstall of the app keeps.

## Usage

The player counts, for every instance, how long its process was up, how long it was **active**
(holding an overlay or audio lease, so painting pixels or playing sound, or posting inputs to other
apps), how many requests visitors made for its pages, how many events they sent that were accepted,
and how many inputs it posted itself. The apps report nothing; every app is measured the same way.
**Activity** on the Apps card ranks the instances by active time, removed ones included, and each
instance's details show its own line.
The counts live in `<show folder>/.ezplayer/apps-usage.json` and survive restarts; **Reset** forgets
them. Time while the computer sleeps is not counted.

## Installing

**Install or update apps** on the Apps card (also reachable from **Add instance**) lists every app the
player knows: the installed ones, with **Update** and a trash can, and the ones it could install, from
the bundled examples and the [ezplayer-contrib](https://github.com/ezpixelplayer/ezplayer-contrib)
repository, each with **Install**. Search the list by name. **Add instance** searches the same list, and
offers to install an app that is not installed yet.

Under **Sources**:

- **Example apps**: install or update every sample that ships with the player.
- **Contributed apps**: install or update everything in the contrib repository. A **branch** can be
  named to try work that is not released yet; blank means the released apps.
- a folder on the player computer that holds an `ezapp.json`, or an `https` link to a GitHub
  repository (a `/tree/<branch>` link picks that branch) or a `.tar.gz` archive. Every app found in the
  archive is installed.

Installing an app that is already installed replaces it: its instances are stopped, the package is
swapped, and they start again. **Update** fetches an app again from where it came. **Add instance**
makes an instance of an installed app right from the list. The trash can uninstalls a package; its
instances stay listed, marked missing, until you remove them. At the bottom, **Remove all instances**
and **Uninstall all apps** start over, each after asking. Apps run with the player's own permissions,
so install only what you trust.

## Runtimes

- **JavaScript** apps run with the player's own Node; nothing to install.
- **Python** apps need Python 3 on the player computer. Install it from python.org (on Windows, tick
  "Add python.exe to PATH"), or type its path under **Runtimes**. The Raspberry Pi image has it.
- Apps shipped as a **binary** run as they are, on the platforms their manifest names.

## Schedules

Outside its scheduled time windows an instance is stopped and shows **Stopped as scheduled** on the Apps
card; its page says "not available right now", and the show page does not list it. When nothing is
running the show page says so in one line.

**Options** on the Apps card holds, under **Defaults for apps**, the frame rate and idle time every app
is told to use (20 or 40 fps line up with most sequences; the idle time is how long without visitors
before an app gives the display back), and under **Availability schedule**, the default time windows every instance
follows. In its settings each instance picks the default or **Its own time windows**. No time windows,
in either place, means always. The **event rate limit** in the instance's settings caps how many taps a
minute the instance accepts from all phones together.

## Show inputs

A button or sensor can drive an app as if a visitor had tapped the phone. Boards that can call an HTTP
address on a press (Falcon and FPP controllers can) post to:

```
POST http://<player>:3000/api/ezp/inputs/<source>/<name>
```

The sender chooses both words: `source` says who it is (a board's name, a helper app's setting) and
`name` says which button or value. An app declares its inputs in its manifest, and each instance's
settings list them under **Inputs** with what drives each one: pick a feed from what the player has
heard, or type `source/name`. The easiest way is to let the sender post once first. A feed
is offered only where what it sends fits the input's kind: a bare press or an on/off goes to an
`event` or `value` input, a number to a `value`, a string to `text`, and a structured value such as
a wand pose to an `object` input; anything else is not offered. The **Inputs** section under **Options**
is the view from the other end: everything that has posted lately, its last value, who sent it (the instance, when an app posted with its token; otherwise the
address), and which instance inputs listen to it, with a **Send to** picker for the ones nothing listens
to. The app sees the press as an ordinary event whose source says it came from
an input.

## Writing an app

The player's API for apps is small and plain HTTP. See the [Apps API](../reference/api.md#player-apps-apiezpapps)
in the reference: the manifest format, the environment an app process gets, events in, status out,
documents, and the page SDK. The tetris example in the source tree, `apps-examples/tetris/`, uses
all of it in a few hundred lines.

A Node app does not have to write that glue itself. The player ships an **app library** and writes
it into the show folder at every show load, so every app imports the running player's version with
no build step and nothing to update:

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

It covers the settings document (re-read every few seconds, with the owner's **defaults** for frame
rate and idle time), the events long poll, status out, documents, overlay leases on any model or
submodel, who is present (the visitor pages the player has heard from, with join and leave
callbacks), the audio analysis feed, and a frame loop that runs at the owner's frame rate while
painting. The tree decorator example is built on it. The same text is served at `/apps/_app.mjs` for
a look. Settings pages get a shared **model picker** the same way, loaded next to the page SDK.

An app paints the lights through an [overlay lease](../reference/api.md#overlay-leases-apiezpoverlays).
A game opens an **exclusive** lease on its model: while it holds the lease no other game can take
that model, and a game that tries is told who has it ("Front Tree is in use by Race Front Tree"), so
two instances pointed at the same tree never paint over each other. Hold the lease only while
something is on the lights and release it between games, so the show and the other apps get the
model back. A background effect opens a **layer** instead, which blends over whatever is there and
blocks nothing.

An effect that covers most of the display does not have to send pixels at all. A **pattern lease**
names a program (a flashlight beam, a shockwave, fire, snow) that the player evaluates for every
node from its position and the time, on the GPU when it has one, and the app only updates a few
uniforms as things move. The `tag-the-monsters` example sweeps a wand's beam over an xLights group
that way while RGBA sprites run across the matrices, and `wand-sim` stands in for the wand's base
station by posting poses to the show inputs.
