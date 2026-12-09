/* Small renderer for the site's template: {{ holes }}, <sc-for>, <sc-if>, on* handlers.
   Re-renders by patching the live DOM so inputs keep focus and animations keep running. */
(function () {
  'use strict';

  function lookup(scope, path) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    if (/^(['"]).*\1$/.test(path)) return path.slice(1, -1);
    var parts = path.split('.');
    var v = scope;
    for (var i = 0; i < parts.length; i++) {
      if (v == null) return undefined;
      v = v[parts[i]];
    }
    return v;
  }

  var WHOLE = /^\s*\{\{([^}]+)\}\}\s*$/;
  var ANY = /\{\{([^}]+)\}\}/g;

  function interp(str, scope) {
    return str.replace(ANY, function (_, p) {
      var v = lookup(scope, p);
      return v == null ? '' : String(v);
    });
  }

  var ATTR_MAP = { classname: 'class', htmlfor: 'for' };

  function renderChildren(tplParent, scope, out) {
    var kids = tplParent.childNodes;
    for (var i = 0; i < kids.length; i++) renderNode(kids[i], scope, out);
  }

  function renderNode(t, scope, out) {
    if (t.nodeType === 3) {
      var txt = t.nodeValue;
      out.push(document.createTextNode(txt.indexOf('{{') < 0 ? txt : interp(txt, scope)));
      return;
    }
    if (t.nodeType !== 1) return;
    var tag = t.localName;
    if (tag === 'sc-for') {
      var list = lookup(scope, (t.getAttribute('list') || '').replace(/[{}]/g, '')) || [];
      var as = t.getAttribute('as') || 'item';
      for (var i = 0; i < list.length; i++) {
        var s = Object.create(scope);
        s[as] = list[i];
        s.$index = i;
        renderChildren(t.content || t, s, out);
      }
      return;
    }
    if (tag === 'sc-if') {
      var v = lookup(scope, (t.getAttribute('value') || '').replace(/[{}]/g, ''));
      if (v) renderChildren(t.content || t, scope, out);
      return;
    }
    var el = t.namespaceURI === 'http://www.w3.org/2000/svg'
      ? document.createElementNS(t.namespaceURI, tag)
      : document.createElement(tag);
    el.__h = {};
    for (var a = 0; a < t.attributes.length; a++) {
      var at = t.attributes[a];
      var name = at.name, val = at.value;
      if (name.indexOf('hint-') === 0) continue;
      var m = WHOLE.exec(val);
      if (/^on[a-z]/i.test(name) && m) {
        el.__h[name.slice(2).toLowerCase()] = lookup(scope, m[1]);
        continue;
      }
      if (m) {
        var raw = lookup(scope, m[1]);
        if (raw === false || raw == null) continue;
        val = raw === true ? '' : String(raw);
      } else if (val.indexOf('{{') >= 0) {
        val = interp(val, scope);
      }
      name = ATTR_MAP[name] || name;
      if (name === 'value' && (tag === 'input' || tag === 'textarea')) { el.__value = val; }
      el.setAttribute(name, val);
    }
    var sub = [];
    renderChildren(t.content || t, scope, sub);
    for (var c = 0; c < sub.length; c++) el.appendChild(sub[c]);
    if (el.__value != null) el.value = el.__value;
    out.push(el);
  }

  var EVENTS = ['click', 'input', 'change', 'submit', 'keydown'];

  function bind(el, h) {
    el.__h = h;
    if (el.__bound) return;
    el.__bound = true;
    EVENTS.forEach(function (ev) {
      el.addEventListener(ev, function (e) {
        var fn = el.__h && el.__h[ev];
        if (typeof fn === 'function') fn(e);
      });
    });
  }

  function sameNode(a, b) {
    return a.nodeType === b.nodeType && (a.nodeType !== 1 || a.localName === b.localName);
  }

  function patchAttrs(live, fresh) {
    var i;
    for (i = live.attributes.length - 1; i >= 0; i--) {
      var n = live.attributes[i].name;
      if (!fresh.hasAttribute(n)) live.removeAttribute(n);
    }
    for (i = 0; i < fresh.attributes.length; i++) {
      var at = fresh.attributes[i];
      if (live.getAttribute(at.name) !== at.value) live.setAttribute(at.name, at.value);
    }
    if (fresh.__value != null && live.value !== fresh.__value && document.activeElement !== live) live.value = fresh.__value;
  }

  function patchChildren(parent, freshList) {
    var live = Array.prototype.slice.call(parent.childNodes);
    var i;
    for (i = 0; i < freshList.length; i++) {
      var f = freshList[i], l = live[i];
      if (!l) {
        parent.appendChild(f);
        if (f.nodeType === 1) bindTree(f);
      } else if (!sameNode(l, f)) {
        parent.replaceChild(f, l);
        if (f.nodeType === 1) bindTree(f);
      } else if (f.nodeType === 3) {
        if (l.nodeValue !== f.nodeValue) l.nodeValue = f.nodeValue;
      } else {
        patchAttrs(l, f);
        bind(l, f.__h || {});
        patchChildren(l, Array.prototype.slice.call(f.childNodes));
      }
    }
    for (var j = live.length - 1; j >= freshList.length; j--) parent.removeChild(live[j]);
  }

  function bindTree(el) {
    bind(el, el.__h || {});
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) bindTree(kids[i]);
  }

  window.DCLogic = function DCLogic(props) {
    this.props = props || {};
    this.state = {};
  };
  DCLogic.prototype.setState = function (p) {
    var next = typeof p === 'function' ? p(this.state, this.props) : p;
    this.state = Object.assign({}, this.state, next);
    this.__schedule();
  };
  DCLogic.prototype.forceUpdate = function () { this.__schedule(); };

  window.mountDC = function (Component, tplEl, root) {
    if (tplEl.tagName === 'SCRIPT') {
      var t = document.createElement('template');
      t.innerHTML = tplEl.textContent;
      tplEl = t;
    }
    var inst = new Component({});
    var queued = false;
    function render() {
      queued = false;
      var vals = inst.renderVals() || {};
      var out = [];
      renderChildren(tplEl.content, vals, out);
      patchChildren(root, out);
    }
    inst.__schedule = function () {
      if (queued) return;
      queued = true;
      (window.requestAnimationFrame || setTimeout)(render);
    };
    render();
    if (typeof inst.componentDidMount === 'function') inst.componentDidMount();
    return inst;
  };
})();
