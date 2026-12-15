// A model picker for app settings pages, served next to every page as `_picker.js` (after
// `_sdk.js`). Every app used to carry its own <select> over the overlay targets, none searchable
// and most hiding submodels; this one is shared, so a fix here reaches them all. It needs the
// player's API, so it only works where the page has `app.apiBase` (the home network).
//
// A layout can hold thousands of submodels, and a list that long froze the machine drawing it,
// so the picker lists models only, fetches a model's submodels when it is expanded, and never
// draws more than a screenful: the rest is a count, and the search box narrows it.

export const APPS_PICKER_JS = String.raw`(function () {
  'use strict';
  if (!window.EZApp) { console.error('_picker.js needs _sdk.js loaded first'); return; }
  var MAX_ROWS = 60;
  var CSS = '.ezp-picker{font:inherit;color:inherit}' +
    '.ezp-picker input{width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;border:1px solid rgba(128,128,128,.5);border-radius:8px;padding:8px 10px;margin-bottom:6px}' +
    '.ezp-picker ul{list-style:none;margin:0;padding:0;max-height:240px;overflow:auto;border:1px solid rgba(128,128,128,.5);border-radius:8px}' +
    '.ezp-picker li{padding:7px 10px;cursor:pointer;display:flex;gap:8px;align-items:baseline;border-bottom:1px solid rgba(128,128,128,.2)}' +
    '.ezp-picker li:last-child{border-bottom:0}' +
    '.ezp-picker li.sub{padding-left:30px}' +
    '.ezp-picker li.on{background:rgba(255,200,58,.18);font-weight:600}' +
    '.ezp-picker li:hover{background:rgba(128,128,128,.15)}' +
    '.ezp-picker .tw{width:14px;flex:none;opacity:.7;cursor:pointer}' +
    '.ezp-picker .meta{opacity:.65;font-size:.85em;margin-left:auto;white-space:nowrap}' +
    '.ezp-picker .note{opacity:.7;font-size:.9em;padding:8px 10px;cursor:default}';
  var styled = false;
  function style() {
    if (styled) return;
    styled = true;
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  // Models once per page, submodels once per model; every picker on the page shares both.
  var modelsPromise = null;
  var subPromises = {};
  function getJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function loadModels(apiBase) {
    if (!modelsPromise) {
      modelsPromise = getJson(apiBase + '/api/ezp/overlays/targets')
        .then(function (j) { return j.targets || []; })
        .catch(function (e) { modelsPromise = null; throw e; });
    }
    return modelsPromise;
  }
  function loadSubmodels(apiBase, model) {
    if (!subPromises[model]) {
      subPromises[model] = getJson(apiBase + '/api/ezp/overlays/targets?detail=submodels&model=' + encodeURIComponent(model))
        .then(function (j) { return (j.targets || []).filter(function (t) { return t.subModel; }); })
        .catch(function (e) { delete subPromises[model]; throw e; });
    }
    return subPromises[model];
  }
  function size(t) {
    var b = t.buffer || {};
    var w = t.width || b.width, h = t.height || b.height;
    return (w && h ? w + ' × ' + h + ', ' : '') + t.nodeCount + ' nodes' + (t.type ? ', ' + t.type : '');
  }
  function nameOf(t) { return t.target || (t.subModel ? t.model + '/' + t.subModel : t.model); }
  function passes(t, o) {
    var m = o.min || {};
    var b = t.buffer || {};
    var w = t.width || b.width || 0, h = t.height || b.height || 0;
    if (m.nodes && t.nodeCount < m.nodes) return false;
    if (m.width && w < m.width) return false;
    if (m.height && h < m.height) return false;
    return !o.filter || o.filter(t);
  }
  function matches(t, q) {
    return !q || nameOf(t).toLowerCase().indexOf(q) !== -1 || (t.type || '').toLowerCase().indexOf(q) !== -1;
  }

  /**
   * EZApp.modelPicker(container, { value, placeholder, allowNone, noneLabel, submodels, min:{width,height,nodes}, filter, onChange })
   * A search box over the models that can take an overlay. With submodels, a model that has any
   * gets a twisty; its submodels are fetched and listed when it is opened. The value is the lease
   * target name: "Model" or "Model/Submodel", '' for none.
   */
  function modelPicker(container, options) {
    var o = options || {};
    var app = window.EZApp.connect();
    var value = o.value || '';
    var models = [];
    var subs = {};      // model -> submodel rows, once fetched
    var open = {};      // model -> true while expanded
    var error = '';
    var apiBase = null;
    style();
    container.classList.add('ezp-picker');
    var input = document.createElement('input');
    input.type = 'search';
    input.placeholder = o.placeholder || 'Search models';
    var list = document.createElement('ul');
    container.appendChild(input);
    container.appendChild(list);

    function note(text) {
      var li = document.createElement('li');
      li.className = 'note';
      li.textContent = text;
      return li;
    }
    function row(t, isSub, frag) {
      var name = nameOf(t);
      var li = document.createElement('li');
      li.className = (isSub ? 'sub' : '') + (name === value ? ' on' : '');
      if (!isSub && o.submodels && t.subModels > 0) {
        var tw = document.createElement('span');
        tw.className = 'tw';
        tw.textContent = open[t.model] ? '▾' : '▸';
        tw.onclick = function (ev) { ev.stopPropagation(); toggle(t.model); };
        li.appendChild(tw);
      } else if (!isSub && o.submodels) {
        var pad = document.createElement('span');
        pad.className = 'tw';
        li.appendChild(pad);
      }
      li.appendChild(document.createTextNode(isSub ? t.subModel : t.model));
      var m = document.createElement('span');
      m.className = 'meta';
      m.textContent = size(t);
      li.appendChild(m);
      li.onclick = function () { choose(name, t); };
      frag.appendChild(li);
    }
    function toggle(model) {
      if (open[model]) { delete open[model]; render(); return; }
      open[model] = true;
      render();
      if (!subs[model]) {
        loadSubmodels(apiBase, model).then(function (rows) { subs[model] = rows; render(); }, function (e) {
          subs[model] = [];
          error = 'Could not list submodels: ' + e.message;
          render();
        });
      }
    }
    function choose(v, t) {
      value = v;
      render();
      if (o.onChange) o.onChange(value, t || null);
    }
    function render() {
      var frag = document.createDocumentFragment();
      if (error) frag.appendChild(note(error));
      var q = input.value.trim().toLowerCase();
      if (o.allowNone && !q) {
        var none = note(o.noneLabel || 'None');
        none.className = value === '' ? 'on' : '';
        none.style.cursor = 'pointer';
        none.onclick = function () { choose('', null); };
        frag.appendChild(none);
      }
      var shown = 0, hidden = 0, found = value === '';
      for (var i = 0; i < models.length; i++) {
        var t = models[i];
        var subRows = subs[t.model];
        var mine = passes(t, o) && matches(t, q);
        var kids = [];
        if (o.submodels && (open[t.model] || q) && subRows) {
          for (var k = 0; k < subRows.length; k++) {
            if (nameOf(subRows[k]) === value) found = true;
            if (passes(subRows[k], o) && matches(subRows[k], q)) kids.push(subRows[k]);
          }
        }
        if (nameOf(t) === value) found = true;
        if (!mine && !kids.length) continue;
        if (shown >= MAX_ROWS) { hidden += 1 + kids.length; continue; }
        if (mine || kids.length) row(t, false, frag);
        shown++;
        if (open[t.model] && !subRows) { frag.appendChild(note('Loading submodels…')); }
        for (var j = 0; j < kids.length; j++) {
          if (shown >= MAX_ROWS) { hidden += kids.length - j; break; }
          row(kids[j], true, frag);
          shown++;
        }
      }
      if (value && !found) {
        var gone = note(value + ' (not found)');
        gone.className = 'on';
        frag.insertBefore(gone, frag.firstChild);
      }
      if (hidden > 0) frag.appendChild(note(hidden + ' more. Type to narrow the list.'));
      if (!models.length && !error) frag.appendChild(note('No models can take an overlay.'));
      list.textContent = '';
      list.appendChild(frag);
    }
    function refresh() {
      modelsPromise = null;
      subPromises = {};
      subs = {};
      return app.ready.then(function () {
        if (app.apiBase === null) throw new Error('Open this page on the home network to pick models.');
        apiBase = app.apiBase;
        return loadModels(apiBase);
      }).then(function (rows) {
        models = rows.slice().sort(function (a, b) {
          return a.model.localeCompare(b.model, undefined, { numeric: true, sensitivity: 'base' });
        });
        error = '';
        // A saved submodel shows where it lives.
        var slash = value.indexOf('/');
        if (slash > 0 && o.submodels) { open[value.slice(0, slash)] = true; return loadSubmodels(apiBase, value.slice(0, slash)).then(function (r) { subs[value.slice(0, slash)] = r; }, function () {}); }
      }).then(render, function (e) {
        error = 'Could not list models: ' + e.message;
        render();
      });
    }
    var timer = null;
    input.oninput = function () { clearTimeout(timer); timer = setTimeout(render, 80); };
    render();
    var loading = refresh();
    function current() {
      var slash = value.indexOf('/');
      var rows = slash > 0 ? subs[value.slice(0, slash)] || [] : models;
      for (var i = 0; i < rows.length; i++) if (nameOf(rows[i]) === value) return rows[i];
      return null;
    }
    return {
      get value() { return value; },
      set value(v) { value = v || ''; render(); },
      /** The target row of the current value, once the list (and, for a submodel, its model) is loaded. */
      get target() { return current(); },
      ready: loading,
      refresh: refresh,
      destroy: function () { container.textContent = ''; container.classList.remove('ezp-picker'); }
    };
  }

  window.EZApp.modelPicker = modelPicker;
})();
`;
