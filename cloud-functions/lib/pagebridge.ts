/**
 * The bridge a hosted page loads (`_magpie/bridge.js`).
 *
 * A page plugin's HTML asks for `_magpie/bridge.js` beside itself and calls
 * `window.magpie` from there. The window's own half is the official UI's
 * `pluginpages.js`, which answers a frame's messages with `postMessage`; this
 * file is the frame's half of that protocol: it says hello, applies the theme
 * the window sends as `--magpie-<token>` variables, and forwards reads,
 * options and copies to the window, which is the only part that holds the
 * session.
 *
 * A frame is sandboxed to `allow-scripts`, so it has an origin of its own and
 * can reach nothing itself: every call below is a message the window answers.
 */
export const BRIDGE_JS = `// magpie's page bridge: the frame's half of the window's postMessage protocol.
(() => {
  var parentWin = window.parent;
  var nextId = 0;
  var waiting = new Map();
  var helloed = null;
  var theme = { dark: false, lang: "en", tokens: {}, wall: false };
  var listeners = { theme: [], visibility: [] };
  var service = "";
  var visible = true;

  function post(msg) {
    parentWin.postMessage(Object.assign({ magpie: 1 }, msg), "*");
  }

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++nextId;
      waiting.set(id, { resolve: resolve, reject: reject });
      post({ id: id, method: method, params: params || {} });
    });
  }

  var TOKENS = ["bg", "card", "fg", "fg-2", "muted", "faint", "line", "accent", "accent-soft", "accent-fg", "green", "red", "amber", "font", "code", "pane"];

  function paint(t) {
    theme = t || theme;
    var html = document.documentElement;
    var tokens = theme.tokens || {};
    for (var i = 0; i < TOKENS.length; i++) {
      var k = TOKENS[i];
      if (typeof tokens[k] === "string" && tokens[k]) html.style.setProperty("--magpie-" + k, tokens[k]);
    }
    html.dataset.theme = theme.dark ? "dark" : "light";
    if (theme.wall) {
      html.dataset.magpieWall = "";
      html.style.background = "transparent";
      if (document.body) document.body.style.background = "transparent";
    } else {
      delete html.dataset.magpieWall;
    }
    if (theme.lang) html.lang = theme.lang;
    for (var j = 0; j < listeners.theme.length; j++) {
      try { listeners.theme[j](theme); } catch (e) { /* a page's own handler */ }
    }
  }

  addEventListener("message", function (ev) {
    var m = ev.data;
    if (!m || typeof m !== "object" || m.magpie !== 1) return;
    if (m.event === "theme") { paint(m.data); return; }
    if (m.event === "visibility") {
      visible = !!(m.data && m.data.visible);
      for (var i = 0; i < listeners.visibility.length; i++) {
        try { listeners.visibility[i](visible); } catch (e) { /* the page's own */ }
      }
      return;
    }
    if (m.id === undefined) return;
    var w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error !== undefined) {
      var err = new Error(String(m.error));
      if (m.code) err.code = m.code;
      w.reject(err);
    } else {
      w.resolve(m.result);
    }
  });

  var ready = call("hello")
    .then(function (answer) {
      helloed = answer || {};
      service = helloed.service || "";
      visible = helloed.visible !== false;
      paint(helloed);
      return helloed;
    })
    .catch(function () { return helloed = {}; });

  function on(list, fn) {
    if (typeof fn === "function") list.push(fn);
    return function () {
      var at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    };
  }

  function text(value) {
    var s = String(value == null ? "" : value);
    if (s.length < 1 || s.length > 65536) throw new Error("magpie.copy takes 1 to 65536 characters");
    return s;
  }

  window.magpie = {
    ready: ready,
    get theme() { return theme; },
    get visible() { return visible; },
    get service() { return service; },
    onTheme: function (fn) { return on(listeners.theme, fn); },
    onVisibility: function (fn) { return on(listeners.visibility, fn); },
    options: {
      get: function () { return call("options.get"); },
      set: function (options) { return call("options.set", { options: options }); }
    },
    read: function (name, params) { return call("read", { name: String(name), params: params || {} }); },
    copy: function (value) { return call("text.copy", { text: text(value) }); },
    image: {
      copy: function (png) { return call("image.copy", { png: png }); },
      save: function (png, name) { return call("image.save", { png: png, name: String(name || "") }); }
    },
    openPlugin: function (name) { return call("plugin.open", { name: String(name) }); },
    busy: function (on) { post({ method: "busy", params: { busy: !!on } }); },
    error: function (message) { post({ method: "error", params: { message: String(message) } }); }
  };
})();
`;
