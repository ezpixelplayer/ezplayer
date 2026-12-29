---
sidebar_position: 4
title: Options
---

# Options

**Options** on the Apps screen holds settings that apply to every instance, in four sections.

![App options](/img/apps-options.png)

## Defaults for apps

- **Frame rate**: 10, 20, 25, 30, 40, 50 or 60 fps. 20 and 40 line up with most sequences.
- **Idle minutes**: how long without visitors before an app gives the display back, from 0 to 1440.
  0 keeps the display.

Apps receive these as the environment variables `EZP_FPS` and `EZP_IDLE_MINUTES` when they start, and
can read live values from `/api/ezp/apps/defaults`.

## Availability schedule

The default time windows every instance follows unless it has its own. Outside them an instance is
stopped and the show page does not list it. No windows means always. An instance can choose its own in
its [settings](./instances.md#instance-settings). See [Schedules](../../advanced/apps.md#schedules).

## Inputs

The inputs the player has heard since it started (the twelve most recent). Each shows its `source/name`,
post count, when it last arrived, who sent it (an instance, or an address) and its last value.

- A chip shows each instance input it feeds; the chip's x removes the link.
- If nothing listens, the row says **nothing listens**.
- **Send to** (or **Also send to**) links the feed to an instance input. Inputs that cannot take what
  the sender sends are shown greyed out, with what the sender sends.

Senders post to `POST /api/ezp/inputs/<source>/<name>`. This view is the quickest way to check that a
board's presses are arriving. Inputs can also be linked from each instance's settings. See
[Show inputs](../../advanced/apps.md#show-inputs).

## Runtimes

JavaScript apps run with the player's own Node. Python apps need Python 3: type its path, **Browse** for
it (desktop app), or press **Find Pythons** and pick one. A path is saved only after it answers as a
Python 3.
