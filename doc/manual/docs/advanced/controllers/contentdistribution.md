---
sidebar_position: 6
title: Content Distribution
---

# Content Distribution

EZPlayer usually sends live data to controllers over the network while the show runs.  This is a flexible option and requires no data storage on the controller.  However, there may not be a show network, or the network may not be adequate for real-time data delivery.   For controllers that have storage for show data and can play sequences and audio themselves, EZPlayer offers "Content distribution".

:::note
Supported controllers for Content distribution are listed in the [Support Matrix](supportmatrix.md).
:::

There are two ways devices may use the distributed content:
- **Player**: To play back stand-alone
- **Remote**: To play in sync with the rest of a larger show

## What gets sent

For each song in the show, EZPlayer sends:

- **The sequence/slice.**  If the device is a remote responsible for part of the layout, it is sent only the channels it needs, not the whole show, for example `sliced to 12,288 of 92,775 channels`.
- **The audio**, when the song has any.  This is converted to the format used by the device.
- **An inventory playlist**, listing everything that was put there, so it can be found and played on the device.  This is a list, not a schedule, and is only intended as a starting point for your show setup.
- **A schedule**, for a Player that runs from its own card (a HinksPix).  See [Playing by schedule from a card](#playing-by-schedule-from-a-card).

## Controllers that play from their own card

- A **HinksPix** should have the SD card installed, and plays sequences stepped at exactly 25 ms or 50 ms, names files in 29 characters or fewer, and pairs audio by naming it in a playlist entry beside the sequence.
- A **Falcon** (V4 or V5 board) needs to have an SD card installed.
- A **Genius** needs firmware 2.x+ and an SD card installed.
- **FPP** cape controllers and stand-alone players.

### Playing by schedule from a card

A HinksPix marked as a **Player** keeps playlists and a weekly schedule on its card, and EZPlayer writes both.  By default the show's own schedule is baked down to what the card can follow: for each day of the coming week, the windows that would play and the sequences in each, so the card plays the same songs at the same times.  **Edit record** can set a Player to play every sequence in the show all day instead.

The card knows weekdays, not dates, and runs on its own clock, which is set when the schedule is written.  What it cannot do the way the show does is listed in the report: a background sequence (the card is dark between windows), an intro or outro on a repeating playlist (the card plays them on every pass), a window that runs past midnight or is interrupted by a higher-priority schedule (the card starts its list again), and a schedule that changes within the week or after it.  Send the schedule again when the show's schedule changes, when a week with different dates begins, and after the clocks change.

**Distribute content** writes the schedule along with the files.  **Send schedule** in the controller's menu writes only the playlists and schedule, for the files already on the card.

### Writing the card in a card reader

Sending files to a HinksPix over the network is slow, and a controller may not be on the network at all.  Instead, take its card out, put it in a card reader on the player computer, and give the controller's record a **Card folder** (**Edit record**) naming the card's drive.  From then on **Distribute content** and **Send schedule** write that controller's sequences, audio, playlists and schedule to the folder, and nothing is sent to the controller itself, which can be switched off.  The run fails for that controller when the folder is not there.  When it is done, put the card back, and set the controller's clock and MASTER mode on its own web page if they are not already.  Clear the folder to send over the network again.

### Audio on a device playing by itself

A device playing from its own card plays its own audio, which means it needs an audio output of its own.
- **HinksPix** has built-in audio.
- **Genius** has no audio hardware at all.
- **Falcon** controllers may require an audio board.
- **FPP** capes may include an audio jack, or a USB device may be required.

## Starting a distribution

There are three ways to access content distribution:

- **Show Status** has a **Content Distribution & Sync** card with **Distribute now**, **Check** and **Details**.
- **Playback Settings → Content Sync** has the same actions beside the settings.
- The [controller actions](controlleractions.md) offer **Send content** / **Distribute content** and **Check content**.  Per-device action menus can be used to target operations to a single controller.

For scripting, the same run is available from the command line as [`controller distribute`](../../reference/cli.md#controller-distribute) and over the LAN API as the [`distribute` command](../../reference/api.md#post-apiezpcontrollerscommand).

![Content Distribution & Sync card](/img/contentdist-card.png)

**Check what's needed** reads each device's own file list and reports what a send *would* transfer, without transferring anything.

![A check with nothing to send](/img/contentdist-check.png)

**Distribute now** sends what is missing.  It never re-sends a file the device already holds correctly.

**Send everything again** sends every file to every device, whether or not it looks current.

While a run is in flight, both the card and the dialog show overall progress and a line per device, so one slow or stalled device is obvious.  **Stop** cancels the run.

![A distribution in flight](/img/contentdist-sending.png)

After operations are complete, a report is produced.  **Details** opens it; when there was nothing to do, the dialog opens by itself to say why.

## Reading the report

The **Details** dialog presents the last run.  Each row represents a file, devices are listed as columns.  Each cell is one of:

| Chip | Meaning |
| - | - |
| **sent** | transferred during this run |
| **current** | already correct on the device, so nothing was sent |
| **to send** | a check found it missing; nothing was transferred |
| **failed** | the transfer was attempted and did not succeed |

Hovering a cell gives the reason behind the decision, and the bytes and time for anything transferred.  A device that came out of the run still behind the show is called out above the table.

![The report after a run with failures](/img/contentdist-report.png)

### Why a file is re-sent

EZPlayer compares the device's file against the current data, and re-sends only when there is a real difference.  Differences you may see:

- `not on device`: The controller doesn't have an existing file.
- `different sequence id`: The sequence ID is used to tell that it is a different render of the same sequence.
- `4513 frames on device, 4200 here`: The sequence has been re-rendered at a different length.
- `50ms step on device, 25ms here`: The controller should be reloaded with data at a different frame rate.
- `max channel 93838 on device, 94342 here`: The models handled by the controller have changed.
- `6 sparse ranges on device, 1 here`: The models handled by the controller have changed.

Audio is simpler: it is re-sent only when the device's byte count disagrees with EZPlayer.

:::warning
There are some differences this comparison cannot see.  Use **Send everything again** after a re-render that moved models or made other changes.
:::

## Sending automatically

To enable automatic content distribution, see **Playback Settings → [Content Sync](../../settings/content-sync.md)**:

![Content Sync settings](/img/content-sync-settings.png)

- **Only when I ask** — nothing is sent unless you press a button.
- **During scheduled times** — sent inside the distribution windows you define.  With no windows defined, nothing is sent automatically.
- **Whenever something is missing** — sent as soon as a check finds that content distribution work is needed.

With either automatic mode you can also set:

- **Send new songs as they are added** — a song added on the Songs screen, or installed by the cloud, is queued and sent without waiting for the next look round.
- **Look for work every (minutes)** — how often to check.  A look with nothing to send costs a few metadata reads per device.

:::note
Automatic sends wait for a stopped player.  A large transfer competes with the show for disk and network, so EZPlayer will not start one while something is playing.  The status card says why it is quiet — *Automatic distribution is off*, or *Outside the distribution window*.
:::

### Sync output

Content files are only half of what a remote needs; the other half is being told when to play them.  That is the **Sync Output** setting on the same page, and it has three options:

- **Automatic** — sync is sent whenever there is anyone to send it to: a controller the layout marks as a remote, or an address listed explicitly.  This is the default.
- **On** — always send.
- **Off** — never send.

## If something goes wrong

**A device shows an error.**  The device can be reached, but its file list could not be read.  Confirm it is reachable from the [Controller List](controllerlist.md), then run **Check**.

**A device is listed as unsupported, or a file is refused with a reason.**  See the [Support Matrix](supportmatrix.md).  See [Controllers that play from their own card](#controllers-that-play-from-their-own-card) for the limits that lead to file refusals.

**A transfer failed.**  Check free space on the device first; a show's sequences can be large, and a sliced sequence for a remote may be substantial, especially for those that only support uncompressed sequences.  Try running **Distribute now** again.

**The device has the files but will not play them.**  Distribution puts files and an inventory playlist on the device; apart from a HinksPix Player, it does not schedule anything there.  Check the device's playback mode and schedule.  For remotes, check the [**Sync Output**](#sync-output) EZPlayer setting.
