---
sidebar_position: 1
title: Add a game to your show
---

# Add a game to your show

**What you'll do:** put a game or other interactive app on your show, turn it on, and try it from your phone.

**Time:** about five minutes.

Apps are programs that work with the player.  Some apps allow visitors to open them on their phones and play, and
the result shows up on your lights. Tic-tac-toe on a matrix, a tree your guests decorate, a tug-of-war
between two teams of phones: these are all apps.

:::note
Apps need EZPlayer 0.7 or later.
:::

## Before you start

- EZPlayer should already be running your show.
- You should know which model (for games, usually a tree or a matrix) you want the app to light up.
  Most apps will ask for this in their settings.
- If you want to try the app on your phone, either your phone should be on the same Wi-Fi as EZPlayer,
  or EZPlayer should be registered to the cloud, with a viewer page set up.  To play
  from outside your network, see [Let visitors use an app over the internet](./apps-from-the-cloud.md).

## Step 1: Open the Apps screen

1. Click **Settings** in the left menu.
2. Click the **Apps** tile.

![Settings screen](/img/settings.png)

A window opens with all the apps you have already added. If you haven't added any yet, it's empty and
tells you to click **Add instance**.

![The Apps window](/img/apps-list.png)

Each line is one app you have added. Apps are described in more detail [below](#apps-vs-instances).

## Step 2: Pick an app

1. Click **Add instance**.
2. Click the **App** box and either scroll or start typing a name, like "tic-tac".

![Searching for an app](/img/apps-add-search.png)

The list starts with the **Installed** apps, the ones already on this computer. It also offers the
example apps that come with EZPlayer and **contributed apps** from the community. The player fetches the
contributed list from the internet the first time you open the box, so give it a moment.

If you pick an app that isn't installed yet, an **Install** button appears right in the window. Click it
and wait until it says the app is installed.

:::tip
Installing replaces an installed app with a new copy. Apps run with the same permissions as the
player, so only install apps you trust.
:::

## Step 3: Give it a name

Type a **Name** for this copy of the app. Visitors see this name, and the name also forms part of the web
address.  Under the box you'll see the app's address, for example "Front Tree Tic-tac-toe" becomes
`/apps/front-tree-tic-tac-toe/`.

![Naming the app](/img/apps-add-name.png)

The **Add** button stays greyed out until the name forms a valid address that isn't already used.

Click **Add**.

## Step 4: Set it up

After you click **Add**, the settings for your new app open. The most useful ones:

| Setting | What to do |
| --- | --- |
| **Name shown to visitors** | Leave it, or change it to something friendlier. |
| **Description shown to visitors** | Tell people where to look. For example: "Tic-tac-toe on the big tree by the nutcracker". |
| **Who can reach it** | Leave it on **Public** for now. See [who can reach an app](#who-can-reach-an-app). |

![Settings for one app](/img/apps-instance-settings.png)

Most apps also have their own settings page.  Click the **sliders** icon
on the app's line to open it.

## Step 5: Turn it on

A new app starts **switched off**. It won't run until you turn it on.

1. Switch the toggle on the app's line to **on**.
2. Wait a few seconds. The label under the app's name changes from **Disabled** to **Running**.

If it says **Failed** instead, click the **gear** icon and look at the **Startup report** at the bottom.
The last lines the app printed are usually enough to tell you what went wrong, for example a missing
model.

:::note
**Disabled** means the toggle is off. The toggle means "run this whenever the show allows it." The
square stop/start button only stops or starts the app for now. The toggle stays as it was, and your
schedule takes over again later.
:::

## Step 6: Try it on your phone

1. On the app's line, click the **eye** icon. The app's page opens in a new tab. The eye only works
   while the app is running.
2. To try it on your phone, open the same address there. It looks like this:

   `http://<your player's address>:3000/apps/front-tree-tic-tac-toe/`

   Port **3000** is the default. You can check yours on **Show Status**, under **HTTP Listener Status**.

![An app on a phone](/img/apps-visitor-page.png)

Play a round. If the app controls your lights, you should see it on your display (or Show View).

Your app is now live for anyone on your local network, but to make it available on the internet see
[Let visitors use an app over the internet](./apps-from-the-cloud.md).

## Apps vs instances

**App** is the program you installed. **Instance** is one copy of it with its own name and settings. You
can have several instances of one app, for example one tic-tac-toe on each of two matrices.

### Who can reach an app

There are three choices:

| Choice | What it means |
| --- | --- |
| **Public** | Listed on your show page, and anyone can open it over the internet. |
| **Unlisted** | Works over the internet, but only for people with the link. Not listed on your show page. |
| **Local only** | Only other apps or people on your Wi-Fi can use it. Good when you stand next to the display and hand people a phone. |

## Common questions

**I can't see the eye icon.**
The app doesn't have a visitor page, or it isn't running yet.

**It says "Stopped as scheduled."**
The app has time windows and it's outside them. Open **Options** in the Apps window to see the default
windows, or change them for just this app in its settings.

**I want to remove an app.**
Click the **trash can** on its line. **Remove, keep data** keeps things like scores. **Remove** deletes
everything.

## What next

- [Let visitors use an app over the internet](./apps-from-the-cloud.md)
- All the controls, one by one: [Apps screen reference](../settings/apps/overview.md)
