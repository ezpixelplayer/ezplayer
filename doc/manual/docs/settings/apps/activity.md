---
sidebar_position: 3
title: Activity
---

# Activity

**Activity** on the Apps screen opens a table of how much each instance has been used. The player does
the counting; apps report nothing, so every app is measured the same way. Time while the computer
sleeps is not counted.

![App activity](/img/apps-activity.png)

## The table

Every instance has a row, including instances you have removed, which are marked **(removed)** so an
app's total still stands. Under each name is the app it belongs to. Rows are sorted by **Active** time,
most active first; ties are broken by visitor requests plus inputs sent, then by run time.

| Column | What it counts |
| --- | --- |
| **Active** | Time the instance held an overlay or audio lease, meaning it was putting pixels or sound into the show. |
| **Ran** | Time the process was up. Always at least as long as Active. |
| **Starts** | How many times the process was started, by the player or again after it died. |
| **Visitor requests** | Requests visitors made for the instance's pages, plus the events they sent. |
| **Events received** | Events visitors sent that the player accepted. These are also counted in visitor requests. |
| **Inputs sent** | Inputs the instance itself posted to other apps. See [Show inputs](../../advanced/apps.md#show-inputs). |

Durations read as seconds, minutes, hours and minutes, or days.

If nothing has run yet, the dialog says so.

## Elsewhere

- The [instance row](./overview.md#instance-rows) shows when the instance was last active.
- The [instance settings](./instances.md#instance-settings) show a one-line summary: run time, starts,
  active time and its share of the run time, requests, events received, inputs sent, and when it was
  last active. It is hidden until the instance has run or been visited.

## Resetting

**Reset** asks you to confirm (**Reset every count** or **Keep**) and then forgets the counts of every
instance at once. There is no reset for a single instance. The counts live in
`<show folder>/.ezplayer/apps-usage.json` and survive player restarts.
