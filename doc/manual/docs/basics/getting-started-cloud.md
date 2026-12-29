---
sidebar_position: 2
title: Getting Started (Cloud)
---

# Getting Started (Cloud)

This page takes you from a fresh install to a show that plays on a schedule. It is for people who set up
their show on [EZRGB](https://ezrgb.com).

If you build your show in xLights and keep a show folder on the player computer,
[start here instead](./getting-started-local.md).

## What you need

- EZPlayer installed (Windows, macOS or Linux). Download it from the [releases page](https://ezrgb.com/ezplayer).
- An EZRGB account.
- A folder on the player computer for your **show folder**. An empty folder is fine for a new show. This is
  where your layout, sequences and music are kept.
- Your controllers on the network. You can skip this for now and come back later.

## 1. Connect the player to your account

1. Start EZPlayer. On first launch, choose **Connect to EZRGB Cloud**.

   ![Cloud Registration Choice Screen](/img/FirstRunWithCloud.png)

2. Pick the **show folder**.
3. A registration screen appears with a web address and a QR code. Open the address (or scan the code
   with your phone) and sign in to EZRGB to claim the player.

   ![Cloud Registration Screen](/img/FirstRunCloudReg.png)

Once EZRGB confirms, EZPlayer downloads your layout and opens the main screen. The player now also
appears under **EZPlayer** in your EZRGB account.

## 2. Check that it's connected

Click **Cloud** in the left menu. The top card should say **Cloud connected**.

![Cloud screen](/img/cloud-screen-connected.png)

The chip next to it says who owns your layout:

- **Cloud master**: your layout and sequences come from EZRGB.
- **xLights master**: your show folder owns the layout, and the cloud supplies sequences.

Changed something on the website and don't want to wait? Click **Sync Layout + Content** (or **Sync
Content Now** for an xLights master show). Sequences show up under **Songs** once they've downloaded.
The Cloud screen lists each one with its download status further down.

:::tip
A card saying **sequences need music proof** means the cloud won't send audio until it knows you own the
song. Click **Scan my music**. Only a fingerprint of the file is sent, never the audio. If you don't have
the song yet, put the file in your media folder and scan again.
:::

## 3. Play a song

Click **Jukebox** in the left menu. Pick a song and click **Play**, or **Queue** to line up several.

![Play on jukebox](/img/jukebox.png)

Want to see it before it reaches the real lights? **Show View** draws the show on screen while it plays.

## 4. Make a playlist

Schedules play playlists, not single songs, so you need at least one.

1. Click **Playlists**, then **Create Playlist**.

   ![Playlists](/img/playlists.png)

2. Give it a name.
3. Drag songs from the list on the left into the playlist on the right.
4. Save.

![Create playlist](/img/create-playlist.png)

You can also do this from the website with **Manage Player** while your player is online. More about
sorting and tags is in [Playlists](./playlists.md).

## 5. Schedule the show

1. Click **Schedule**.

   ![Schedule](/img/schedule-calendar.png)

2. Click the day you want.
3. Choose a playlist and the start and end times. Add a date range, looping or shuffle if you want them.
4. Save.

When the start time arrives, EZPlayer runs the schedule on its own. Recurring shows, intro and outro
playlists, and background layers are covered in [Simple Schedules](./simple-schedules.md) and
[Complex Schedules](../advanced/complex-schedules/overview.md).

## 6. Control it from your phone

**At home or at the show.** Open the player's address in a phone or laptop browser on the same network,
like `http://<player address>:3000`. Port 3000 is the default. You can check it on **Show Status**, under
**HTTP Listener Status**. This is the **LAN UI**. More in [Local Web Interface](./local-web-interface.md).

**From anywhere.** On [EZRGB](https://ezrgb.com), open your account, then **EZPlayer**, then
**Manage Player**. It opens the full player in your browser. The **Remote Control Link** on the Cloud
screen opens the same thing.

:::warning
Anyone who has the Remote Control Link can control your player without signing in. Don't share it
with visitors. See [Remote Control Link](../cloud/status-control-ui.md#remote-control-link).
:::

## 7. Next steps

- **Add activities for your visitors:** [Add a game or other app to your show](../guides/add-an-app.md)
- **Let people play from outside your Wi-Fi:** [Let visitors use an app over the internet](../guides/apps-from-the-cloud.md)
- **Give visitors a show page with what's playing and a request line:** [Setting Up a Viewer Page](../cloud/viewer-page.md)
- **Get more songs:** [Getting Sequences](../cloud/getting-sequences.md)
- **Everything the Cloud screen can do:** [Cloud Status / Control UI](../cloud/status-control-ui.md)

For the basics of each screen, see [Songs](./songs.md), [Player](./player-screen.md), [Jukebox](./jukebox.md)
and [Show View](./preview.md).
