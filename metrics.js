/* metrics.js — movement metrics computed from normalized pose data.
 * Exposes window.MetricsKit.compute(pose) -> metrics object.
 * All distances in meters internally; helpers convert to cm for display.
 */
(function (global) {
  "use strict";

  var G = 9.81;

  function smooth(arr, win) {
    win = win || 5;
    var half = Math.floor(win / 2);
    var out = new Array(arr.length);
    for (var i = 0; i < arr.length; i++) {
      var s = 0, n = 0;
      for (var k = i - half; k <= i + half; k++) {
        if (k >= 0 && k < arr.length && isFinite(arr[k])) { s += arr[k]; n++; }
      }
      out[i] = n ? s / n : arr[i];
    }
    return out;
  }

  function median(a) {
    var b = a.filter(isFinite).slice().sort(function (x, y) { return x - y; });
    if (!b.length) return NaN;
    var m = Math.floor(b.length / 2);
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  function percentile(a, p) {
    var b = a.filter(isFinite).slice().sort(function (x, y) { return x - y; });
    if (!b.length) return NaN;
    return b[Math.min(b.length - 1, Math.max(0, Math.round((b.length - 1) * p)))];
  }
  function argmax(a, from, to) {
    from = from || 0; to = to == null ? a.length - 1 : to;
    var bi = -1;
    for (var i = from; i <= to; i++) if (isFinite(a[i]) && (bi < 0 || a[i] > a[bi])) bi = i;
    return bi < 0 ? from : bi;
  }
  function argmin(a, from, to) {
    from = from || 0; to = to == null ? a.length - 1 : to;
    var bi = -1;
    for (var i = from; i <= to; i++) if (isFinite(a[i]) && (bi < 0 || a[i] < a[bi])) bi = i;
    return bi < 0 ? from : bi;
  }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function norm(a) { return Math.sqrt(dot(a, a)); }
  function finP(p) { return !!p && isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2]); }
  function angleAt(a, b, c) {
    if (!finP(a) || !finP(b) || !finP(c)) return NaN;
    var u = sub(a, b), v = sub(c, b);
    var d = norm(u) * norm(v);
    if (!d) return NaN;
    var cs = Math.max(-1, Math.min(1, dot(u, v) / d));
    return Math.acos(cs) * 180 / Math.PI;
  }

  function compute(pose) {
    var F = pose.frames, N = F.length, fps = pose.fps, ix = pose.index;
    var dt = 1 / fps;
    var t = function (i) { return i / fps; };
    function has(n) { return ix[n] != null; }
    function P(i, n) { return F[i][ix[n]]; }
    function coord(i, n, axis) { var p = P(i, n); return finP(p) ? p[axis] : NaN; }
    function series(n, axis) {
      var out = new Array(N);
      for (var i = 0; i < N; i++) out[i] = coord(i, n, axis);
      return fillGaps(out);
    }
    // Linearly interpolate non-finite samples (edges copy the nearest finite one).
    function fillGaps(out) {
      var good = [];
      for (var i = 0; i < out.length; i++) if (isFinite(out[i])) good.push(i);
      if (!good.length || good.length === out.length) return out;
      for (i = 0; i < out.length; i++) {
        if (isFinite(out[i])) continue;
        var b = -1, a = -1;
        for (var g = 0; g < good.length; g++) { if (good[g] < i) b = good[g]; else { a = good[g]; break; } }
        if (b >= 0 && a >= 0) out[i] = out[b] + (out[a] - out[b]) * (i - b) / (a - b);
        else out[i] = out[b >= 0 ? b : a];
      }
      return out;
    }
    function maxFinite(a) { var m = -Infinity; a.forEach(function (v) { if (isFinite(v) && v > m) m = v; }); return m; }
    function minFinite(a) { var m = Infinity; a.forEach(function (v) { if (isFinite(v) && v < m) m = v; }); return m; }

    var warnings = [];
    var pelvisName = has("pelvis") ? "pelvis" : (has("left_hip") ? "left_hip" : pose.jointNames[0]);
    var pelvisY = smooth(series(pelvisName, 1), 5);
    var pelvisX = smooth(series(pelvisName, 0), 5);
    var pelvisZ = smooth(series(pelvisName, 2), 5);

    // Foot height: use feet if present, else ankles.
    var footL = has("left_foot") ? "left_foot" : "left_ankle";
    var footR = has("right_foot") ? "right_foot" : "right_ankle";
    var footLY = has(footL) ? smooth(series(footL, 1), 3) : null;
    var footRY = has(footR) ? smooth(series(footR, 1), 3) : null;
    var footLow = new Array(N), footAvg = new Array(N);
    for (var i = 0; i < N; i++) {
      var a = footLY ? footLY[i] : pelvisY[i], b = footRY ? footRY[i] : pelvisY[i];
      footLow[i] = Math.min(a, b);
      footAvg[i] = (a + b) / 2;
    }
    // FencingAI world space: the floor is y = 0.
    var floorIsZero = !!(pose.info && pose.info.floorIsZero);
    var ground = floorIsZero ? 0 : percentile(footLow, 0.1);

    // Horizontal speed of each foot (for contact detection).
    function horizSpeed(n) {
      if (!has(n)) return null;
      var out = new Array(N);
      for (var q = 0; q < N; q++) {
        var p0 = P(Math.max(0, q - 1), n), p1 = P(Math.min(N - 1, q + 1), n);
        var span = (Math.min(N - 1, q + 1) - Math.max(0, q - 1)) / fps;
        out[q] = span > 0 && finP(p0) && finP(p1) ? Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) / span : NaN;
      }
      return smooth(fillGaps(out), 3);
    }

    // ---- Ground contact / flight ----
    // A foot is in contact if it is near ITS OWN lowest level, or if it is nearly
    // still horizontally and not far above that level (e.g. a back foot resting on
    // the toes in a fencing stance). The body is grounded if either foot is in contact.
    function footContact(fy, n) {
      if (!fy) return null;
      var g = percentile(fy, 0.1);
      var hs = horizSpeed(n);
      var c = new Array(N);
      for (var q = 0; q < N; q++) {
        c[q] = fy[q] <= g + 0.035 || (hs && hs[q] < 0.6 && fy[q] <= g + 0.12);
      }
      return c;
    }
    var contactL = footContact(footLY, footL), contactR = footContact(footRY, footR);
    var grounded = new Array(N);
    for (i = 0; i < N; i++) {
      if (contactL && contactR) grounded[i] = contactL[i] || contactR[i];
      else if (contactL || contactR) grounded[i] = (contactL || contactR)[i];
      else grounded[i] = true;
    }
    // Bridge single-frame contact dropouts.
    for (i = 1; i < N - 1; i++) if (!grounded[i] && grounded[i - 1] && grounded[i + 1]) grounded[i] = true;

    // ---- Joint angles ----
    function angleSeries(a, b, c) {
      if (!has(a) || !has(b) || !has(c)) return null;
      var out = new Array(N);
      for (var i = 0; i < N; i++) out[i] = angleAt(P(i, a), P(i, b), P(i, c));
      return smooth(out, 5);
    }
    var kneeL = angleSeries("left_hip", "left_knee", "left_ankle");
    var kneeR = angleSeries("right_hip", "right_knee", "right_ankle");
    function hipAngle(side) {
      var sh = side + "_shoulder";
      var top = has(sh) ? sh : "neck";
      return angleSeries(top, side + "_hip", side + "_knee");
    }
    var hipL = hipAngle("left"), hipR = hipAngle("right");

    function stats(s) {
      if (!s || !s.some(isFinite)) return null;
      var mn = argmin(s), mx = argmax(s);
      return { min: s[mn], minFrame: mn, minTime: t(mn), max: s[mx], maxFrame: mx, maxTime: t(mx) };
    }


    // Standing baseline: pelvis height when grounded and legs fairly straight.
    var kneeAvg = new Array(N);
    for (i = 0; i < N; i++) {
      var kl = kneeL ? kneeL[i] : 180, kr = kneeR ? kneeR[i] : 180;
      kneeAvg[i] = (kl + kr) / 2;
    }
    var upright = [];
    for (i = 0; i < N; i++) if (grounded[i] && kneeAvg[i] > 145) upright.push(pelvisY[i]);
    var standingPelvis;
    if (upright.length >= 3) standingPelvis = median(upright);
    else {
      var gp = [];
      for (i = 0; i < N; i++) if (grounded[i]) gp.push(pelvisY[i]);
      standingPelvis = gp.length ? percentile(gp, 0.9) : percentile(pelvisY, 0.5);
      warnings.push("Few upright standing frames; standing baseline estimated.");
    }

    // Flight segments: not grounded for at least ~0.12 s, and pelvis above standing - small margin.
    var jumps = [];
    var minFlight = Math.max(2, Math.round(0.12 * fps));
    i = 0;
    while (i < N) {
      if (!grounded[i]) {
        var j = i;
        while (j + 1 < N && !grounded[j + 1]) j++;
        // airborne if the segment is bounded by ground on both sides (or clip edges) and long enough
        if (j - i + 1 >= minFlight) {
          var apex = argmax(pelvisY, i, j);
          var fapex = argmax(footLow, i, j);
          var takeoff = Math.max(0, i - 1);
          var landing = Math.min(N - 1, j + 1);
          var rise = pelvisY[apex] - standingPelvis;
          // A real jump is ballistic: flight time t implies height g*t^2/8. Steps and
          // bounces where a foot stays raised give long "flights" with little rise.
          var flightT = (landing - takeoff) / fps;
          var ballisticCm = G * flightT * flightT / 8 * 100;
          var consistent = rise * 100 >= 0.45 * ballisticCm || ballisticCm < 8;
          var clearance = footLow[fapex] - ground;
          if (rise > 0.05 && consistent && clearance > 0.05 && flightT <= 1.5) {
            jumps.push({
              index: jumps.length + 1,
              takeoffFrame: takeoff, landingFrame: landing,
              takeoffTime: t(takeoff), landingTime: t(landing),
              flightTime: (landing - takeoff) / fps,
              apexFrame: apex, apexTime: t(apex),
              pelvisRise: rise,
              pelvisRiseCm: rise * 100,
              footClearance: footLow[fapex] - ground,
              footClearanceCm: (footLow[fapex] - ground) * 100,
              flightHeightCm: G * Math.pow((landing - takeoff) / fps, 2) / 8 * 100
            });
          }
        }
        i = j + 1;
      } else i++;
    }

    var bestJump = null;
    jumps.forEach(function (jp) { if (!bestJump || jp.pelvisRise > bestJump.pelvisRise) bestJump = jp; });

    // ---- Squat depth: deepest pelvis drop below standing while grounded ----
    // Height of the hips above the feet is the steadiest depth measure.
    var hipAboveFeet = pelvisY.map(function (y, k) { return y - (footLY || footRY ? footLow[k] : ground); });
    var depthSeries = pelvisY.map(function (y, k) { return grounded[k] ? Math.max(0, standingPelvis - y) : 0; });
    var deepI = argmax(depthSeries);
    var squat = { depth: depthSeries[deepI], depthCm: depthSeries[deepI] * 100, frame: deepI, time: t(deepI),
      hipAboveFeetCm: hipAboveFeet[deepI] * 100 };

    // ---- Knee valgus: knee medial to the hip-ankle line, frontal plane (X vs Y) ----
    function valgusSeries(side) {
      var h = side + "_hip", k = side + "_knee", an = side + "_ankle";
      if (!has(h) || !has(k) || !has(an)) return null;
      var out = new Array(N);
      var medial = side === "left" ? 1 : -1; // +X is subject's right; left knee moves +X to go inward
      for (var q = 0; q < N; q++) {
        var H = P(q, h), K = P(q, k), A = P(q, an);
        if (!finP(H) || !finP(K) || !finP(A)) { out[q] = NaN; continue; }
        var denom = H[1] - A[1];
        var frac = Math.abs(denom) > 1e-6 ? (H[1] - K[1]) / denom : 0.5;
        frac = Math.max(0, Math.min(1, frac));
        // Measure along the body's own left-right axis so it works whichever way the athlete faces.
        var lx = 1, lz = 0;
        var LH = has("left_hip") ? P(q, "left_hip") : null, RH = has("right_hip") ? P(q, "right_hip") : null;
        if (finP(LH) && finP(RH)) {
          var hx = RH[0] - LH[0], hz = RH[2] - LH[2], hl = Math.hypot(hx, hz);
          if (hl > 0.05) { lx = hx / hl; lz = hz / hl; }
        }
        var ox = K[0] - (H[0] + frac * (A[0] - H[0])), oz = K[2] - (H[2] + frac * (A[2] - H[2]));
        out[q] = medial * (ox * lx + oz * lz);
      }
      return smooth(out, 5);
    }
    var valgL = valgusSeries("left"), valgR = valgusSeries("right");
    function valgStat(s) {
      if (!s) return null;
      var m = argmax(s);
      return { maxInward: Math.max(0, s[m]), maxInwardCm: Math.max(0, s[m]) * 100, frame: m, time: t(m), series: s };
    }
    var valgus = { left: valgStat(valgL), right: valgStat(valgR) };
    if (valgus.left && valgus.right) {
      valgus.worseSide = valgus.left.maxInward >= valgus.right.maxInward ? "left" : "right";
    }

    // ---- Speeds ----
    function speedSeries(n) {
      if (!has(n)) return null;
      var out = new Array(N);
      for (var q = 0; q < N; q++) {
        var p0 = F[Math.max(0, q - 1)][ix[n]], p1 = F[Math.min(N - 1, q + 1)][ix[n]];
        var span = (Math.min(N - 1, q + 1) - Math.max(0, q - 1)) / fps;
        out[q] = span > 0 && finP(p0) && finP(p1) ? norm(sub(p1, p0)) / span : NaN;
      }
      return smooth(fillGaps(out), 5);
    }
    var speeds = {};
    pose.jointNames.forEach(function (n) { speeds[n] = speedSeries(n); });
    function peakOf(n) {
      var s = speeds[n];
      if (!s || !s.some(isFinite)) return null;
      var m = argmax(s);
      return { joint: n, speed: s[m], frame: m, time: t(m) };
    }
    var handPeaks = {
      left: peakOf("left_hand") || peakOf("left_wrist"),
      right: peakOf("right_hand") || peakOf("right_wrist")
    };
    var jointPeaks = pose.jointNames.map(peakOf).filter(Boolean);

    // Pelvis vertical and horizontal speed
    var pelvisVSpeed = new Array(N), pelvisHSpeed = new Array(N);
    for (i = 0; i < N; i++) {
      var i0 = Math.max(0, i - 1), i1 = Math.min(N - 1, i + 1);
      var span2 = (i1 - i0) / fps || dt;
      pelvisVSpeed[i] = (pelvisY[i1] - pelvisY[i0]) / span2;
      pelvisHSpeed[i] = Math.hypot(pelvisX[i1] - pelvisX[i0], pelvisZ[i1] - pelvisZ[i0]) / span2;
    }
    pelvisVSpeed = smooth(pelvisVSpeed, 3);
    pelvisHSpeed = smooth(pelvisHSpeed, 5);
    // Path length sampled every ~0.2 s so frame-to-frame jitter isn't counted as travel.
    var horizDist = 0, stride = Math.max(1, Math.round(0.2 * fps));
    for (i = stride; i < N + stride; i += stride) {
      var ia = i - stride, ib = Math.min(N - 1, i);
      if (ib > ia) horizDist += Math.hypot(pelvisX[ib] - pelvisX[ia], pelvisZ[ib] - pelvisZ[ia]);
    }
    var netHoriz = Math.hypot(pelvisX[N - 1] - pelvisX[0], pelvisZ[N - 1] - pelvisZ[0]);
    var hPeakI = argmax(pelvisHSpeed);

    // ---- Travel direction, steps (only meaningful if moving horizontally) ----
    // Line of travel: principal axis of the pelvis path on the floor (z is only the
    // direction the body faced at the start, which can differ from where it moves).
    var travel = { axisAngleDeg: null, forward: 0, backward: 0, reversals: 0, segments: [] };
    (function () {
      var mx = 0, mz = 0, cnt = 0;
      for (var q = 0; q < N; q++) if (isFinite(pelvisX[q]) && isFinite(pelvisZ[q])) { mx += pelvisX[q]; mz += pelvisZ[q]; cnt++; }
      if (!cnt) return;
      mx /= cnt; mz /= cnt;
      var sxx = 0, szz = 0, sxz = 0;
      for (q = 0; q < N; q++) {
        if (!isFinite(pelvisX[q]) || !isFinite(pelvisZ[q])) continue;
        sxx += (pelvisX[q] - mx) * (pelvisX[q] - mx); szz += (pelvisZ[q] - mz) * (pelvisZ[q] - mz); sxz += (pelvisX[q] - mx) * (pelvisZ[q] - mz);
      }
      var th = 0.5 * Math.atan2(2 * sxz, sxx - szz);
      var dx = Math.cos(th), dz = Math.sin(th);
      // Orient the axis along the net displacement when there is one.
      var netx = pelvisX[N - 1] - pelvisX[0], netz = pelvisZ[N - 1] - pelvisZ[0];
      if (netx * dx + netz * dz < 0) { dx = -dx; dz = -dz; }
      var prog = new Array(N);
      for (q = 0; q < N; q++) prog[q] = (pelvisX[q] - pelvisX[0]) * dx + (pelvisZ[q] - pelvisZ[0]) * dz;
      prog = smooth(prog, 7);
      travel.axisAngleDeg = Math.atan2(dx, dz) * 180 / Math.PI; // relative to +Z (facing at start)
      travel.progress = prog;
      travel.dir = [dx, dz];
      // Direction segments: split where the smoothed progress turns by more than 12 cm.
      var segs = [], start = 0, dirn = 0, ext = prog[0], extI = 0;
      for (q = 1; q < N; q++) {
        if (dirn >= 0 && prog[q] > ext) { ext = prog[q]; extI = q; }
        if (dirn <= 0 && prog[q] < ext) { ext = prog[q]; extI = q; }
        if (dirn === 0) {
          if (prog[q] - prog[start] > 0.12) { dirn = 1; ext = prog[q]; extI = q; }
          else if (prog[start] - prog[q] > 0.12) { dirn = -1; ext = prog[q]; extI = q; }
        } else if (dirn === 1 && ext - prog[q] > 0.12) {
          segs.push({ from: start, to: extI, dir: 1 }); start = extI; dirn = -1; ext = prog[q]; extI = q;
        } else if (dirn === -1 && prog[q] - ext > 0.12) {
          segs.push({ from: start, to: extI, dir: -1 }); start = extI; dirn = 1; ext = prog[q]; extI = q;
        }
      }
      if (dirn !== 0) segs.push({ from: start, to: extI, dir: dirn });
      segs = segs.filter(function (sg) { return Math.abs(prog[sg.to] - prog[sg.from]) >= 0.12; });
      // Trim leading/trailing stillness inside a segment (e.g. standing before the first advance).
      segs.forEach(function (sg) {
        // Trim until the hips have covered 5% of the segment (or 5 cm), so slow drift isn't counted.
        sg.full = prog[sg.to] - prog[sg.from];
        var span3 = Math.abs(sg.full);
        var margin = Math.min(0.06, span3 * 0.1);
        var a = sg.from;
        while (a < sg.to && Math.abs(prog[a] - prog[sg.from]) < margin) a++;
        var b = sg.to;
        while (b > a && Math.abs(prog[sg.to] - prog[b]) < margin) b--;
        var stillStep = 0.12 / fps;
        while (a < b && Math.abs(prog[a + 1] - prog[a]) < stillStep) a++;
        while (b > a && Math.abs(prog[b] - prog[b - 1]) < stillStep) b--;
        sg.from = a; sg.to = b;
      });
      segs.forEach(function (sg) {
        var d = sg.full;
        if (d > 0) travel.forward += d; else travel.backward -= d;
      });
      travel.reversals = Math.max(0, segs.length - 1);
      travel.segments = segs.map(function (sg) {
        return { start_s: t(sg.from), end_s: t(sg.to), direction: sg.dir > 0 ? "forward" : "backward", distance_m: Math.abs(sg.full) };
      });
    })();

    var moving = horizDist > 1.0 || netHoriz > 0.8;
    var steps = 0;
    var stepEvents = [];
    if (moving && footLY && footRY) {
      // A step = one foot swing: the foot moves horizontally faster than 0.5 m/s for
      // at least ~0.1 s and travels at least 12 cm. Works for walking/running (feet
      // alternate past each other) and for advance/retreat footwork (same foot stays in front).
      [footL, footR].forEach(function (fn, side) {
        var hs = horizSpeed(fn);
        if (!hs) return;
        var q = 0;
        var minLen = Math.max(2, Math.round(0.1 * fps));
        while (q < N) {
          if (hs[q] > 0.5) {
            var e = q;
            while (e + 1 < N && hs[e + 1] > 0.5) e++;
            var p0 = P(q, fn), p1 = P(e, fn);
            var disp = finP(p0) && finP(p1) ? Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) : 0;
            if (e - q + 1 >= minLen && disp >= 0.12) {
              var along = travel.dir && finP(p0) && finP(p1) ? (p1[0] - p0[0]) * travel.dir[0] + (p1[2] - p0[2]) * travel.dir[1] : 0;
              stepEvents.push({ foot: side === 0 ? "left" : "right", startFrame: q, endFrame: e, time: t((q + e) / 2), distance: disp, direction: along >= 0 ? "forward" : "backward" });
            }
            q = e + 1;
          } else q++;
        }
      });
      stepEvents.sort(function (x, y) { return x.time - y.time; });
      // For continuous travel (walking/running) count each time a foot swings forward
      // past the hips, which doesn't depend on the planted foot being perfectly still.
      if (travel.dir && travel.reversals === 0 && (travel.forward + travel.backward) > 2) {
        var swings = [];
        ["left", "right"].forEach(function (side) {
          var fn = has(side + "_ankle") ? side + "_ankle" : side + "_foot";
          if (!has(fn)) return;
          var rel = new Array(N);
          for (var q = 0; q < N; q++) {
            var fp = P(q, fn);
            rel[q] = finP(fp) ? (fp[0] - pelvisX[q]) * travel.dir[0] + (fp[2] - pelvisZ[q]) * travel.dir[1] : NaN;
          }
          rel = smooth(fillGaps(rel), 3);
          var amp = percentile(rel, 0.95) - percentile(rel, 0.05);
          if (!(amp > 0.15)) return;
          var mid = median(rel), hyst = amp * 0.15, behind = rel[0] < mid, lowI = 0;
          for (q = 1; q < N; q++) {
            if (rel[q] < rel[lowI]) lowI = q;
            if (behind && rel[q] > mid + hyst) {
              var e2 = q;
              while (e2 + 1 < N && rel[e2 + 1] >= rel[e2]) e2++;
              var f0 = P(lowI, fn), f1 = P(e2, fn);
              swings.push({ foot: side, startFrame: lowI, endFrame: e2, time: t(e2),
                distance: finP(f0) && finP(f1) ? Math.hypot(f1[0] - f0[0], f1[2] - f0[2]) : 0, direction: "forward" });
              behind = false;
            } else if (!behind && rel[q] < mid - hyst) { behind = true; lowI = q; }
          }
        });
        swings.sort(function (x, y) { return x.time - y.time; });
        if (swings.length >= 3) stepEvents = swings;
      }
      steps = stepEvents.length;
    }

    // ---- Locomotion: cadence, stride, speed along the line of travel ----
    var dir = travel.dir || [0, 1];
    var prog = travel.progress || pelvisX.map(function () { return 0; });
    var alongSpeed = new Array(N);
    for (i = 0; i < N; i++) {
      var a0 = Math.max(0, i - 2), a1 = Math.min(N - 1, i + 2);
      alongSpeed[i] = a1 > a0 ? (prog[a1] - prog[a0]) / ((a1 - a0) / fps) : 0;
    }
    alongSpeed = smooth(alongSpeed, 5);
    var absAlong = alongSpeed.map(Math.abs);
    var asI = argmax(absAlong);
    var activeTime = travel.segments.reduce(function (s, sg) { return s + Math.max(0, sg.end_s - sg.start_s); }, 0);
    var alongDist = travel.forward + travel.backward;
    var gait = { cadence: null, stepLength: null, strideLength: null, avgSpeed: null,
      peakSpeed: absAlong[asI] || 0, peakTime: t(asI), alternating: false, activeTime: activeTime };
    if (steps >= 2) {
      var spanT = stepEvents[steps - 1].time - stepEvents[0].time;
      if (spanT > 0.3) gait.cadence = (steps - 1) / spanT * 60;
      var swaps = 0;
      for (i = 1; i < steps; i++) if (stepEvents[i].foot !== stepEvents[i - 1].foot) swaps++;
      gait.alternating = swaps / (steps - 1) >= 0.7;
      gait.stepLength = alongDist > 0 ? alongDist / steps : median(stepEvents.map(function (e) { return e.distance; }));
      gait.strideLength = gait.stepLength * 2;
      gait.footTravel = median(stepEvents.map(function (e) { return e.distance; }));
    }
    if (activeTime > 0.3) gait.avgSpeed = alongDist / activeTime;

    // Running has a flight phase on every step; those are strides, not jumps.
    if (gait.alternating && gait.peakSpeed > 2.2 && steps >= 4) {
      jumps = jumps.filter(function (jp) { return jp.pelvisRise > 0.25; });
      jumps.forEach(function (jp, k) { jp.index = k + 1; });
      bestJump = null;
      jumps.forEach(function (jp) { if (!bestJump || jp.pelvisRise > bestJump.pelvisRise) bestJump = jp; });
    }

    // Landing knee cave-in for each jump (first 0.5 s after touchdown).
    jumps.forEach(function (jp) {
      var end = Math.min(N - 1, jp.landingFrame + Math.round(0.5 * fps));
      var best = null;
      [["left", valgL], ["right", valgR]].forEach(function (pr) {
        if (!pr[1]) return;
        var k = argmax(pr[1], jp.landingFrame, end);
        var v = Math.max(0, pr[1][k] || 0) * 100;
        if (!best || v > best.cm) best = { side: pr[0], cm: v, time: t(k) };
      });
      jp.landingValgus = best;
    });

    // Knee drive: how high the thigh lifts (angle of hip->knee from vertical) and knee height vs hip.
    function kneeDrive(side) {
      var h = side + "_hip", k = side + "_knee";
      if (!has(h) || !has(k)) return null;
      var s = new Array(N);
      for (var q = 0; q < N; q++) {
        var H = P(q, h), K = P(q, k);
        if (!finP(H) || !finP(K)) { s[q] = NaN; continue; }
        var v = sub(K, H), L = norm(v);
        s[q] = L ? Math.acos(Math.max(-1, Math.min(1, -v[1] / L))) * 180 / Math.PI : NaN;
      }
      s = smooth(s, 5);
      if (!s.some(isFinite)) return null;
      var mx = argmax(s);
      return { peak: s[mx], time: t(mx), typical: percentile(s, 0.9) };
    }
    // Arm swing: range of the hand relative to the shoulder along the line of travel.
    function armSwing(side) {
      var sh = side + "_shoulder", wr = has(side + "_wrist") ? side + "_wrist" : side + "_hand";
      if (!has(sh) || !has(wr)) return null;
      var s = new Array(N);
      for (var q = 0; q < N; q++) {
        var S = P(q, sh), W = P(q, wr);
        s[q] = finP(S) && finP(W) ? (W[0] - S[0]) * dir[0] + (W[2] - S[2]) * dir[1] : NaN;
      }
      s = smooth(s, 5);
      if (!s.some(isFinite)) return null;
      var lo = percentile(s, 0.05), hi = percentile(s, 0.95);
      return { rangeCm: (hi - lo) * 100, time: t(argmax(s)) };
    }
    var drive = { left: kneeDrive("left"), right: kneeDrive("right") };
    var swing = { left: armSwing("left"), right: armSwing("right") };

    // Stance width (distance between ankles on the floor).
    var stance = null;
    if (has("left_ankle") && has("right_ankle")) {
      var sw = new Array(N);
      for (i = 0; i < N; i++) {
        var la = P(i, "left_ankle"), ra = P(i, "right_ankle");
        sw[i] = finP(la) && finP(ra) ? Math.hypot(la[0] - ra[0], la[2] - ra[2]) : NaN;
      }
      sw = smooth(sw, 5);
      if (sw.some(isFinite)) {
        var swMin = argmin(sw), swMax = argmax(sw);
        stance = { medianCm: median(sw) * 100, minCm: sw[swMin] * 100, minTime: t(swMin), maxCm: sw[swMax] * 100, maxTime: t(swMax) };
      }
    }

    // Torso lean from vertical.
    var lean = null;
    if (has("neck")) {
      var ls = new Array(N);
      for (i = 0; i < N; i++) {
        var nk = P(i, "neck"), pv = P(i, pelvisName);
        if (!finP(nk) || !finP(pv)) { ls[i] = NaN; continue; }
        var tv = sub(nk, pv), tl = norm(tv);
        ls[i] = tl ? Math.acos(Math.max(-1, Math.min(1, tv[1] / tl))) * 180 / Math.PI : NaN;
      }
      ls = smooth(ls, 5);
      if (ls.some(isFinite)) { var lmx = argmax(ls); lean = { median: median(ls), max: ls[lmx], time: t(lmx) }; }
    }

    // Squat reps: both knees bend below ~110° and come back up past ~150°.
    var squatReps = [];
    (function () {
      var state2 = "up", bottom = -1, startI = 0;
      for (var q = 0; q < N; q++) {
        var v = kneeAvg[q];
        if (!isFinite(v)) continue;
        if (state2 === "up") {
          if (v > 150) startI = q;
          if (v < 115) { state2 = "down"; bottom = q; }
        } else {
          if (v < kneeAvg[bottom]) bottom = q;
          if (v > 150) {
            squatReps.push({ index: squatReps.length + 1, startTime: t(startI), bottomTime: t(bottom), endTime: t(q),
              kneeAngle: kneeAvg[bottom], depthCm: depthSeries[bottom] * 100 });
            state2 = "up"; startI = q;
          }
        }
      }
    })();

    // Joint ranges of motion.
    var ranges = [];
    [["Left knee", kneeL, "left_knee"], ["Right knee", kneeR, "right_knee"], ["Left hip", hipL, "left_hip"], ["Right hip", hipR, "right_hip"],
      ["Left elbow", angleSeries("left_shoulder", "left_elbow", "left_wrist"), "left_elbow"],
      ["Right elbow", angleSeries("right_shoulder", "right_elbow", "right_wrist"), "right_elbow"]].forEach(function (r) {
      var st = stats(r[1]);
      if (st) ranges.push({ name: r[0], joint: r[2], min: st.min, max: st.max, range: st.max - st.min, minTime: st.minTime });
    });

    // Movement type.
    var movement = "general";
    if (jumps.length) movement = "jump";
    else if (moving && steps >= 4 && gait.alternating && (gait.peakSpeed >= 2.2 || (gait.cadence || 0) >= 140 && gait.peakSpeed >= 1.6) && travel.reversals <= 1) movement = "run";
    else if (moving && steps >= 2) movement = "footwork";
    else if (squatReps.length >= 1 && squat.depth > 0.15) movement = "squat";

    // ---- Symmetry ----
    function symPct(a, b) {
      if (!isFinite(a) || !isFinite(b)) return null;
      var m = (Math.abs(a) + Math.abs(b)) / 2;
      if (m < 1e-9) return 100;
      return Math.max(0, 100 * (1 - Math.abs(a - b) / m));
    }
    var symmetry = {};
    if (kneeL && kneeR) {
      var romL = maxFinite(kneeL) - minFinite(kneeL);
      var romR = maxFinite(kneeR) - minFinite(kneeR);
      symmetry.kneeRomLeft = romL; symmetry.kneeRomRight = romR;
      symmetry.kneeRom = symPct(romL, romR);
      symmetry.kneeMin = symPct(minFinite(kneeL), minFinite(kneeR));
    }
    if (handPeaks.left && handPeaks.right) symmetry.handSpeed = symPct(handPeaks.left.speed, handPeaks.right.speed);
    var symVals = [symmetry.kneeRom, symmetry.handSpeed].filter(function (v) { return v != null; });
    symmetry.overall = symVals.length ? symVals.reduce(function (s, v) { return s + v; }, 0) / symVals.length : null;

    // ---- Fatigue: first third vs last third of reps ----
    var fatigue = { available: false };
    if (jumps.length >= 2) {
      var k3 = Math.max(1, Math.floor(jumps.length / 3));
      var first = jumps.slice(0, k3), last = jumps.slice(jumps.length - k3);
      var avg = function (arr, key) { return arr.reduce(function (s, x) { return s + x[key]; }, 0) / arr.length; };
      var fH = avg(first, "pelvisRiseCm"), lH = avg(last, "pelvisRiseCm");
      fatigue = {
        available: true, basis: "jump height", reps: jumps.length,
        firstAvg: fH, lastAvg: lH, changePct: (lH - fH) / fH * 100,
        firstRep: jumps[0], lastRep: jumps[jumps.length - 1],
        perRep: jumps.map(function (x) { return x.pelvisRiseCm; })
      };
    } else if (moving && pelvisHSpeed) {
      var thirdM = Math.floor(N / 3);
      var s1 = pelvisHSpeed[argmax(pelvisHSpeed, 0, thirdM - 1)], s2 = pelvisHSpeed[argmax(pelvisHSpeed, N - thirdM, N - 1)];
      fatigue = { available: true, basis: "movement speed", firstAvg: s1, lastAvg: s2, changePct: s1 > 1e-6 ? (s2 - s1) / s1 * 100 : 0, reps: 0 };
    } else {
      // compare peak hand speed in first vs last third of the clip
      var hs = speeds.right_hand || speeds.right_wrist;
      if (hs) {
        var third = Math.floor(N / 3);
        var p1 = hs[argmax(hs, 0, third - 1)], p2 = hs[argmax(hs, N - third, N - 1)];
        if (isFinite(p1) && isFinite(p2) && p1 > 1e-6) fatigue = { available: true, basis: "peak hand speed", firstAvg: p1, lastAvg: p2, changePct: (p2 - p1) / p1 * 100, reps: jumps.length };
      }
    }

    // ---- Fencing lunge (leaderboard metric) ----
    // Lunge distance = the reach of the biggest lunge, measured along the lunge direction
    // from the back foot to the furthest-forward point (front foot or weapon hand),
    // as a % of the athlete's estimated standing height. Tiebreak: peak lunge speed.
    var fencing = null;
    if (has("left_hip") && has("right_hip") && has("left_knee") && has("right_knee") && has("left_ankle") && has("right_ankle") && has("head") && has("neck") && sw) {
      var seg = function (q, a, b) { var p = P(q, a), r = P(q, b); return finP(p) && finP(r) ? norm(sub(p, r)) : NaN; };
      var hs2 = [];
      for (i = 0; i < N; i += Math.max(1, Math.floor(N / 60))) {
        var leg = (seg(i, "left_hip", "left_knee") + seg(i, "left_knee", "left_ankle") + seg(i, "right_hip", "right_knee") + seg(i, "right_knee", "right_ankle")) / 2;
        var lh = P(i, "left_hip"), rh = P(i, "right_hip"), nk = P(i, "neck");
        if (!finP(lh) || !finP(rh) || !finP(nk)) continue;
        var hc = [(lh[0] + rh[0]) / 2, (lh[1] + rh[1]) / 2, (lh[2] + rh[2]) / 2];
        var trunk = norm(sub(nk, hc)) + seg(i, "neck", "head");
        // Standing height ≈ ankle-to-head chain plus ankle height and the top of the skull.
        if (isFinite(leg) && isFinite(trunk)) hs2.push((leg + trunk) * 1.13);
      }
      var bodyH = hs2.length ? median(hs2) : NaN;
      if (isFinite(bodyH) && bodyH > 0.5) {
        // Candidate lunges: local peaks in stance width. Measure from the narrowest
        // stance in the second before each peak to just after the peak.
        var win = Math.round(1.0 * fps), best = null;
        for (i = 1; i < N; i++) {
          if (!isFinite(sw[i]) || sw[i] < sw[i - 1] || (i < N - 1 && sw[i] < sw[i + 1])) continue;
          var s0 = argmin(sw, Math.max(0, i - win), i);
          var open = sw[i] - sw[s0];
          if (!(open > 0.15 * bodyH)) continue;
          var e0 = Math.min(N - 1, i + Math.round(0.25 * fps));
          var dist = Math.hypot(pelvisX[e0] - pelvisX[s0], pelvisZ[e0] - pelvisZ[s0]);
          if (!(dist > 0.1 * bodyH)) continue;
          var ux = (pelvisX[e0] - pelvisX[s0]) / dist, uz = (pelvisZ[e0] - pelvisZ[s0]) / dist;
          var along = function (n) { var q = has(n) ? P(i, n) : null; return finP(q) ? q[0] * ux + q[2] * uz : NaN; };
          var fa = along("left_ankle"), fb = along("right_ankle");
          var rear = Math.min(fa, fb), front = Math.max(fa, fb);
          ["left_hand", "right_hand", "left_wrist", "right_wrist"].forEach(function (n) { var v = along(n); if (isFinite(v) && v > front) front = v; });
          var reach = front - rear;
          if (isFinite(reach) && (!best || reach > best.dist)) best = { dist: reach, s0: s0, e0: e0, i: i, open: open };
        }
        if (best) {
          var pk = 0, pkI = best.s0;
          for (i = best.s0; i <= best.e0; i++) if (pelvisHSpeed[i] > pk) { pk = pelvisHSpeed[i]; pkI = i; }
          fencing = {
            detected: best.dist > 0.45 * bodyH && best.dist < 2.5 * bodyH,
            heightM: bodyH, lungeM: best.dist, lungePct: best.dist / bodyH * 100, peakSpeed: pk,
            startTime: t(best.s0), time: t(best.i), peakTime: t(pkI), stanceM: sw[best.i]
          };
        }
      }
    }

    // ---- Per-sport ranking metrics (keys and units match the leaderboard backend) ----
    var sports = {};
    function sportMetric(sport, metric, unit, value, time) {
      if (value == null || !isFinite(value)) return;
      sports[sport] = { sport: sport, metric: metric, unit: unit, value: value, time: time };
    }
    if (fencing && fencing.detected) sportMetric("fencing", "lunge_distance_pct_height", "%height", fencing.lungePct, fencing.time);
    if (movement === "run" || (gait.alternating && steps >= 4 && gait.peakSpeed >= 2)) sportMetric("sprint", "top_speed", "m/s", gait.peakSpeed, gait.peakTime);
    if (bestJump) sportMetric("vertical_jump", "jump_height", "cm", bestJump.pelvisRiseCm, bestJump.apexTime);

    // Peak limb speed relative to the pelvis, so walking across the frame doesn't count.
    function relSpeed(n) {
      if (!has(n)) return null;
      var out = new Array(N), h = Math.max(1, Math.round(fps / 30));
      for (var q = 0; q < N; q++) {
        var a0 = Math.max(0, q - h), a1 = Math.min(N - 1, q + h);
        var p0 = P(a0, n), p1 = P(a1, n), c0 = P(a0, pelvisName), c1 = P(a1, pelvisName);
        if (a1 === a0 || !finP(p0) || !finP(p1) || !finP(c0) || !finP(c1)) { out[q] = NaN; continue; }
        out[q] = norm(sub(sub(p1, c1), sub(p0, c0))) * fps / (a1 - a0);
      }
      return smooth(fillGaps(out), 3);
    }
    var hl = has("left_hand") ? "left_hand" : "left_wrist", hr = has("right_hand") ? "right_hand" : "right_wrist";
    var rsL = relSpeed(hl), rsR = relSpeed(hr);
    if (rsL && rsR && movement !== "run") {
      var pitch = -1, pitchV = 0, bat = -1, batV = 0;
      for (i = 0; i < N; i++) {
        var vl = rsL[i], vr = rsR[i];
        if (!isFinite(vl) || !isFinite(vr)) continue;
        var side = vl > vr ? "left" : "right", v = Math.max(vl, vr);
        var hp = P(i, side === "left" ? hl : hr), sp = has(side + "_shoulder") ? P(i, side + "_shoulder") : null;
        // Pitching: one hand moving fast near or above shoulder height.
        if (finP(hp) && finP(sp) && hp[1] > sp[1] - 0.05 && v > pitchV && v > 1.5 * Math.min(vl, vr)) { pitchV = v; pitch = i; }
        // Batting: both hands close together and swinging fast at the same time.
        var pl = P(i, hl), pr = P(i, hr);
        if (finP(pl) && finP(pr) && norm(sub(pl, pr)) < 0.35) {
          var vb = (vl + vr) / 2;
          if (vb > batV) { batV = vb; bat = i; }
        }
      }
      if (pitch >= 0 && pitchV >= 4) sportMetric("pitching", "peak_hand_speed", "m/s", pitchV, t(pitch));
      if (bat >= 0 && batV >= 2) sportMetric("batting", "peak_hand_speed", "m/s", batV, t(bat));
    }
    if (movement !== "run" && movement !== "jump") {
      var kick = -1, kickV = 0;
      [[footL, contactR, footLY], [footR, contactL, footRY]].forEach(function (sd) {
        var rs = relSpeed(sd[0]);
        if (!rs || !sd[1] || !sd[2]) return;
        var g0 = percentile(sd[2], 0.1);
        for (var q = 0; q < N; q++) {
          // A kick: one foot swings fast off the ground while the other stays planted.
          if (sd[1][q] && sd[2][q] > g0 + 0.12 && rs[q] > kickV) { kickV = rs[q]; kick = q; }
        }
      });
      if (kick >= 0 && kickV >= 4) sportMetric("soccer", "kick_foot_speed", "m/s", kickV, t(kick));
    }
    // Good-depth squats: knees bend to 100° or less and both feet stay down.
    var goodReps = jumps.length ? [] : squatReps.filter(function (r) { return r.kneeAngle <= 100 && r.depthCm >= 20; });
    var bestReps = 0, repStart = 0;
    goodReps.forEach(function (r, k) {
      var n = 0;
      for (var j2 = k; j2 < goodReps.length && goodReps[j2].endTime - r.startTime <= 30; j2++) n++;
      if (n > bestReps) { bestReps = n; repStart = r.startTime; }
    });
    if (bestReps > 0 && movement !== "run") sportMetric("squat", "good_depth_reps_30s", "reps", bestReps, repStart);

    return {
      fencing: fencing,
      sports: sports,
      fps: fps, frameCount: N, duration: N / fps,
      warnings: warnings,
      ground: ground,
      standingPelvis: standingPelvis,
      series: {
        time: Array.from({ length: N }, function (_, k) { return k / fps; }),
        pelvisHeight: pelvisY,
        footClearance: footLow.map(function (y) { return Math.max(0, y - ground); }),
        kneeLeft: kneeL, kneeRight: kneeR,
        hipLeft: hipL, hipRight: hipR,
        valgusLeft: valgL, valgusRight: valgR,
        handSpeedLeft: speeds.left_hand || speeds.left_wrist,
        handSpeedRight: speeds.right_hand || speeds.right_wrist,
        pelvisVerticalSpeed: pelvisVSpeed,
        horizontalSpeed: pelvisHSpeed,
        alongSpeed: alongSpeed,
        alongProgress: prog,
        grounded: grounded
      },
      jumps: jumps,
      jumpCount: jumps.length,
      bestJump: bestJump,
      knees: { left: stats(kneeL), right: stats(kneeR) },
      hips: { left: stats(hipL), right: stats(hipR) },
      squat: squat,
      valgus: valgus,
      speeds: speeds,
      handPeaks: handPeaks,
      jointPeaks: jointPeaks,
      horizontal: { distance: horizDist, net: netHoriz, peakSpeed: pelvisHSpeed[hPeakI], peakFrame: hPeakI, peakTime: t(hPeakI), moving: moving,
        forward: travel.forward, backward: travel.backward, reversals: travel.reversals, segments: travel.segments, axisAngleDeg: travel.axisAngleDeg },
      steps: steps,
      movement: movement,
      gait: gait,
      kneeDrive: drive,
      armSwing: swing,
      stance: stance,
      lean: lean,
      squatReps: squatReps,
      ranges: ranges,
      stepEvents: stepEvents,
      symmetry: symmetry,
      fatigue: fatigue,
      deepestKnee: (function () {
        var c = [];
        if (kneeL && kneeL.some(isFinite)) c.push({ side: "left", angle: minFinite(kneeL), frame: argmin(kneeL) });
        if (kneeR && kneeR.some(isFinite)) c.push({ side: "right", angle: minFinite(kneeR), frame: argmin(kneeR) });
        if (!c.length) return null;
        c.sort(function (a, b) { return a.angle - b.angle; });
        c[0].time = t(c[0].frame);
        return c[0];
      })()
    };
  }

  // Compact, LLM-friendly summary of the metrics.
  function summarize(m, pose) {
    var r1 = function (v, d) { return v == null || !isFinite(v) ? null : Math.round(v * Math.pow(10, d == null ? 1 : d)) / Math.pow(10, d == null ? 1 : d); };
    var s = {
      clip: { duration_s: r1(m.duration, 2), fps: m.fps, frames: m.frameCount, joints: pose ? pose.jointNames.length : null },
      jumps: m.jumps.map(function (j) {
        return { rep: j.index, takeoff_s: r1(j.takeoffTime, 2), landing_s: r1(j.landingTime, 2), apex_s: r1(j.apexTime, 2),
          pelvis_rise_cm: r1(j.pelvisRiseCm), foot_clearance_cm: r1(j.footClearanceCm), flight_time_s: r1(j.flightTime, 2) };
      }),
      knee_angle_deg: {
        left: m.knees.left ? { min: r1(m.knees.left.min), min_at_s: r1(m.knees.left.minTime, 2), max: r1(m.knees.left.max) } : null,
        right: m.knees.right ? { min: r1(m.knees.right.min), min_at_s: r1(m.knees.right.minTime, 2), max: r1(m.knees.right.max) } : null
      },
      hip_angle_deg: {
        left: m.hips.left ? { min: r1(m.hips.left.min), min_at_s: r1(m.hips.left.minTime, 2) } : null,
        right: m.hips.right ? { min: r1(m.hips.right.min), min_at_s: r1(m.hips.right.minTime, 2) } : null
      },
      squat_depth_cm: r1(m.squat.depthCm), squat_deepest_at_s: r1(m.squat.time, 2),
      knee_valgus_inward_cm: {
        left: m.valgus.left ? { max: r1(m.valgus.left.maxInwardCm), at_s: r1(m.valgus.left.time, 2) } : null,
        right: m.valgus.right ? { max: r1(m.valgus.right.maxInwardCm), at_s: r1(m.valgus.right.time, 2) } : null,
        worse_side: m.valgus.worseSide || null
      },
      peak_hand_speed_mps: {
        left: m.handPeaks.left ? { speed: r1(m.handPeaks.left.speed, 2), at_s: r1(m.handPeaks.left.time, 2) } : null,
        right: m.handPeaks.right ? { speed: r1(m.handPeaks.right.speed, 2), at_s: r1(m.handPeaks.right.time, 2) } : null
      },
      symmetry_pct: { overall: r1(m.symmetry.overall), knee_range_of_motion: r1(m.symmetry.kneeRom), hand_speed: r1(m.symmetry.handSpeed) },
      horizontal: { distance_m: r1(m.horizontal.distance, 2), net_displacement_m: r1(m.horizontal.net, 2), peak_speed_mps: r1(m.horizontal.peakSpeed, 2), moving: m.horizontal.moving, steps: m.steps,
        forward_m: r1(m.horizontal.forward, 2), backward_m: r1(m.horizontal.backward, 2), direction_changes: m.horizontal.reversals,
        segments: (m.horizontal.segments || []).map(function (sg) { return { start_s: r1(sg.start_s, 2), end_s: r1(sg.end_s, 2), direction: sg.direction, distance_m: r1(sg.distance_m, 2) }; }) },
      fatigue: m.fatigue.available ? { basis: m.fatigue.basis, first: r1(m.fatigue.firstAvg), last: r1(m.fatigue.lastAvg), change_pct: r1(m.fatigue.changePct) } : null
    };
    s.movement_type = m.movement;
    s.gait = { cadence_steps_per_min: r1(m.gait.cadence, 0), step_length_m: r1(m.gait.stepLength, 2), stride_length_m: r1(m.gait.strideLength, 2),
      avg_speed_along_line_mps: r1(m.gait.avgSpeed, 2), peak_speed_along_line_mps: r1(m.gait.peakSpeed, 2), peak_at_s: r1(m.gait.peakTime, 2) };
    s.knee_drive_deg = { left: m.kneeDrive.left ? r1(m.kneeDrive.left.peak) : null, right: m.kneeDrive.right ? r1(m.kneeDrive.right.peak) : null };
    s.arm_swing_cm = { left: m.armSwing.left ? r1(m.armSwing.left.rangeCm) : null, right: m.armSwing.right ? r1(m.armSwing.right.rangeCm) : null };
    s.fencing_lunge = m.fencing && m.fencing.detected ? { lunge_pct_of_height: r1(m.fencing.lungePct), peak_lunge_speed_mps: r1(m.fencing.peakSpeed, 2), at_s: r1(m.fencing.time, 2) } : null;
    s.sport_metrics = {};
    Object.keys(m.sports || {}).forEach(function (k) { var x = m.sports[k]; s.sport_metrics[k] = { metric: x.metric, value: r1(x.value, 2), unit: x.unit, at_s: r1(x.time, 2) }; });
    s.stance_width_cm = m.stance ? { median: r1(m.stance.medianCm), min: r1(m.stance.minCm), max: r1(m.stance.maxCm) } : null;
    s.torso_lean_deg = m.lean ? { median: r1(m.lean.median), max: r1(m.lean.max), max_at_s: r1(m.lean.time, 2) } : null;
    s.squat_reps = (m.jumps.length ? [] : m.squatReps).map(function (r) { return { rep: r.index, bottom_s: r1(r.bottomTime, 2), knee_deg: r1(r.kneeAngle), depth_cm: r1(r.depthCm) }; });
    s.landing_knee_cave_in = m.jumps.filter(function (j) { return j.landingValgus; }).map(function (j) {
      return { rep: j.index, side: j.landingValgus.side, cm: r1(j.landingValgus.cm), at_s: r1(j.landingValgus.time, 2) }; });
    s.joint_ranges_deg = m.ranges.map(function (r) { return { joint: r.name, min: r1(r.min), max: r1(r.max) }; });
    return s;
  }

  global.MetricsKit = { compute: compute, summarize: summarize, smooth: smooth };
})(typeof window !== "undefined" ? window : globalThis);
