---
sidebar_position: 4
title: Player
---

# Player Settings

The **Player** tile holds playback-engine behaviors.

![Player Settings](/img/player-settings.png)

## Start EZPlayer at sign-in

_(Desktop app — Windows and Mac)_

When enabled, the OS launches EZPlayer automatically after you sign in to
your user account.  Turn it off to remove EZPlayer from automatic startup.

This starts the app at sign-in, not at power-on.  For a machine that should
run EZPlayer completely unattended, you also need the OS to
sign in automatically.

To confirm the app is registered for startup on Windows, go to
**Settings → Apps → Startup**.  On Mac, check **System Settings → General → Login Items**.

This setting is not available on Linux.  The recommendation there is systemd
services.

## Prevent the computer from sleeping

_(Desktop app)_

A computer that goes to sleep stops the show, and EZPlayer cannot wake it
back up for the next scheduled start or for a request from the cloud or a
viewer.  Catching up after a wake also reports every missed song as played.

- **Always, while EZPlayer is running** (default) — the machine stays awake
  the whole time the app is open, so a show scheduled for later tonight still
  starts even if you set it up in the afternoon and walked away.
- **Only while playing** — the machine may sleep between shows.  Use this only
  if you start every show by hand.
- **Never** — EZPlayer leaves the power settings alone.

This only holds off system sleep.  The display can still turn off on its own
schedule, and closing a laptop lid follows the OS lid setting regardless.

## Background Sequence

Whether a background schedule blends **over** or **under** the main sequence.
See [Background Schedule](../advanced/complex-schedules/background-schedule.md).

## Blackout when idle

On by default: EZPlayer sends black frames whenever nothing is playing, so
lights go dark between shows and after a stop.

Turn it **off** when another player drives the same controllers — EZPlayer then
leaves the network untouched outside active playback. Note that with blackout
off, lights hold their last frame when playback stops.

## Controllers

The player can read each controller's configuration on its own — ports,
firmware, and anything that has drifted from xLights. A read takes up to tens of
seconds and pauses that controller's data, so reads normally wait for an idle
player. **Read controller details automatically** sets when this happens:

| Option                                         | What it does                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **When nothing is playing (recommended)**      | Reads only while the player is idle.                                                                              |
| **Also when a controller comes back mid-show** | Also reads a controller that just came back up; it joins the show once the read finishes.                         |
| **Never**                                      | No automatic reads.                                                                                               |

A model in xLights may leave a port's brightness, gamma, color order and
similar settings unset. **Manage port settings** says what EZPlayer does with
those:

| Option                           | What it does                                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Per controller (recommended)** | Follows each controller's own choice: xLights' Full xLights Control, or the EZPlayer record's [port settings](../advanced/controllers/controllerlist.md#port-settings). |
| **All controllers**              | Reconfigure sets unset settings to the controller's defaults, and every setting is compared with the controller.                                        |
| **No controllers**               | Unset settings are left as they are on the controller.                                                                                                  |

## Test Sequences

Sequences carrying any of these tags (default `test`) are offered in the
[Show Status](../advanced/show-status/details.md) test area, so a test sequence
can be played even when it is hidden from the jukebox. Clear the list to hide
the test area.

## Advanced

Overrides for testing and unusual networks; leave blank for standard behavior.

- **DDP output port** — default 4048. Takes effect when the show folder
  reloads or the player restarts.
- **Packet spread** — the share of each frame interval a frame's packets are
  spread over, 0 to 0.95 (default 0.5). 0 sends each frame as one burst.
