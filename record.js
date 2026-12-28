/* record.js — "Record with camera" on the main screen.
 * Consent -> live preview (front/back switch) -> 3-2-1 countdown -> record (auto-stop at 60 s)
 * -> Stop -> Retake or "Use this clip". The clip is handed to the normal upload flow
 * (MoveChatApp.chooseFile), so trim and Analyze work exactly as for a chosen file.
 * Prefers video/mp4; falls back to WebM, which server.py converts to MP4 with ffmpeg.
 * The camera is only video (no microphone) and is switched off whenever this screen closes.
 * Live voice coach: MediaPipe Pose runs on this device only and the browser's own voice gives cues.
 */
(function () {
  "use strict";
  var MAX_SECONDS = 60;
  var drop = document.getElementById("dropZone");
  if (!drop || !window.MoveChatApp) return;

  var btn = document.createElement("button");
  btn.type = "button";
  btn.id = "recordBtn";
  btn.className = "btn record-open";
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor"/></svg> Record with camera';
  drop.insertAdjacentElement("afterend", btn);
  // Hide the button while a clip is loaded in the trim/Analyze setup.
  var syncBtn = function () { btn.hidden = drop.hidden; };
  new MutationObserver(syncBtn).observe(drop, { attributes: true, attributeFilter: ["hidden"] });
  syncBtn();

  var modal = null, stream = null, recorder = null, chunks = [], blob = null, blobUrl = null;
  var facing = "user", timer = null, countTimer = null, startedAt = 0, token = 0;

  function el(html) { var d = document.createElement("div"); d.innerHTML = html; return d.firstElementChild; }
  function q(sel) { return modal.querySelector(sel); }

  function stopCamera() {
    if (recorder && recorder.state !== "inactive") { try { recorder.onstop = null; recorder.stop(); } catch (e) {} }
    recorder = null;
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    clearInterval(timer); clearInterval(countTimer); timer = countTimer = null;
    stopCoach();
    token++;
  }
  function close() {
    stopCamera();
    if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
    blob = null;
    if (modal) { modal.remove(); modal = null; }
    document.body.classList.remove("rec-lock");
    btn.focus();
  }
  function open() {
    close();
    modal = el('<div class="rec-modal" role="dialog" aria-modal="true" aria-labelledby="recTitle"><div class="rec-card"></div></div>');
    document.body.appendChild(modal);
    document.body.classList.add("rec-lock");
    modal.addEventListener("click", function (e) { if (e.target === modal) close(); });
    consent();
  }
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && modal) close(); });
  window.addEventListener("pagehide", stopCamera);
  btn.addEventListener("click", open);

  function consent() {
    q(".rec-card").innerHTML =
      '<h2 id="recTitle">Record with your camera</h2>' +
      '<ul class="rec-list">' +
      '<li>Kinetic records <b>video only</b> (no sound) from your camera, for up to 60 seconds.</li>' +
      '<li>The clip stays <b>on this device</b> until you press <b>Analyze</b>. Then it is sent to the Kinetic server on this computer for FencingAI analysis, like an uploaded video.</li>' +
      '<li>Nothing is recorded until the countdown finishes, and you can retake or cancel anytime.</li>' +
      '<li>The <b>live coach</b> checks your pose on this device and talks you through your form. You can mute it anytime.</li>' +
      '<li>Only film people who agree to be filmed. For athletes under 13, a parent or guardian should say yes first.</li>' +
      '</ul>' +
      '<label class="rec-check"><input type="checkbox" id="recOk"> I agree to use the camera</label>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" id="recStart" disabled>Continue</button>' +
      '<button type="button" class="btn" data-rec="close">Cancel</button></div>';
    q("#recOk").addEventListener("change", function (e) { q("#recStart").disabled = !e.target.checked; });
    q("#recStart").addEventListener("click", function () { unlockVoice(); startCamera(); });
    q('[data-rec="close"]').addEventListener("click", close);
  }

  function message(title, text) {
    stopCamera();
    q(".rec-card").innerHTML = '<h2 id="recTitle">' + title + '</h2><p class="rec-msg">' + text + '</p>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" data-rec="retry">Try again</button>' +
      '<button type="button" class="btn" data-rec="close">Close</button></div>' +
      '<p class="hint">You can still upload an .mp4 or .mov video instead.</p>';
    q('[data-rec="retry"]').addEventListener("click", function () { startCamera(); });
    q('[data-rec="close"]').addEventListener("click", close);
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      q(".rec-card").innerHTML = '<h2 id="recTitle">Camera recording isn\'t available</h2><p class="rec-msg">This browser can\'t record from the camera here. Open Kinetic at http://127.0.0.1:8000 in Safari, Chrome or Edge, or upload an .mp4 or .mov video.</p><div class="rec-actions"><button type="button" class="btn" data-rec="close">Close</button></div>';
      q('[data-rec="close"]').addEventListener("click", close);
      return;
    }
    stopCamera();
    var my = token;
    q(".rec-card").innerHTML = '<h2 id="recTitle">Starting your camera…</h2><div class="rec-actions"><button type="button" class="btn" data-rec="close">Cancel</button></div>';
    q('[data-rec="close"]').addEventListener("click", close);
    try {
      var s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (my !== token || !modal) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = s;
    } catch (e) {
      if (my !== token || !modal) return;
      var n = e && e.name;
      if (n === "NotAllowedError" || n === "SecurityError") return message("Camera access was blocked", "Kinetic doesn't have permission to use the camera. Allow camera access for this site in your browser settings, then try again.");
      if (n === "NotFoundError" || n === "OverconstrainedError") return message("No camera found", "We couldn't find a camera on this device.");
      if (n === "NotReadableError") return message("Camera is busy", "Another app may be using the camera. Close it, then try again.");
      return message("Couldn't start the camera", "Something went wrong opening the camera.");
    }
    preview();
  }

  async function preview() {
    var cams = [];
    try { cams = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === "videoinput"; }); } catch (e) {}
    if (!modal || !stream) return;
    q(".rec-card").innerHTML =
      '<h2 id="recTitle">Get in frame</h2>' +
      '<div class="rec-stage"><video id="recLive" playsinline muted autoplay></video><canvas id="recPose" class="rec-pose" aria-hidden="true"></canvas><div id="recCount" class="rec-count" hidden></div><div id="recTimer" class="rec-timer" hidden><span class="rec-dot"></span><span id="recTime">0:00</span> / 1:00</div></div>' +
      '<div class="rec-coach"><div class="rec-coach-head"><b>Live coach</b>' +
      '<select id="recSport" class="select" aria-label="Coach sport">' + coachSportOptions() + '</select>' +
      '<button type="button" class="btn rec-mute" id="recMute"></button></div>' +
      '<p id="recCaption" class="rec-caption" role="status" aria-live="polite">Getting your coach ready…</p></div>' +
      '<p class="rec-tip">Tip: keep your <b>whole body in frame</b>, and film <b>side-on</b>.</p>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" id="recGo">Start recording</button>' +
      (cams.length > 1 ? '<button type="button" class="btn" id="recFlip">Switch camera</button>' : '') +
      '<button type="button" class="btn" id="recStop" hidden>Stop</button>' +
      '<button type="button" class="btn" data-rec="close">Cancel</button></div>';
    var v = q("#recLive");
    v.srcObject = stream;
    v.play().catch(function () {});
    q("#recGo").addEventListener("click", countdown);
    startCoach(v);
    q("#recStop").addEventListener("click", function () { stopRecording(); });
    q('[data-rec="close"]').addEventListener("click", close);
    var flip = q("#recFlip");
    if (flip) flip.addEventListener("click", function () { facing = facing === "user" ? "environment" : "user"; startCamera(); });
  }

  function countdown() {
    var n = 3, c = q("#recCount");
    q("#recGo").hidden = true;
    var flip = q("#recFlip"); if (flip) flip.hidden = true;
    c.hidden = false; c.textContent = n;
    coachCountdown();
    countTimer = setInterval(function () {
      n--;
      if (n > 0) { c.textContent = n; return; }
      clearInterval(countTimer); countTimer = null;
      c.hidden = true;
      record();
    }, 1000);
  }

  function pickType() {
    var types = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    for (var i = 0; i < types.length; i++) { try { if (MediaRecorder.isTypeSupported(types[i])) return types[i]; } catch (e) {} }
    return "";
  }

  function record() {
    if (!stream || !modal) return;
    chunks = [];
    var type = pickType();
    try { recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream); }
    catch (e) { return message("Couldn't record", "This browser couldn't start recording."); }
    recorder.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = function () {
      var t = (recorder && recorder.mimeType) || type || (chunks[0] && chunks[0].type) || "video/webm";
      blob = new Blob(chunks, { type: t });
      if (stream) { stream.getTracks().forEach(function (x) { x.stop(); }); stream = null; }
      clearInterval(timer); timer = null;
      if (modal) review();
    };
    recorder.start(250);
    startedAt = Date.now();
    q("#recTimer").hidden = false;
    q("#recStop").hidden = false;
    coachRecording();
    timer = setInterval(function () {
      var s = (Date.now() - startedAt) / 1000;
      var t = q("#recTime"); if (t) t.textContent = "0:" + String(Math.min(MAX_SECONDS, Math.floor(s))).padStart(2, "0");
      if (s >= MAX_SECONDS) stopRecording();
    }, 200);
  }

  function stopRecording() {
    clearInterval(timer); timer = null;
    stopCoach();
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  function review() {
    stopCoach();
    recorder = null;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(blob);
    var secs = Math.min(MAX_SECONDS, (Date.now() - startedAt) / 1000);
    q(".rec-card").innerHTML =
      '<h2 id="recTitle">Check your clip</h2>' +
      '<div class="rec-stage"><video id="recPlay" playsinline controls src="' + blobUrl + '"></video></div>' +
      '<p class="hint">About ' + secs.toFixed(1) + ' s · ' + (blob.size / 1048576).toFixed(1) + ' MB. Next you can trim it, then press Analyze.</p>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" id="recUse">Use this clip</button>' +
      '<button type="button" class="btn" id="recRetake">Retake</button>' +
      '<button type="button" class="btn" data-rec="close">Cancel</button></div>';
    q("#recUse").addEventListener("click", useClip);
    q("#recRetake").addEventListener("click", function () { blob = null; startCamera(); });
    q('[data-rec="close"]').addEventListener("click", close);
  }

/* ================= Live voice coach (on-device) ================= */
  var MP_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0";
  var MP_POSE = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
  var VOICE_KEY = "kinetic.voiceCoach";
  var CUE_GAP = 6000; // minimum time between live cues while recording
  var BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
  var canSpeak = !!(window.speechSynthesis && window.SpeechSynthesisUtterance);
  var reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var poseP = null, coach = null, lastPoseTs = 0;

  // Each check looks at the last few seconds of movement (s) and returns a cue when it applies.
  var COACH = {
    fencing: { label: "Fencing", setup: "Get into en garde: bend your knees and point your front foot forward.", checks: [
      function (s) { return s.kneeMax > 168 && s.kneeMin > 150 ? "Soften your knees a little more in your guard." : ""; },
      function (s) { return s.lean > 25 ? "Keep your back tall and upright." : ""; },
      function (s) { return s.handLow > 0.6 ? "Bring your weapon hand up in front of you." : ""; }
    ], praise: "Nice guard. Stay balanced and relaxed." },
    sprint: { label: "Sprint", setup: "Set up tall with a slight forward lean, elbows bent and ready to drive.", checks: [
      function (s) { return s.elbow > 140 ? "Bend your elbows to about ninety degrees." : ""; },
      function (s) { return s.lean > 35 ? "Run tall, with just a slight lean." : ""; },
      function (s) { return s.kneeMin > 110 ? "Try driving your knees a bit higher." : ""; }
    ], praise: "Great drive. Keep your shoulders relaxed." },
    vertical_jump: { label: "Vertical jump", setup: "Stand with feet about shoulder-width apart and arms ready to swing.", checks: [
      function (s) { return s.kneeMin > 150 ? "Dip into your knees before you jump." : ""; },
      function (s) { return s.lean > 50 ? "Keep your chest up as you dip and land." : ""; },
      function (s) { return s.handHigh < 0.05 ? "Swing your arms up as you jump." : ""; }
    ], praise: "Nice jump. Land softly with bent knees." },
    pitching: { label: "Pitching", setup: "Stand tall with your hands together at your chest and your side toward the target.", checks: [
      function (s) { return s.lean > 40 ? "Stay tall and balanced over your back leg." : ""; },
      function (s) { return s.kneeMin > 140 ? "Lift your front knee to find your balance point." : ""; },
      function (s) { return s.handHigh < 0.05 ? "Let your throwing arm come up smoothly, without forcing it." : ""; }
    ], praise: "Smooth motion. Keep it easy on your arm." },
    batting: { label: "Batting", setup: "Take your batting stance: feet a bit wider than your shoulders, knees soft, hands near your back shoulder.", checks: [
      function (s) { return s.kneeMin > 165 ? "Bend your knees slightly in your stance." : ""; },
      function (s) { return s.handLow > 0.7 ? "Keep your hands up near your back shoulder." : ""; },
      function (s) { return s.lean > 40 ? "Stay balanced and keep your chest steady." : ""; }
    ], praise: "Good stance. Keep your eyes on the ball." },
    soccer: { label: "Soccer", setup: "Stand a step behind the ball with your knees soft and your arms out for balance.", checks: [
      function (s) { return s.lean > 35 ? "Keep your body balanced over the ball." : ""; },
      function (s) { return s.kneeMin > 160 ? "Keep your knees soft and ready." : ""; },
      function (s) { return s.armOut < 0.15 ? "Use your arms out to the side for balance." : ""; }
    ], praise: "Nice touch. Keep your head up." },
    squat: { label: "Squats", setup: "Stand with feet about shoulder-width apart, toes slightly out and chest up.", checks: [
      function (s) { return s.lean > 50 ? "Lift your chest and keep your back long." : ""; },
      function (s) { return s.kneeMin > 135 ? "Sit your hips back a little more, only as far as feels good." : ""; },
      function (s) { return s.kneeMin < 60 ? "No need to go that deep. Stay in a comfortable range." : ""; }
    ], praise: "Great squat. Keep it slow and controlled." }
  };

  function voiceOn() { try { return localStorage.getItem(VOICE_KEY) !== "off"; } catch (e) { return true; } }
  function setVoice(on) { try { localStorage.setItem(VOICE_KEY, on ? "on" : "off"); } catch (e) {} }
  function hush() { if (canSpeak) { try { window.speechSynthesis.cancel(); } catch (e) {} } }
  // Safari only allows speech after a tap, so wake the voice up during the Continue click.
  function unlockVoice() {
    if (!canSpeak || !voiceOn()) return;
    try { var u = new SpeechSynthesisUtterance(" "); u.volume = 0; window.speechSynthesis.speak(u); } catch (e) {}
  }
  function ageGroup() {
    var st = window.MoveChatApp.state, g = st && st.ageGroup;
    if (!g) { try { g = JSON.parse(localStorage.getItem("kinetic.privacy") || "{}").ageGroup; } catch (e) {} }
    return { u13: "under13", "60+": "60plus" }[g] || g || "";
  }
  function safetyLine() {
    var g = ageGroup();
    if (g === "under13") return "Have fun, go at your own pace, and make sure a grown-up is nearby.";
    if (g === "13-17") return "Warm up first and focus on good form, not power.";
    if (g === "40-59") return "Warm up well and keep every move controlled.";
    if (g === "60plus") return "Warm up gently and move at a comfortable pace.";
    return "Warm up first and stop if anything hurts.";
  }
  function ageWrap(text) {
    var g = ageGroup();
    if (g === "under13") return text.replace(/^Nice /, "Awesome ").replace(/^Great /, "Super ");
    if (g === "60plus" || g === "40-59") return text.replace("Sit your hips back a little more", "Lower yourself gently").replace("Try driving your knees a bit higher.", "Lift your knees to a comfortable height.");
    return text;
  }
  function currentSport() {
    var s = window.Kinetic && window.Kinetic.activeSport ? window.Kinetic.activeSport() : "";
    if (!s) { try { s = localStorage.getItem("kinetic.sport"); } catch (e) {} }
    return COACH[s] ? s : "fencing";
  }
  function coachSportOptions() {
    var cur = currentSport();
    return Object.keys(COACH).map(function (k) { return '<option value="' + k + '"' + (k === cur ? " selected" : "") + ">" + COACH[k].label + "</option>"; }).join("");
  }
  function getPose() {
    if (!poseP) {
      poseP = import(MP_BASE + "/vision_bundle.mjs").then(function (mp) {
        return mp.FilesetResolver.forVisionTasks(MP_BASE + "/wasm").then(function (files) {
          return mp.PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: MP_POSE, delegate: "CPU" }, runningMode: "VIDEO", numPoses: 1 });
        });
      });
      poseP.catch(function () { poseP = null; });
    }
    return poseP;
  }

  function caption(text) {
    var c = modal && q("#recCaption");
    if (!c) return;
    c.textContent = text;
    if (!reduced) { c.classList.remove("rec-caption-in"); void c.offsetWidth; c.classList.add("rec-caption-in"); }
  }
  function say(text, interrupt) {
    if (!coach) return;
    text = ageWrap(text);
    coach.last = text; coach.lastAt = Date.now();
    caption(text);
    if (!canSpeak || !voiceOn()) return;
    try {
      if (interrupt || window.speechSynthesis.speaking) hush();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "en-US"; u.rate = ageGroup() === "60plus" ? 0.95 : 1.02;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }
  // Wait for the current sentence, but never forever if the browser's voice gets stuck.
  function speaking() { return canSpeak && voiceOn() && window.speechSynthesis.speaking && coach && Date.now() - coach.lastAt < 9000; }
  function syncMute() {
    var b = q("#recMute");
    if (!b) return;
    if (!canSpeak) { b.disabled = true; b.textContent = "Captions only"; b.title = "This browser has no built-in voice."; return; }
    var on = voiceOn();
    b.textContent = on ? "🔊 Mute coach" : "🔇 Unmute coach";
    b.setAttribute("aria-pressed", String(!on));
  }

  function startCoach(video) {
    stopCoach();
    var me = coach = { video: video, canvas: q("#recPose"), sport: currentSport(), phase: "setup", lm: null, world: null,
      hist: [], last: "", lastAt: 0, frame: "", setupSaid: false, light: 128, started: Date.now(), ready: false, failed: false, lastCheck: 0 };
    var sel = q("#recSport");
    sel.addEventListener("change", function () {
      me.sport = sel.value; me.setupSaid = false; me.frame = "";
      if (window.Kinetic && window.Kinetic.chooseSport) window.Kinetic.chooseSport(me.sport);
      hush();
    });
    q("#recMute").addEventListener("click", function () {
      var on = !voiceOn(); setVoice(on); syncMute();
      if (!on) hush(); else if (me.last) say(me.last, true);
    });
    syncMute();
    getPose().then(function (p) { if (coach === me) { me.pose = p; me.ready = true; } })
      .catch(function () { if (coach === me) me.failed = true; });
    me.loop = setInterval(function () { coachTick(me); }, reduced ? 200 : 100);
  }
  function stopCoach() {
    if (!coach) return;
    clearInterval(coach.loop);
    coach = null;
    hush();
    var p = poseP; poseP = null;
    if (p) p.then(function (l) { l.close(); }).catch(function () {});
  }

  var lightCanvas = document.createElement("canvas");
  lightCanvas.width = 32; lightCanvas.height = 24;
  var lightCtx = lightCanvas.getContext("2d", { willReadFrequently: true });
  function brightness(v) {
    try {
      lightCtx.drawImage(v, 0, 0, 32, 24);
      var d = lightCtx.getImageData(0, 0, 32, 24).data, sum = 0;
      for (var i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      return sum / (d.length / 4);
    } catch (e) { return 128; }
  }

  function coachTick(me) {
    if (coach !== me || !modal) return;
    var v = me.video, now = Date.now();
    if (me.pose && v.readyState >= 2 && v.videoWidth) {
      try {
        lastPoseTs = Math.max(lastPoseTs + 1, performance.now());
        var res = me.pose.detectForVideo(v, lastPoseTs);
        me.lm = res.landmarks && res.landmarks[0] || null;
        me.world = res.worldLandmarks && res.worldLandmarks[0] || null;
        drawPose(me);
        if (me.phase === "live" && me.lm) me.hist.push(measure(me));
      } catch (e) { me.pose = null; me.failed = true; }
    }
    if (now - me.lastCheck < 700) return;
    me.lastCheck = now;
    if (v.readyState >= 2) me.light = brightness(v);
    if (me.phase === "setup") setupCue(me, now);
    else if (me.phase === "live") liveCue(me, now);
  }

  function drawPose(me) {
    var c = me.canvas, v = me.video, w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var g = c.getContext("2d");
    g.clearRect(0, 0, w, h);
    if (!me.lm) return;
    // Match the video's object-fit: contain box.
    var k = Math.min(w / v.videoWidth, h / v.videoHeight), vw = v.videoWidth * k, vh = v.videoHeight * k, ox = (w - vw) / 2, oy = (h - vh) / 2;
    var L = me.lm, P = function (i) { return [ox + L[i].x * vw, oy + L[i].y * vh]; };
    g.lineWidth = 2.5; g.lineCap = "round"; g.strokeStyle = "rgba(120, 230, 255, 0.75)";
    g.beginPath();
    BONES.forEach(function (b) {
      if (!seen(L[b[0]]) || !seen(L[b[1]])) return;
      var a = P(b[0]), z = P(b[1]); g.moveTo(a[0], a[1]); g.lineTo(z[0], z[1]);
    });
    g.stroke();
    g.fillStyle = "rgba(255, 255, 255, 0.85)";
    [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].forEach(function (i) {
      if (!seen(L[i])) return;
      var p = P(i); g.beginPath(); g.arc(p[0], p[1], 3, 0, Math.PI * 2); g.fill();
    });
  }
  function seen(p) { return !!p && (p.visibility == null || p.visibility > 0.5); }
  function inFrame(p) { return seen(p) && p.x > 0.01 && p.x < 0.99 && p.y > 0.01 && p.y < 0.99; }

  function frameCheck(me) {
    if (me.light < 45) return { id: "dark", text: "It's a bit dark. Move into the light so I can see you." };
    var L = me.lm;
    if (!L) return { id: "none", text: "I can't see you yet. Step into the frame." };
    var feet = inFrame(L[27]) || inFrame(L[28]), hips = inFrame(L[23]) || inFrame(L[24]);
    if (!inFrame(L[0]) || !hips || !feet) return { id: "back", text: "Step back a little so I can see your whole body." };
    var ar = me.video.videoWidth / me.video.videoHeight;
    var sh = Math.abs(L[11].x - L[12].x) * ar;
    var torso = Math.abs((L[11].y + L[12].y) / 2 - (L[23].y + L[24].y) / 2) || 0.01;
    var W = me.world, facingCam = sh / torso > 0.6 && (!W || Math.abs(W[11].x - W[12].x) > Math.abs(W[11].z - W[12].z));
    if (facingCam) return { id: "side", text: "I can see your full body. Now turn sideways to the camera." };
    return { id: "ok", text: "I can see your full body. Looks great." };
  }

  function setupCue(me, now) {
    if (speaking()) return;
    var S = COACH[me.sport];
    if (me.failed || (!me.ready && now - me.started > 8000)) {
      if (!me.setupSaid) { me.setupSaid = true; say(S.setup + " " + safetyLine()); }
      return;
    }
    if (!me.ready || now - me.started < 1200) return;
    var f = frameCheck(me);
    if (f.id !== me.frame && (!me.lastAt || now - me.lastAt > 3500)) {
      me.frame = f.id;
      if ((f.id === "ok" || f.id === "side") && !me.setupSaid) { me.setupSaid = true; say(f.text + " " + S.setup); }
      else say(f.text);
      return;
    }
    // If the user stays out of position, still give the sport setup cue after a while.
    if (!me.setupSaid && me.frame && now - me.lastAt > 7000) { me.setupSaid = true; say(S.setup); }
  }

  function coachCountdown() {
    var me = coach;
    if (!me) return;
    me.phase = "count";
    var sel = q("#recSport"); if (sel) sel.disabled = true;
    var S = COACH[me.sport], text;
    if (!me.setupSaid) { me.setupSaid = true; text = S.setup; }
    else if (me.pose) {
      var f = frameCheck(me);
      text = f.id === "ok" ? "You're all set. " + safetyLine() : f.text;
    } else text = safetyLine();
    say(text, true);
  }
  function coachRecording() {
    var me = coach;
    if (!me) return;
    me.phase = "live"; me.hist = []; me.liveAt = Date.now(); me.cues = 0; me.prevCue = "";
  }

  function angle(a, b, c) {
    var u = [a.x - b.x, a.y - b.y, a.z - b.z], w = [c.x - b.x, c.y - b.y, c.z - b.z];
    var d = u[0] * w[0] + u[1] * w[1] + u[2] * w[2], n = Math.hypot(u[0], u[1], u[2]) * Math.hypot(w[0], w[1], w[2]);
    return n ? Math.acos(Math.max(-1, Math.min(1, d / n))) * 180 / Math.PI : 180;
  }
  function measure(me) {
    var L = me.lm, W = me.world;
    if (!W) { var ar = me.video.videoWidth / me.video.videoHeight; W = L.map(function (p) { return { x: p.x * ar, y: p.y, z: 0 }; }); }
    // Use the side the camera sees best.
    var vis = function (ids) { return ids.reduce(function (t, i) { return t + (L[i].visibility || 0); }, 0); };
    var o = vis([11, 13, 15, 23, 25, 27]) >= vis([12, 14, 16, 24, 26, 28]) ? 0 : 1;
    var sh = { x: (W[11].x + W[12].x) / 2, y: (W[11].y + W[12].y) / 2, z: (W[11].z + W[12].z) / 2 };
    var hp = { x: (W[23].x + W[24].x) / 2, y: (W[23].y + W[24].y) / 2, z: (W[23].z + W[24].z) / 2 };
    var lean = Math.atan2(Math.hypot(sh.x - hp.x, sh.z - hp.z), Math.abs(hp.y - sh.y) || 1e-6) * 180 / Math.PI;
    var sy = (L[11].y + L[12].y) / 2, hy = (L[23].y + L[24].y) / 2, t = Math.abs(hy - sy) || 0.01;
    var wrist = Math.min(L[15].y, L[16].y);
    var knee = Math.min(seen(L[25]) ? angle(W[23], W[25], W[27]) : 180, seen(L[26]) ? angle(W[24], W[26], W[28]) : 180);
    var armOut = Math.max(Math.abs(L[15].x - L[11].x), Math.abs(L[16].x - L[12].x)) * (me.video.videoWidth / me.video.videoHeight) / t;
    return { knee: knee, lean: lean, elbow: angle(W[11 + o], W[13 + o], W[15 + o]), low: wrist > hy - t * 0.2, high: wrist < sy, armOut: armOut };
  }

  function liveCue(me, now) {
    if (now - me.liveAt < 4000 || now - me.lastAt < CUE_GAP || speaking()) return;
    var S = COACH[me.sport], H = me.hist, cue = "";
    me.hist = [];
    if (me.pose && H.length < 5) cue = "Come back into the frame so I can keep coaching you.";
    else if (me.pose) {
      var avg = function (k) { return H.reduce(function (t, m) { return t + (+m[k]); }, 0) / H.length; };
      var knees = H.map(function (m) { return m.knee; }).sort(function (a, b) { return a - b; });
      var leans = H.map(function (m) { return m.lean; }).sort(function (a, b) { return a - b; });
      var s = { kneeMin: knees[Math.floor(knees.length * 0.1)], kneeMax: knees[Math.floor(knees.length * 0.9)],
        lean: leans[Math.floor(leans.length * 0.75)], elbow: avg("elbow"), handLow: avg("low"), handHigh: avg("high"),
        armOut: Math.max.apply(null, H.map(function (m) { return m.armOut; })) };
      var found = S.checks.map(function (f) { return f(s); }).filter(Boolean);
      cue = found.filter(function (c) { return c !== me.prevCue; })[0] || (found.length && me.prevCue !== S.praise ? S.praise : found[0]) || S.praise;
    } else cue = me.cues % 2 ? safetyLine() : S.praise;
    me.cues++;
    if (cue === me.prevCue) cue = cue === S.praise ? "You're doing well. Keep that rhythm going." : S.praise;
    if (me.cues % 4 === 0) cue = "Keep breathing, and rest if you feel tired.";
    me.prevCue = cue;
    say(cue);
  }

  function useClip() {
    if (!blob) return;
    var mp4 = /mp4/i.test(blob.type);
    var file = new File([blob], "kinetic-recording." + (mp4 ? "mp4" : "webm"), { type: blob.type });
    blob = null;
    close();
    window.MoveChatApp.chooseFile(file);
  }
})();
