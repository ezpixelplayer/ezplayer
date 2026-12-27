# Tree Decorator app

Visitors open the app's page on their phone, hang ornaments on a tree, recolor the tree and its star,
and watch it light up on the display. The tree is painted onto a model the owner picks: a matrix, a
strand tree, a mega tree, a custom model, anything with a render buffer. The tree lights up when a
visitor opens the page; once the pages are closed and the player's idle time has passed, the show gets
the model back. The decorations are kept and light up again with the next visitor, until nobody has
been around for the owner's "clear after" time. Plain Node (22+), no dependencies: it is built on the player's app
library (`EZP_APP_LIB`, see the manual's "Writing an app"), which does the settings, events, status,
leases, defaults, audio and the frame loop, so the app itself is the tree and what visitors do to it.

## Install

In the player, open the Apps tile and point it at this folder (the one holding `ezapp.json`).

## Settings

Open the instance's settings page (the gear on the Apps tile) on the home network.

- **Model to light up**: any model with at least 15 nodes. The tree is painted into its render buffer.
- **Model for the star**: optional; a model or submodel (an xLights Star, say) whose every node takes
  the star color. Without one the star sits on top of the tree.
- **Tree shape**: _outline with a trunk_ draws a triangle, for matrices; _the whole model_ fills every
  pixel, for models that already look like a tree. The page suggests one from the model's type when a
  model is picked; change it if it guessed wrong.
- **Max decorations**: how many ornaments the tree holds (5 to 100).
- **Clear the tree after**: minutes with no page open and no change before the ornaments and colors
  are reset for the next visitor (default 60; 0 keeps them forever).
- **Audio**: with _React to the show's audio_ on, four effects follow the player's audio analysis,
  each switchable per target: **Shake** (the lows vibrate the decorations by up to a third of their
  radius), **Throb** (the mids pulse the brightness of the tree, the star and/or the decorations
  between 0.4x and 1.6x), **Sparkle** (the highs flip up to a sixteenth of the tree's and/or the star's pixels
  white each frame, about as many on a strand tree as on a dense matrix) and **Flash** (a beat lights
  the star for 200 ms). The drives are smoothed over about 100 ms and fade out when nothing is
  playing. Defaults: shake on, throb on the tree and star, sparkle on the tree, flash on. Live meters
  on the settings page show what each band group is doing while a song plays. Saved as `audio: { on, throb: { tree, star, decorations }, sparkle: { tree, star }, shake,
  flash }`; an old `audio: true` means on with the defaults.

The frame rate and the idle time are the player's app defaults (Apps → Options), shown on the page.
Visitors count as present while their page is open (the player drops a page it has not heard from
for 20 seconds), so the tree stays lit while anyone is looking at it.

## Events the page sends

Every event is a JSON object with a `type`; colors are `#rrggbb`, positions are 0..1 over the model.

- `add`: `{ shape, color, size, glow, x, y }`. Shapes: `bauble`, `star`, `heart`, `present`, `bell`,
  `snowflake`, `cane`. Sizes: `small`, `medium`, `large` (1/12, 1/8, 1/5 of the model's width). Glows:
  `none`, `steady`, `twinkle`.
- `update`: `{ id, ...any of shape, color, size, glow }`
- `move`: `{ id, x, y }`
- `remove`: `{ id }`
- `treeColor`: `{ color }`
- `starColor`: `{ color }`
- `clear`: removes every ornament and resets both colors.

## Status the app publishes

`{ phase, treeColor, starColor, decorations, max, grid, audio, message }`: `phase` is `off` (not set
up), `lit` or `resting`; `decorations` is the list of ornaments with their ids; `grid` is
`{ width, height, shape }`, the buffer the page previews at; `audio` is
`{ state, hearing, throb, sparkle, shake }` with `state` one of `off`, `connecting`, `active` or
`unavailable`, `hearing` true while analysis frames arrive, and the three smoothed drives 0..1 (the
live meters); `message` is what the page shows when something needs saying.

On the phone a fill-shape model (a cone whose buffer is the rectangle wrapped around it) is shown
with its rows squeezed into a triangle, 15% wide at the top, with a page-only trunk; taps are mapped
back onto the rectangle, so anything outside the triangle does nothing.

## Player features used

Everything below comes through the app library, `import(pathToFileURL(process.env.EZP_APP_LIB).href)`;
the app refuses to start on a player too old to set `EZP_APP_LIB`.

- Overlay leases: an exclusive `buffer` lease on the tree model (`POST /api/ezp/overlays`, targets from
  `GET /api/ezp/overlays/targets?detail=submodels`), and a `nodes` lease on the star model.
- App defaults: `EZP_FPS` and `EZP_IDLE_MINUTES` at startup, `GET /api/ezp/apps/defaults` every few
  seconds after that, like the settings.
- Audio analysis: `ws://<player>/api/ezp/audio/analysis`, subscribed only while audio reactivity is on
  and the tree is lit; frames are applied by their `playAt` on the player clock. Without it, the lights
  simply do not react.
- The model picker script (`_picker.js`, served next to the settings page) for both model fields; a
  plain name box stands in when the player does not serve it.
- Private data keys `settings` (the owner's choices) and `tree` (the decorations).
