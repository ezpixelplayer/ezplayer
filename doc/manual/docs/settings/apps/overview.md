---
sidebar_position: 0
title: Apps
---

# Apps

:::note
Requires EZPlayer 0.7 or later.
:::

The **Apps** tile is where you install, configure, start and stop the [apps](../../advanced/apps.md)
that run next to the player.

**New to apps?** Follow [Add a game or other app to your show](../../guides/add-an-app.md), then
[Let visitors use an app over the internet](../../guides/apps-from-the-cloud.md). The pages in this section
are a screen-by-screen reference. For how schedules and inputs work, and how to write an app, see the
[Apps](../../advanced/apps.md) feature page.

![The Apps window](/img/apps-list.png)

| Page | Covers |
| --- | --- |
| This page | The Apps screen and the instance rows |
| [Instances](./instances.md) | Adding an instance, its settings and startup report, removing |
| [Install or update apps](./install.md) | Installing from each source, updating, uninstalling |
| [Activity](./activity.md) | The usage table |
| [Options](./options.md) | Defaults, availability schedule, inputs, runtimes |

The tile behaves the same in the desktop app, in the [LAN UI](../../basics/local-web-interface.md) and
through the cloud. It refreshes itself every three seconds, so changes made elsewhere show up
without reloading. While a change is being applied the other controls are disabled until the
player answers; a failure appears as a red message at the top of the tile.

## The Apps screen

At the top are four buttons, then one row for every instance.

| Button | Opens |
| --- | --- |
| **Add instance** | [Add an instance](./instances.md#add-an-instance) |
| **Install or update apps** | [Install or update apps](./install.md) |
| **Activity** | [App activity](./activity.md) |
| **Options** | [App options](./options.md) |

With no instances, the screen explains what an instance is and points you at **Add instance**.

## Instance rows

Each row shows the instance's name (with the app's icon), a status pill, an exposure pill and, if the
player has had to restart the app, a restart count. Once the instance has been active, the row also
shows when.

| Control | What it does |
| --- | --- |
| **Enabled** switch | The owner's intent: run whenever the schedule allows, starting with the show. Disabled if the app is not installed. |
| **Start / Stop** | Temporary. Starts or stops the instance now without touching the switch. The schedule takes back over the next time it changes what the instance should be doing, or when the player restarts. Pressing Start on a failed instance tries it again. |
| **Settings** (gear) | Opens the [instance settings](./instances.md#instance-settings). |
| **App's own settings** (sliders) | Opens the app's own configuration page in a new tab. Shown only if the app has one. |
| **Visitors' page** (eye) | Opens `/apps/<name>/` in a new tab. Shown only if the app has a page, and enabled only while the instance is running. |
| **Remove** (trash can) | Opens the [remove dialog](./instances.md#removing-instances). |

### Status pill

| Pill | Meaning |
| --- | --- |
| **App not installed** | The app package is gone. The instance keeps its settings and data until you remove it or reinstall the app. |
| **Failed** | The app stopped with an error. See the [startup report](./instances.md#startup-report). |
| **Running temporarily** / **Starting temporarily** | You pressed Start; the schedule is overridden. |
| **Stopped temporarily** | You pressed Stop; the schedule is overridden. |
| **Disabled** | The Enabled switch is off. |
| **Starting** | The process has been launched and has not reported status yet. |
| **Running as scheduled** | Running, and the instance has time windows (its own or the default). Shown as **Running** if it has none. |
| **Stopped as scheduled** | Enabled, but outside its time windows. |
| **Stopped** | Enabled and available, but not running. |

The pills are checked in this order: not installed, failed, temporary Start or Stop, disabled, and only
then the schedule.

### Exposure pill

| Pill | Meaning |
| --- | --- |
| **Public** | Listed on the show page and open through the cloud. |
| **Unlisted** | Open through the cloud to anyone who has the link, but not listed. |
| **Local only** | Home network only. The cloud does not pass it through. |
