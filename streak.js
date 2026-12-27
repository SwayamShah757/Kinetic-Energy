/* streak.js — Kinetic daily training streak + theme cycle.
 * Additive: injects its own markup, never edits app.js.
 * Load AFTER app.js:  <script src="streak.js"><\/script>
 *
 * A "session" = a clip/pose successfully loaded and analyzed.
 * Detected automatically by watching #clipStatus / #metricsGrid for changes,
 * or call window.Streak.recordSession() from the app.
 *
 * Public API: window.Streak = { recordSession(), getState(), reset(), seedDemo(), setTheme(t) }
 * Demo data:  add ?streakdemo=1 to the URL.
 */
(function () {
  "use strict";

  var STORE_KEY = "movechat.streak.v1";
  var THEME_KEY = "kinetic.theme";
  var MILESTONES = [3, 7, 14, 30];
  var DOW = ["M", "T", "W", "T", "F", "S", "S"];

  /* ---------------- storage ---------------- */
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode / blocked */ } }

  function emptyData() { return { sessions: [], milestones: [] }; }
  function load() {
    var raw = lsGet(STORE_KEY);
    if (!raw) return emptyData();
    try {
      var d = JSON.parse(raw);
      if (!d || !Array.isArray(d.sessions)) return emptyData();
      d.sessions = d.sessions.filter(function (s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s); });
      if (!Array.isArray(d.milestones)) d.milestones = [];
      return d;
    } catch (e) { return emptyData(); }
  }
  function save(d) { lsSet(STORE_KEY, JSON.stringify(d)); }

  /* ---------------- dates (local time) ---------------- */
  function keyOf(dt) {
    var m = dt.getMonth() + 1, day = dt.getDate();
    return dt.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }
  function fromKey(k) { var p = k.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(dt, n) { return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n); }
  function todayKey() { return keyOf(new Date()); }

  /* ---------------- streak math ---------------- */
  function compute(d) {
    var counts = {};
    d.sessions.forEach(function (s) { counts[s] = (counts[s] || 0) + 1; });
    var today = new Date();
    var tKey = keyOf(today), yKey = keyOf(addDays(today, -1));
    var trainedToday = !!counts[tKey];

    // current streak: consecutive days ending today, or yesterday if today is still open
    var cur = 0;
    var cursor = trainedToday ? today : (counts[yKey] ? addDays(today, -1) : null);
    while (cursor && counts[keyOf(cursor)]) { cur++; cursor = addDays(cursor, -1); }

    // best streak over all history
    var days = Object.keys(counts).sort();
    var best = 0, run = 0, prev = null;
    days.forEach(function (k) {
      if (prev && keyOf(addDays(fromKey(prev), 1)) === k) run++; else run = 1;
      if (run > best) best = run;
      prev = k;
    });
    if (cur > best) best = cur;

    // Monday-start week containing today
    var dow = (today.getDay() + 6) % 7; // 0 = Monday
    var monday = addDays(today, -dow);
    var week = [];
    for (var i = 0; i < 7; i++) {
      var dt = addDays(monday, i), k = keyOf(dt);
      week.push({ key: k, label: DOW[i], active: !!counts[k], today: k === tKey, future: i > dow, count: counts[k] || 0 });
    }

    return {
      current: cur, best: best, total: d.sessions.length,
      trainedToday: trainedToday, activeYesterday: !!counts[yKey],
      days: days, week: week
    };
  }

  /* ---------------- flame icon ---------------- */
  var FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12.6 1.6c.3 2.6-.6 4.3-2 5.9-1.6 1.8-3.6 3.5-3.6 6.6 0 1.2.3 2.2.9 3.1-.2-2.3.8-3.9 2.4-5.2.2 1.6 1 2.6 1.9 3.5.8.8 1.3 1.6 1.3 2.7 0 .6-.2 1.2-.5 1.7 2.4-.6 4-2.6 4-5.1 0-1.3-.4-2.4-1-3.4 1.9.9 3.2 2.9 3.2 5.3 0 4-3.3 6.8-7.2 6.8s-7.2-2.9-7.2-6.9c0-3.6 2.1-5.8 4-7.9 1.8-2 3.6-4 3.8-7.1z"/></svg>';

  /* ---------------- theme ----------------
   Contract shared with the first-run picker:
   <html data-theme="default|bold|classic">, localStorage "movechat.theme",
   window event "movechat:themechange". */
  var THEMES = ["default", "bold", "classic"];
  var THEME_LABEL = { default: "Kinetic", bold: "Bold", classic: "Classic" };
  var applyingTheme = false;

  function normalizeTheme(t) {
    if (t === "light") return "classic";
    if (t === "dark") return "default";
    return THEMES.indexOf(t) >= 0 ? t : null;
  }

  function applyTheme(t, opts) {
    opts = opts || {};
    var theme = normalizeTheme(t) || "default";
    document.documentElement.setAttribute("data-theme", theme);
    if (opts.save !== false) { lsSet(THEME_KEY, theme); lsSet("movechat.theme", theme); }
    syncThemeButton(theme);
    if (opts.dispatch !== false) {
      applyingTheme = true;
      try { window.dispatchEvent(new CustomEvent("kinetic:themechange", { detail: { theme: theme } })); } catch (e) {}
      try { window.dispatchEvent(new CustomEvent("movechat:themechange", { detail: { theme: theme } })); } catch (e) {}
      applyingTheme = false;
    }
    try { window.dispatchEvent(new Event("resize")); } catch (e) {}
    return theme;
  }
  function currentTheme() {
    return normalizeTheme(document.documentElement.getAttribute("data-theme")) || "default";
  }
  function nextTheme(t) {
    var i = THEMES.indexOf(normalizeTheme(t) || "default");
    return THEMES[(i + 1) % THEMES.length];
  }
  function syncThemeButton(theme) {
    var btn = document.getElementById("mcThemeToggle");
    if (!btn) return;
    var next = nextTheme(theme);
    btn.setAttribute("aria-label", "Theme: " + THEME_LABEL[theme] + ". Switch to " + THEME_LABEL[next]);
    btn.title = "Theme: " + THEME_LABEL[theme];
    btn.setAttribute("data-theme-current", theme);
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.2"/><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4z" fill="currentColor" stroke="none"/></svg>';
  }

  function onExternalTheme(e) {
    if (applyingTheme) return;
    var t = e && e.detail && e.detail.theme;
    var theme = normalizeTheme(t) || normalizeTheme(document.documentElement.getAttribute("data-theme")) || "default";
    if (document.documentElement.getAttribute("data-theme") !== theme) {
      document.documentElement.setAttribute("data-theme", theme);
    }
    syncThemeButton(theme);
    try { window.dispatchEvent(new Event("resize")); } catch (err) {}
  }
  window.addEventListener("kinetic:themechange", onExternalTheme);
  window.addEventListener("movechat:themechange", onExternalTheme);

  function brandLogo() {
    var logo = document.querySelector(".logo");
    if (logo && !logo.querySelector("img")) {
      while (logo.firstChild) logo.removeChild(logo.firstChild);
      var img = document.createElement("img");
      img.className = "mc-logo";
      img.src = "assets/kinetic-logo.png";
      img.alt = "";
      img.width = 44;
      img.height = 44;
      logo.appendChild(img);
      logo.classList.add("mc-logo-img");
    }
    var icon = document.querySelector('link[rel="icon"]');
    if (!icon) {
      icon = document.createElement("link");
      icon.rel = "icon";
      document.head.appendChild(icon);
    }
    icon.href = "assets/kinetic-favicon.png";
  }

  /* ---------------- DOM ---------------- */
  var els = {};
  var data = load();
  var lastShown = null;

  function buildHeaderControls() {
    var host = document.querySelector(".top-actions") || document.querySelector(".topbar") || document.body;
    var badge = document.createElement("button");
    badge.type = "button";
    badge.id = "streakBadge";
    badge.className = "streak-badge";
    badge.innerHTML = FLAME + '<span class="streak-badge-count">0</span><span class="streak-badge-unit">day streak</span>';
    badge.setAttribute("aria-haspopup", "dialog");
    badge.addEventListener("click", function () { openPopup(badge); });

    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = "mcThemeToggle";
    toggle.className = "mc-icon-btn";
    toggle.addEventListener("click", function () { applyTheme(nextTheme(currentTheme())); });

    host.insertBefore(badge, host.firstChild);
    host.appendChild(toggle);
    // The clip status gets long once a clip is loaded ("Demo clip · 8.0 s · ..."),
    // which pushes the header buttons onto a second row. Move it into the
    // skeleton card header where there is room. Same element + id, so app.js
    // keeps updating it.
    var status = document.getElementById("clipStatus");
    var viewerHead = document.querySelector(".viewer-card .card-head");
    if (status && viewerHead) {
      var hint = viewerHead.querySelector(".hint");
      var group = document.createElement("div");
      group.className = "mc-viewer-meta";
      viewerHead.appendChild(group);
      group.appendChild(status);
      if (hint) group.appendChild(hint);
    }
    els.badge = badge;
    els.badgeCount = badge.querySelector(".streak-badge-count");
  }

  function buildCard() {
    var card = document.createElement("section");
    card.id = "streakCard";
    card.className = "card streak-card";
    card.setAttribute("aria-label", "Training streak");
    card.innerHTML =
      '<div class="streak-layout">' +
        '<div class="streak-main">' +
          '<div class="streak-flame">' + FLAME + '</div>' +
          '<div>' +
            '<div class="streak-number"><span class="streak-current">0</span><span class="streak-unit"></span></div>' +
            '<div class="streak-caption">Current streak</div>' +
          '</div>' +
        '</div>' +
        '<div class="streak-mid">' +
          '<div class="streak-stats">' +
            '<div class="streak-stat"><b class="streak-best">0</b><span>Best streak</span></div>' +
            '<div class="streak-stat"><b class="streak-total">0</b><span>Total sessions</span></div>' +
          '</div>' +
          '<div class="streak-status" role="status"><span class="dot"></span><span class="streak-status-text"></span></div>' +
        '</div>' +
        '<div class="streak-week" aria-label="This week"></div>' +
      '</div>';

    var left = document.querySelector(".panel.left") || document.querySelector("main") || document.body;
    var metrics = document.getElementById("metricsGrid");
    if (metrics && metrics.parentNode === left) left.insertBefore(card, metrics);
    else left.appendChild(card);

    card.setAttribute("aria-haspopup", "dialog");
    card.tabIndex = 0;
    card.title = "Open streak details";
    card.addEventListener("click", function () {
      var sel = window.getSelection && window.getSelection();
      if (sel && String(sel).length) return;
      openPopup(card);
    });
    card.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPopup(card); }
    });

    els.card = card;
    els.current = card.querySelector(".streak-current");
    els.unit = card.querySelector(".streak-unit");
    els.best = card.querySelector(".streak-best");
    els.total = card.querySelector(".streak-total");
    els.status = card.querySelector(".streak-status-text");
    els.week = card.querySelector(".streak-week");
    els.number = card.querySelector(".streak-number");
  }

  function buildToast() {
    var t = document.createElement("div");
    t.id = "streakToast";
    t.className = "streak-toast";
    t.setAttribute("role", "status");
    t.setAttribute("aria-live", "polite");
    t.innerHTML = '<div class="toast-flame">' + FLAME + '</div><div><strong class="toast-title"></strong><span class="toast-sub"></span></div>';
    document.body.appendChild(t);
    els.toast = t;
  }

  var toastTimer = null;
  function showToast(title, sub) {
    if (!els.toast) return;
    els.toast.querySelector(".toast-title").textContent = title;
    els.toast.querySelector(".toast-sub").textContent = sub;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove("is-visible"); }, 4500);
  }

  function bump(el) {
    if (!el) return;
    el.classList.remove("is-bump");
    void el.offsetWidth;
    el.classList.add("is-bump");
    setTimeout(function () { el.classList.remove("is-bump"); }, 950);
  }

  function render(animate) {
    var s = compute(data);
    if (!els.card) return s;
    els.badgeCount.textContent = String(s.current);
    els.badge.classList.toggle("is-active", s.current > 0);
    els.badge.setAttribute("aria-label", "Training streak: " + s.current + (s.current === 1 ? " day" : " days") + ". Open streak details.");

    els.current.textContent = String(s.current);
    els.unit.textContent = s.current === 1 ? "day" : "days";
    els.best.textContent = String(s.best);
    els.total.textContent = String(s.total);

    els.card.classList.toggle("is-done", s.trainedToday);
    els.card.classList.toggle("is-pending", !s.trainedToday && s.current > 0);
    els.card.classList.toggle("is-cold", s.current === 0);
    if (s.trainedToday) els.status.textContent = "Trained today — streak secured";
    else if (s.current > 0) els.status.textContent = "Train today to keep your streak";
    else els.status.textContent = "Load a clip today to start a streak";

    els.week.innerHTML = s.week.map(function (d) {
      var cls = "streak-day" + (d.active ? " is-active" : "") + (d.today ? " is-today" : "") + (d.future ? " is-future" : "");
      var title = d.key + (d.active ? " · " + d.count + (d.count === 1 ? " session" : " sessions") : " · no session");
      return '<div class="' + cls + '" title="' + title + '"><div class="bar" aria-hidden="true"></div><div class="dow">' + d.label + '</div></div>';
    }).join("");

    if (animate && lastShown !== null && s.current > lastShown) {
      bump(els.badge);
      bump(els.number);
    }
    lastShown = s.current;
    return s;
  }

  /* ---------------- recording ---------------- */
  function recordSession() {
    var before = compute(data);
    data.sessions.push(todayKey());
    var after = compute(data);

    var hit = null;
    if (after.current > before.current && MILESTONES.indexOf(after.current) >= 0 && data.milestones.indexOf(after.current + "@" + todayKey()) < 0) {
      hit = after.current;
      data.milestones.push(after.current + "@" + todayKey());
    }
    save(data);
    render(true);
    if (!autoPopupShown) {
      autoPopupShown = true;
      openPopup(null);
    }
    if (hit) {
      var title = hit + "-day streak!";
      var sub = hit === 30 ? "A full month of training. Incredible." : hit === 14 ? "Two weeks straight. Keep it rolling." : hit === 7 ? "A full week of training." : "Three days in a row. Nice start.";
      if (popupOpen) pendingToast = [title, sub]; else showToast(title, sub);
    }
    return after;
  }

  /* Detect successful loads without touching app.js.
     loadRaw() always rewrites #clipStatus and re-renders #metricsGrid on success;
     failures only show #errorBanner. A person-picker change re-analyzes the same
     clip, so it is not counted as a new session. */
  function watchLoads() {
    var status = document.getElementById("clipStatus");
    var grid = document.getElementById("metricsGrid");
    var target = status || grid;
    if (!target || typeof MutationObserver === "undefined") return;
    var lastStatus = status ? status.textContent : "";
    var ignoreUntil = 0;

    document.addEventListener("change", function (e) {
      if (e.target && e.target.id === "personSel") ignoreUntil = Date.now() + 1500;
    }, true);

    var pending = false;
    function check() {
      pending = false;
      var hasMetrics = grid ? grid.querySelector(".metric") != null : true;
      var txt = status ? status.textContent : "";
      var changed = status ? txt !== lastStatus : true;
      lastStatus = txt;
      if (!hasMetrics) return;
      // (a reload of the same clip rewrites the same status text; still a session)
      if (Date.now() < ignoreUntil) return;
      recordSession();
    }
    var obs = new MutationObserver(function () {
      if (pending) return;
      pending = true;
      setTimeout(check, 60);
    });
    if (status) obs.observe(status, { childList: true, characterData: true, subtree: true });
    if (grid) obs.observe(grid, { childList: true });
  }

  /* ---------------- demo seeding ---------------- */
  function seedDemo() {
    var today = new Date();
    var sessions = [];
    // previous best run (8 days), a gap, then 4 consecutive days ending yesterday,
    // plus one extra session on one day. Today left open -> "Train today" state.
    // Loading a clip today makes it 7 -> milestone toast.
    var offsets = [18, 17, 16, 15, 14, 13, 12, 11, 6, 5, 4, 3, 3, 2, 1];
    offsets.forEach(function (o) { sessions.push(keyOf(addDays(today, -o))); });
    data = { sessions: sessions, milestones: [] };
    save(data);
    render(false);
    return compute(data);
  }

  function reset() { data = emptyData(); save(data); lastShown = null; render(false); }

  /* ======================================================================
     Streak pop-up (reference: dark widget card with week circles + progress)
     ====================================================================== */
  var WEEK_GOAL = 5;
  var DOW_LONG = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var popupOpen = false, autoPopupShown = false, pendingToast = null, lastFocus = null;
  var FLAME_GRAD_ID = "mcFlameGrad";
  var FLAME_GRAD = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><defs><linearGradient id="' + FLAME_GRAD_ID + '" x1="0" y1="1" x2="0.6" y2="0"><stop class="sm-flame-a" offset="0" stop-color="#ff3d6e"/><stop class="sm-flame-b" offset="1" stop-color="#ff7a59"/></linearGradient></defs><path fill="url(#' + FLAME_GRAD_ID + ')" d="M12.6 1.6c.3 2.6-.6 4.3-2 5.9-1.6 1.8-3.6 3.5-3.6 6.6 0 1.2.3 2.2.9 3.1-.2-2.3.8-3.9 2.4-5.2.2 1.6 1 2.6 1.9 3.5.8.8 1.3 1.6 1.3 2.7 0 .6-.2 1.2-.5 1.7 2.4-.6 4-2.6 4-5.1 0-1.3-.4-2.4-1-3.4 1.9.9 3.2 2.9 3.2 5.3 0 4-3.3 6.8-7.2 6.8s-7.2-2.9-7.2-6.9c0-3.6 2.1-5.8 4-7.9 1.8-2 3.6-4 3.8-7.1z"/></svg>';
  // Footsteps outline (two shoe prints), like the reference's top-right icon.
  var STEPS_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><g transform="rotate(-10 8 10)"><path d="M7.5 3.2c1.9 0 3 1.7 3 4 0 1.9-.6 3.2-.8 4.5-.2 1-.9 1.6-1.9 1.6h-.6c-1 0-1.7-.6-1.9-1.6-.2-1.3-.8-2.6-.8-4.5 0-2.3 1.1-4 3-4z"/><path d="M5.3 14.6h4.4c.3 1.7.1 3.6-.7 4.8-.6.9-1.9 1-2.6.2-.9-1.1-1.3-3.2-1.1-5z"/></g><g transform="rotate(10 16 14)"><path d="M16.5 6.4c1.9 0 3 1.7 3 4 0 1.9-.6 3.2-.8 4.5-.2 1-.9 1.6-1.9 1.6h-.6c-1 0-1.7-.6-1.9-1.6-.2-1.3-.8-2.6-.8-4.5 0-2.3 1.1-4 3-4z"/><path d="M14.3 17.8h4.4c.3 1.7.1 3.6-.7 4.8-.6.9-1.9 1-2.6.2-.9-1.1-1.3-3.2-1.1-5z"/></g></svg>';
  var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function buildPopup() {
    var back = document.createElement("div");
    back.id = "streakModal";
    back.className = "streak-modal";
    back.hidden = true;
    back.innerHTML =
      '<div class="streak-modal-card" role="dialog" aria-modal="true" aria-labelledby="streakModalTitle" tabindex="-1">' +
        '<button type="button" class="streak-modal-close" aria-label="Close streak details">' + CLOSE + '</button>' +
        '<div class="sm-top">' +
          '<div class="sm-flame">' + FLAME_GRAD + '</div>' +
          '<div class="sm-heading">' +
            '<div class="sm-kicker" id="streakModalTitle">Streak</div>' +
            '<div class="sm-days"><span class="sm-days-num">0</span> <span class="sm-days-unit">days</span></div>' +
          '</div>' +
          '<div class="sm-steps" aria-hidden="true">' + STEPS_ICON + '</div>' +
        '</div>' +
        '<div class="sm-divider"></div>' +
        '<div class="sm-week" role="list" aria-label="This week"></div>' +
        '<div class="sm-divider"></div>' +
        '<div class="sm-bottom">' +
          '<div class="sm-kicker">Sessions this week</div>' +
          '<div class="sm-progress-row">' +
            '<div class="sm-big"><span class="sm-week-num">0</span></div>' +
            '<div class="sm-pct">0%</div>' +
          '</div>' +
          '<div class="sm-bar" role="progressbar" aria-label="Weekly session goal" aria-valuemin="0" aria-valuemax="' + WEEK_GOAL + '"><div class="sm-bar-fill"></div></div>' +
          '<div class="sm-note"></div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(back);
    els.modal = back;
    els.modalCard = back.querySelector(".streak-modal-card");
    els.modalClose = back.querySelector(".streak-modal-close");

    back.addEventListener("mousedown", function (e) { if (e.target === back) closePopup(); });
    els.modalClose.addEventListener("click", function () { closePopup(); });
    document.addEventListener("keydown", function (e) {
      if (!popupOpen) return;
      if (e.key === "Escape") { e.preventDefault(); closePopup(); return; }
      if (e.key === "Tab") {
        var f = focusables();
        if (!f.length) { e.preventDefault(); return; }
        var first = f[0], last = f[f.length - 1], active = document.activeElement;
        if (e.shiftKey && (active === first || active === els.modalCard)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
        else if (!els.modalCard.contains(active)) { e.preventDefault(); first.focus(); }
      }
    });
  }

  function focusables() {
    return Array.prototype.slice.call(els.modalCard.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter(function (el) { return !el.disabled && el.offsetParent !== null; });
  }

  function weekSessions(s) {
    var n = 0;
    s.week.forEach(function (d) { n += d.count; });
    return n;
  }

  function fillPopup(animate) {
    var s = compute(data);
    var m = els.modal;
    m.querySelector(".sm-days-num").textContent = String(s.current);
    m.querySelector(".sm-days-unit").textContent = s.current === 1 ? "day" : "days";

    m.querySelector(".sm-week").innerHTML = s.week.map(function (d, i) {
      var cls = "sm-day" + (d.active ? " is-done" : "") + (d.today ? " is-today" : "") + (d.future ? " is-future" : "");
      var state = d.active ? "completed" : d.future ? "upcoming" : d.today ? "not yet today" : "missed";
      return '<div class="' + cls + '" role="listitem" aria-label="' + DOW_LONG[i] + ": " + state + '" style="--i:' + i + '">' +
        '<div class="sm-circle" aria-hidden="true">' + (d.active ? CHECK : "") + '</div>' +
        '<div class="sm-dow" aria-hidden="true">' + DOW_LONG[i] + '</div></div>';
    }).join("");

    var n = weekSessions(s);
    var pct = Math.round(n / WEEK_GOAL * 100);
    m.querySelector(".sm-week-num").textContent = String(n);
    m.querySelector(".sm-pct").textContent = Math.min(100, pct) + "%";
    var bar = m.querySelector(".sm-bar");
    bar.setAttribute("aria-valuenow", String(Math.min(n, WEEK_GOAL)));
    bar.setAttribute("aria-valuetext", n + " sessions this week");
    var fill = m.querySelector(".sm-bar-fill");
    var target = Math.min(100, pct);
    if (animate && !reducedMotion()) {
      fill.style.transition = "none";
      fill.style.width = "0%";
      void fill.offsetWidth;
      fill.style.transition = "";
      setTimeout(function () { fill.style.width = target + "%"; }, 260);
    } else {
      fill.style.width = target + "%";
    }
    var note = m.querySelector(".sm-note");
    if (s.trainedToday) note.textContent = "Trained today — streak secured. Best streak: " + s.best + (s.best === 1 ? " day." : " days.");
    else if (s.current > 0) note.textContent = "Train today to keep your streak. Best streak: " + s.best + (s.best === 1 ? " day." : " days.");
    else note.textContent = "Load a clip today to start a streak.";
  }

  function openPopup(trigger) {
    if (!els.modal) return;
    if (popupOpen) { fillPopup(false); return; }
    lastFocus = trigger || document.activeElement;
    popupOpen = true;
    fillPopup(true);
    els.modal.hidden = false;
    document.documentElement.classList.add("mc-modal-open");
    // restart pop-in animations
    els.modal.classList.remove("is-open");
    void els.modal.offsetWidth;
    els.modal.classList.add("is-open");
    setTimeout(function () { try { els.modalClose.focus({ preventScroll: true }); } catch (e) { els.modalClose.focus(); } }, 30);
  }

  function closePopup() {
    if (!popupOpen) return;
    popupOpen = false;
    els.modal.classList.remove("is-open");
    els.modal.classList.add("is-closing");
    document.documentElement.classList.remove("mc-modal-open");
    var done = function () { els.modal.hidden = true; els.modal.classList.remove("is-closing"); };
    if (reducedMotion()) done(); else setTimeout(done, 200);
    if (lastFocus && typeof lastFocus.focus === "function") { try { lastFocus.focus({ preventScroll: true }); } catch (e) { lastFocus.focus(); } }
    lastFocus = null;
    if (pendingToast) { var t = pendingToast; pendingToast = null; setTimeout(function () { showToast(t[0], t[1]); }, 250); }
  }

  /* ======================================================================
     Motion: scroll reveals, header state, chat scrolling, metric count-up
     ====================================================================== */
  function reducedMotion() {
    try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
  }

  function initMotion() {
    var root = document.documentElement;
    initHeaderScroll();
    initChatScroll();
    initCountUp();
    if (reducedMotion() || typeof IntersectionObserver === "undefined") { root.classList.remove("js-motion"); return; }
    root.classList.add("js-motion");

    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        reveal(en.target);
        io.unobserve(en.target);
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.08 });

    function reveal(el) {
      el.classList.add("is-revealed");
      // Drop the reveal classes after the transition so hover transforms work normally.
      var delay = parseFloat(el.style.getPropertyValue("--reveal-delay")) || 0;
      setTimeout(function () {
        el.classList.remove("mc-reveal", "is-revealed");
        el.style.removeProperty("--reveal-delay");
      }, 520 + delay);
    }

    function watch(el, delay) {
      if (!el || el.__mcSeen) return;
      el.__mcSeen = true;
      el.classList.add("mc-reveal");
      if (delay) el.style.setProperty("--reveal-delay", delay + "ms");
      io.observe(el);
    }

    function scanMetrics() {
      var grid = document.getElementById("metricsGrid");
      if (!grid) return;
      Array.prototype.forEach.call(grid.querySelectorAll(".metric"), function (el, i) { watch(el, Math.min(i, 7) * 55); });
    }

    [".viewer-card", "#streakCard", ".report-card", ".chart-card", ".chat-card", ".drop-zone", ".setup", ".progress-card"].forEach(function (sel, i) { watch(document.querySelector(sel), 0); });
    scanMetrics();
    var grid = document.getElementById("metricsGrid");
    if (grid && typeof MutationObserver !== "undefined") new MutationObserver(scanMetrics).observe(grid, { childList: true });

    // Safety net: nothing stays hidden if it is on screen and the observer missed it.
    setTimeout(function () {
      Array.prototype.forEach.call(document.querySelectorAll(".mc-reveal:not(.is-revealed)"), function (el) {
        var r = el.getBoundingClientRect();
        if (r.top < window.innerHeight && r.bottom > 0) reveal(el);
      });
    }, 1500);
    // If the page jumps past elements (anchor links, restored scroll, End key),
    // reveal anything that is already above the viewport so nothing stays hidden.
    var sweepTick = false;
    function sweepPassed() {
      sweepTick = false;
      Array.prototype.forEach.call(document.querySelectorAll(".mc-reveal:not(.is-revealed)"), function (el) {
        if (el.getBoundingClientRect().bottom < 0) { reveal(el); io.unobserve(el); }
      });
    }
    window.addEventListener("scroll", function () { if (!sweepTick) { sweepTick = true; requestAnimationFrame(sweepPassed); } }, { passive: true });

    // Keyboard users tabbing to a hidden element: reveal it.
    document.addEventListener("focusin", function (e) {
      var el = e.target.closest && e.target.closest(".mc-reveal:not(.is-revealed)");
      if (el) reveal(el);
    });
  }

  function initHeaderScroll() {
    var bar = document.querySelector(".topbar");
    if (!bar) return;
    var ticking = false;
    function update() {
      ticking = false;
      bar.classList.toggle("is-scrolled", (window.scrollY || window.pageYOffset || 0) > 8);
    }
    window.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }

  // app.js jumps the chat log to the bottom (scrollTop = scrollHeight) for new
  // messages. Animate that jump smoothly instead, without editing app.js.
  function initChatScroll() {
    var log = document.getElementById("chatLog");
    if (!log || reducedMotion()) return;
    var proto = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    if (!proto || !proto.set || !proto.get) return;
    var anim = null;
    function nativeSet(v) { proto.set.call(log, v); }
    function cancel() { if (anim) { cancelAnimationFrame(anim); anim = null; } }
    log.addEventListener("wheel", cancel, { passive: true });
    log.addEventListener("touchstart", cancel, { passive: true });
    Object.defineProperty(log, "scrollTop", {
      configurable: true,
      get: function () { return proto.get.call(log); },
      set: function (v) {
        var from = proto.get.call(log);
        var max = log.scrollHeight - log.clientHeight;
        var to = Math.max(0, Math.min(v, max));
        cancel();
        if (Math.abs(to - from) < 4 || document.hidden) { nativeSet(to); return; }
        var start = null, dur = 380;
        function step(ts) {
          if (start === null) start = ts;
          var p = Math.min(1, (ts - start) / dur);
          var e = 1 - Math.pow(1 - p, 3);
          // keep following the bottom in case content grows mid-animation
          var end = v >= max - 2 ? log.scrollHeight - log.clientHeight : to;
          nativeSet(from + (end - from) * e);
          if (p < 1) anim = requestAnimationFrame(step); else anim = null;
        }
        anim = requestAnimationFrame(step);
      }
    });
  }

  // Count metric numbers up when they appear or change.
  function initCountUp() {
    var grid = document.getElementById("metricsGrid");
    if (!grid || typeof MutationObserver === "undefined") return;
    var prev = {};
    function run() {
      var reduce = reducedMotion();
      Array.prototype.forEach.call(grid.querySelectorAll(".metric"), function (card) {
        var labelEl = card.querySelector(".label"), valEl = card.querySelector(".value");
        if (!labelEl || !valEl) return;
        var node = valEl.firstChild;
        if (!node || node.nodeType !== 3) return;
        var raw = node.nodeValue.trim();
        var m = raw.match(/^([+−-]?)(\d+(?:\.\d+)?)$/);
        var label = labelEl.textContent;
        if (!m) { prev[label] = null; return; }
        var target = parseFloat(m[2]), decimals = (m[2].split(".")[1] || "").length, sign = m[1];
        var from = typeof prev[label] === "number" ? prev[label] : 0;
        prev[label] = target;
        if (reduce || from === target) return;
        var start = null, dur = 650;
        function fmt(v) { return sign + v.toFixed(decimals); }
        node.nodeValue = fmt(from);
        function step(ts) {
          if (start === null) start = ts;
          var p = Math.min(1, (ts - start) / dur);
          var e = 1 - Math.pow(1 - p, 3);
          node.nodeValue = fmt(from + (target - from) * e);
          if (p < 1) requestAnimationFrame(step); else node.nodeValue = raw;
        }
        requestAnimationFrame(step);
      });
    }
    new MutationObserver(function () { run(); }).observe(grid, { childList: true });
    if (grid.querySelector(".metric")) run();
  }

  /* ---------------- init ---------------- */
  function init() {
    var saved = lsGet(THEME_KEY);
    var urlTheme = null;
    try { urlTheme = new URLSearchParams(window.location.search).get("theme"); } catch (e) {}
    buildHeaderControls();
    buildCard();
    buildToast();
    var initial = normalizeTheme(urlTheme) || normalizeTheme(lsGet("kinetic.theme")) || normalizeTheme(saved) || normalizeTheme(lsGet("movechat.theme")) || normalizeTheme(document.documentElement.getAttribute("data-theme")) || "default";
    applyTheme(initial);
    brandLogo();

    var demo = false;
    try { demo = /(^|[?&])streakdemo=1(&|$)/.test(window.location.search); } catch (e) {}
    if (demo) seedDemo(); else render(false);

    watchLoads();
    buildPopup();
    initMotion();

    // Day rollover while the tab stays open
    setInterval(function () { render(false); }, 60 * 1000);
  }

  window.Streak = {
    recordSession: recordSession,
    getState: function () { return compute(data); },
    reset: reset,
    seedDemo: seedDemo,
    openPopup: function () { openPopup(null); },
    closePopup: function () { closePopup(); },
    setTheme: applyTheme,
    getTheme: currentTheme
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
