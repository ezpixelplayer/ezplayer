---
sidebar_position: 1
title: Instances
---

# Instances

An instance is one configured copy of an app, with its own name, page and data. See
[Apps and instances](../../advanced/apps.md#apps-and-instances) for the concept.

## Add an instance

Opened by **Add instance** on the Apps screen, or from **Add instance** next to an installed app in the
[install list](./install.md).

- **App** searches installed apps, the bundled examples and the contributed apps by name, id,
  description and origin. Installed apps are listed first. Choosing one that is not installed shows
  an **Install** button right in the dialog. The contributed list is fetched the first time a dialog
  needs it. If only one app is installed it is preselected.
- **Name** is what visitors see. The page address is made from it by lowercasing and replacing
  anything other than letters and digits with hyphens, up to 40 characters: "Front Tree" becomes
  `/apps/front-tree/`. The dialog warns if that address is already taken, and **Add** stays disabled
  until the name produces a valid, unused address.

**Add** creates the instance and goes straight to its settings. **Install or update apps** at the
bottom left switches to the install dialog.

## Instance settings

The gear opens a dialog with the same Enabled, Start/Stop and Remove controls as the
[row](./overview.md#instance-rows), the app's name, version, runtime and page address, and these
fields. Text boxes save when you leave them; choices save when you change them.

- **Name shown to visitors**. Blank uses the app's own name.
- **Description shown to visitors**, up to 300 characters. Use it to say where to go: "Tetris on
  the big tree by the nutcracker". Blank uses the app's own description.
- **Who can reach it**: [Public, Unlisted or Local only](./overview.md#exposure-pill).
- **Availability schedule**: **The default schedule** (set under [Options](./options.md#availability-schedule))
  or **Its own time windows**. Choosing its own with no windows means always.
- **Event rate limit**: how many events per minute the instance accepts from all visitors together,
  from 1 to 6000. The default is the app's own setting, or 600. Choose a value that covers everyone
  playing at once, not one person.
- **Inputs**: shown only for apps that declare inputs. For each input, the feeds that drive it, with
  a picker to add more. A feed is offered only if what it sends fits the input. See
  [Show inputs](../../advanced/apps.md#show-inputs).
- A one-line [usage](./activity.md) summary, once the instance has run or been visited.
- The **startup report**, below.

If the app is not installed, the dialog says so and shows the reason when the player has one.

### Startup report

Shows the runtime and its version, the port the instance was given, when it started, when its first
status arrived, its process id, restart count, how it last exited, and the last lines it printed.
Start here when an instance fails.

## Removing instances

Removing stops the instance and forgets its settings. **Remove, keep data** keeps what the instance
stored (scores, uploads) under `<show folder>/apps-data/<name>/`. **Remove** deletes it too. The same
choice appears for **Remove all instances** in the [install dialog](./install.md#clean-up).
