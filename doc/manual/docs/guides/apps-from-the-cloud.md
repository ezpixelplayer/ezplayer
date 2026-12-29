---
sidebar_position: 2
title: Let visitors use an app over the internet
---

# Let visitors use an app over the internet

**What you'll do:** make an app you've already added work for people who are not on your Wi-Fi, so
they can play from their own phones through your EZRGB show page.

**Before this:** [add a game or other app to your show](./add-an-app.md) and check that it works on your own network.

## How it works

Your player stays on your home network. The EZRGB cloud sits in between: visitors open your show page,
and the cloud passes their taps to your player and sends the app's page back. So three things must be
true for this to work:

1. The player is **connected to the cloud**.
2. Your show page is **turned on** at EZRGB.
3. The app is **running**, and set to **Public** or **Unlisted**.

Your player must also stay on and online. Visitors are talking to it through the cloud, not to a copy
of it in the cloud.

## Step 1: Check the player is connected

1. Click **Cloud** in the left menu.
2. Look at the top card. It should say **Cloud connected**.

![Cloud screen showing Cloud connected](/img/cloud-screen.png)

If it says **Not connected to cloud**, register the player first. See [Registering](../cloud/registering.md).
If it says **Cloud paused**, click **Resume Cloud**.

## Step 2: Turn on your show page

You do this once on the [EZRGB website](https://ezrgb.com).

1. Sign in and open **My Show Settings**.
2. Turn on **Viewer page** and choose a **URL slug**.
3. Use **Share link** to copy the address. Your show page lives at
   `https://api.ezplayer.dev/shows/<slug>`, unless you use a custom server.

The full walkthrough, including themes and the song list, is in
[Setting Up a Viewer Page](../cloud/viewer-page.md).

## Step 3: Choose who can reach the app

1. On the player, go to **Settings → Apps**.
2. Click the **gear** icon on the app's line.
3. Under **Who can reach it**, choose:

| Choice | Use it when |
| --- | --- |
| **Public** | You want the app listed on your show page for everyone. |
| **Unlisted** | You want it to work online, but only for people you give the link to. For example, a private party. |
| **Local only** | You don't want it online at all. The cloud will say it's only available at the show. |

![Who can reach it](/img/apps-instance-settings.png)

The choice saves as soon as you click it.

While you're here, fill in **Description shown to visitors** and say where to look, for example "Tic-tac-toe
on the big tree by the nutcracker". Visitors see this on the show page.

## Step 4: Make sure the app is running

On the **Apps** window, the app's line should say **Running** and **Public** (or **Unlisted**).

![An app that is running and public](/img/apps-list.png)

An app outside its time windows says **Stopped as scheduled**. Visitors then see "not available right
now" and the show page doesn't list it. If you want it always available, check the schedule under
**Options** in the Apps window. Having no time windows means "always."

## Step 5: Try it as a visitor

The best test is from a phone that is **not** on your Wi-Fi. Turn off Wi-Fi so the phone uses mobile
data, then:

1. Open your show page address.
2. Find the app in the list and open it.
3. Tap around. Check that the lights react.

If the app doesn't show up, go through [Fixing problems](#fixing-problems).

## Share an app by link

Using **Unlisted**? Send people the app's link yourself. Anyone with the link can use the app while it's
running, but it never appears in the list on your show page.

## Things that work differently over the internet

- **Settings pages stay at home.** An app's own settings page, the sliders icon, is for you. Do the
  setup on your home network, in the desktop app, or on the player's local web page. Some of these
  pages can't show their model list through the cloud.
- **Private app data is not shared.** Visitors can read an app's public data but not its private data.
- **Slow connections matter.** Taps travel from the visitor to the cloud to your player. A weak
  internet connection at your show makes apps feel slow.

:::warning
Don't confuse this with the **Remote Control Link** on the Cloud screen. That link opens the whole
player for control. Anyone who has it can control your player, so don't give it to visitors. Visitors
only need your show page.
:::

## Fixing problems

**The app isn't listed on the show page.**
Check, in order: the app says **Running** (not **Stopped as scheduled**); it is **Public**, not
**Unlisted** or **Local only**; the player says **Cloud connected**; the viewer page is on at EZRGB.

**Visitors see "only available at the show."**
The app is set to **Local only**. Change it to **Public** or **Unlisted**.

**Visitors see "not available right now."**
The app is stopped or outside its time windows. Check its line in the Apps window.

**It works on my Wi-Fi but not on mobile data.**
Start with the **Cloud** screen. **Last Error** on the **Cloud Status** card usually says what's wrong.
Make sure the computer running the player is awake. A sleeping computer is offline.

## What next

- [Setting Up a Viewer Page](../cloud/viewer-page.md): themes, song lists, request line.
- [Cloud Status / Control UI](../cloud/status-control-ui.md): everything on the Cloud screen.
- [Apps screen reference](../settings/apps/overview.md): every control on the Apps window.
