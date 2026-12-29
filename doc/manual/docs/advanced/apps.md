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

This page explains how apps work, so you can set them up the way you want. For what each button and
field does, see the [Apps screen reference](../settings/apps/overview.md). To make your own app, see
[Writing an app](../reference/writing-an-app.md).

## Apps and instances

An **app** is the program itself. An **instance** is one copy of it that you have added to your show,
with its own name and settings. You can add several instances of the same app, for example a message board on
each of two matrices, or a game on each of two trees.

Each line on the Apps window is one instance. Its controls and status labels are listed under
[Instance rows](../settings/apps/overview.md#instance-rows), and its settings under
[Instance settings](../settings/apps/instances.md#instance-settings).

The instance's name becomes part of its web address: `/apps/<name>/`. "Front Tree" becomes `/apps/front-tree/`, at `http://<player>:3000/apps/<name>/` on your home network.  (This is for the show owner; visitors will likely use the cloud page to access apps.)

The instance's own data, such as scores and uploads, is kept in `<show folder>/apps-data/<name>/`.
Installing the app again keeps it.

### Enabled versus Start and Stop

Apps can be started and stopped manually for testing purposes, but usually run on a schedule unless disabled:

- **Enabled** means "run this whenever the schedule allows, starting with the show." A new instance is
  **off** until you switch it on.
- **Start** and **Stop** work right now and don't touch the switch. A stopped app stays stopped, and a
  started one keeps running, until you restart the player or the schedule next changes what the app
  should do. After that, the switch and the schedule are back in charge.
- If an app shows **Failed**, pressing **Start** tries it again.

### Who can reach an app

Each instance has one of three settings:

- **Public**: listed on your show page and open over the internet.
- **Unlisted**: open over the internet to anyone with the link, but not listed.
- **Local only**: only on your home network. The cloud says "only at the show." Good for an app you
  run in person, like a selfie board you carry around, or for integration with other apps.

## Installing apps

Apps can be installed from the examples that ship with the player, from the community's
[ezplayer-contrib](https://github.com/ezpixelplayer/ezplayer-contrib) repository, from a folder on the
player computer, or from a link. [Install or update apps](../settings/apps/install.md) covers each one.

Installing an app that's already installed replaces it. Its instances stop, the app is swapped, and they
start again. If you uninstall an app, its instances stay on the list, marked as not installed, until you
remove them or install the app again.

:::warning
Apps run with the same permissions as the player itself. Install only apps you trust.
:::

### Python and other runtimes

- **JavaScript** apps use the player's own Node.js. You don't need to install anything.
- **Python** apps need Python 3 on the player computer. Install it from python.org (on Windows, tick
  "Add python.exe to PATH") or enter its location under **Runtimes** in **Options**. The Raspberry Pi image
  already has it.
- Some apps are ready-to-run programs. They run as they are on the systems their description lists.

## Schedules

You can limit when apps run. Outside its time windows an app is stopped and shows **Stopped as
scheduled**. Visitors see "not available right now", and the show page doesn't list it. When nothing is
running, the show page says so.

There is one default set of time windows, under [Options](../settings/apps/options.md#availability-schedule).
Each instance can follow the default or have its own windows. No time windows at all means always.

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

## Usage

The player counts how long each instance ran, how long it was lighting things up or playing sound, and
how many visitors and taps it had. See [Activity](../settings/apps/activity.md).
