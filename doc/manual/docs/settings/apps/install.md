---
sidebar_position: 2
title: Install or update apps
---

# Install or update apps

Opened by **Install or update apps** on the Apps screen. For where apps come from and what
they need, see [Installing apps](../../advanced/apps.md#installing-apps). To make your own, see
[Writing an app](../../reference/writing-an-app.md).

![Install or update apps](/img/apps-install.png)

## The app list

The top of the dialog lists every app the player knows. Search filters both lists. The refresh button
re-reads the apps folder and fetches the contributed list again.

- **Installed** apps show version, runtime and where they came from (bundled example, contributed
  app, a folder, a link, or installed by hand), and note when a newer version is available.
    - **Add instance** creates an [instance](./instances.md#add-an-instance) of the app.
    - **Update** stops the app's instances, fetches the package again from where it came, and starts
      them again. Not shown for apps installed by hand.
    - The trash can uninstalls the package. Its instances stay listed until you remove them.
- **Not installed** apps, offered by the catalogs, each have an **Install** button.

## Sources

| Source | Notes |
| --- | --- |
| **Example apps** | The samples that ship with the player. Disabled if this player has none. |
| **Contributed apps** | From the [ezplayer-contrib](https://github.com/ezpixelplayer/ezplayer-contrib) repository. A **Branch** can be entered to try unreleased work. Blank means the released apps. |
| **A folder on the player computer** | A folder holding an `ezapp.json`. In the desktop app a browse button opens a folder picker. |
| **A GitHub repository or .tar.gz link** | Must be an `https` address. A `/tree/<branch>` link picks that branch. Every app found is installed. |

Installing an app that is already installed replaces it: its instances are stopped, the package is
swapped, and they start again. Apps run with the player's own permissions, so install only what you
trust.

## Clean up

**Remove all instances** and **Uninstall all apps** each ask first. Uninstalling all apps deletes every
package but leaves the instances, marked not installed, with their settings and data, so installing
the apps again brings them back.
