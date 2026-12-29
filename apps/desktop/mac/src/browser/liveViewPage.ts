// The live view page (hostChrome.ts serves it; the platform proxies it into
// the web app's Browser panel and the phone). Self-contained: no external
// script, style or font, so it renders the same through any proxy. It talks
// to liveView.ts over the websocket next to it ("ws" beside the page's own
// path, which carries the platform's token).

export const LIVE_VIEW_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>Chrome on your Mac</title>
<style>
  :root { color-scheme: dark; --bg:#0d0f12; --bar:#16191e; --line:#262a31; --text:#e6e8eb; --muted:#8b929c; --accent:#4f8cff; }
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--text); font:13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; overflow:hidden; }
  #bar { display:flex; align-items:center; gap:6px; height:42px; padding:0 8px; background:var(--bar); border-bottom:1px solid var(--line); }
  button { flex:none; height:28px; min-width:28px; padding:0 8px; border:1px solid var(--line); border-radius:7px; background:transparent; color:var(--text); font:inherit; cursor:pointer; }
  button:hover { background:#20242a; }
  #url { flex:1; min-width:0; height:28px; padding:0 10px; border:1px solid var(--line); border-radius:7px; background:var(--bg); color:var(--text); font:inherit; }
  #tabs { flex:none; max-width:30%; height:28px; border:1px solid var(--line); border-radius:7px; background:var(--bg); color:var(--text); font:inherit; }
  #which { flex:none; height:22px; padding:0 8px; border-radius:11px; background:#20242a; color:var(--muted); font-size:12px; line-height:22px; white-space:nowrap; }
  @media (max-width:520px) { #which { display:none; } }
  #follow { display:none; color:var(--accent); border-color:var(--accent); }
  #kbdBtn { display:none; }
  @media (pointer:coarse) { #kbdBtn { display:inline-block; } #tabs { display:none; } }
  #stage { position:absolute; top:42px; left:0; right:0; bottom:0; display:flex; align-items:center; justify-content:center; outline:none; touch-action:none; }
  #screen { display:none; user-select:none; -webkit-user-select:none; -webkit-user-drag:none; cursor:default; box-shadow:0 0 0 1px var(--line); }
  #note { position:absolute; inset:42px 0 0 0; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center; color:var(--muted); line-height:1.5; pointer-events:none; }
  #warn { position:absolute; top:42px; left:0; right:0; z-index:2; display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:8px 12px; background:#3a2a10; border-bottom:1px solid #6b4a12; color:#f5d9a8; line-height:1.4; }
  #warn[hidden] { display:none; }
  #warnText { flex:1; min-width:200px; }
  #warn button { border-color:#6b4a12; color:#f5d9a8; }
  #kbd { position:absolute; left:-1000px; top:0; width:10px; height:10px; opacity:0; }
</style>
</head>
<body>
<div id="bar">
  <button id="back" title="Back" aria-label="Back">&#8592;</button>
  <button id="fwd" title="Forward" aria-label="Forward">&#8594;</button>
  <button id="reload" title="Reload" aria-label="Reload">&#8635;</button>
  <span id="which" hidden></span>
  <input id="url" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="Search or type a web address" aria-label="Address">
  <select id="tabs" aria-label="Tabs"></select>
  <button id="newTab" title="New tab" aria-label="New tab">+</button>
  <button id="closeTab" title="Close this tab" aria-label="Close this tab">&#215;</button>
  <button id="follow" title="Show the tab the agent is working in">Follow agent</button>
  <button id="kbdBtn" title="Keyboard" aria-label="Keyboard">&#9000;</button>
</div>
<div id="warn" role="alert" hidden><span id="warnText"></span><button id="warnReload">Reload tab</button><button id="warnClose">Close tab</button></div>
<div id="stage" tabindex="0"><img id="screen" alt="Chrome on your Mac" draggable="false"></div>
<div id="note">Connecting to Chrome on your Mac&hellip;</div>
<textarea id="kbd" autocapitalize="off" autocomplete="off" spellcheck="false" aria-hidden="true"></textarea>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var stage = $("stage"), img = $("screen"), note = $("note"), url = $("url"), tabs = $("tabs"), follow = $("follow"), kbd = $("kbd");
  var base = location.href.split("#")[0].split("?")[0].replace(/[^/]*$/, "");
  var wsURL = base.replace(/^http/, "ws") + "ws";
  var ws = null, fw = 0, fh = 0, retry = 1000, editingURL = false, shownId = "";
  var WARN = {
    unresponsive: "This tab isn\u2019t responding. Reload it to try again (anything typed into it and not saved may be lost), or close it.",
    crashed: "This tab crashed. Reload it to try again, or close it."
  };
  function health(state) {
    var w = $("warn");
    if (WARN[state]) { $("warnText").textContent = WARN[state]; w.hidden = false; } else { w.hidden = true; }
  }

  function show(msg) { note.textContent = msg; note.style.display = "flex"; }
  function hide() { note.style.display = "none"; }
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

  function layout() {
    if (!fw || !fh) return;
    var r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var s = Math.min(r.width / fw, r.height / fh);
    img.style.width = Math.floor(fw * s) + "px";
    img.style.height = Math.floor(fh * s) + "px";
  }
  window.addEventListener("resize", layout);
  // The page often loads in a frame that isn't laid out yet (zero size):
  // fit again whenever the stage's size changes.
  if (window.ResizeObserver) new ResizeObserver(layout).observe(stage);

  function connect() {
    ws = new WebSocket(wsURL);
    ws.onopen = function () { retry = 1000; show("Waiting for Chrome on your Mac\\u2026"); };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.type === "frame") {
        fw = m.width; fh = m.height;
        img.src = "data:image/jpeg;base64," + m.data;
        img.style.display = "block";
        layout();
        hide();
      } else if (m.type === "tabs") {
        tabs.innerHTML = ""; shownId = "";
        (m.tabs || []).forEach(function (t) {
          var o = document.createElement("option");
          o.value = t.id; o.textContent = (t.title || t.url || "New tab").slice(0, 60); o.selected = !!t.active;
          tabs.appendChild(o);
          if (t.active) shownId = t.id;
          if (t.active && !editingURL) url.value = t.url === "about:blank" ? "" : t.url;
        });
        follow.style.display = m.following ? "none" : "inline-block";
      } else if (m.type === "chrome") {
        var which = $("which");
        which.textContent = m.yours ? "Your Chrome" : "Agent Chrome";
        which.title = m.yours
          ? "Your own Chrome, signed in as you. Agents work in its Azaris tab group."
          : "A separate Chrome for this agent, with its own logins. Choose Your Chrome in Azaris to use yours.";
        which.hidden = false;
      } else if (m.type === "health") {
        health(m.state);
      } else if (m.type === "error") {
        show(m.message);
      }
    };
    ws.onclose = function () {
      health("ok");
      show("Reconnecting to Chrome on your Mac\\u2026");
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 10000);
    };
  }

  function mods(e) { return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0); }
  function at(e) {
    var r = img.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  }
  var BTN = ["left", "middle", "right"];

  // Mouse: clicks, drags and hover go through as they are.
  var down = null, lastMove = 0, lastClick = { t: 0, x: 0, y: 0, n: 0 };
  img.addEventListener("pointerdown", function (e) {
    stage.focus();
    e.preventDefault();
    img.setPointerCapture(e.pointerId);
    var p = at(e);
    if (e.pointerType !== "mouse") { down = { touch: true, x: e.clientX, y: e.clientY, p: p, moved: false }; return; }
    var now = Date.now();
    var n = (now - lastClick.t < 400 && Math.abs(p.x - lastClick.x) < 0.01 && Math.abs(p.y - lastClick.y) < 0.01) ? lastClick.n + 1 : 1;
    lastClick = { t: now, x: p.x, y: p.y, n: n };
    down = { touch: false, button: BTN[e.button] || "left", n: n };
    send({ type: "mouse", event: "mousePressed", x: p.x, y: p.y, button: down.button, clickCount: n, modifiers: mods(e) });
  });
  img.addEventListener("pointermove", function (e) {
    var p = at(e);
    if (down && down.touch) {
      // A finger drag scrolls the page.
      var dy = down.y - e.clientY, dx = down.x - e.clientX;
      if (Math.abs(dy) + Math.abs(dx) > 4) down.moved = true;
      if (down.moved) {
        var r = img.getBoundingClientRect();
        send({ type: "mouse", event: "mouseWheel", x: p.x, y: p.y, deltaX: dx * fw / r.width, deltaY: dy * fh / r.height });
        down.x = e.clientX; down.y = e.clientY;
      }
      return;
    }
    var now = Date.now();
    if (now - lastMove < 40) return;
    lastMove = now;
    send({ type: "mouse", event: "mouseMoved", x: p.x, y: p.y, button: down ? down.button : "none", modifiers: mods(e) });
  });
  img.addEventListener("pointerup", function (e) {
    var p = at(e);
    if (down && down.touch) {
      if (!down.moved) {
        send({ type: "mouse", event: "mousePressed", x: down.p.x, y: down.p.y, button: "left", clickCount: 1 });
        send({ type: "mouse", event: "mouseReleased", x: down.p.x, y: down.p.y, button: "left", clickCount: 1 });
      }
    } else if (down) {
      send({ type: "mouse", event: "mouseReleased", x: p.x, y: p.y, button: down.button, clickCount: down.n, modifiers: mods(e) });
    }
    down = null;
  });
  img.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  stage.addEventListener("wheel", function (e) {
    e.preventDefault();
    var p = at(e), k = e.deltaMode === 1 ? 16 : 1;
    send({ type: "mouse", event: "mouseWheel", x: p.x, y: p.y, deltaX: e.deltaX * k, deltaY: e.deltaY * k, modifiers: mods(e) });
  }, { passive: false });

  // Keys: printable characters type themselves; the rest go as key codes.
  var CODES = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32 };
  var CMD = { a: "selectAll", z: "undo", Z: "redo" };
  function keydown(e) {
    if (e.metaKey && (e.key === "v" || e.key === "c")) return; // paste arrives as text
    e.preventDefault();
    var code = CODES[e.key] || e.keyCode || 0;
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      send({ type: "key", event: "keyDown", key: e.key, code: e.code, text: e.key, keyCode: code, modifiers: mods(e) });
    } else if (e.key === "Enter") {
      send({ type: "key", event: "keyDown", key: "Enter", code: "Enter", text: "\\r", keyCode: 13, modifiers: mods(e) });
    } else {
      var m = { type: "key", event: "rawKeyDown", key: e.key, code: e.code, keyCode: code, modifiers: mods(e) };
      if (e.metaKey && CMD[e.key]) m.commands = [CMD[e.key]];
      send(m);
    }
  }
  function keyup(e) {
    if (e.metaKey && (e.key === "v" || e.key === "c")) return;
    send({ type: "key", event: "keyUp", key: e.key, code: e.code, keyCode: CODES[e.key] || e.keyCode || 0, modifiers: mods(e) });
  }
  stage.addEventListener("keydown", keydown);
  stage.addEventListener("keyup", keyup);
  document.addEventListener("paste", function (e) {
    if (document.activeElement === url) return;
    var t = e.clipboardData && e.clipboardData.getData("text");
    if (t) { e.preventDefault(); send({ type: "text", text: t }); }
  });

  // Phones: a hidden field raises the keyboard; what's typed goes in as text.
  $("kbdBtn").addEventListener("click", function () { kbd.focus(); });
  kbd.addEventListener("input", function () { if (kbd.value) { send({ type: "text", text: kbd.value }); kbd.value = ""; } });
  kbd.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === "Backspace") {
      e.preventDefault();
      send({ type: "key", event: e.key === "Enter" ? "keyDown" : "rawKeyDown", key: e.key, code: e.key, keyCode: CODES[e.key], text: e.key === "Enter" ? "\\r" : undefined });
      send({ type: "key", event: "keyUp", key: e.key, code: e.key, keyCode: CODES[e.key] });
    }
  });

  $("back").addEventListener("click", function () { send({ type: "nav", action: "back" }); });
  $("fwd").addEventListener("click", function () { send({ type: "nav", action: "forward" }); });
  $("reload").addEventListener("click", function () { send({ type: "nav", action: "reload" }); });
  url.addEventListener("focus", function () { editingURL = true; url.select(); });
  url.addEventListener("blur", function () { editingURL = false; });
  url.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && url.value.trim()) { send({ type: "nav", action: "go", url: url.value.trim() }); url.blur(); stage.focus(); }
  });
  tabs.addEventListener("change", function () { send({ type: "tab", id: tabs.value }); });
  follow.addEventListener("click", function () { send({ type: "follow" }); });
  $("newTab").addEventListener("click", function () { send({ type: "new" }); url.value = ""; url.focus(); });
  $("warnReload").addEventListener("click", function () { send({ type: "nav", action: "reload" }); });
  $("warnClose").addEventListener("click", function () { if (shownId) send({ type: "close", id: shownId }); });
  $("closeTab").addEventListener("click", function () { if (tabs.value) send({ type: "close", id: tabs.value }); });

  connect();
})();
</script>
</body>
</html>
`;
