// This code is copyrighted.  The copyright holder is determined as documented in the Github repository history.
// This code is licensed under the Affero General Public License, version 3.0 or later.  Other licenses may be available from the copyright holders.

// The visitor page for Decorate the Tree, served at /decorate/ (see decorate-tree.ts). It is one
// self-contained document; it must not contain a backtick or a dollar-brace, as it sits in a raw template.
// It fits one screen with no scrolling: the tree takes the space, the controls sit in a dock below it.

export const DECORATE_TREE_PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="theme-color" content="#0b0a14">
<title>Decorate the tree</title>
<style>
  :root { color-scheme: dark; --bg: #0b0a14; --panel: #1b1730; --panel2: #261f42; --line: #3a3160; --text: #f3f1fb; --dim: #9a93b8; --accent: #ffc83a; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font: 15px/1.25 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  body { display: flex; flex-direction: column; height: 100dvh; max-width: 520px; margin: 0 auto; user-select: none; -webkit-user-select: none; }
  button { font: inherit; color: inherit; }

  header { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 12px 0; }
  h1 { margin: 0; font-size: 19px; }
  .icon { width: 40px; height: 40px; border-radius: 12px; border: 1px solid var(--line); background: var(--panel); font-size: 18px; cursor: pointer; }
  #banner { flex: none; min-height: 22px; padding: 2px 12px; text-align: center; font-size: 13px; color: var(--dim); }
  #banner.alert { color: #ffb347; }
  #banner.edit { color: var(--accent); font-weight: 600; }

  #stage { flex: 1; min-height: 0; margin: 0 10px; border-radius: 16px; background: radial-gradient(ellipse at 50% 30%, #12301f, #07150c 75%); overflow: hidden; }
  #tree { display: block; width: 100%; height: 100%; touch-action: none; }

  #dock { position: relative; flex: none; background: var(--panel); border-top: 1px solid var(--line); border-radius: 18px 18px 0 0; margin-top: 8px; padding: 10px 10px calc(10px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 8px; }
  #dock.editing { border-top-color: var(--accent); }
  .row { display: flex; align-items: center; gap: 8px; }
  .scroll { overflow-x: auto; scrollbar-width: none; }
  .scroll::-webkit-scrollbar { display: none; }

  .swatch { flex: 1 1 0; min-width: 28px; max-width: 44px; aspect-ratio: 1; border-radius: 50%; border: 3px solid transparent; padding: 0; cursor: pointer; }
  .swatch.on { border-color: #fff; box-shadow: 0 0 0 2px var(--bg) inset; }
  #colors { justify-content: space-between; }

  #tile { flex: none; width: 60px; height: 60px; border-radius: 14px; border: 2px dashed var(--accent); background: radial-gradient(#1d3a2a, #0a1a12); display: grid; place-items: center; touch-action: none; cursor: grab; }
  #tile svg { width: 40px; height: 40px; overflow: visible; }
  #shapes { flex: 1; gap: 6px; }
  .shape { flex: none; width: 58px; height: 60px; border-radius: 12px; border: 2px solid var(--line); background: var(--panel2); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; font-size: 10px; color: var(--dim); cursor: pointer; padding: 0; }
  .shape b { font-size: 22px; font-weight: 400; line-height: 1; }
  .shape.on { border-color: var(--accent); color: var(--text); }

  .seg { display: flex; flex: 1; border: 2px solid var(--line); border-radius: 12px; overflow: hidden; }
  .seg button { flex: 1; border: 0; background: var(--panel2); padding: 10px 4px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .seg button + button { border-left: 1px solid var(--line); }
  .seg button.on { background: var(--accent); color: #1a1405; }
  .pill { flex: none; border: 2px solid var(--line); border-radius: 12px; background: var(--panel2); padding: 10px 12px; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; }
  .pill.go { border-color: var(--accent); color: var(--accent); }

  #stage { position: relative; }
  #pal { display: none; position: absolute; z-index: 5; padding: 8px 10px 10px; background: var(--panel); border: 1px solid var(--accent); border-radius: 14px; box-shadow: 0 6px 24px rgba(0,0,0,.55); }
  #pal.open { display: block; }
  #pal h2 { margin: 0 0 8px; font-size: 12px; letter-spacing: .04em; text-transform: uppercase; color: var(--accent); }
  #pal { text-align: center; }
  #palDot { display: block; width: 44px; height: 44px; margin: 0 auto; padding: 0; border-radius: 50%; border: 3px solid #fff; box-shadow: 0 0 0 2px var(--bg), 0 2px 8px rgba(0,0,0,.5); cursor: pointer; }
  #palGrid { display: none; margin-top: 8px; grid-template-columns: repeat(6, 24px); gap: 5px; padding: 6px; background: #eef0ee; border-radius: 6px; }
  #pal.grid #palGrid { display: grid; }
  .pc { width: 24px; height: 24px; padding: 0; border: 1px solid #fff; border-right-color: #7c7c7c; border-bottom-color: #7c7c7c; box-shadow: 1px 1px 0 #3a3a3a; cursor: pointer; }
  .pc.on { outline: 2px solid #000; outline-offset: 1px; }
  #pal .hint { margin-top: 6px; font-size: 10px; color: var(--dim); }
  #pal::after { content: ''; position: absolute; top: var(--ay, 50%); width: 12px; height: 12px; margin-top: -6px; background: var(--panel); transform: rotate(45deg); }
  #pal.out::after { display: none; }
  #lead { display: none; position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 4; }
  #pal.right::after { left: -7px; border-left: 1px solid var(--accent); border-bottom: 1px solid var(--accent); }
  #pal.left::after { right: -7px; border-right: 1px solid var(--accent); border-top: 1px solid var(--accent); }
  .tsel { stroke: #fff !important; stroke-opacity: 1 !important; stroke-dasharray: 6 4; }

  .rm { cursor: pointer; display: none; }
  .sel .rm { display: block; }
  .deco { cursor: grab; }
  .sel .ring { display: block; }
  .ring { display: none; fill: none; stroke: #fff; stroke-width: 0.1; stroke-dasharray: 0.25 0.2; }
  .glow-steady { filter: drop-shadow(0 0 5px var(--g)); }
  .glow-twinkle { filter: drop-shadow(0 0 5px var(--g)); animation: tw 1.6s ease-in-out infinite; }
  @keyframes tw { 50% { opacity: 0.55; } }
  #ghost { position: fixed; left: 0; top: 0; width: 64px; height: 64px; pointer-events: none; display: none; z-index: 10; transform: translate(-50%, -50%); }
  #ghost svg { width: 100%; height: 100%; overflow: visible; }
  body.off #dock { opacity: 0.4; pointer-events: none; }
</style>
</head>
<body>
<header>
  <h1>&#127876; Decorate the tree</h1>
  <button class="icon" id="clear" aria-label="Clear the tree" title="Clear the tree">&#128465;</button>
</header>
<div id="banner">Connecting...</div>

<div id="stage">
  <svg id="tree" viewBox="0 0 300 400" aria-label="The tree">
    <polygon id="treeShape" points="150,40 270,350 30,350" stroke="#ffc83a" stroke-opacity="0.6" stroke-width="1.5"/>
    <rect id="trunk" x="130" y="350" width="40" height="40" fill="#603818"/>
    <g id="topper" transform="translate(150 34) scale(20)" style="filter: drop-shadow(0 0 5px #ffd23a)"></g>
    <g id="layer"></g>
  </svg>
  <svg id="lead"><line id="leadLine" stroke="#ffc83a" stroke-width="2" stroke-linecap="round"/><circle id="leadDot" r="3.5" fill="#ffc83a"/></svg>
  <div id="pal"><h2 id="palTitle"></h2><button type="button" id="palDot" title="Pick a colour" aria-label="Pick a colour"></button><div id="palGrid" role="listbox" aria-label="Colours"></div></div>
</div>

<div id="dock">
  <div class="row" id="colors"></div>
  <div class="row">
    <div id="tile" title="Drag me onto the tree"></div>
    <div class="row scroll" id="shapes"></div>
  </div>
  <div class="row">
    <div class="seg" id="sizes"></div>
    <div class="seg" id="glows"></div>
  </div>
  <div class="row">
    <button class="pill go" id="done" style="display:none">&#10004; Done</button>
  </div>
</div>
<div id="ghost"></div>

<script>
  var $ = function (id) { return document.getElementById(id); };
  var NS = 'http://www.w3.org/2000/svg';
  var RADIUS = { small: 16, medium: 24, large: 34 };
  var COLORS = ['#ff2a2a', '#ffc83a', '#2f7bff', '#ffffff', '#ff5fc8', '#a855ff', '#ff8c1a', '#3df0ff'];
  var TREE_COLORS = ['#1f9d4a'].concat(COLORS);
  var SHAPES = [
    ['bauble', '🔴', 'Bauble'], ['cane', '🍭', 'Cane'], ['star', '⭐', 'Star'], ['bell', '🔔', 'Bell'],
    ['present', '🎁', 'Present'], ['snowflake', '❄️', 'Snow'], ['heart', '💗', 'Heart']
  ];
  var SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']];
  var GLOWS = [['none', 'No glow'], ['steady', '✨ Glow'], ['twinkle', '🌟 Twinkle']];
  var API = '/api/ezp/decorate';

  var game = { phase: 'off', enabled: false, treeColor: '#1f9d4a', decorations: [], max: 40, message: 'Connecting...' };
  var pick = { shape: 'present', color: '#ff2a2a', size: 'medium', glow: 'none' };
  var palGridOpen = false, palKey = null; // is the colour grid showing, and for which object
  var selected = null; // id of the ornament being edited, if any
  var dragging = false;
  var removed = {}; // ids removed here and not yet confirmed by the player
  var ignoreUp = false; // the finger that pressed a cross must not also tap the tree

  // ---- Shapes, in the same unit space (-1..1) the player uses on the matrix ----
  function pts(list) { return list.map(function (p) { return p.join(','); }).join(' '); }
  var STAR = [];
  for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.42 : 1; STAR.push([r * Math.cos(a), r * Math.sin(a)]); }
  var HEART = [];
  for (var j = 0; j < 60; j++) {
    var t = (j / 60) * Math.PI * 2;
    HEART.push([(16 * Math.pow(Math.sin(t), 3)) / 16 * 0.95, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16 + 0.1]);
  }
  function bellHalf(v) { return v < -0.2 ? 0.55 * Math.sqrt(Math.max(0, 1 - Math.pow((v + 0.2) / 0.7, 2))) : 0.55 + 0.4 * Math.pow((v + 0.2) / 0.75, 2); }
  var BELL = (function () {
    var vs = [];
    for (var k = 0; k < 24; k++) vs.push(-0.9 + (k * 1.45) / 23);
    var right = vs.map(function (v) { return [bellHalf(v), v]; });
    var left = vs.slice().reverse().map(function (v) { return [-bellHalf(v), v]; });
    return right.concat(left);
  })();
  var CANE = 'M-0.4 0.95 L-0.4 -0.35 ';
  for (var m = 0; m < 13; m++) {
    var ang = Math.PI - (m * Math.PI) / 12;
    CANE += 'L' + (0.4 * Math.cos(ang)).toFixed(3) + ' ' + (-0.35 - 0.4 * Math.sin(ang)).toFixed(3) + ' ';
  }
  CANE += 'L0.4 -0.1';
  function ribbonFor(c) { return c === '#ffc83a' || c === '#ff8c1a' ? '#ffffff' : '#ffc83a'; }

  function shapeSvg(shape, c) {
    switch (shape) {
      case 'bauble': return '<circle r="1" fill="' + c + '"/><circle cx="-0.35" cy="-0.35" r="0.22" fill="#fff" opacity="0.35"/>';
      case 'star': return '<polygon points="' + pts(STAR) + '" fill="' + c + '"/>';
      case 'heart': return '<polygon points="' + pts(HEART) + '" fill="' + c + '"/>';
      case 'bell': return '<polygon points="' + pts(BELL) + '" fill="' + c + '"/><circle cx="0" cy="0.78" r="0.2" fill="#fff"/>';
      case 'present':
        var rb = ribbonFor(c);
        return '<rect x="-0.8" y="-0.45" width="1.6" height="1.3" fill="' + c + '"/><rect x="-0.14" y="-0.45" width="0.28" height="1.3" fill="' + rb + '"/>' +
          '<rect x="-0.8" y="0.06" width="1.6" height="0.28" fill="' + rb + '"/><circle cx="-0.3" cy="-0.65" r="0.3" fill="' + rb + '"/><circle cx="0.3" cy="-0.65" r="0.3" fill="' + rb + '"/>';
      case 'snowflake':
        return '<g stroke="' + c + '" stroke-width="0.26" stroke-linecap="round"><path d="M0 -0.95V0.95M-0.82 -0.475L0.82 0.475M-0.82 0.475L0.82 -0.475"/></g>';
      case 'cane':
        return '<path d="' + CANE + '" pathLength="7" fill="none" stroke="#fff" stroke-width="0.34"/>' +
          '<path d="' + CANE + '" pathLength="7" fill="none" stroke="' + c + '" stroke-width="0.34" stroke-dasharray="1 1"/>';
    }
    return '';
  }
  function svgOf(d) { return '<svg viewBox="-1.1 -1.1 2.2 2.2">' + shapeSvg(d.shape, d.color) + '</svg>'; }

  // ---- Talking to the player ----
  function apply(s) {
    if (!s) return;
    // Ornaments the visitor just removed stay gone until the player confirms, so a late answer cannot bring one back.
    for (var id in removed) if (!s.decorations.some(function (d) { return String(d.id) === id; })) delete removed[id];
    s.decorations = s.decorations.filter(function (d) { return !removed[d.id]; });
    game = s;
    if (selected !== null && !s.decorations.some(function (d) { return d.id === selected; })) selected = null;
    renderControls();
    renderTree();
  }
  function send(msg) {
    fetch(API + '/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(msg) })
      .then(function (r) { return r.json(); }).then(apply).catch(function () {});
  }
  function refresh() {
    if (dragging) return;
    fetch(API, { cache: 'no-store' }).then(function (r) { return r.json(); }).then(apply).catch(function () {
      $('banner').textContent = 'Cannot reach the player.'; $('banner').className = 'alert';
    });
  }

  // ---- Controls ----
  function change(patch) {
    for (var k in patch) pick[k] = patch[k];
    if (selected !== null) { patch.type = 'update'; patch.id = selected; send(patch); }
    renderControls();
  }

  function swatches(container, list, current, onPick) {
    container.replaceChildren();
    list.forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'swatch' + (c === current ? ' on' : '');
      b.style.background = c;
      b.setAttribute('aria-label', c);
      b.onclick = function () { onPick(c); };
      container.appendChild(b);
    });
  }

  function segment(container, list, current, onPick) {
    container.replaceChildren();
    list.forEach(function (o) {
      var b = document.createElement('button');
      b.className = o[0] === current ? 'on' : '';
      b.textContent = o[1];
      b.onclick = function () { onPick(o[0]); };
      container.appendChild(b);
    });
  }

  function renderControls() {
    document.body.className = game.phase === 'off' ? 'off' : '';
    $('dock').className = selected !== null ? 'editing' : '';
    $('done').style.display = selected !== null ? '' : 'none';
    $('tile').innerHTML = svgOf(pick);
    swatches($('colors'), COLORS, pick.color, function (c) { change({ color: c }); });
    renderPalette();
    var shapes = $('shapes');
    shapes.replaceChildren();
    SHAPES.forEach(function (s) {
      var b = document.createElement('button');
      b.className = 'shape' + (pick.shape === s[0] ? ' on' : '');
      b.innerHTML = '<b>' + s[1] + '</b>' + s[2];
      b.onclick = function () { change({ shape: s[0] }); };
      shapes.appendChild(b);
    });
    segment($('sizes'), SIZES, pick.size, function (v) { change({ size: v }); });
    segment($('glows'), GLOWS, pick.glow, function (v) { change({ glow: v }); });
  }

  // ---- Contextual colour palette: beside the selected prop, or beside the tree ----
  function renderPalette() {
    var pal = $('pal');
    var d = selected !== null ? game.decorations.filter(function (o) { return o.id === selected; })[0] : null;
    var key = d ? d.id : 'tree';
    if (key !== palKey) { palKey = key; palGridOpen = false; }
    if (d && !dragging) {
      $('palTitle').textContent = 'Prop colour';
      setPal(pick.color, function (c) { change({ color: c }); });
      placePalette(d.x * 300, d.y * 400, RADIUS[d.size] || 24, 'left');
    } else if (!dragging) { // nothing selected: the tree's own palette
      $('palTitle').textContent = 'Tree colour';
      setPal(game.treeColor, function (c) { send({ type: 'treeColor', color: c }); }, function (c) { $('treeShape').setAttribute('fill', c); });
      placePalette(172, 100, 0, 'right');
    } else pal.className = '';
    if (pal.className === '') $('lead').style.display = 'none';
    $('treeShape').setAttribute('class', !d && !dragging && game.phase !== 'off' ? 'tsel' : '');
  }
  // A fixed grid of colours: tap one to use it.
  var PALETTE = [
    '#000000', '#400a00', '#7a0f00', '#7b4136', '#ff2200', '#f98577',
    '#808000', '#7f4000', '#ff8c00', '#ff8c40', '#ffff00', '#ffff80',
    '#808040', '#004000', '#008000', '#40ff00', '#80ff00', '#80ff80',
    '#808080', '#004040', '#008040', '#208080', '#40ff40', '#40ff80',
    '#408080', '#000080', '#2020ff', '#104080', '#40ffff', '#80ffff',
    '#c0c0c0', '#000040', '#1010a0', '#8080ff', '#2080c0', '#2f80ff',
    '#400040', '#400030', '#801080', '#800040', '#8080c0', '#ff80c0',
    '#ffffff', '#400080', '#8020ff', '#ff2080', '#ff40ff', '#ff80ff'
  ];
  var palApply = null, palLive = null, palCur = '';
  (function () {
    var grid = $('palGrid');
    PALETTE.forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'pc'; b.type = 'button'; b.dataset.c = c;
      b.style.background = c; b.setAttribute('aria-label', c);
      b.onclick = function () {
        palCur = c; markPal();
        if (palLive) palLive(c);
        if (palApply) palApply(c);
        palGridOpen = false; renderPalette(); // the grid closes once a colour is chosen
      };
      grid.appendChild(b);
    });
  })();
  $('palDot').onclick = function () { palGridOpen = !palGridOpen; renderPalette(); };
  function markPal() {
    var kids = $('palGrid').children;
    for (var k = 0; k < kids.length; k++) kids[k].classList.toggle('on', kids[k].dataset.c === palCur.toLowerCase());
  }
  function setPal(color, onSet, onLive) {
    palApply = onSet; palLive = onLive || null; palCur = color; markPal();
    $('palDot').style.background = color;
  }

  // Both palettes are the same card in a top corner of the stage (prop: left, tree: right), joined to their object by a line.
  function placePalette(ax, ay, pad, side) {
    var pal = $('pal'), st = $('stage').getBoundingClientRect(), ctm = svgEl.getScreenCTM();
    if (!ctm) return;
    pal.className = 'open out' + (palGridOpen ? ' grid' : '');
    var s = ctm.a, w = pal.offsetWidth, h = pal.offsetHeight;
    var left = side === 'left' ? 8 : st.width - 8 - w;
    pal.style.left = left + 'px'; pal.style.top = '8px';
    var cx = ctm.a * ax + ctm.e - st.left, cy = ctm.d * ay + ctm.f - st.top;
    var x1 = side === 'left' ? left + w : left, y1 = 8 + h / 2;
    var dx = cx - x1, dy = cy - y1, len = Math.hypot(dx, dy) || 1, rr = pad * s;
    var ex = cx - (dx / len) * rr, ey = cy - (dy / len) * rr;
    var ln = $('leadLine'), dot = $('leadDot');
    ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', ex); ln.setAttribute('y2', ey);
    dot.setAttribute('cx', ex); dot.setAttribute('cy', ey);
    $('lead').style.display = 'block';
  }
  window.addEventListener('resize', renderPalette);

  // ---- The tree ----
  var layer = $('layer');
  var svgEl = $('tree');

  function toTree(clientX, clientY) {
    var p = svgEl.createSVGPoint();
    p.x = clientX; p.y = clientY;
    var q = p.matrixTransform(svgEl.getScreenCTM().inverse());
    return { x: q.x, y: q.y };
  }
  function onTree(x, y) { return y >= 30 && y <= 360 && Math.abs(x - 150) <= ((Math.max(y, 40) - 40) / 310) * 120 + 12; }
  function clampTo(v, hi) { return Math.min(hi, Math.max(0, v)); }

  function renderTree() {
    $('treeShape').setAttribute('fill', game.treeColor);
    if (dragging) return;
    layer.replaceChildren();
    game.decorations.forEach(function (d) {
      var r = RADIUS[d.size] || 24;
      var g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'deco' + (d.id === selected ? ' sel' : ''));
      g.setAttribute('transform', 'translate(' + (d.x * 300) + ' ' + (d.y * 400) + ')');
      var body = document.createElementNS(NS, 'g');
      body.setAttribute('transform', 'scale(' + r + ')');
      body.setAttribute('class', d.glow === 'steady' ? 'glow-steady' : d.glow === 'twinkle' ? 'glow-twinkle' : '');
      body.style.setProperty('--g', d.color);
      body.innerHTML = shapeSvg(d.shape, d.color) + '<circle class="ring" r="1.15"/>';
      var hit = document.createElementNS(NS, 'circle'); // a generous touch target
      hit.setAttribute('r', r); hit.setAttribute('fill', 'transparent');
      var x = document.createElementNS(NS, 'g');
      x.setAttribute('class', 'rm');
      x.setAttribute('transform', 'translate(' + (r * 0.8) + ' ' + (-r * 0.8) + ')');
      x.innerHTML = '<circle r="11" fill="#d62839" stroke="#fff" stroke-width="1.5"/><path d="M-4 -4L4 4M4 -4L-4 4" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>';
      x.addEventListener('pointerdown', function (e) {
        e.stopPropagation(); e.preventDefault();
        if (selected === d.id) selected = null;
        // Gone at once; the player is told in the background.
        removed[d.id] = true;
        game.decorations = game.decorations.filter(function (o) { return o.id !== d.id; });
        ignoreUp = true;
        setTimeout(function () { ignoreUp = false; }, 400);
        renderControls();
        renderTree();
        send({ type: 'remove', id: d.id });
      });
      g.appendChild(body); g.appendChild(hit); g.appendChild(x);
      g.addEventListener('pointerdown', function (e) { startMove(e, g, d); });
      layer.appendChild(g);
    });
    renderPalette();
    var n = game.decorations.length;
    var b = $('banner');
    b.className = game.phase === 'off' ? 'alert' : '';
    if (game.phase === 'off') b.textContent = game.message || 'Decorate the Tree is switched off.';
    else if (selected !== null) { b.textContent = 'Editing: change colour, shape or size below, or drag it.'; b.className = 'edit'; }
    else if (game.message) b.textContent = game.message;
    else if (n >= game.max) { b.textContent = 'The tree is full (' + game.max + '). Select one and tap its ✕ to remove it and add more.'; b.className = 'alert'; }
    else b.textContent = n ? 'Tap the tree to add. Tap a decoration to edit it.' : 'Tap the tree to hang your first decoration!';
  }

  // Drag an existing ornament; a tap without moving selects it for editing.
  function startMove(e, g, d) {
    e.preventDefault();
    var start = toTree(e.clientX, e.clientY);
    var moved = false, pos = { x: d.x * 300, y: d.y * 400 };
    dragging = true;
    renderPalette();
    g.setPointerCapture(e.pointerId);
    function move(ev) {
      var p = toTree(ev.clientX, ev.clientY);
      if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < 5) return;
      moved = true;
      pos = { x: clampTo(d.x * 300 + p.x - start.x, 300), y: clampTo(d.y * 400 + p.y - start.y, 400) };
      g.setAttribute('transform', 'translate(' + pos.x + ' ' + pos.y + ')');
    }
    function up() {
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
      g.removeEventListener('pointercancel', up);
      dragging = false;
      if (moved) {
        if (onTree(pos.x, pos.y)) { d.x = pos.x / 300; d.y = pos.y / 400; send({ type: 'move', id: d.id, x: d.x, y: d.y }); }
      } else {
        selected = selected === d.id ? null : d.id;
        if (selected !== null) pick = { shape: d.shape, color: d.color, size: d.size, glow: d.glow };
        renderControls();
      }
      renderTree();
    }
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
  }

  function place(x, y) {
    if (game.phase === 'off') return;
    if (!onTree(x, y)) { $('banner').textContent = 'Drop it on the tree 🎄'; return; }
    if (game.decorations.length >= game.max) return;
    send({ type: 'add', shape: pick.shape, color: pick.color, size: pick.size, glow: pick.glow, x: clampTo(x, 300) / 300, y: clampTo(y, 400) / 400 });
  }

  // Tapping empty tree: finish editing, or hang the picked decoration there.
  svgEl.addEventListener('pointerup', function (e) {
    if (ignoreUp) { ignoreUp = false; return; }
    if (e.target.closest && e.target.closest('.deco')) return;
    if (selected !== null) { selected = null; renderControls(); renderTree(); return; }
    var p = toTree(e.clientX, e.clientY);
    place(p.x, p.y);
  });

  // Drag the preview tile onto the tree.
  var tile = $('tile'), ghost = $('ghost');
  tile.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    tile.setPointerCapture(e.pointerId);
    ghost.innerHTML = svgOf(pick);
    function at(ev) { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; }
    function drop() { tile.removeEventListener('pointermove', at); tile.removeEventListener('pointerup', up); tile.removeEventListener('pointercancel', drop); ghost.style.display = 'none'; }
    function up(ev) {
      drop();
      var r = svgEl.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
        selected = null;
        var p = toTree(ev.clientX, ev.clientY);
        place(p.x, p.y);
        renderControls();
      }
    }
    ghost.style.display = 'block';
    at(e);
    tile.addEventListener('pointermove', at);
    tile.addEventListener('pointerup', up);
    tile.addEventListener('pointercancel', drop);
  });

  $('done').onclick = function () { selected = null; renderControls(); renderTree(); };
  $('clear').onclick = function () {
    if (confirm('Remove every decoration and reset the tree colour?')) { selected = null; send({ type: 'clear' }); renderControls(); }
  };

  // The star on top of the tree: always there, the same one the player paints on the matrix.
  $('topper').innerHTML = shapeSvg('star', '#ffd23a');

  renderControls();
  renderTree();
  refresh();
  setInterval(refresh, 1500);
</script>
</body>
</html>
`;
