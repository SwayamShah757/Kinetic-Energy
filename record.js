/* record.js — "Record with camera" on the main screen.
 * Consent -> live preview (front/back switch) -> 3-2-1 countdown -> record (auto-stop at 60 s)
 * -> Stop -> Retake or "Use this clip". The clip is handed to the normal upload flow
 * (MoveChatApp.chooseFile), so trim and Analyze work exactly as for a chosen file.
 * Prefers video/mp4; falls back to WebM, which server.py converts to MP4 with ffmpeg.
 * The camera is only video (no microphone) and is switched off whenever this screen closes.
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
      '<li>Only film people who agree to be filmed. For athletes under 13, a parent or guardian should say yes first.</li>' +
      '</ul>' +
      '<label class="rec-check"><input type="checkbox" id="recOk"> I agree to use the camera</label>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" id="recStart" disabled>Continue</button>' +
      '<button type="button" class="btn" data-rec="close">Cancel</button></div>';
    q("#recOk").addEventListener("change", function (e) { q("#recStart").disabled = !e.target.checked; });
    q("#recStart").addEventListener("click", function () { startCamera(); });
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
      '<div class="rec-stage"><video id="recLive" playsinline muted autoplay></video><div id="recCount" class="rec-count" hidden></div><div id="recTimer" class="rec-timer" hidden><span class="rec-dot"></span><span id="recTime">0:00</span> / 1:00</div></div>' +
      '<p class="rec-tip">Tip: keep your <b>whole body in frame</b>, and film <b>side-on</b>.</p>' +
      '<div class="rec-actions"><button type="button" class="btn btn-primary" id="recGo">Start recording</button>' +
      (cams.length > 1 ? '<button type="button" class="btn" id="recFlip">Switch camera</button>' : '') +
      '<button type="button" class="btn" id="recStop" hidden>Stop</button>' +
      '<button type="button" class="btn" data-rec="close">Cancel</button></div>';
    var v = q("#recLive");
    v.srcObject = stream;
    v.play().catch(function () {});
    q("#recGo").addEventListener("click", countdown);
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
    timer = setInterval(function () {
      var s = (Date.now() - startedAt) / 1000;
      var t = q("#recTime"); if (t) t.textContent = "0:" + String(Math.min(MAX_SECONDS, Math.floor(s))).padStart(2, "0");
      if (s >= MAX_SECONDS) stopRecording();
    }, 200);
  }

  function stopRecording() {
    clearInterval(timer); timer = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  function review() {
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

  function useClip() {
    if (!blob) return;
    var mp4 = /mp4/i.test(blob.type);
    var file = new File([blob], "kinetic-recording." + (mp4 ? "mp4" : "webm"), { type: blob.type });
    blob = null;
    close();
    window.MoveChatApp.chooseFile(file);
  }
})();
