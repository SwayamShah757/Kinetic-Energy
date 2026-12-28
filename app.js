/* app.js — UI wiring: video upload, analysis progress, synced replay, report, metrics, chart, coach chat. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var MAX_SECONDS = 60;
  var state = {
    pose: null, metrics: null, report: null, coach: null,
    frame: 0, playing: false, speed: 1, lastTick: 0, accum: 0,
    yaw: -0.45, pitch: 0.12,
    highlight: null, highlightUntil: 0,
    chart: "pelvisHeight",
    history: [],
    raw: null, label: "", personIndex: 0,
    file: null, previewUrl: null, fileDuration: null,
    videoUrl: null, offset: 0, hasVideo: false,
    online: false, busy: false,
    ageGroup: null, safetyCollapsed: false
  };

  // SMPL-style bones by joint name.
  var BONES = [
    ["pelvis", "left_hip"], ["pelvis", "right_hip"], ["pelvis", "spine1"],
    ["left_hip", "left_knee"], ["left_knee", "left_ankle"], ["left_ankle", "left_foot"],
    ["right_hip", "right_knee"], ["right_knee", "right_ankle"], ["right_ankle", "right_foot"],
    ["spine1", "spine2"], ["spine2", "spine3"], ["spine3", "neck"], ["neck", "head"],
    ["neck", "left_collar"], ["left_collar", "left_shoulder"], ["left_shoulder", "left_elbow"],
    ["left_elbow", "left_wrist"], ["left_wrist", "left_hand"],
    ["neck", "right_collar"], ["right_collar", "right_shoulder"], ["right_shoulder", "right_elbow"],
    ["right_elbow", "right_wrist"], ["right_wrist", "right_hand"]
  ];

  function fmt(v, d) { return v == null || !isFinite(v) ? "–" : Number(v).toFixed(d == null ? 1 : d); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function showError(msg) { var b = $("errorBanner"); b.textContent = msg; b.hidden = false; }
  function clearError() { $("errorBanner").hidden = true; }

  function showView(name) {
    $("landing").hidden = name !== "landing";
    $("progressView").hidden = name !== "progress";
    $("results").hidden = name !== "results";
    $("newClipBtn").hidden = name !== "results";
    if (name !== "results") { $("personWrap").hidden = true; setPlaying(false); }
  }

  /* ---------------- Server check ---------------- */
  function checkServer() {
    if (location.protocol === "file:") {
      setOnline(false);
      // Opened by double-clicking index.html: if the server is running, jump to it.
      return fetch("http://127.0.0.1:8000/api/health", { mode: "no-cors", cache: "no-store" })
        .then(function () { location.href = "http://127.0.0.1:8000/"; return true; })
        .catch(function () { return false; });
    }
    return fetch("/api/health", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (h) {
        setOnline(!!(h && h.ok));
        if (h && h.ok && !h.pose3d_found) showError("Kinetic can't find the FencingAI script. Check POSE3D_PATH at the top of server.py.");
        return state.online;
      })
      .catch(function () { setOnline(false); return false; });
  }
  function setOnline(on) {
    state.online = on;
    $("offlineBanner").hidden = on;
    $("analyzeBtn").disabled = !on;
    $("analyzeBtn").title = on ? "" : "Double-click start.command to run Kinetic";
    $("analyzeBtn").textContent = on ? "Analyze" : "Start Kinetic first (double-click start.command)";
  }

  /* ---------------- Video selection ---------------- */
  var preview = $("preview");
  function chooseFile(file) {
    if (!file) return;
    if (state.busy) return;
    if (!/\.(mp4|mov|webm)$/i.test(file.name)) { showError("Please choose an .mp4 or .mov video."); return; }
    if (file.size > 200 * 1024 * 1024) { showError("That video is over 200 MB. Trim or compress it first."); return; }
    clearError();
    showView("landing");
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.file = file; state.fileDuration = null; state.jobId = null;
    state.previewUrl = URL.createObjectURL(file);
    preview.src = state.previewUrl;
    $("fileName").textContent = file.name;
    $("fileInfo").textContent = (file.size / 1048576).toFixed(1) + " MB";
    $("trimStart").value = ""; $("trimEnd").value = "";
    $("dropZone").hidden = true; $("setup").hidden = false;
    updateTrim();
  }
  preview.addEventListener("loadedmetadata", function () {
    if (isFinite(preview.duration)) {
      state.fileDuration = preview.duration;
      $("fileInfo").textContent = preview.duration.toFixed(1) + " s · " + preview.videoWidth + "×" + preview.videoHeight + " · " + (state.file.size / 1048576).toFixed(1) + " MB";
    }
    updateTrim();
  });
  preview.addEventListener("error", function () {
    if (state.file) $("fileInfo").textContent = "This browser can't preview the file, but it can still be analyzed.";
  });

  function trimValues() {
    var s = $("trimStart").value === "" ? null : +$("trimStart").value;
    var e = $("trimEnd").value === "" ? null : +$("trimEnd").value;
    return { start: s, end: e };
  }
  function updateTrim() {
    var tv = trimValues(), d = state.fileDuration;
    var start = tv.start || 0;
    var end = tv.end != null ? tv.end : d;
    var notice = "";
    if (tv.end != null && tv.end <= start) notice = "The end time must be after the start time.";
    else if (d && start >= d) notice = "The start time is past the end of the video.";
    else if (end != null && end - start > MAX_SECONDS) {
      notice = "FencingAI analyzes up to 60 seconds at a time, so only " + start + "–" + (start + MAX_SECONDS) + " s will be analyzed.";
      end = start + MAX_SECONDS;
    }
    $("trimNotice").textContent = notice; $("trimNotice").hidden = !notice;
    var secs = end != null ? Math.max(0, end - start) : null;
    $("costHint").textContent = secs ? "Analyzing " + secs.toFixed(1) + " s with the FencingAI model (about " + Math.ceil(secs * 5) + " credits at 30 fps)." : "";
  }
  ["trimStart", "trimEnd"].forEach(function (id) {
    $(id).addEventListener("input", function () {
      updateTrim();
      var v = +$(id).value;
      if ($(id).value !== "" && isFinite(v) && preview.readyState > 0) preview.currentTime = v;
    });
  });

  /* ---------------- Analysis ---------------- */
  var FRIENDLY = {
    400: "FencingAI couldn't use this video or these settings. Try a shorter trim or a different clip.",
    401: "The FencingAI API key was rejected. Check the key in the starter folder's .env file.",
    402: "You're out of FencingAI movement credits. Try a shorter trim or a lower frame rate.",
    429: "FencingAI is already running a job for this key. Wait for it to finish, then try again.",
    503: "FencingAI is busy or temporarily unavailable. Wait a moment and try again."
  };

  function setProgress(title, text, pct) {
    $("progressTitle").textContent = title;
    $("progressText").textContent = text;
    var bar = $("progressBar");
    bar.classList.toggle("indeterminate", pct == null);
    bar.style.width = (pct == null ? 30 : Math.max(3, pct)) + "%";
  }
  function progressFail(msg) {
    state.busy = false;
    $("spinner").hidden = true;
    setProgress("Couldn't analyze this video", msg, 0);
    $("retryBtn").hidden = false;
  }

  function upload(form) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/analyze");
      xhr.upload.onprogress = function (e) { if (e.lengthComputable) setProgress("Uploading your video", Math.round(e.loaded / e.total * 100) + "% uploaded", e.loaded / e.total * 100); };
      xhr.onload = function () {
        var data = {};
        try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300 && data.job_id) resolve(data);
        else reject(new Error(data.error || FRIENDLY[xhr.status] || "Upload failed (" + xhr.status + ")."));
      };
      xhr.onerror = function () { setOnline(false); reject(new Error("Lost connection to Kinetic. Double-click start.command to run Kinetic.")); };
      xhr.send(form);
    });
  }

  async function analyze() {
    if (!state.file || state.busy) return;
    if (!state.online && !(await checkServer())) { showError("Double-click start.command to run Kinetic."); return; }
    var tv = trimValues();
    if (tv.end != null && tv.end <= (tv.start || 0)) { showError("The end time must be after the start time."); return; }
    clearError();
    preview.pause();
    var form = new FormData();
    form.append("video", state.file, state.file.name);
    if (tv.start) form.append("start", tv.start);
    if (tv.end != null) form.append("end", tv.end);
    form.append("fps", $("fpsSel").value);
    if ($("staticCam").checked) form.append("static_cam", "true");
    if (state.fileDuration) form.append("duration", state.fileDuration.toFixed(2));

    state.busy = true;
    showView("progress");
    $("spinner").hidden = false; $("retryBtn").hidden = true;
    $("progressNotice").hidden = true; $("progressMeta").textContent = ""; $("progressLog").textContent = "";
    setProgress("Uploading your video", "Starting…", 0);
    var label = state.file.name;
    try {
      var job = await upload(form);
      state.jobId = job.job_id;
      if (job.notice) { $("progressNotice").textContent = job.notice; $("progressNotice").hidden = false; }
      setProgress("Analyzing your video", "Waiting in line…", null);
      var misses = 0;
      while (true) {
        await new Promise(function (r) { setTimeout(r, 1000); });
        var st;
        try {
          var res = await fetch("/api/jobs/" + job.job_id, { cache: "no-store" });
          st = await res.json();
          if (!res.ok) throw new Error(st.error || "HTTP " + res.status);
          misses = 0;
        } catch (e) {
          if (++misses > 5) throw new Error("Lost track of the analysis. Is Kinetic still running?");
          continue;
        }
        $("progressLog").textContent = (st.log || []).join("\n");
        $("progressMeta").textContent = Math.round(st.elapsed_s || 0) + " s elapsed · FencingAI usually takes about twice the clip length";
        if (st.status === "error") {
          var msg = st.error || FRIENDLY[st.error_code] || "Something went wrong.";
          progressFail(msg);
          return;
        }
        if (st.status === "done") {
          setProgress("Building your report", "Crunching the numbers…", 100);
          var r2 = await fetch("/api/jobs/" + job.job_id + "/result", { cache: "no-store" });
          if (!r2.ok) throw new Error("Couldn't load the movement data.");
          var raw = await r2.json();
          state.busy = false;
          state.videoUrl = st.video_url || job.video_url;
          state.offset = st.start || (raw && raw.options && +raw.options.start) || 0;
          loadRaw(raw, label);
          return;
        }
        setProgress(st.status === "queued" ? "Queued" : "Analyzing your video", st.progress || "Working…", st.percent ? st.percent : null);
      }
    } catch (e) {
      progressFail(e && e.message ? e.message : String(e));
    }
  }

  /* ---------------- Loading results ---------------- */
  var video = $("video");

  function loadRaw(raw, label, personIndex) {
    try {
      var pose = PoseKit.parse(raw, personIndex || 0);
      var metrics = MetricsKit.compute(pose);
      state.pose = pose; state.metrics = metrics;
      state.coach = ChatKit.createCoach(metrics, pose, null, { ageGroup: state.ageGroup });
      state.report = state.coach.getReport();
      state.raw = raw; state.label = label; state.personIndex = pose.people ? pose.people.index : 0;
      state.frame = 0; state.playing = false; state.highlight = null;
      state.history = [];
      clearError();
      showView("results");
      setupVideo(pose);
      $("playBtn").disabled = false;
      $("scrub").disabled = false;
      $("scrub").max = pose.frameCount - 1;
      $("scrub").value = 0;
      $("chatInput").disabled = false;
      $("sendBtn").disabled = false;
      updatePersonPicker(pose);
      var who = pose.people && pose.people.count > 1 ? " · person " + pose.people.number + " of " + pose.people.count : "";
      $("clipStatus").textContent = label + who + " · " + pose.duration.toFixed(1) + " s · " + fmt(pose.fps, 0) + " fps";
      state.chart = metrics.movement === "run" || metrics.movement === "footwork" ? "alongSpeed" : metrics.movement === "squat" ? "knee" : "pelvisHeight";
      $("chartSel").value = state.chart;
      renderMetrics();
      renderReport();
      resetChat();
      setPlaying(false);
      seekFrame(0);
      window.dispatchEvent(new CustomEvent("kinetic:clip"));
      if (pose.info.warnings.length) console.info("Pose warnings:", pose.info.warnings);
    } catch (e) {
      showError("Couldn't read the movement data for " + label + ": " + (e && e.message ? e.message : e));
      if (window.console) console.error(e);
      if (!$("progressView").hidden) progressFail("The movement data couldn't be read.");
    }
  }

  function setupVideo(pose) {
    var has2d = !!pose.joints2d;
    state.hasVideo = !!state.videoUrl;
    if (state.hasVideo) {
      if (video.getAttribute("src") !== state.videoUrl) video.src = state.videoUrl;
      video.hidden = false;
      $("videoLabel").textContent = "Your video";
    } else {
      video.removeAttribute("src"); video.load();
      video.hidden = true;
      $("videoLabel").textContent = "Camera view (example data)";
    }
    var show = state.hasVideo || has2d;
    $("videoWrap").hidden = !show;
    $("replayGrid").classList.toggle("single", !show);
    $("overlayToggle").parentNode.hidden = !(state.hasVideo && has2d);
  }
  video.addEventListener("error", function () {
    if (!state.videoUrl || !video.getAttribute("src")) return;
    state.hasVideo = false; video.hidden = true;
    $("videoLabel").textContent = "Camera view (video can't play in this browser)";
    drawOverlay();
  });
  video.addEventListener("loadedmetadata", function () { syncVideo(); drawOverlay(); });

  function updatePersonPicker(pose) {
    var wrap = $("personWrap"), sel = $("personSel");
    if (pose.people && pose.people.count > 1) {
      sel.innerHTML = pose.people.list.map(function (p) { return '<option value="' + p.index + '">' + esc(p.label) + "</option>"; }).join("");
      sel.value = String(pose.people.index);
      wrap.hidden = false;
    } else wrap.hidden = true;
  }

  function loadExample() {
    if (state.busy) return;
    state.videoUrl = null; state.offset = 0; state.jobId = null;
    if (window.EXAMPLE_POSE) { loadRaw(window.EXAMPLE_POSE, "Example clip"); return; }
    fetch("sample/example_result.pose.json").then(function (r) { return r.json(); })
      .then(function (d) { loadRaw(d, "Example clip"); })
      .catch(function () { showError("Example data not found."); });
  }

  // One-click samples: real clips with movement data computed ahead of time (no credits used).
  // credit: [Wikimedia Commons file, author, license]
  var SAMPLES = {
    fencing: { name: "Fencing", credit: ["Coupe du Monde juniors Dourdan - 10.webm", "Shev123", "CC0"] },
    sprint: { name: "Sprint", credit: ["Triple jump Athletissima 2012.ogv", "Fanny Schertzer", "CC BY 3.0"] },
    vertical_jump: { name: "Vertical jump", credit: ["Conditional Drill- Tuck Jump.webm", "Army Combat Fitness Test", "Public domain"] },
    pitching: { name: "Pitching", credit: ["Kyle Harrison vs. Rockies 2023.mpg", "HRVdriveblue4449", "CC BY 4.0"] },
    batting: { name: "Batting", credit: ["Wetherholt homerun and first hit.webm.360p.webm", "Johnmaxmena2", "CC0"] },
    soccer: { name: "Soccer", credit: ["Boykickingball-slowmotion-tokyo-20160423.webm", "Nesnad", "CC BY 4.0"] },
    squat: { name: "Squat", credit: ["Squat - exercise demonstration video.webm", "FitnessScape", "CC BY 3.0"] }
  };
  function sampleSport() {
    var sel = $("sampleSport");
    return sel && SAMPLES[sel.value] ? sel.value : "fencing";
  }
  function loadSample(sport) {
    if (state.busy) return;
    var id = typeof sport === "string" && SAMPLES[sport] ? sport : sampleSport();
    var label = SAMPLES[id].name + " sample", base = "sample/" + id + "_sample";
    state.busy = true;
    fetch(base + ".pose.json?v=5").then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        state.busy = false;
        state.videoUrl = base + ".mp4?v=5"; state.offset = 0; state.jobId = null;
        if (window.Kinetic && window.Kinetic.chooseSport) window.Kinetic.chooseSport(id);
        loadRaw(d, label);
        if (state.hasVideo) $("videoLabel").textContent = label;
        setPlaying(true);
      })
      .catch(function () { state.busy = false; showError("The " + label.toLowerCase() + " couldn't load. Double-click start.command to run Kinetic."); });
  }
  function showSampleChoice(id) {
    var sel = $("sampleSport"), btn = $("sampleBtn"), cr = $("sampleCredit");
    if (!sel || !SAMPLES[id]) return;
    sel.value = id;
    btn.textContent = "▶ Try a " + SAMPLES[id].name.toLowerCase() + " sample";
    var c = SAMPLES[id].credit, link = document.createElement("a");
    link.href = "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(c[0].replace(/ /g, "_"));
    link.target = "_blank"; link.rel = "noopener"; link.textContent = c[1];
    cr.textContent = "Real clip, ready instantly · uses no credits · Video: ";
    cr.appendChild(link);
    cr.appendChild(document.createTextNode(" (" + c[2] + ", edited)"));
  }

  /* ---------------- Skeleton viewer ---------------- */
  var viewer = $("viewer");
  var vctx = viewer.getContext("2d");

  function fitCanvas(canvas) {
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return dpr;
  }

  function project(p, cx, cy, scale) {
    var cy_ = Math.cos(state.yaw), sy = Math.sin(state.yaw);
    var x1 = p[0] * cy_ + p[2] * sy;
    var z1 = -p[0] * sy + p[2] * cy_;
    var cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    var y2 = p[1] * cp - z1 * sp;
    var z2 = p[1] * sp + z1 * cp;
    return { x: cx + x1 * scale, y: cy - y2 * scale, z: z2 };
  }

  function finP(p) { return !!p && isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2]); }

  function sideColor(name) {
    if (/^left_/.test(name)) return "#35d6ff";
    if (/^right_/.test(name)) return "#ff7a59";
    return "#e6edf5";
  }

  function drawViewer() {
    var dpr = fitCanvas(viewer);
    var W = viewer.width, H = viewer.height;
    var ctx = vctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#0e1622"); g.addColorStop(1, "#0a0f17");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    if (!state.pose) return;

    var pose = state.pose, m = state.metrics;
    var fr = pose.frames[state.frame];
    var scale = H / 2.6;
    var cx = W / 2, cy = H * 0.86;

    // Follow horizontal motion so the athlete stays centered
    var px = fr[pose.index.pelvis != null ? pose.index.pelvis : 0];
    if (!finP(px)) { px = fr.filter(finP)[0] || [0, 0, 0]; }
    var offX = px[0], offZ = px[2];
    var groundY = isFinite(m.ground) ? m.ground : 0;
    function P(p) { return project([p[0] - offX, p[1] - groundY, p[2] - offZ], cx, cy, scale); }

    // Ground grid
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = "rgba(120, 150, 190, 0.16)";
    for (var i = -4; i <= 4; i++) {
      var a = P([offX + i * 0.4, groundY, offZ - 1.6]), b = P([offX + i * 0.4, groundY, offZ + 1.6]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      var c = P([offX - 1.6, groundY, offZ + i * 0.4]), d = P([offX + 1.6, groundY, offZ + i * 0.4]);
      ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
    }

    // Standing pelvis baseline marker
    if (isFinite(m.standingPelvis)) {
    var base = P([offX - 0.9, m.standingPelvis, offZ]);
    var base2 = P([offX + 0.9, m.standingPelvis, offZ]);
    ctx.setLineDash([6 * dpr, 6 * dpr]);
    ctx.strokeStyle = "rgba(198, 255, 61, 0.35)";
    ctx.beginPath(); ctx.moveTo(base.x, base.y); ctx.lineTo(base2.x, base2.y); ctx.stroke();
    ctx.setLineDash([]);
    }

    // Shadow under pelvis
    var sh = P([px[0], groundY, px[2]]);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath(); ctx.ellipse(sh.x, sh.y, 0.28 * scale, 0.08 * scale, 0, 0, Math.PI * 2); ctx.fill();

    var idx = pose.index;
    var highlight = state.highlight && performance.now() < state.highlightUntil ? state.highlight : null;

    // Bones, sorted by depth
    var bones = [];
    (pose.skeleton || BONES).forEach(function (bn) {
      if (idx[bn[0]] == null || idx[bn[1]] == null) return;
      if (!finP(fr[idx[bn[0]]]) || !finP(fr[idx[bn[1]]])) return;
      var p1 = P(fr[idx[bn[0]]]), p2 = P(fr[idx[bn[1]]]);
      bones.push({ a: bn[0], b: bn[1], p1: p1, p2: p2, z: (p1.z + p2.z) / 2 });
    });
    if (!bones.length) {
      // unknown skeleton: connect each joint to the previous one
      for (var k = 1; k < fr.length; k++) {
        if (!finP(fr[k - 1]) || !finP(fr[k])) return;
        var q1 = P(fr[k - 1]), q2 = P(fr[k]);
        bones.push({ a: "", b: "", p1: q1, p2: q2, z: (q1.z + q2.z) / 2 });
      }
    }
    bones.sort(function (u, v) { return u.z - v.z; });
    bones.forEach(function (bn) {
      var col = "#dfe7f0";
      var la = /^left_/.test(bn.a) || /^left_/.test(bn.b), ra = /^right_/.test(bn.a) || /^right_/.test(bn.b);
      if (la && !ra) col = "#35d6ff"; else if (ra && !la) col = "#ff7a59";
      var hot = highlight && (highlight.indexOf(bn.a) >= 0 || highlight.indexOf(bn.b) >= 0);
      ctx.strokeStyle = hot ? "#c6ff3d" : col;
      ctx.lineWidth = (hot ? 7 : 4.5) * dpr;
      ctx.lineCap = "round";
      ctx.globalAlpha = 0.55 + 0.45 * Math.max(0, Math.min(1, (bn.z + 1) / 2));
      ctx.beginPath(); ctx.moveTo(bn.p1.x, bn.p1.y); ctx.lineTo(bn.p2.x, bn.p2.y); ctx.stroke();
    });
    ctx.globalAlpha = 1;

    // Joints
    pose.jointNames.forEach(function (name, j) {
      if (!finP(fr[j])) return;
      var p = P(fr[j]);
      var hot = highlight && highlight.indexOf(name) >= 0;
      ctx.beginPath();
      ctx.fillStyle = hot ? "#c6ff3d" : sideColor(name);
      ctx.arc(p.x, p.y, (hot ? 8 : 4.5) * dpr, 0, Math.PI * 2);
      ctx.fill();
      if (hot) {
        ctx.strokeStyle = "rgba(198,255,61,0.5)"; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.arc(p.x, p.y, 13 * dpr, 0, Math.PI * 2); ctx.stroke();
      }
    });

    // Head circle
    if (idx.head != null && idx.neck != null && finP(fr[idx.head])) {
      var hp = P(fr[idx.head]);
      ctx.strokeStyle = "#e6edf5"; ctx.lineWidth = 3 * dpr;
      ctx.beginPath(); ctx.arc(hp.x, hp.y, 0.09 * scale, 0, Math.PI * 2); ctx.stroke();
    }

    // HUD
    ctx.fillStyle = "rgba(238,243,248,0.85)";
    ctx.font = 600 + " " + 14 * dpr + "px system-ui, sans-serif";
    ctx.fillText("3D view", 14 * dpr, 24 * dpr);
    var airborne = m.jumps.some(function (j) { return state.frame > j.takeoffFrame && state.frame < j.landingFrame; });
    if (airborne) {
      ctx.fillStyle = "#c6ff3d";
      ctx.fillText("AIRBORNE", 14 * dpr, 46 * dpr);
    }
    // legend
    ctx.font = 500 + " " + 12 * dpr + "px system-ui, sans-serif";
    ctx.fillStyle = "#35d6ff"; ctx.fillText("● left", W - 110 * dpr, 24 * dpr);
    ctx.fillStyle = "#ff7a59"; ctx.fillText("● right", W - 60 * dpr, 24 * dpr);
    ctx.fillStyle = "rgba(198,255,61,0.7)"; ctx.fillText("– – standing hip height", 14 * dpr, H - 14 * dpr);
  }

  /* ---------------- Chart ---------------- */
  var chart = $("chart");
  var cctx = chart.getContext("2d");

  function chartSeries() {
    var s = state.metrics.series;
    switch (state.chart) {
      case "knee": return { lines: [{ data: s.kneeLeft, color: "#35d6ff", name: "Left knee" }, { data: s.kneeRight, color: "#ff7a59", name: "Right knee" }], unit: "°", scale: 1 };
      case "valgus": return { lines: [{ data: s.valgusLeft && s.valgusLeft.map(function (v) { return Math.max(0, v); }), color: "#35d6ff", name: "Left knee" }, { data: s.valgusRight && s.valgusRight.map(function (v) { return Math.max(0, v); }), color: "#ff7a59", name: "Right knee" }], unit: " cm", scale: 100 };
      case "handSpeed": return { lines: [{ data: s.handSpeedLeft, color: "#35d6ff", name: "Left hand" }, { data: s.handSpeedRight, color: "#ff7a59", name: "Right hand" }], unit: " m/s", scale: 1 };
      case "alongSpeed": return { lines: [{ data: s.alongSpeed, color: "#c6ff3d", name: "Speed (+ forward, − back)" }], unit: " m/s", scale: 1 };
      case "footClearance": return { lines: [{ data: s.footClearance, color: "#c6ff3d", name: "Feet" }], unit: " cm", scale: 100 };
      default: return { lines: [{ data: s.pelvisHeight, color: "#c6ff3d", name: "Pelvis" }], unit: " cm", scale: 100, baseline: state.metrics.standingPelvis };
    }
  }

  function drawChart() {
    var dpr = fitCanvas(chart);
    var W = chart.width, H = chart.height;
    var ctx = cctx;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#0c121b"; ctx.fillRect(0, 0, W, H);
    if (!state.metrics) return;
    var m = state.metrics, pose = state.pose;
    var cs = chartSeries();
    var lines = cs.lines.filter(function (l) { return l.data; });
    if (!lines.length) return;
    var padL = 52 * dpr, padR = 14 * dpr, padT = 22 * dpr, padB = 26 * dpr;
    var vals = [];
    lines.forEach(function (l) { l.data.forEach(function (v) { if (isFinite(v)) vals.push(v * cs.scale); }); });
    if (!vals.length) return;
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (cs.baseline != null) lo = Math.min(lo, cs.baseline * cs.scale);
    var span = hi - lo || 1;
    lo -= span * 0.1; hi += span * 0.12;
    var N = pose.frameCount;
    function X(i) { return padL + (W - padL - padR) * (N > 1 ? i / (N - 1) : 0); }
    function Y(v) { return padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo)); }

    // grid + y labels
    ctx.font = 500 + " " + 11 * dpr + "px system-ui, sans-serif";
    ctx.fillStyle = "#8fa1b8"; ctx.strokeStyle = "rgba(120,150,190,0.14)"; ctx.lineWidth = 1 * dpr;
    for (var g = 0; g <= 4; g++) {
      var v = lo + (hi - lo) * g / 4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(v.toFixed(cs.unit === " m/s" ? 1 : 0), padL - 6 * dpr, y + 4 * dpr);
    }
    // x labels (seconds)
    ctx.textAlign = "center";
    var dur = m.duration;
    var step = dur > 30 ? 5 : dur > 12 ? 2 : 1;
    for (var tsec = 0; tsec <= dur + 1e-6; tsec += step) {
      var xi = X(Math.min(N - 1, tsec * pose.fps));
      ctx.fillText(tsec + "s", xi, H - 8 * dpr);
    }

    // jump shading
    m.jumps.forEach(function (j) {
      ctx.fillStyle = "rgba(198,255,61,0.07)";
      ctx.fillRect(X(j.takeoffFrame), padT, X(j.landingFrame) - X(j.takeoffFrame), H - padT - padB);
    });

    if (cs.baseline != null) {
      ctx.setLineDash([5 * dpr, 5 * dpr]); ctx.strokeStyle = "rgba(198,255,61,0.4)";
      var yb = Y(cs.baseline * cs.scale);
      ctx.beginPath(); ctx.moveTo(padL, yb); ctx.lineTo(W - padR, yb); ctx.stroke();
      ctx.setLineDash([]);
    }

    lines.forEach(function (l) {
      ctx.strokeStyle = l.color; ctx.lineWidth = 2.2 * dpr; ctx.lineJoin = "round";
      ctx.beginPath();
      var pen = false;
      for (var i = 0; i < N; i++) {
        if (!isFinite(l.data[i])) { pen = false; continue; }
        var x = X(i), y = Y(l.data[i] * cs.scale);
        if (!pen) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        pen = true;
      }
      ctx.stroke();
    });

    // legend
    ctx.textAlign = "left";
    var lx = padL + 6 * dpr;
    lines.forEach(function (l) {
      ctx.fillStyle = l.color; ctx.fillText("● " + l.name, lx, 14 * dpr);
      lx += ctx.measureText("● " + l.name).width + 14 * dpr;
    });

    // playhead
    var xp = X(state.frame);
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath(); ctx.moveTo(xp, padT); ctx.lineTo(xp, H - padB); ctx.stroke();
    lines.forEach(function (l) {
      if (!isFinite(l.data[state.frame])) return;
      ctx.fillStyle = l.color;
      ctx.beginPath(); ctx.arc(xp, Y(l.data[state.frame] * cs.scale), 4 * dpr, 0, Math.PI * 2); ctx.fill();
    });
  }

  /* ---------------- Video overlay ---------------- */
  var overlay = $("overlay");
  var octx = overlay.getContext("2d");

  function drawOverlay() {
    if ($("videoWrap").hidden) return;
    fitCanvas(overlay);
    var W = overlay.width, H = overlay.height, ctx = octx;
    ctx.clearRect(0, 0, W, H);
    var pose = state.pose;
    if (!pose || !pose.joints2d) return;
    if (state.hasVideo && !$("overlayToggle").checked) return;
    var pts = pose.joints2d[state.frame];
    if (!pts) return;
    var vw = pose.video.width || video.videoWidth || 1280, vh = pose.video.height || video.videoHeight || 720;
    // Match object-fit: contain.
    var dw = state.hasVideo && video.videoWidth ? video.videoWidth : vw, dh = state.hasVideo && video.videoHeight ? video.videoHeight : vh;
    var k = Math.min(W / dw, H / dh);
    var ox = (W - dw * k) / 2, oy = (H - dh * k) / 2;
    var sx = dw * k / vw, sy = dh * k / vh;
    var dpr = window.devicePixelRatio || 1;
    function X(p) { return ox + p[0] * sx; }
    function Y(p) { return oy + p[1] * sy; }
    var idx = pose.index;
    var hl = state.highlight && performance.now() < state.highlightUntil ? state.highlight : null;
    ctx.lineCap = "round";
    (pose.skeleton || BONES).forEach(function (bn) {
      var a = pts[idx[bn[0]]], b = pts[idx[bn[1]]];
      if (!a || !b) return;
      var hot = hl && (hl.indexOf(bn[0]) >= 0 || hl.indexOf(bn[1]) >= 0);
      var col = sideColor(/^left_|^right_/.test(bn[1]) ? bn[1] : bn[0]);
      ctx.strokeStyle = hot ? "#c6ff3d" : col;
      ctx.lineWidth = (hot ? 5 : 3) * dpr;
      ctx.beginPath(); ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); ctx.stroke();
    });
    pose.jointNames.forEach(function (n, j) {
      var p = pts[j];
      if (!p) return;
      var hot = hl && hl.indexOf(n) >= 0;
      ctx.fillStyle = hot ? "#c6ff3d" : sideColor(n);
      ctx.beginPath(); ctx.arc(X(p), Y(p), (hot ? 6 : 3) * dpr, 0, Math.PI * 2); ctx.fill();
    });
  }

  /* ---------------- Metrics cards ---------------- */
  function card(label, value, unit, sub, cls, seek, joints, chartKey) {
    return '<div class="metric ' + (cls || "") + '" data-seek="' + (seek == null || !isFinite(seek) ? "" : seek) + '" data-joints="' + esc((joints || []).join(",")) + '" data-chart="' + (chartKey || "") + '">' +
      '<div class="label">' + esc(label) + '</div>' +
      '<div class="value">' + value + (unit ? "<small>" + esc(unit) + "</small>" : "") + "</div>" +
      '<div class="sub">' + esc(sub || "") + "</div></div>";
  }

  function renderMetrics() {
    var m = state.metrics, g = m.gait, h = m.horizontal;
    var html = "";
    if (m.movement === "jump") {
      var b = m.bestJump;
      html += card("Best jump", fmt(b.pelvisRiseCm), "cm", "Rep " + b.index + " · at " + fmt(b.apexTime) + " s", "accent", b.apexTime, ["pelvis", "left_foot", "right_foot"], "pelvisHeight");
      html += card("Flight time", fmt(b.flightTime, 2), "s", m.jumpCount + " jump" + (m.jumpCount === 1 ? "" : "s") + " · " + m.jumps.map(function (j) { return fmt(j.pelvisRiseCm, 0); }).join(" / ") + " cm", "", b.takeoffTime, ["left_foot", "right_foot"], "footClearance");
    } else if (m.movement === "run" || m.movement === "footwork") {
      html += card("Top speed", fmt(g.peakSpeed, 2), "m/s", "along your line · at " + fmt(g.peakTime) + " s", "accent", g.peakTime, ["pelvis"], "alongSpeed");
      html += card("Steps", String(m.steps), "", g.cadence ? fmt(g.cadence, 0) + " steps/min" : "", "", m.stepEvents.length ? m.stepEvents[0].time : null, ["left_foot", "right_foot"], "alongSpeed");
      html += card("Distance", fmt(h.forward + h.backward, 2), "m", fmt(h.forward, 1) + " m fwd · " + fmt(h.backward, 1) + " m back", "", null, ["pelvis"], "alongSpeed");
      if (m.movement === "run") html += card("Stride length", fmt(g.strideLength, 2), "m", "step " + fmt(g.stepLength, 2) + " m", "", null, ["left_foot", "right_foot"], "alongSpeed");
      else if (m.stance) html += card("Stance width", fmt(m.stance.medianCm, 0), "cm", "range " + fmt(m.stance.minCm, 0) + "–" + fmt(m.stance.maxCm, 0) + " cm", "", m.stance.minTime, ["left_ankle", "right_ankle"], "");
      var kd = m.kneeDrive;
      if (kd.left && kd.right) {
        var ks = kd.left.peak >= kd.right.peak ? "left" : "right";
        html += card("Knee drive", fmt(kd[ks].peak, 0), "°", "L " + fmt(kd.left.peak, 0) + "° · R " + fmt(kd.right.peak, 0) + "°", "", kd[ks].time, [ks + "_knee"], "knee");
      }
      var as = m.armSwing;
      if (as.left && as.right) {
        var asd = as.left.rangeCm >= as.right.rangeCm ? "left" : "right";
        html += card("Arm swing", fmt(as[asd].rangeCm, 0), "cm", "L " + fmt(as.left.rangeCm, 0) + " · R " + fmt(as.right.rangeCm, 0) + " cm", "", as[asd].time, [asd + "_wrist"], "handSpeed");
      }
    } else if (m.movement === "squat") {
      html += card("Squat depth", fmt(m.squat.depthCm), "cm", "at " + fmt(m.squat.time) + " s", "accent", m.squat.time, ["pelvis"], "pelvisHeight");
      html += card("Reps", String(m.squatReps.length), "", m.squatReps.slice(0, 5).map(function (r) { return fmt(r.depthCm, 0); }).join(" / ") + " cm", "", m.squatReps[0].bottomTime, ["pelvis"], "knee");
    }
    if (m.deepestKnee && m.movement !== "run") {
      html += card("Deepest knee bend", fmt(m.deepestKnee.angle, 0), "°", m.deepestKnee.side + " · at " + fmt(m.deepestKnee.time) + " s", "", m.deepestKnee.time, [m.deepestKnee.side + "_hip", m.deepestKnee.side + "_knee", m.deepestKnee.side + "_ankle"], "knee");
    }
    if ((m.movement === "jump" || m.movement === "squat" || m.movement === "general") && m.valgus.left && m.valgus.right) {
      var worse = m.valgus.worseSide, wv = m.valgus[worse];
      html += card("Knee cave-in", fmt(wv.maxInwardCm), "cm", worse + " knee · L " + fmt(m.valgus.left.maxInwardCm) + " / R " + fmt(m.valgus.right.maxInwardCm), wv.maxInwardCm > 3 ? "warn" : "", wv.time, [worse + "_hip", worse + "_knee", worse + "_ankle"], "valgus");
    }
    if (m.movement !== "run" && m.movement !== "footwork") {
      var hp = [m.handPeaks.left, m.handPeaks.right].filter(Boolean).sort(function (a, b) { return b.speed - a.speed; })[0];
      if (hp) html += card("Peak hand speed", fmt(hp.speed, 1), "m/s", hp.joint.split("_")[0] + " · at " + fmt(hp.time) + " s", "", hp.time, [hp.joint], "handSpeed");
    }
    if (m.fencing && m.fencing.detected && m.movement !== "run" && m.movement !== "jump") {
      html += card("Lunge distance", fmt(m.fencing.lungePct, 0), "% of height", fmt(m.fencing.lungeM, 2) + " m · peak " + fmt(m.fencing.peakSpeed, 1) + " m/s", "", m.fencing.time, ["pelvis", "left_ankle", "right_ankle"], "alongSpeed");
    }
    html += card("Symmetry", m.symmetry.overall == null ? "–" : fmt(m.symmetry.overall, 0), "%", "knees " + fmt(m.symmetry.kneeRom, 0) + "% · hands " + fmt(m.symmetry.handSpeed, 0) + "%", "", null, ["left_knee", "right_knee"], "knee");
    if (m.fatigue.available && m.fatigue.basis === "jump height") {
      var fc = m.fatigue.changePct;
      html += card("Fatigue trend", (fc > 0 ? "+" : "") + fmt(fc, 0), "%", "jump height, first vs last", fc < -10 ? "warn" : "", m.fatigue.lastRep.apexTime, ["pelvis"], "pelvisHeight");
    }
    if (m.movement === "general" && m.lean) html += card("Torso lean", fmt(m.lean.max, 0), "°", "max at " + fmt(m.lean.time) + " s", "", m.lean.time, ["neck"], "");
    $("metricsGrid").innerHTML = html;
  }

  /* ---------------- Report ---------------- */
  function momentBtn(time, label, joints) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "moment-btn";
    b.textContent = "Jump to " + (+time).toFixed(1) + "s" + (label ? " · " + label : "");
    b.addEventListener("click", function () { seekTo(+time, joints || []); });
    return b;
  }
  /* Safety card: shown at the top of the report and as the first coach chat message. */
  function safetyCard(safety, where) {
    safety = safety || (ReportKit.age ? { title: ReportKit.age.SAFETY_TITLE, tips: ReportKit.age.SAFETY_TIPS } : { title: "Safety first", tips: [] });
    var d = document.createElement("details");
    d.className = "safety-card safety-" + where;
    d.open = !state.safetyCollapsed;
    var sum = document.createElement("summary");
    sum.className = "safety-title";
    sum.innerHTML = '<span class="safety-icon" aria-hidden="true">🛡</span> ' + esc(safety.title) + '<span class="safety-sub">Read before training</span>';
    d.appendChild(sum);
    var ul = document.createElement("ul");
    ul.className = "safety-list";
    safety.tips.forEach(function (t) { var li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
    d.appendChild(ul);
    var btn = document.createElement("button");
    btn.type = "button"; btn.className = "safety-dismiss"; btn.textContent = "Got it, hide tips";
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      state.safetyCollapsed = true;
      document.querySelectorAll(".safety-card").forEach(function (c) { c.open = false; });
    });
    d.appendChild(btn);
    d.addEventListener("toggle", function () { if (d.open) state.safetyCollapsed = false; });
    return d;
  }
  function renderReport() {
    var r = state.report;
    var old = $("report").querySelector(".safety-card");
    if (old) old.remove();
    $("report").insertBefore(safetyCard(r.safety, "report"), $("reportSummary"));
    var note = $("report").querySelector(".age-note");
    if (!note) {
      note = document.createElement("p");
      note.className = "age-note hint";
      $("reportDrills").parentNode.insertBefore(note, $("reportDrills").nextSibling);
    }
    note.textContent = r.ageGroup ? "Drills tailored for age group " + r.ageLabel + "." + (r.ageGuidance ? " " + r.ageGuidance : "")
      : "Tell the coach your age group to tailor these drills.";
    $("reportTitle").textContent = r.title;
    $("reportMeta").textContent = state.label + " · " + state.metrics.duration.toFixed(1) + " s analyzed · " + new Date().toLocaleDateString();
    $("reportSummary").textContent = r.summary;
    var box = $("reportFindings"); box.innerHTML = "";
    r.findings.forEach(function (fd) {
      var d = document.createElement("div");
      d.className = "finding " + fd.kind;
      d.innerHTML = '<span class="kind">' + (fd.kind === "issue" ? "Work on" : "Strength") + "</span><strong>" + esc(fd.title) + "</strong><p>" + esc(fd.text) + "</p>";
      d.appendChild(momentBtn(fd.time, "", fd.joints));
      box.appendChild(d);
    });
    $("reportDrills").innerHTML = r.drills.map(function (d) { return "<li><strong>" + esc(d.name) + ":</strong> " + esc(d.text) + "</li>"; }).join("");
    $("reportCoach").hidden = true; $("reportCoach").innerHTML = "";
  }
  function addCoachToReport(text, videos) {
    var el = $("reportCoach");
    el.innerHTML = "<strong>From your coach chat</strong>\n" + esc(text.replace(/\nHere are some videos to help:$/, "")) +
      (videos && videos.length ? "\n\n<strong>Recommended videos</strong>\n" + videos.map(function (v) {
        return '<a href="' + esc(watchUrl(v)) + '" target="_blank" rel="noopener">' + esc(v.title) + "</a>" + (v.channel ? " — " + esc(v.channel) : "");
      }).join("\n") : "");
    el.hidden = false;
  }

  /* ---------------- Playback (video and skeleton stay in sync) ---------------- */
  function setFrame(i) {
    if (!state.pose) return;
    state.frame = Math.max(0, Math.min(state.pose.frameCount - 1, Math.round(i)));
    $("scrub").value = state.frame;
    $("timeReadout").textContent = (state.frame / state.pose.fps).toFixed(2) + " / " + state.pose.duration.toFixed(1) + "s";
    draw();
  }
  function syncVideo() {
    if (!state.hasVideo || !state.pose || video.readyState < 1) return;
    var t = state.offset + state.frame / state.pose.fps;
    if (Math.abs(video.currentTime - t) > 0.5 / state.pose.fps) video.currentTime = t;
  }
  function seekFrame(i) { setFrame(i); syncVideo(); }
  function draw() { drawViewer(); drawOverlay(); drawChart(); }

  function setPlaying(p) {
    state.playing = !!p && !!state.pose;
    $("playBtn").textContent = state.playing ? "❚❚" : "▶";
    $("playBtn").setAttribute("aria-label", state.playing ? "Pause" : "Play");
    state.lastTick = performance.now();
    state.accum = 0;
    if (state.hasVideo) {
      if (state.playing) {
        if (state.frame >= state.pose.frameCount - 1) seekFrame(0);
        video.playbackRate = state.speed;
        var pr = video.play();
        if (pr && pr.catch) pr.catch(function (err) { if (err && err.name === "NotSupportedError") state.hasVideo = false; });
      } else video.pause();
    }
  }

  function tick(now) {
    if (state.playing && state.pose) {
      if (state.hasVideo) {
        var f = Math.floor((video.currentTime - state.offset) * state.pose.fps + 1e-6);
        if (f >= state.pose.frameCount || video.ended) {
          video.currentTime = state.offset; f = 0;
          if (video.paused) video.play().catch(function () {});
        }
        if (f !== state.frame) setFrame(f);
      } else {
        var dt = (now - state.lastTick) / 1000;
        state.accum += dt * state.speed * state.pose.fps;
        if (state.accum >= 1) {
          var adv = Math.floor(state.accum);
          state.accum -= adv;
          var next = state.frame + adv;
          if (next >= state.pose.frameCount) next = 0;
          setFrame(next);
        }
      }
      state.lastTick = now;
    }
    if (state.highlight && now > state.highlightUntil) { state.highlight = null; draw(); }
    requestAnimationFrame(tick);
  }

  function seekTo(time, joints) {
    if (!state.pose) return;
    setPlaying(false);
    if (joints && joints.length) { state.highlight = joints; state.highlightUntil = performance.now() + 3500; }
    seekFrame(time * state.pose.fps);
    var r = $("replayGrid").getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) $("replayGrid").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /* ---------------- Chat ---------------- */
  var chatLog = $("chatLog");
  function addMsg(role, text, moments, note) {
    var div = document.createElement("div");
    div.className = "msg " + role;
    div.innerHTML = esc(text);
    if (note) div.innerHTML += '<span class="note">' + esc(note) + "</span>";
    if (moments && moments.length) {
      var wrap = document.createElement("div");
      wrap.className = "moments";
      moments.forEach(function (mo) { if (mo != null && isFinite(+mo.time)) wrap.appendChild(momentBtn(mo.time, mo.label, mo.joints)); });
      div.appendChild(wrap);
    }
    chatLog.appendChild(div);
    chatLog.scrollTop = chatLog.scrollHeight;
    return div;
  }

  function watchUrl(v) { return "https://www.youtube.com/watch?v=" + encodeURIComponent(v.videoId); }
  var shownVideos = {};
  async function fetchVideos(query) {
    var fallback = "https://www.youtube.com/results?search_query=" + encodeURIComponent(query);
    if (!state.online) return { videos: [], search_url: fallback };
    try {
      var res = await fetch("/api/youtube?q=" + encodeURIComponent(query));
      var data = await res.json();
      var all = (data.videos || []).filter(function (v) { return v && v.videoId; });
      var fresh = all.filter(function (v) { return !shownVideos[v.videoId]; });
      var pick = (fresh.length >= 2 ? fresh : all).slice(0, 4);
      pick.forEach(function (v) { shownVideos[v.videoId] = 1; });
      return { videos: pick, search_url: data.search_url || fallback };
    } catch (e) { return { videos: [], search_url: fallback }; }
  }
  function renderVideos(div, result) {
    div.classList.add("has-videos");
    if (result.videos.length) {
      var grid = document.createElement("div");
      grid.className = "yt-grid";
      grid.innerHTML = result.videos.map(function (v) {
        var thumb = /^https:\/\//.test(v.thumbnail || "") ? v.thumbnail : "https://i.ytimg.com/vi/" + encodeURIComponent(v.videoId) + "/mqdefault.jpg";
        return '<a class="yt-card" href="' + esc(watchUrl(v)) + '" target="_blank" rel="noopener">' +
          '<div class="yt-thumb"><img loading="lazy" alt="" src="' + esc(thumb) + '">' + (v.duration ? '<span class="yt-dur">' + esc(v.duration) + "</span>" : "") + "</div>" +
          '<div class="yt-body"><div class="yt-title">' + esc(v.title) + '</div><div class="yt-chan">' + esc([v.channel, v.views].filter(Boolean).join(" · ")) + "</div></div></a>";
      }).join("");
      div.appendChild(grid);
    }
    var a = document.createElement("a");
    a.className = "yt-link"; a.target = "_blank"; a.rel = "noopener";
    a.href = /^https:\/\/www\.youtube\.com\//.test(result.search_url || "") ? result.search_url : "https://www.youtube.com/";
    a.textContent = result.videos.length ? "See more on YouTube" : "I couldn't load videos here. Open this search on YouTube";
    div.appendChild(a);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function resetChat() {
    chatLog.innerHTML = "";
    shownVideos = {};
    var o = state.coach.opening();
    var sd = addMsg("bot", "");
    sd.classList.add("safety-msg");
    sd.appendChild(safetyCard(o.safety, "chat"));
    addMsg("bot", o.text);
    state.history.push({ role: "assistant", content: o.text });
    renderChips(o.chips);
  }

  var asking = false;
  async function askQuestion(q) {
    q = String(q || "").trim();
    if (!q || asking) return;
    if (!state.metrics) { showError("Analyze a video first, then ask a question."); return; }
    asking = true;
    var coach = state.coach;
    addMsg("user", q);
    state.history.push({ role: "user", content: q });
    var pending = addMsg("bot", "Thinking…");
    pending.classList.add("typing");
    try {
      var a = await ChatKit.ask(q, state.metrics, state.pose, state.history.slice(0, -1), coach);
      if (coach !== state.coach) return;
      pending.remove();
      var div = addMsg("bot", a.text, a.moments, a.note);
      state.history.push({ role: "assistant", content: a.text });
      if (coach.state.ageGroup !== state.ageGroup) {
        state.ageGroup = coach.state.ageGroup;
        window.dispatchEvent(new CustomEvent("kinetic:age", { detail: state.ageGroup }));
        state.report = coach.getReport();
        renderReport();
      }
      if (a.chips) renderChips(a.chips);
      if (a.videoQuery) {
        // Pick the avatar demo first so the videos match the same sport and move.
        var K = window.Kinetic;
        a.ageGroup = coach.state.ageGroup; a.coachSport = coach.state.sport;
        a.demo = ChatKit.demoFor(a, coach, K && K.chosenSport ? K.chosenSport() : null, K && K.activeSport ? K.activeSport() : "fencing");
        a.videoQuery = ChatKit.alignQuery(a, a.demo);
        var loading = document.createElement("span");
        loading.className = "note"; loading.textContent = "Finding videos…";
        div.appendChild(loading);
        var result = await fetchVideos(a.videoQuery);
        loading.remove();
        if (coach !== state.coach) return;
        renderVideos(div, result);
        window.dispatchEvent(new CustomEvent("kinetic:coachdemo", { detail: { div: div, answer: a, coach: coach } }));
        if (a.intent === "coach" || (a.intent === "llm" && coach.state.stage === "done" && $("reportCoach").hidden)) addCoachToReport(a.text, result.videos);
      }
    } catch (e) {
      pending.remove();
      addMsg("bot", "Sorry, something went wrong answering that.");
      console.error(e);
    } finally { asking = false; }
  }

  var chips = $("chips");
  function renderChips(list) {
    chips.innerHTML = "";
    (list || []).forEach(function (q) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "chip"; b.textContent = q;
      b.addEventListener("click", function () { askQuestion(q); });
      chips.appendChild(b);
    });
  }

  /* ---------------- Events ---------------- */
  var dz = $("dropZone");
  dz.addEventListener("click", function () { $("fileInput").click(); });
  dz.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); } });
  $("fileInput").addEventListener("click", function (e) { e.stopPropagation(); });
  $("fileInput").addEventListener("change", function (e) { chooseFile(e.target.files[0]); e.target.value = ""; });
  $("changeBtn").addEventListener("click", function () { $("fileInput").click(); });
  $("analyzeBtn").addEventListener("click", analyze);
  $("retryBtn").addEventListener("click", function () { showView("landing"); });
  $("newClipBtn").addEventListener("click", function () {
    showView("landing");
    $("setup").hidden = true; $("dropZone").hidden = false;
    state.file = null; preview.removeAttribute("src"); preview.load();
    $("clipStatus").textContent = "No clip loaded";
  });
  document.querySelectorAll("[data-example]").forEach(function (b) { b.addEventListener("click", loadExample); });
  var sampleBtn = $("sampleBtn");
  if (sampleBtn) {
    sampleBtn.addEventListener("click", function () { loadSample(); });
    var sampleSel = $("sampleSport");
    if (sampleSel) {
      Object.keys(SAMPLES).forEach(function (id) { var o = document.createElement("option"); o.value = id; o.textContent = SAMPLES[id].name; sampleSel.appendChild(o); });
      var saved = "fencing";
      try { saved = localStorage.getItem("kinetic.sport") || "fencing"; } catch (e) {}
      showSampleChoice(SAMPLES[saved] ? saved : "fencing");
      // Only loading the sample changes the main sport.
      sampleSel.addEventListener("change", function () { showSampleChoice(sampleSel.value); });
      window.addEventListener("kinetic:sport", function (e) { showSampleChoice(e.detail); });
    }
    var dz = $("dropZone"), sw = sampleBtn.parentNode;
    new MutationObserver(function () { sw.hidden = dz.hidden; }).observe(dz, { attributes: true, attributeFilter: ["hidden"] });
  }
  $("personSel").addEventListener("change", function (e) { if (state.raw) loadRaw(state.raw, state.label, +e.target.value); });
  $("printBtn").addEventListener("click", function () { window.print(); });
  // Always include the safety tips in the downloaded/printed report.
  window.addEventListener("beforeprint", function () {
    document.querySelectorAll(".safety-report").forEach(function (c) { c.dataset.wasOpen = c.open ? "1" : "0"; c.open = true; });
  });
  window.addEventListener("afterprint", function () {
    document.querySelectorAll(".safety-report").forEach(function (c) { if (c.dataset.wasOpen === "0") c.open = false; });
  });
  $("playBtn").addEventListener("click", function () { setPlaying(!state.playing); });
  $("videoWrap").addEventListener("click", function (e) { if (!e.target.closest(".overlay-toggle")) setPlaying(!state.playing); });
  $("overlayToggle").addEventListener("change", drawOverlay);
  $("scrub").addEventListener("input", function (e) { setPlaying(false); seekFrame(+e.target.value); });
  $("speedSel").addEventListener("change", function (e) { state.speed = +e.target.value; video.playbackRate = state.speed; });
  $("chartSel").addEventListener("change", function (e) { state.chart = e.target.value; drawChart(); });
  chart.addEventListener("click", function (e) {
    if (!state.pose) return;
    var r = chart.getBoundingClientRect();
    var frac = (e.clientX - r.left - 52) / Math.max(1, r.width - 66);
    seekTo(Math.max(0, Math.min(1, frac)) * (state.pose.frameCount - 1) / state.pose.fps);
  });
  $("chatForm").addEventListener("submit", function (e) {
    e.preventDefault();
    if (asking) return;
    var v = $("chatInput").value;
    $("chatInput").value = "";
    askQuestion(v);
  });
  $("metricsGrid").addEventListener("click", function (e) {
    var el = e.target.closest(".metric");
    if (!el || !state.metrics) return;
    if (el.dataset.chart) { state.chart = el.dataset.chart; $("chartSel").value = state.chart; }
    if (el.dataset.seek !== "") seekTo(+el.dataset.seek, el.dataset.joints ? el.dataset.joints.split(",") : []);
    else drawChart();
  });

  var drag = null;
  viewer.addEventListener("pointerdown", function (e) { drag = { x: e.clientX, y: e.clientY, yaw: state.yaw, pitch: state.pitch }; viewer.setPointerCapture(e.pointerId); });
  viewer.addEventListener("pointermove", function (e) {
    if (!drag) return;
    state.yaw = drag.yaw + (e.clientX - drag.x) * 0.01;
    state.pitch = Math.max(-0.6, Math.min(1.0, drag.pitch + (e.clientY - drag.y) * 0.006));
    drawViewer();
  });
  function endDrag() { drag = null; }
  viewer.addEventListener("pointerup", endDrag);
  viewer.addEventListener("pointercancel", endDrag);

  var dropOv = $("dropOverlay"), dragDepth = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], "Files") >= 0; }
  window.addEventListener("dragenter", function (e) { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; dropOv.hidden = false; });
  window.addEventListener("dragover", function (e) { e.preventDefault(); });
  window.addEventListener("dragleave", function (e) { e.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropOv.hidden = true; });
  window.addEventListener("drop", function (e) {
    e.preventDefault(); dragDepth = 0; dropOv.hidden = true;
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) chooseFile(f);
  });

  window.addEventListener("resize", function () { if (!$("results").hidden) draw(); });
  document.addEventListener("keydown", function (e) {
    if (!state.pose || $("results").hidden || /INPUT|SELECT|BUTTON|TEXTAREA/.test(e.target.tagName)) return;
    if (e.code === "Space") { e.preventDefault(); setPlaying(!state.playing); }
    if (e.code === "ArrowRight") { setPlaying(false); seekFrame(state.frame + 1); }
    if (e.code === "ArrowLeft") { setPlaying(false); seekFrame(state.frame - 1); }
  });

  if (window.MOVECHAT_CONFIG && window.MOVECHAT_CONFIG.chatEndpoint) {
    $("engineBadge").textContent = "AI backend + offline fallback";
    $("engineBadge").classList.add("llm");
  }

  checkServer();
  requestAnimationFrame(tick);

  // Exposed for debugging / automated checks.
  window.MoveChatApp = { loadRaw: loadRaw, loadExample: loadExample, loadSample: loadSample, chooseFile: chooseFile, analyze: analyze,
    state: state, seekTo: seekTo, askQuestion: askQuestion };
})();
