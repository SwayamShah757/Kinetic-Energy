/* pose.js — loading and normalizing FencingAI pose JSON.
 * Exposes window.PoseKit.
 *
 * Output of PoseKit.parse(raw):
 * {
 *   fps, frameCount, duration,
 *   jointNames: [..],            // normalized snake_case names, index-aligned with frames
 *   index: { name: i },          // joint name -> index
 *   frames: [ [ [x,y,z], ... ], ... ]  // CANONICAL coords: meters, Y up, X = subject's right, Z = forward
 *   raw: original frames (as given, after unit scaling)
 *   info: { verticalAxis, verticalSign, lateralAxis, unitScale, sourceShape, warnings: [] }
 * }
 */
(function (global) {
  "use strict";

  /* ======================================================================
   * JOINT CONFIG — matches the FencingAI Pose API output (24 joints).
   * ====================================================================== */
  var POSE_CONFIG = {
    defaultFps: 30,

    // Joint order assumed when the file does not provide joint names (SMPL 24).
    defaultJointNames: [
      "pelvis", "left_hip", "right_hip", "spine1", "left_knee", "right_knee",
      "spine2", "left_ankle", "right_ankle", "spine3", "left_foot", "right_foot",
      "neck", "left_collar", "right_collar", "head", "left_shoulder", "right_shoulder",
      "left_elbow", "right_elbow", "left_wrist", "right_wrist", "left_hand", "right_hand"
    ],

    // Optional index remap: if the real file uses a different order, set
    // indexRemap[i] = index in the file of our joint i (defaultJointNames order).
    // null = no remap.
    indexRemap: null,

    // Alternative spellings -> canonical name.
    aliases: {
      "hips": "pelvis", "hip": "pelvis", "root": "pelvis", "pelvis_root": "pelvis",
      "l_hip": "left_hip", "lefthip": "left_hip", "left_up_leg": "left_hip", "lhip": "left_hip",
      "r_hip": "right_hip", "righthip": "right_hip", "right_up_leg": "right_hip", "rhip": "right_hip",
      "l_knee": "left_knee", "leftknee": "left_knee", "lknee": "left_knee",
      "r_knee": "right_knee", "rightknee": "right_knee", "rknee": "right_knee",
      "l_ankle": "left_ankle", "leftankle": "left_ankle", "lankle": "left_ankle",
      "r_ankle": "right_ankle", "rightankle": "right_ankle", "rankle": "right_ankle",
      "l_foot": "left_foot", "left_toe": "left_foot", "lfoot": "left_foot",
      "r_foot": "right_foot", "right_toe": "right_foot", "rfoot": "right_foot",
      "l_shoulder": "left_shoulder", "leftshoulder": "left_shoulder",
      "r_shoulder": "right_shoulder", "rightshoulder": "right_shoulder",
      "l_elbow": "left_elbow", "r_elbow": "right_elbow",
      "l_wrist": "left_wrist", "r_wrist": "right_wrist",
      "l_hand": "left_hand", "r_hand": "right_hand",
      "spine_1": "spine1", "spine_2": "spine2", "spine_3": "spine3",
      "left_clavicle": "left_collar", "right_clavicle": "right_collar"
    },

    // Keys that may hold the frame list.
    frameKeys: ["frames", "poses", "pose", "sequence", "keypoints", "joints3d", "joints_3d", "data", "results", "predictions", "output"],
    fpsKeys: ["fps", "frame_rate", "framerate", "frameRate", "sample_rate", "hz", "FPS"],
    nameKeys: ["joint_names", "jointNames", "joint_labels", "names", "keypoints_names", "keypoint_names", "skeleton_names", "joints"],
    timeKeys: ["t", "time", "timestamp", "time_s", "pts"]
  };
  /* ======================= end of JOINT CONFIG ========================== */

  function isNum(v) { return typeof v === "number" && isFinite(v); }
  // Strict numeric check: null, "", booleans and NaN strings are NOT numbers.
  function num(v) {
    if (v == null || typeof v === "boolean" || typeof v === "object") return false;
    if (typeof v === "string") {
      if (!v.trim()) return false;
      if (/^[-+]?nan$/i.test(v.trim())) return false;
    }
    return isFinite(+v);
  }

  function normName(n) {
    var s = String(n).trim().toLowerCase().replace(/[\s\-\.]+/g, "_");
    // "LeftKnee" -> "leftknee" handled by aliases; camelCase split:
    s = String(n).trim().replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[\s\-\.]+/g, "_");
    return POSE_CONFIG.aliases[s] || s;
  }

  // Convert one joint value to [x,y,z] or null.
  function toXYZ(v) {
    if (Array.isArray(v)) {
      if (v.length >= 3 && num(v[0]) && num(v[1]) && num(v[2])) return [+v[0], +v[1], +v[2]];
      return null;
    }
    if (v && typeof v === "object") {
      if (num(v.x) && num(v.y) && num(v.z)) return [+v.x, +v.y, +v.z];
      if (Array.isArray(v.position)) return toXYZ(v.position);
      if (Array.isArray(v.coords)) return toXYZ(v.coords);
      if (Array.isArray(v.xyz)) return toXYZ(v.xyz);
    }
    return null;
  }

  function isFlatNumbers(a) {
    if (!Array.isArray(a) || a.length < 3) return false;
    var anyNum = false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] == null) continue; // missing value in a flat list
      if (typeof a[i] === "object" || typeof a[i] === "boolean" || !num(a[i]) && !(typeof a[i] === "string" && /^nan$/i.test(a[i]))) return false;
      if (num(a[i])) anyNum = true;
    }
    return anyNum;
  }

  // Parse one frame. Returns { joints: [[x,y,z]..] | {name: [x,y,z]}, named: bool, time: number|null }
  function parseFrame(f) {
    var time = null;
    if (f && typeof f === "object" && !Array.isArray(f)) {
      for (var tk = 0; tk < POSE_CONFIG.timeKeys.length; tk++) {
        var tv = f[POSE_CONFIG.timeKeys[tk]];
        if (isNum(tv)) { time = tv; break; }
      }
      if (f.detected === false) return null; // FencingAI: athlete not detected in this frame
      var inner = null;
      var keys = ["joints", "keypoints", "pose", "joints3d", "joints_3d", "points", "landmarks", "positions"];
      for (var k = 0; k < keys.length; k++) {
        if (f[keys[k]] != null) { inner = f[keys[k]]; break; }
      }
      if (inner == null) {
        // The frame itself may be an object keyed by joint name.
        var named = {};
        var count = 0;
        Object.keys(f).forEach(function (key) {
          var p = toXYZ(f[key]);
          if (p) { named[normName(key)] = p; count++; }
        });
        if (count >= 5) return { joints: named, named: true, time: time };
        return null;
      }
      f = inner;
    }
    if (Array.isArray(f)) {
      if (isFlatNumbers(f)) {
        var out = [];
        for (var i = 0; i + 2 < f.length; i += 3) out.push(num(f[i]) && num(f[i + 1]) && num(f[i + 2]) ? [+f[i], +f[i + 1], +f[i + 2]] : null);
        return { joints: out, named: false, time: time };
      }
      if (f.length && typeof f[0] === "object" && !Array.isArray(f[0]) && f[0] !== null && (f[0].name || f[0].joint)) {
        var nm = {};
        f.forEach(function (j) { var p = toXYZ(j); if (p) nm[normName(j.name || j.joint)] = p; });
        return { joints: nm, named: true, time: time };
      }
      var arr = [];
      var anyJoint = false;
      for (var q = 0; q < f.length; q++) {
        var xyz = toXYZ(f[q]);
        if (xyz) anyJoint = true;
        arr.push(xyz); // null = missing joint (null / NaN in the file)
      }
      return arr.length && anyJoint ? { joints: arr, named: false, time: time } : null;
    }
    if (f && typeof f === "object") {
      var named2 = {};
      var c2 = 0;
      Object.keys(f).forEach(function (key) {
        var p = toXYZ(f[key]);
        if (p) { named2[normName(key)] = p; c2++; }
      });
      if (c2 >= 5) return { joints: named2, named: true, time: time };
    }
    return null;
  }

  function looksLikeFrameList(a) {
    if (!Array.isArray(a) || !a.length) return false;
    // A single frame is a list of joints; a frame list's elements are frames.
    var ok = 0, n = Math.min(a.length, 5);
    for (var i = 0; i < n; i++) if (parseFrame(a[i])) ok++;
    if (ok >= Math.ceil(n / 2)) return true;
    // A clip may open with frames where nobody was detected.
    var first = a[0];
    if (first && typeof first === "object" && !Array.isArray(first) && ("joints" in first || "detected" in first)) {
      for (var k = 0; k < a.length; k++) if (parseFrame(a[k])) return true;
    }
    return false;
  }

  function findFrames(raw, depth) {
    depth = depth || 0;
    if (depth > 4 || raw == null) return null;
    if (Array.isArray(raw)) {
      if (looksLikeFrameList(raw)) return { list: raw, shape: "top-level array" };
      return null;
    }
    if (typeof raw !== "object") return null;
    for (var i = 0; i < POSE_CONFIG.frameKeys.length; i++) {
      var key = POSE_CONFIG.frameKeys[i];
      if (raw[key] == null) continue;
      var v = raw[key];
      if (Array.isArray(v) && looksLikeFrameList(v)) return { list: v, shape: "{" + key + ": [...]}" };
      if (v && typeof v === "object" && !Array.isArray(v)) {
        // dict keyed by frame index {"0": frame, "1": frame}
        var ks = Object.keys(v);
        if (ks.length && ks.every(function (x) { return /^\d+$/.test(x); })) {
          ks.sort(function (a, b) { return a - b; });
          var lst = ks.map(function (x) { return v[x]; });
          if (looksLikeFrameList(lst)) return { list: lst, shape: "{" + key + ": {index: frame}}" };
        }
        var nested = findFrames(v, depth + 1);
        if (nested) return nested;
      }
    }
    // dict keyed by frame index at top level
    var keys2 = Object.keys(raw);
    if (keys2.length > 1 && keys2.every(function (x) { return /^\d+$/.test(x); })) {
      keys2.sort(function (a, b) { return a - b; });
      var l2 = keys2.map(function (x) { return raw[x]; });
      if (looksLikeFrameList(l2)) return { list: l2, shape: "object keyed by frame index" };
    }
    return null;
  }

  function findField(raw, keys) {
    if (!raw || typeof raw !== "object") return undefined;
    for (var i = 0; i < keys.length; i++) if (raw[keys[i]] != null) return raw[keys[i]];
    // one level down (e.g. meta.fps)
    var subs = ["meta", "metadata", "info", "header", "video"];
    for (var s = 0; s < subs.length; s++) {
      var o = raw[subs[s]];
      if (o && typeof o === "object") {
        for (var j = 0; j < keys.length; j++) if (isNum(o[keys[j]])) return o[keys[j]];
      }
    }
    return undefined;
  }

  function median(arr) {
    if (!arr.length) return NaN;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function percentile(arr, p) {
    if (!arr.length) return NaN;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var idx = Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * p)));
    return a[idx];
  }

  // Multi-person results: { people: [ { person, target, summary, frames }, ... ] }
  function peopleList(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (Array.isArray(raw.people) && raw.people.length && raw.people.some(function (p) { return p && typeof p === "object"; })) return raw.people;
    return null;
  }

  function listPeople(raw) {
    if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch (e) { return []; } }
    var pl = peopleList(raw);
    if (!pl) return [];
    return pl.map(function (p, i) {
      var n = p && p.person != null ? p.person : i + 1;
      var fc = p && Array.isArray(p.frames) ? p.frames.length : 0;
      return { index: i, label: "Person " + n + (fc ? " (" + fc + " frames)" : "") };
    });
  }

  // Read axis directions from coordinate_system. Returns null if it can't be understood.
  function axesFromCoordinateSystem(cs) {
    if (!cs || typeof cs !== "object") return null;
    var axes = cs.axes || cs.axis || cs.directions;
    var desc = [null, null, null];
    if (Array.isArray(axes) && axes.length >= 3) {
      for (var i = 0; i < 3; i++) desc[i] = typeof axes[i] === "string" ? axes[i] : (axes[i] && (axes[i].direction || axes[i].description || axes[i].name));
    } else if (axes && typeof axes === "object") {
      ["x", "y", "z"].forEach(function (k, i) {
        var v = axes[k] != null ? axes[k] : axes[k.toUpperCase()];
        desc[i] = typeof v === "string" ? v : (v && typeof v === "object" ? (v.direction || v.description || v.name || null) : null);
      });
    } else {
      var up = cs.up || cs.up_axis || cs.vertical_axis || cs.verticalAxis;
      if (typeof up === "string") {
        var mm = up.trim().toLowerCase().match(/^([+-]?)([xyz])$/);
        if (mm) desc["xyz".indexOf(mm[2])] = mm[1] === "-" ? "down" : "up";
      }
    }
    if (!desc.some(Boolean)) return null;
    var res = { verticalAxis: null, verticalSign: 1, lateralAxis: null, lateralPositive: null, depthAxis: null, depthSign: 1, desc: desc };
    for (var a = 0; a < 3; a++) {
      var d = desc[a] ? String(desc[a]).toLowerCase() : "";
      if (!d) continue;
      if (/\bup\b|gravity|vertical|upward/.test(d) && !/\bdown\b/.test(d)) { res.verticalAxis = a; res.verticalSign = 1; }
      else if (/\bdown\b|downward/.test(d)) { res.verticalAxis = a; res.verticalSign = -1; }
      else if (/\bleft\b/.test(d) && !/\bright\b/.test(d)) { res.lateralAxis = a; res.lateralPositive = "left"; }
      else if (/\bright\b/.test(d)) { res.lateralAxis = a; res.lateralPositive = "right"; }
      else if (/face|forward|facing|front/.test(d) && !/backward|behind/.test(d)) { res.depthAxis = a; res.depthSign = 1; }
      else if (/backward|behind/.test(d)) { res.depthAxis = a; res.depthSign = -1; }
    }
    if (res.verticalAxis == null) return null;
    return res;
  }

  function unitScaleFromCoordinateSystem(cs) {
    if (!cs || typeof cs !== "object") return null;
    var u = cs.units || cs.unit;
    if (typeof u !== "string") return null;
    u = u.toLowerCase().trim();
    if (/^(m|meter|meters|metre|metres)$/.test(u)) return 1;
    if (/^(cm|centimeter|centimeters|centimetre|centimetres)$/.test(u)) return 0.01;
    if (/^(mm|millimeter|millimeters|millimetre|millimetres)$/.test(u)) return 0.001;
    return null;
  }

  function parse(raw, personIndex) {
    if (typeof raw === "string") {
      try { raw = JSON.parse(raw); } catch (e) {
        try { raw = JSON.parse(raw.replace(/([:\[,\s])(-?Infinity|NaN)(?=[\s,\]}])/g, "$1null")); }
        catch (e2) { throw new Error("That file isn't valid JSON (" + e.message + ")."); }
      }
    }
    if (raw == null || typeof raw !== "object") throw new Error("Pose data must be a JSON object or array.");

    var peopleInfo = null;
    var topRaw = raw;
    var pl = peopleList(raw);
    if (pl && !(Array.isArray(raw.frames) && raw.frames.length)) {
      var pi = personIndex == null ? 0 : Math.max(0, Math.min(pl.length - 1, personIndex | 0));
      var entry = pl[pi];
      if (!entry || typeof entry !== "object") throw new Error("Person " + (pi + 1) + " has no data in this file.");
      // Person entries inherit video / coordinate_system / joint_names / skeleton from the top level.
      raw = {};
      Object.keys(topRaw).forEach(function (k) { if (k !== "people") raw[k] = topRaw[k]; });
      Object.keys(entry).forEach(function (k) { if (entry[k] != null) raw[k] = entry[k]; });
      peopleInfo = {
        count: pl.length, index: pi,
        number: entry.person != null ? entry.person : pi + 1,
        list: listPeople(topRaw)
      };
    }

    var found = findFrames(raw);
    if (!found) throw new Error("Couldn't find a list of frames in this file. Expected something like {frames:[{joints:[[x,y,z],...]}]}.");

    var warnings = [];
    var parsed = [];
    for (var i = 0; i < found.list.length; i++) {
      var pf = parseFrame(found.list[i]);
      if (pf) parsed.push(pf);
      else parsed.push(null); // keep timing; filled later
    }
    var good = parsed.filter(Boolean);
    if (good.length < 2) throw new Error("Found frames, but couldn't read 3D joint coordinates from them.");
    if (good.length < parsed.length) warnings.push((parsed.length - good.length) + " frame(s) could not be read and were filled from neighbours.");

    // Joint names
    var namesRaw = findField(raw, POSE_CONFIG.nameKeys);
    var names = null;
    if (Array.isArray(namesRaw) && namesRaw.length && typeof namesRaw[0] === "string") names = namesRaw.map(normName);
    else if (namesRaw && typeof namesRaw === "object" && !Array.isArray(namesRaw)) {
      // {name: index}
      var pairs = Object.keys(namesRaw).filter(function (k) { return isNum(namesRaw[k]); });
      if (pairs.length) {
        names = [];
        pairs.forEach(function (k) { names[+namesRaw[k]] = normName(k); });
      }
    }

    var firstGood = good[0];
    var jointNames;
    var frames = [];

    if (firstGood.named) {
      jointNames = names || Object.keys(firstGood.joints);
      // ensure canonical names present in data but not in names list are kept
      var extra = {};
      good.forEach(function (g) { Object.keys(g.joints).forEach(function (k) { extra[k] = 1; }); });
      Object.keys(extra).forEach(function (k) { if (jointNames.indexOf(k) < 0) jointNames.push(k); });
      parsed.forEach(function (g) {
        if (!g) { frames.push(null); return; }
        frames.push(jointNames.map(function (n) { return g.joints[n] ? g.joints[n].slice() : [NaN, NaN, NaN]; }));
      });
    } else {
      var jc = firstGood.joints.length;
      jointNames = names && names.length >= jc ? names.slice(0, jc) : POSE_CONFIG.defaultJointNames.slice(0, jc);
      while (jointNames.length < jc) jointNames.push("joint_" + jointNames.length);
      if (!names) warnings.push("No joint names in file; assumed SMPL " + jc + "-joint order.");
      parsed.forEach(function (g) {
        if (!g) { frames.push(null); return; }
        var fr = g.joints.map(function (p) { return p ? p.slice() : [NaN, NaN, NaN]; });
        if (POSE_CONFIG.indexRemap && !names) {
          fr = POSE_CONFIG.indexRemap.map(function (src) { return g.joints[src] ? g.joints[src].slice() : [NaN, NaN, NaN]; });
          jointNames = POSE_CONFIG.defaultJointNames.slice(0, fr.length);
        }
        frames.push(fr);
      });
    }

    // Fill missing frames from nearest valid neighbour
    for (var f = 0; f < frames.length; f++) {
      if (frames[f]) continue;
      var a = f - 1; while (a >= 0 && !frames[a]) a--;
      var b = f + 1; while (b < frames.length && !frames[b]) b++;
      var src = a >= 0 ? frames[a] : frames[b];
      frames[f] = src.map(function (p) { return p ? p.slice() : [NaN, NaN, NaN]; });
    }

    // Fill missing (null/NaN) joints by interpolating between the nearest valid
    // neighbours in time (copying the nearest one at the clip edges). A joint that
    // is missing in every frame stays NaN; metrics and drawing skip NaN joints.
    var J = jointNames.length;
    var missingJointCount = 0, filledJointCount = 0, neverSeen = [];
    function valid(p) { return p && p.length >= 3 && isNum(p[0]) && isNum(p[1]) && isNum(p[2]); }
    for (var jj = 0; jj < J; jj++) {
      var validIdx = [];
      for (var ff = 0; ff < frames.length; ff++) {
        if (!frames[ff][jj]) frames[ff][jj] = [NaN, NaN, NaN];
        if (valid(frames[ff][jj])) validIdx.push(ff); else missingJointCount++;
      }
      if (!validIdx.length) { neverSeen.push(jointNames[jj]); continue; }
      var vi = 0;
      for (ff = 0; ff < frames.length; ff++) {
        if (valid(frames[ff][jj])) continue;
        while (vi < validIdx.length && validIdx[vi] < ff) vi++;
        var nb = vi > 0 ? validIdx[vi - 1] : -1;
        var na = vi < validIdx.length ? validIdx[vi] : -1;
        if (nb >= 0 && na >= 0) {
          var w = (ff - nb) / (na - nb), pb = frames[nb][jj], pa = frames[na][jj];
          frames[ff][jj] = [pb[0] + (pa[0] - pb[0]) * w, pb[1] + (pa[1] - pb[1]) * w, pb[2] + (pa[2] - pb[2]) * w];
        } else {
          frames[ff][jj] = frames[nb >= 0 ? nb : na][jj].slice();
        }
        filledJointCount++;
      }
    }
    if (filledJointCount) warnings.push(filledJointCount + " missing joint position(s) (null/NaN) were filled from neighbouring frames." + (missingJointCount > filledJointCount ? " " + (missingJointCount - filledJointCount) + " could not be filled." : ""));
    if (neverSeen.length) warnings.push("Joints never detected: " + neverSeen.join(", ") + ".");

    var index = {};
    jointNames.forEach(function (n, idx) { if (index[n] == null) index[n] = idx; });

    // FPS: prefer video.fps (FencingAI: t = i / video.fps), then other fps keys, then timestamps.
    var fps = NaN;
    if (raw.video && typeof raw.video === "object" && num(raw.video.fps) && +raw.video.fps > 0) fps = +raw.video.fps;
    if (!isNum(fps) || fps <= 0) fps = +findField(raw, POSE_CONFIG.fpsKeys);
    if (!isNum(fps) || fps <= 0) {
      var times = parsed.map(function (g) { return g ? g.time : null; }).filter(function (t) { return t != null; });
      if (times.length > 2) {
        var dt = (times[times.length - 1] - times[0]) / (times.length - 1);
        if (dt > 5) dt /= 1000; // milliseconds
        if (dt > 0) fps = Math.round((1 / dt) * 100) / 100;
      }
    }
    if (!isNum(fps) || fps <= 0) { fps = POSE_CONFIG.defaultFps; warnings.push("No fps in file; assumed " + fps + " fps."); }

    // Units: prefer coordinate_system.units, else estimate from median head-to-ankle distance (~1.3-1.6 m for an adult)
    var unitScale = 1;
    var csScale = unitScaleFromCoordinateSystem(raw.coordinate_system);
    var unitsKnown = csScale != null;
    if (unitsKnown) unitScale = csScale;
    var headI = index.head != null ? index.head : index.neck;
    var ankI = [index.left_ankle, index.right_ankle].filter(function (x) { return x != null; });
    if (!unitsKnown && headI != null && ankI.length) {
      var ds = [];
      frames.forEach(function (fr) {
        ankI.forEach(function (ai) {
          var h = fr[headI], an = fr[ai];
          ds.push(Math.sqrt(Math.pow(h[0] - an[0], 2) + Math.pow(h[1] - an[1], 2) + Math.pow(h[2] - an[2], 2)));
        });
      });
      var body = median(ds);
      if (body > 20 && body < 500) { unitScale = 0.01; warnings.push("Coordinates looked like centimeters; converted to meters."); }
      else if (body >= 500) { unitScale = 0.001; warnings.push("Coordinates looked like millimeters; converted to meters."); }
    }
    if (unitScale !== 1) {
      frames.forEach(function (fr) { fr.forEach(function (p) { p[0] *= unitScale; p[1] *= unitScale; p[2] *= unitScale; }); });
    }

    // ---- Axes: prefer coordinate_system axis directions, fall back to auto-detection ----
    var info = { verticalAxis: 1, verticalSign: 1, lateralAxis: 0, lateralSign: 1, depthAxis: 2, depthSign: 1, unitScale: unitScale, sourceShape: found.shape, warnings: warnings, axisSource: "auto", unitsSource: unitsKnown ? "coordinate_system" : "estimated" };
    function idx(n) { return index[n]; }
    function fin(p) { return p && isNum(p[0]) && isNum(p[1]) && isNum(p[2]); }
    function autoVertical() {
      var topI = idx("head") != null ? idx("head") : idx("neck");
      var bottomIs = ["left_ankle", "right_ankle", "left_foot", "right_foot"].map(idx).filter(function (x) { return x != null; });
      if (topI != null && bottomIs.length) {
        var sums = [0, 0, 0];
        frames.forEach(function (fr) {
          bottomIs.forEach(function (bi) {
            if (!fin(fr[topI]) || !fin(fr[bi])) return;
            for (var ax = 0; ax < 3; ax++) sums[ax] += fr[topI][ax] - fr[bi][ax];
          });
        });
        var best = 0;
        for (var ax2 = 1; ax2 < 3; ax2++) if (Math.abs(sums[ax2]) > Math.abs(sums[best])) best = ax2;
        return { axis: best, sign: sums[best] >= 0 ? 1 : -1 };
      }
      warnings.push("Head/ankle joints missing; assumed Y is up.");
      return { axis: 1, sign: 1 };
    }
    function autoLateralSign(la) {
      var lh = idx("left_hip"), rh = idx("right_hip");
      if (lh == null || rh == null) { lh = idx("left_shoulder"); rh = idx("right_shoulder"); }
      if (lh == null || rh == null) return 1;
      var sum = 0;
      frames.forEach(function (fr) { if (fin(fr[rh]) && fin(fr[lh])) sum += fr[rh][la] - fr[lh][la]; });
      return sum >= 0 ? 1 : -1; // +X = subject's right
    }

    var csAxes = axesFromCoordinateSystem(raw.coordinate_system);
    if (csAxes) {
      info.axisSource = "coordinate_system";
      info.verticalAxis = csAxes.verticalAxis;
      info.verticalSign = csAxes.verticalSign;
      var rest = [0, 1, 2].filter(function (x) { return x !== info.verticalAxis; });
      if (csAxes.lateralAxis != null && csAxes.lateralAxis !== info.verticalAxis) {
        info.lateralAxis = csAxes.lateralAxis;
        info.lateralSign = csAxes.lateralPositive === "left" ? -1 : 1; // canonical +X = subject's right
      } else {
        info.lateralAxis = rest[0];
        info.lateralSign = autoLateralSign(rest[0]);
      }
      info.depthAxis = [0, 1, 2].filter(function (x) { return x !== info.verticalAxis && x !== info.lateralAxis; })[0];
      info.depthSign = (csAxes.depthAxis === info.depthAxis) ? csAxes.depthSign : 1;
      info.axisDescriptions = csAxes.desc;
    } else {
      var av = autoVertical();
      info.verticalAxis = av.axis;
      info.verticalSign = av.sign;
      var remaining = [0, 1, 2].filter(function (x) { return x !== info.verticalAxis; });
      var lh = idx("left_hip"), rh = idx("right_hip");
      if (lh == null || rh == null) { lh = idx("left_shoulder"); rh = idx("right_shoulder"); }
      if (lh != null && rh != null) {
        var lat = [0, 0, 0];
        frames.forEach(function (fr) { if (!fin(fr[rh]) || !fin(fr[lh])) return; for (var q = 0; q < 3; q++) lat[q] += fr[rh][q] - fr[lh][q]; });
        var la = Math.abs(lat[remaining[0]]) >= Math.abs(lat[remaining[1]]) ? remaining[0] : remaining[1];
        info.lateralAxis = la;
        info.lateralSign = lat[la] >= 0 ? 1 : -1; // +X = subject's right
      } else {
        info.lateralAxis = remaining[0];
        warnings.push("Hip joints missing; lateral axis guessed.");
      }
      info.depthAxis = [0, 1, 2].filter(function (x) { return x !== info.verticalAxis && x !== info.lateralAxis; })[0];
      // Forward: toes are in front of ankles.
      var fwd = 0, pairs2 = [["left_foot", "left_ankle"], ["right_foot", "right_ankle"]];
      pairs2.forEach(function (pr) {
        var fi = idx(pr[0]), ai = idx(pr[1]);
        if (fi == null || ai == null) return;
        frames.forEach(function (fr) { if (fin(fr[fi]) && fin(fr[ai])) fwd += fr[fi][info.depthAxis] - fr[ai][info.depthAxis]; });
      });
      info.depthSign = fwd >= 0 ? 1 : -1;
    }
    // Keep a right-handed frame: if the mapping flips handedness, flip depth.
    // Handedness of permutation (lateral, vertical, depth):
    var perm = [info.lateralAxis, info.verticalAxis, info.depthAxis];
    var inversions = 0;
    for (var p1 = 0; p1 < 3; p1++) for (var p2 = p1 + 1; p2 < 3; p2++) if (perm[p1] > perm[p2]) inversions++;
    var handed = (inversions % 2 === 0 ? 1 : -1) * info.lateralSign * info.verticalSign * info.depthSign;
    if (handed < 0) { info.depthSign = -info.depthSign; info.depthFlippedForHandedness = true; }

    var canonical = frames.map(function (fr) {
      return fr.map(function (p) {
        if (!fin(p)) return [NaN, NaN, NaN];
        return [
          info.lateralSign * p[info.lateralAxis],
          info.verticalSign * p[info.verticalAxis],
          info.depthSign * p[info.depthAxis]
        ];
      });
    });

    var required = ["pelvis", "left_knee", "right_knee", "left_ankle", "right_ankle"];
    var missing = required.filter(function (n) { return index[n] == null; });
    if (missing.length) warnings.push("Missing joints: " + missing.join(", ") + ". Some metrics may be unavailable.");

    // 2D joints (pixels in the original video) for the overlay on the user's video.
    var joints2d = null;
    if ((found.list || []).some(function (fr) { return fr && Array.isArray(fr.joints_2d); })) {
      joints2d = found.list.map(function (fr) {
        if (!fr || fr.detected === false || !Array.isArray(fr.joints_2d)) return null;
        return fr.joints_2d.map(function (p) { return Array.isArray(p) && num(p[0]) && num(p[1]) ? [+p[0], +p[1]] : null; });
      });
    }
    var cs = raw.coordinate_system && typeof raw.coordinate_system === "object" ? raw.coordinate_system : {};
    var opts = raw.options && typeof raw.options === "object" ? raw.options : {};
    var vid = raw.video && typeof raw.video === "object" ? raw.video : {};
    var csText = JSON.stringify(cs).toLowerCase();
    var floorIsZero = info.axisSource === "coordinate_system" && info.verticalSign > 0 &&
      (/y\s*=\s*0|floor at|on the floor/.test(csText) || cs.space === "world") && opts.level_floor !== false;
    info.floorIsZero = floorIsZero;
    info.world = cs.space == null || cs.space === "world";
    var bones = Array.isArray(raw.skeleton) ? raw.skeleton.filter(function (b) {
      return Array.isArray(b) && jointNames[b[0]] != null && jointNames[b[1]] != null;
    }).map(function (b) { return [jointNames[b[0]], jointNames[b[1]]]; }) : null;

    return {
      joints2d: joints2d,
      skeleton: bones && bones.length ? bones : null,
      video: { width: num(vid.width) ? +vid.width : null, height: num(vid.height) ? +vid.height : null,
        start: num(opts.start) ? +opts.start : (num(vid.start_s) ? +vid.start_s : 0) },
      model: raw.model || null,
      fps: fps,
      frameCount: canonical.length,
      duration: canonical.length / fps,
      jointNames: jointNames,
      index: index,
      frames: canonical,
      people: peopleInfo,
      interpolatedFrames: (found.list || []).map(function (fr, i) { return fr && fr.interpolated ? i : -1; }).filter(function (i) { return i >= 0; }),
      info: info
    };
  }

  function axisName(a) { return ["X", "Y", "Z"][a]; }

  global.PoseKit = {
    CONFIG: POSE_CONFIG,
    parse: parse,
    listPeople: listPeople,
    axisName: axisName,
    median: median,
    percentile: percentile
  };
})(typeof window !== "undefined" ? window : globalThis);
