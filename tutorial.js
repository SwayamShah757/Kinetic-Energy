/* tutorial.js — Kinetic first-run onboarding tutorial + theme picker.
   Plain JS, no dependencies.
   - Applies the saved theme early (this file is loaded in <head>).
   - Storage: kinetic.theme (falls back to legacy movechat.theme), kinetic.tutorialDone
   - Events: kinetic:themechange and movechat:themechange, detail { theme }
   - data-theme values: "default" | "bold" | "classic"
   Public API: window.KineticTutorial = { open, close, setTheme, getTheme }
*/
(function () {
  "use strict";

  var THEME_KEY = "kinetic.theme";
  var LEGACY_THEME_KEY = "movechat.theme";
  var DONE_KEY = "kinetic.tutorialDone";
  var THEMES = ["default", "bold", "classic"];
  var LOGO_SRC = "assets/kinetic-logo.png";

  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function validTheme(t) { return THEMES.indexOf(t) >= 0 ? t : null; }

  function savedTheme() {
    return validTheme(lsGet(THEME_KEY)) || validTheme(lsGet(LEGACY_THEME_KEY)) || "default";
  }

  var current = savedTheme();
  var applying = false;

  function applyTheme(theme, save) {
    theme = validTheme(theme) || "default";
    current = theme;
    applying = true;
    document.documentElement.setAttribute("data-theme", theme);
    applying = false;
    if (save) { lsSet(THEME_KEY, theme); lsSet(LEGACY_THEME_KEY, theme); }
    if (save) {
      var detail = { detail: { theme: theme } };
      try { window.dispatchEvent(new CustomEvent("kinetic:themechange", detail)); } catch (e) {}
      try { window.dispatchEvent(new CustomEvent("movechat:themechange", detail)); } catch (e) {}
    }
    updatePicker();
  }

  // Early, before first paint.
  applyTheme(current, false);

  // Fallback theme colors live in tutorial.css behind html.kt-theme-fallback.
  // Turn them on only while theme.css has no rules for the bold/classic themes,
  // so once Styling adds them, theme.css fully owns the colors.
  try {
    fetch("theme.css", { cache: "no-cache" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (css) {
      if (!/data-theme\s*=\s*["']?(bold|classic)/.test(css)) document.documentElement.classList.add("kt-theme-fallback");
    }).catch(function () { document.documentElement.classList.add("kt-theme-fallback"); });
  } catch (e) { document.documentElement.classList.add("kt-theme-fallback"); }

  // Logo: only request assets/kinetic-logo.png if it exists (avoids a 404).
  var logoOk = false;
  try {
    var xhr = new XMLHttpRequest();
    xhr.open("HEAD", LOGO_SRC, false);
    xhr.send();
    logoOk = xhr.status >= 200 && xhr.status < 300;
  } catch (e) { logoOk = false; }

  // Follow theme changes made elsewhere (e.g. the header theme button in streak.js).
  // Any valid default/bold/classic value is accepted: remember it, save it, refresh the picker.
  // Only values outside the three (such as a legacy "dark"/"light") are corrected.
  try {
    new MutationObserver(function () {
      if (applying) return;
      var t = document.documentElement.getAttribute("data-theme");
      if (t === current) return;
      if (validTheme(t)) {
        current = t;
        lsSet(THEME_KEY, t); lsSet(LEGACY_THEME_KEY, t);
        updatePicker();
      } else {
        applyTheme(current, false);
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  } catch (e) {}

  /* ------------------------------------------------------------------ */
  var STICK = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="6" r="3.2" fill="currentColor"/><path d="M16 10v9m0-6l-6 4m6-4l6 4m-6 2l-5 8m5-8l5 8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg>';

  var SWATCHES = {
    "default": null, // read from the live page so it matches the current look
    bold: ["#4758D6", "#201C1C", "#EA3A3A", "#EEEDED", "#E1811F"],
    classic: ["#FBFBFB", "#D2D2D2", "#B2B2B2", "#A31621", "#031D44"]
  };
  var THEME_INFO = [
    { id: "default", label: "Kinetic", desc: "The current Kinetic look" },
    { id: "bold", label: "Bold", desc: "Indigo, red and orange" },
    { id: "classic", label: "Classic", desc: "Light grey, crimson and navy" }
  ];

  var STEPS = [
    { target: "#dropZone", title: "Upload your video",
      text: "Drop an .mp4 or .mov clip here, or click to choose one. Clips can be up to 60 seconds long.",
      art: "upload" },
    { target: "#setup", title: "Trim, then Analyze",
      text: "Optionally set a start and end time to trim to the part you care about, then press Analyze.",
      art: "trim" },
    { target: "#replayGrid", title: "Avatar replay",
      text: "Watch your video next to your own 3D avatar, moved by your movement data. Drag to rotate, or switch to the stick figure.",
      art: "replay" },
    { target: "#metricsGrid", extra: "#report", title: "Metrics and report",
      text: "Metric cards sum up your movement. Read the report below, and use Download report to save it as a PDF.",
      art: "metrics" },
    { target: ".chat-card", title: "Chat with your coach",
      text: "Your coach starts with safety tips, asks your age group, then suggests drills picked for you and your goal.",
      art: "chat" },
    { target: "#chatLog", title: "YouTube tips",
      text: "Ask for videos, like \"show me videos for arm swing\", and the coach finds YouTube tips that match your goal.",
      art: "youtube" }
  ];

  var ART = {
    upload: '<svg viewBox="0 0 120 80"><rect x="18" y="10" width="84" height="60" rx="10" class="a-line" stroke-dasharray="6 5"/><path d="M60 52V28m-10 10l10-10 10 10" class="a-accent" /><rect x="44" y="56" width="32" height="6" rx="3" class="a-fill"/></svg>',
    trim: '<svg viewBox="0 0 120 80"><rect x="14" y="22" width="92" height="18" rx="4" class="a-line"/><rect x="36" y="22" width="48" height="18" class="a-soft"/><path d="M36 16v30M84 16v30" class="a-accent"/><rect x="40" y="52" width="40" height="16" rx="8" class="a-fill"/></svg>',
    replay: '<svg viewBox="0 0 120 80"><rect x="8" y="10" width="50" height="60" rx="6" class="a-line"/><rect x="64" y="10" width="48" height="60" rx="6" class="a-line"/><g class="a-accent"><circle cx="33" cy="24" r="4"/><path d="M33 28v14m0-10l-8 6m8-6l8 6m-8 4l-6 12m6-12l6 12"/><circle cx="88" cy="24" r="4"/><path d="M88 28v14m0-10l-8 6m8-6l8 6m-8 4l-6 12m6-12l6 12"/></g></svg>',
    metrics: '<svg viewBox="0 0 120 80"><rect x="10" y="10" width="30" height="26" rx="5" class="a-line"/><rect x="45" y="10" width="30" height="26" rx="5" class="a-line"/><rect x="80" y="10" width="30" height="26" rx="5" class="a-line"/><path d="M16 28h18M51 28h18M86 28h18" class="a-accent"/><rect x="10" y="44" width="100" height="26" rx="5" class="a-line"/><path d="M18 54h60M18 62h44" class="a-muted"/><path d="M96 50v12m-5-5l5 5 5-5" class="a-accent"/></svg>',
    chat: '<svg viewBox="0 0 120 80"><rect x="10" y="8" width="66" height="24" rx="10" class="a-soft"/><path d="M20 20h40" class="a-muted"/><rect x="44" y="40" width="66" height="24" rx="10" class="a-line"/><path d="M54 52h44" class="a-accent"/><path d="M22 44l3 6 6-9" class="a-accent"/></svg>',
    youtube: '<svg viewBox="0 0 120 80"><rect x="14" y="14" width="42" height="30" rx="6" class="a-line"/><rect x="64" y="14" width="42" height="30" rx="6" class="a-line"/><path d="M31 22l12 7-12 7zM81 22l12 7-12 7z" class="a-fill"/><path d="M20 56h34M70 56h30M20 64h24" class="a-muted"/></svg>'
  };

  var root = null;        // overlay root
  var screen = "welcome"; // welcome | theme | tour | done
  var stepIdx = 0;
  var lastFocus = null;
  var spot = null, tip = null, live = null;
  var rafPending = false;
  var reduceMotion = false;

  function h(html) { var d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function logoHtml(cls) {
    return '<span class="kt-logo ' + cls + (logoOk ? '' : ' no-img') + '">' + (logoOk ? '<img src="' + LOGO_SRC + '" alt="" class="kt-logo-img" />' : '') +
      '<span class="kt-logo-fallback" aria-hidden="true">' + STICK + '</span></span>';
  }
  function wireLogos(scope) {
    scope.querySelectorAll(".kt-logo-img").forEach(function (img) {
      var fail = function () { img.parentNode.classList.add("no-img"); };
      img.addEventListener("error", fail);
      img.addEventListener("load", function () { if (!img.naturalWidth) fail(); else img.parentNode.classList.remove("no-img"); });
      if (img.complete && img.naturalWidth === 0) fail();
    });
  }

  function build() {
    root = h('<div class="kt-root" hidden>' +
      '<div class="kt-backdrop"></div>' +
      '<div class="kt-spot" hidden></div>' +
      '<div class="kt-stage"></div>' +
      '<div class="kt-live" aria-live="polite"></div>' +
      '</div>');
    document.body.appendChild(root);
    spot = root.querySelector(".kt-spot");
    live = root.querySelector(".kt-live");
  }

  function stage() { return root.querySelector(".kt-stage"); }

  function dots(n, i, label) {
    var s = '<div class="kt-dots" role="img" aria-label="' + esc(label || ("Step " + (i + 1) + " of " + n)) + '">';
    for (var k = 0; k < n; k++) s += '<span class="kt-dot' + (k === i ? " is-on" : "") + '"></span>';
    return s + "</div>";
  }

  function setScreen(el, dir) {
    var st = stage();
    var old = st.firstElementChild;
    if (old) {
      if (reduceMotion) old.remove();
      else {
        old.classList.add(dir < 0 ? "kt-out-right" : "kt-out-left");
        (function (o) { setTimeout(function () { o.remove(); }, 260); })(old);
        old.setAttribute("aria-hidden", "true");
        old.inert = true;
      }
    }
    if (!reduceMotion) el.classList.add(dir < 0 ? "kt-in-left" : "kt-in-right");
    st.appendChild(el);
    wireLogos(el);
    requestAnimationFrame(function () { el.classList.remove("kt-in-left", "kt-in-right"); });
  }

  /* ---------------- screens ---------------- */
  function showWelcome(dir) {
    screen = "welcome";
    root.classList.remove("kt-tour", "kt-preview");
    spot.hidden = true;
    var el = h('<div class="kt-screen kt-welcome" role="dialog" aria-modal="true" aria-labelledby="ktWelcomeTitle">' +
      '<button type="button" class="kt-close" data-act="skip" aria-label="Close tutorial">×</button>' +
      '<div class="kt-welcome-inner">' +
      logoHtml("kt-logo-big") +
      '<h2 id="ktWelcomeTitle" class="kt-display">WELCOME!</h2>' +
      '<p class="kt-pitch">Upload a clip, see your movement on your avatar, chat with your coach</p>' +
      '<button type="button" class="kt-btn kt-btn-primary kt-btn-lg" data-act="begin">Begin <span aria-hidden="true">→</span></button>' +
      '<p class="kt-brandname">Kinetic</p>' +
      '</div></div>');
    setScreen(el, dir || 1);
    focusFirst(el, '[data-act="begin"]');
    live.textContent = "Welcome to Kinetic. Press Begin to start the tour.";
  }

  function defaultSwatches() {
    var cs = getComputedStyle(document.documentElement);
    var pick = function (names, fb) {
      for (var i = 0; i < names.length; i++) { var v = cs.getPropertyValue(names[i]).trim(); if (v) return v; }
      return fb;
    };
    // Read the default look from the root tokens while default is active; otherwise use known defaults.
    if (current === "default") {
      return [pick(["--accent"], "#d4ff00"), pick(["--bg"], "#121212"), pick(["--surface"], "#1c1c1e"),
        pick(["--text"], "#f5f5f7"), pick(["--accent-2", "--info"], "#5cc8ff")];
    }
    return ["#d4ff00", "#121212", "#1c1c1e", "#f5f5f7", "#5cc8ff"];
  }

  function showTheme(dir) {
    screen = "theme";
    root.classList.remove("kt-tour");
    root.classList.add("kt-preview");
    spot.hidden = true;
    var cards = THEME_INFO.map(function (t) {
      var chips = t.id === "default" ? defaultSwatches() : SWATCHES[t.id];
      return '<button type="button" class="kt-theme" role="radio" aria-checked="false" data-theme-pick="' + t.id + '">' +
        '<span class="kt-chips" aria-hidden="true">' + chips.map(function (c) { return '<span class="kt-chip" style="background:' + esc(c) + '"></span>'; }).join("") + '</span>' +
        '<span class="kt-theme-name">' + esc(t.label) + '</span>' +
        '<span class="kt-theme-desc">' + esc(t.desc) + '</span>' +
        '<span class="kt-theme-check" aria-hidden="true">✓</span>' +
        '</button>';
    }).join("");
    var el = h('<div class="kt-screen kt-themepick" role="dialog" aria-modal="true" aria-labelledby="ktThemeTitle">' +
      '<button type="button" class="kt-close" data-act="skip" aria-label="Close tutorial">×</button>' +
      '<div class="kt-panel">' +
      '<p class="kt-kicker">Step 1 · Make it yours</p>' +
      '<h2 id="ktThemeTitle" class="kt-display">PICK A THEME</h2>' +
      '<p class="kt-sub">Choose any theme you like. You can change it later by reopening the tour.</p>' +
      '<div class="kt-themes" role="radiogroup" aria-label="Theme">' + cards + '</div>' +
      '<div class="kt-footer">' +
      '<button type="button" class="kt-btn kt-btn-ghost" data-act="back">Back</button>' +
      dots(3, 1, "Theme picker") +
      '<button type="button" class="kt-btn kt-btn-primary" data-act="theme-next">Continue <span aria-hidden="true">→</span></button>' +
      '</div></div></div>');
    setScreen(el, dir || 1);
    updatePicker();
    focusFirst(el, '.kt-theme[aria-checked="true"]');
    live.textContent = "Pick a theme.";
  }

  function updatePicker() {
    if (!root) return;
    root.querySelectorAll("[data-theme-pick]").forEach(function (b) {
      var on = b.getAttribute("data-theme-pick") === current;
      b.setAttribute("aria-checked", on ? "true" : "false");
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle("is-on", on);
    });
  }

  function showTourStep(i, dir) {
    screen = "tour";
    root.classList.remove("kt-preview");
    stepIdx = Math.max(0, Math.min(STEPS.length - 1, i));
    var s = STEPS[stepIdx];
    root.classList.add("kt-tour");
    var last = stepIdx === STEPS.length - 1;
    var el = h('<div class="kt-tip" role="dialog" aria-modal="true" aria-labelledby="ktTipTitle" tabindex="-1">' +
      '<span class="kt-arrow" aria-hidden="true"></span>' +
      '<button type="button" class="kt-skip" data-act="skip">Skip</button>' +
      '<p class="kt-tip-count">Tip ' + (stepIdx + 1) + ' of ' + STEPS.length + '</p>' +
      '<div class="kt-art" hidden aria-hidden="true">' + ART[s.art] + '</div>' +
      '<h2 id="ktTipTitle" class="kt-tip-title">' + esc(s.title) + '</h2>' +
      '<p class="kt-tip-text">' + esc(s.text) + '</p>' +
      '<div class="kt-tip-foot">' +
      dots(STEPS.length, stepIdx) +
      '<div class="kt-tip-btns">' +
      '<button type="button" class="kt-tip-back" data-act="back"' + (stepIdx === 0 ? ' disabled' : '') + '>Back</button>' +
      '<button type="button" class="kt-next" data-act="next" aria-label="' + (last ? "Finish tour" : "Next step") + '"><span aria-hidden="true">→</span></button>' +
      '</div></div></div>');
    setScreen(el, dir || 1);
    tip = el;
    positionTip();
    focusFirst(el, '[data-act="next"]');
    live.textContent = "Tip " + (stepIdx + 1) + " of " + STEPS.length + ": " + s.title + ". " + s.text;
  }

  function showDone(dir) {
    screen = "done";
    root.classList.remove("kt-tour", "kt-preview");
    spot.hidden = true;
    var el = h('<div class="kt-screen kt-done" role="dialog" aria-modal="true" aria-labelledby="ktDoneTitle">' +
      '<div class="kt-welcome-inner">' +
      '<span class="kt-done-check" aria-hidden="true">✓</span>' +
      '<div class="kt-done-icons" aria-hidden="true">' + STICK + '</div>' +
      '<h2 id="ktDoneTitle" class="kt-display">YOU\'RE ALL SET</h2>' +
      '<p class="kt-pitch">Drop in a clip to get your movement report. Reopen this tour any time with the Tour button.</p>' +
      '<button type="button" class="kt-btn kt-btn-dark kt-btn-lg" data-act="finish">GET STARTED!</button>' +
      '</div></div>');
    setScreen(el, dir || 1);
    focusFirst(el, '[data-act="finish"]');
    live.textContent = "You're all set.";
  }

  /* ---------------- coach-mark positioning ---------------- */
  function visible(elm) {
    if (!elm || !elm.isConnected) return false;
    if (elm.closest("[hidden]")) return false;
    var cs = getComputedStyle(elm);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    var r = elm.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  function targetRect(s) {
    var t = document.querySelector(s.target);
    if (!visible(t)) return null;
    var r = t.getBoundingClientRect();
    if (s.extra) {
      var x = document.querySelector(s.extra);
      if (visible(x)) {
        var q = x.getBoundingClientRect();
        // include the extra element only if it keeps the spotlight reasonably small
        var top = Math.min(r.top, q.top), left = Math.min(r.left, q.left);
        var bottom = Math.max(r.bottom, q.bottom), right = Math.max(r.right, q.right);
        if (bottom - top < window.innerHeight * 0.7) r = { top: top, left: left, bottom: bottom, right: right, width: right - left, height: bottom - top };
      }
    }
    return r;
  }

  function positionTip() {
    if (screen !== "tour" || !tip || !tip.isConnected) return;
    var s = STEPS[stepIdx];
    var t = document.querySelector(s.target);
    if (visible(t)) {
      var r0 = t.getBoundingClientRect();
      if (r0.top < 70 || r0.bottom > window.innerHeight - 20) {
        try { t.scrollIntoView({ block: "center", behavior: "instant" }); } catch (e) { t.scrollIntoView(); }
      }
    }
    var r = targetRect(s);
    var art = tip.querySelector(".kt-art");
    var vw = window.innerWidth, vh = window.innerHeight;
    var pad = 8;
    if (!r) {
      // Target not visible yet: centered card with illustration.
      spot.hidden = true;
      tip.classList.add("is-centered");
      tip.classList.remove("arrow-top", "arrow-bottom");
      art.hidden = false;
      tip.style.left = ""; tip.style.top = "";
      root.querySelector(".kt-backdrop").classList.add("is-full");
      return;
    }
    tip.classList.remove("is-centered");
    art.hidden = true;
    root.querySelector(".kt-backdrop").classList.remove("is-full");
    spot.hidden = false;
    var top = Math.max(4, r.top - pad), left = Math.max(4, r.left - pad);
    var bottom = Math.min(vh - 4, r.bottom + pad), right = Math.min(vw - 4, r.right + pad);
    spot.style.top = top + "px";
    spot.style.left = left + "px";
    spot.style.width = Math.max(0, right - left) + "px";
    spot.style.height = Math.max(0, bottom - top) + "px";

    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var gap = 16;
    var cx = (left + right) / 2;
    var x = Math.min(Math.max(12, cx - tw / 2), vw - tw - 12);
    var y, place;
    if (bottom + gap + th <= vh - 12) { y = bottom + gap; place = "below"; }
    else if (top - gap - th >= 12) { y = top - gap - th; place = "above"; }
    else {
      // not enough room above or below: put it inside near the bottom of the viewport
      y = Math.max(12, vh - th - 12); place = "below";
      if (vw - right > tw + gap + 12) { x = right + gap; y = Math.min(Math.max(12, (top + bottom) / 2 - th / 2), vh - th - 12); place = "side"; }
      else if (left > tw + gap + 12) { x = left - gap - tw; y = Math.min(Math.max(12, (top + bottom) / 2 - th / 2), vh - th - 12); place = "side"; }
    }
    tip.style.left = x + "px";
    tip.style.top = y + "px";
    tip.classList.toggle("arrow-top", place === "below");
    tip.classList.toggle("arrow-bottom", place === "above");
    var arrow = tip.querySelector(".kt-arrow");
    arrow.style.left = Math.min(Math.max(18, cx - x - 9), tw - 36) + "px";
    if (place === "side") tip.classList.remove("arrow-top", "arrow-bottom");
  }

  function schedulePosition() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () { rafPending = false; positionTip(); });
  }

  /* ---------------- navigation ---------------- */
  function focusFirst(scope, sel) {
    setTimeout(function () {
      if (!scope.isConnected) return;
      var f = scope.querySelector(sel) || scope.querySelector("button:not([disabled])");
      if (f) try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
    }, reduceMotion ? 0 : 60);
  }

  // Avatar creator (kinetic.js) runs between the theme picker and the tour.
  function showAvatarStep() {
    if (!window.Kinetic || !window.Kinetic.openAvatar) { showTourStep(0, 1); return; }
    screen = "avatar";
    root.hidden = true;
    window.Kinetic.openAvatar({
      onboarding: true,
      onDone: function () { root.hidden = false; showTourStep(0, 1); },
      onBack: function () { root.hidden = false; showTheme(-1); }
    });
  }

  function next() {
    if (screen === "welcome") showTheme(1);
    else if (screen === "theme") showAvatarStep();
    else if (screen === "tour") { if (stepIdx < STEPS.length - 1) showTourStep(stepIdx + 1, 1); else showDone(1); }
    else if (screen === "done") close(true);
  }
  function back() {
    if (screen === "theme") showWelcome(-1);
    else if (screen === "tour") { if (stepIdx > 0) showTourStep(stepIdx - 1, -1); else showAvatarStep(); }
    else if (screen === "done") showTourStep(STEPS.length - 1, -1);
  }

  function open() {
    if (!root) build();
    if (window.Kinetic && document.body.dataset.ksec && document.body.dataset.ksec !== "analyze") window.Kinetic.showSection("analyze");
    reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    lastFocus = document.activeElement;
    // The streak pop-up (streak.js) can auto-open after an analysis and would cover the tour.
    var sm = document.getElementById("streakModal");
    if (sm && !sm.hidden) {
      var sc = sm.querySelector(".streak-modal-close");
      if (sc) sc.click();
      else if (window.Streak && window.Streak.closePopup) window.Streak.closePopup();
    }
    root.hidden = false;
    document.documentElement.classList.add("kt-open");
    requestAnimationFrame(function () { root.classList.add("is-visible"); });
    showWelcome(1);
  }

  function close(done) {
    if (!root || root.hidden) return;
    if (done !== false) lsSet(DONE_KEY, "1");
    root.classList.remove("is-visible");
    document.documentElement.classList.remove("kt-open");
    var finish = function () { root.hidden = true; stage().innerHTML = ""; spot.hidden = true; };
    if (reduceMotion) finish(); else setTimeout(finish, 220);
    var back = document.getElementById("ktTourBtn") || lastFocus;
    if (back && back.focus) try { back.focus({ preventScroll: true }); } catch (e) {}
  }

  function isOpen() { return root && !root.hidden; }

  function onClick(e) {
    var pick = e.target.closest("[data-theme-pick]");
    if (pick) { applyTheme(pick.getAttribute("data-theme-pick"), true); return; }
    var b = e.target.closest("[data-act]");
    if (!b) return;
    var a = b.getAttribute("data-act");
    if (a === "begin" || a === "theme-next" || a === "next") next();
    else if (a === "back") back();
    else if (a === "skip") close(true);
    else if (a === "finish") close(true);
  }

  function focusables(scope) {
    return Array.prototype.filter.call(scope.querySelectorAll('button:not([disabled]), [href], input, select, [tabindex]:not([tabindex="-1"])'), function (el) {
      return !el.closest("[hidden]") && el.offsetParent !== null || el === document.activeElement;
    });
  }

  function onKey(e) {
    if (!isOpen()) return;
    var dlg = stage().lastElementChild;
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    if (e.key === "Tab" && dlg) {
      var f = focusables(dlg);
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || !dlg.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !dlg.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
      return;
    }
    var inRadio = document.activeElement && document.activeElement.closest && document.activeElement.closest("[data-theme-pick]");
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (inRadio && screen === "theme") moveRadio(1); else next();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (inRadio && screen === "theme") moveRadio(-1); else back();
    }
  }

  function moveRadio(d) {
    var i = THEMES.indexOf(current);
    var t = THEMES[(i + d + THEMES.length) % THEMES.length];
    applyTheme(t, true);
    var b = root.querySelector('[data-theme-pick="' + t + '"]');
    if (b) b.focus();
  }

  // Swipe between steps (touch)
  var touchX = null, touchY = null;
  function onTouchStart(e) { if (e.touches.length === 1) { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; } }
  function onTouchEnd(e) {
    if (touchX === null) return;
    var t = e.changedTouches[0];
    var dx = t.clientX - touchX, dy = t.clientY - touchY;
    touchX = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { if (dx < 0) next(); else back(); }
  }

  /* ---------------- header button + logo ---------------- */
  function addHeaderButton() {
    if (document.getElementById("ktTourBtn")) return;
    var host = document.querySelector(".top-actions") || document.querySelector(".topbar");
    if (!host) return;
    var b = document.createElement("button");
    b.type = "button";
    b.id = "ktTourBtn";
    b.className = "btn kt-tour-btn";
    b.setAttribute("aria-label", "Open the Kinetic tour");
    b.title = "Tour";
    b.innerHTML = '<span class="kt-tour-q" aria-hidden="true">?</span><span class="kt-tour-label">Tour</span>';
    b.addEventListener("click", open);
    host.appendChild(b);
  }

  function useHeaderLogo() {
    var logo = document.querySelector(".brand .logo");
    if (!logo || logo.querySelector(".kt-logo-img")) return;
    if (!logoOk) return;
    var img = document.createElement("img");
    img.src = LOGO_SRC;
    img.alt = "";
    img.className = "kt-logo-img kt-header-logo";
    img.addEventListener("error", function () { img.remove(); logo.classList.remove("kt-has-logo"); });
    img.addEventListener("load", function () { if (img.naturalWidth) logo.classList.add("kt-has-logo"); else img.remove(); });
    logo.appendChild(img);
  }

  function init() {
    reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    build();
    addHeaderButton();
    useHeaderLogo();
    root.addEventListener("click", onClick);
    root.addEventListener("touchstart", onTouchStart, { passive: true });
    root.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", schedulePosition, true);
    // Re-assert the theme chosen at startup (don't re-read storage: streak.js may
    // have rewritten the legacy movechat.theme key to "dark"/"light" by now).
    applyTheme(current, false);
    if (lsGet(DONE_KEY) !== "1") open();
  }

  window.KineticTutorial = {
    open: open,
    close: function () { close(true); },
    setTheme: function (t) { applyTheme(t, true); },
    getTheme: function () { return current; }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
