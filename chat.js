/* chat.js — question answering over computed movement metrics.
 * Exposes window.ChatKit.
 *   ChatKit.answerLocal(question, metrics, pose, ageGroup?) -> { text, moments:[{time,label,joints}], intent }
 *   ChatKit.ask(question, metrics, pose, history) -> Promise<{ text, moments, intent, source, note }>
 *   ChatKit.createCoach(metrics, pose, report, {ageGroup}) -> conversational coach
 *     (safety tips -> age group -> goal -> follow-ups -> advice + video query; advice and videos are tailored to the age group)
 * If window.MOVECHAT_CONFIG.chatEndpoint is set, ask() POSTs to it and falls back to local on failure.
 */
(function (global) {
  "use strict";

  var SUGGESTIONS = [
    "How high did she jump?",
    "What was the deepest knee bend?",
    "Which knee caves in more?",
    "How fast was the right hand at peak?",
    "Did they get tired across reps?",
    "How many jumps were there?",
    "Were left and right symmetric?",
    "Give me an overview",
    "Any tips to improve?"
  ];

  function f(v, d) {
    if (v == null || !isFinite(v)) return "n/a";
    return Number(v).toFixed(d == null ? 1 : d);
  }
  function ts(t) { return f(t, 2) + "s"; }

  // intent -> list of [regex, weight]
  var INTENTS = [
    ["fatigue", [[/tired|fatigue|fatigu|exhaust|drop(ped)? off|declin|across reps|later reps|last rep|endurance|wear/g, 3]]],
    ["valgus", [[/valg|cave|caving|caves|collaps|knock|inward|medial|buckl/g, 3]]],
    ["symmetry", [[/symmetr|asymmetr|balance|imbalance|even|uneven|dominant/g, 3], [/left.{0,20}right|right.{0,20}left/g, 2]]],
    ["tips", [[/tip|improv|advice|coach|fix|better|recommend|suggest|drill|should (she|he|they|i)/g, 3]]],
    ["knee", [[/knee/g, 2], [/bend|bent|flex|depth|deep|squat|angle/g, 1.5], [/hip/g, 1]]],
    ["jump", [[/jump|height|high|vertical|air|apex|flight|hang time|clearance/g, 3]]],
    ["speed", [[/speed|fast|quick|veloc|mph|m\/s|accelerat/g, 3], [/hand|wrist|arm/g, 1]]],
    ["reps", [[/how many|count|reps|repetition|number of|times did/g, 3], [/step|stride/g, 2]]],
    ["summary", [[/summary|overview|summar|report|overall|tell me about|what happened|describe|recap|highlights/g, 3]]]
  ];

  // Suggested questions adapted to what the loaded clip actually shows.
  function suggestionsFor(m) {
    if (!m) return SUGGESTIONS.slice();
    if (m.jumps.length) return SUGGESTIONS.slice();
    var out = [];
    if (m.horizontal.moving) {
      out.push("How far did they move?", "How many steps did they take?", "How fast were they moving?");
    } else {
      out.push("Did they jump at all?");
    }
    out.push("What was the deepest knee bend?", "Which knee caves in more?", "How fast was the right hand at peak?",
      "Were left and right symmetric?", "Give me an overview", "Any tips to improve?");
    return out;
  }

  function travelText(m) {
    var h = m.horizontal;
    var t = "The athlete travelled " + f(h.distance, 2) + " m across the floor (net displacement " + f(h.net, 2) + " m), with a peak horizontal speed of " + f(h.peakSpeed, 2) + " m/s at " + ts(h.peakTime) + ".";
    if (h.segments && h.segments.length > 1) {
      t += " Along the line of travel: " + h.segments.map(function (sg) {
        return sg.distance_m.toFixed(2) + " m " + sg.direction + " (" + ts(sg.start_s) + "–" + ts(sg.end_s) + ")";
      }).join(", ") + ", with " + h.reversals + " change" + (h.reversals === 1 ? "" : "s") + " of direction.";
    }
    if (m.steps) t += " I counted about " + m.steps + " steps (foot swings).";
    if (m.gait && m.gait.cadence) t += " That's about " + f(m.gait.cadence, 0) + " steps per minute while moving.";
    return t;
  }

  function travelMoments(m) {
    var out = [{ time: m.horizontal.peakTime, label: "Peak horizontal speed · " + f(m.horizontal.peakSpeed, 2) + " m/s", joints: ["pelvis"] }];
    (m.horizontal.segments || []).forEach(function (sg, i) {
      if (i > 0) out.push({ time: sg.start_s, label: "Turns " + sg.direction, joints: ["pelvis", "left_foot", "right_foot"] });
    });
    return out;
  }

  function detectIntent(q) {
    var s = q.toLowerCase();
    var best = null, bestScore = 0;
    INTENTS.forEach(function (pair) {
      var score = 0;
      pair[1].forEach(function (rw) {
        var m = s.match(rw[0]);
        if (m) score += rw[1] * m.length;
      });
      if (score > bestScore) { bestScore = score; best = pair[0]; }
    });
    // "deepest knee bend" should be knee, not jump; "how high" is jump.
    if (/knee|squat/.test(s) && !/cave|valg|collaps/.test(s) && best !== "fatigue" && best !== "symmetry" && best !== "tips") best = "knee";
    if (/cave|valg|collaps|knock/.test(s)) best = "valgus";
    if (/tired|fatigue|fatigu/.test(s)) best = "fatigue";
    if (/how many|count|number of/.test(s) && best !== "fatigue") best = "reps";
    if (/step|stride|footwork/.test(s) && !/tired|fatigue/.test(s)) best = "travel";
    if (/how far|distance|travel|displace|advanc|retreat|across the floor|\bmov(e|ed|es|ing|ement)\b/.test(s) && !/tired|fatigue|cave|valg/.test(s) && !(/hand|wrist|arm/.test(s) && /speed|fast/.test(s))) best = "travel";
    if (/horizontal/.test(s) && /speed|fast/.test(s)) best = "travel";
    if (/cadence|step length|stride length/.test(s)) best = "travel";
    if (/knee drive|arm swing/.test(s)) best = "form";
    return best;
  }

  function sideIn(q) {
    var s = q.toLowerCase();
    var l = /\bleft\b/.test(s), r = /\bright\b/.test(s);
    if (l && !r) return "left";
    if (r && !l) return "right";
    return null;
  }

  function jumpList(m) {
    return m.jumps.map(function (j) {
      return "rep " + j.index + ": " + f(j.pelvisRiseCm) + " cm (apex at " + ts(j.apexTime) + ")";
    }).join(", ");
  }

  function answerLocal(question, m, pose, ageGroup) {
    var q = String(question || "").trim();
    var intent = detectIntent(q);
    var side = sideIn(q);
    var moments = [];
    var text;

    if (!intent) {
      return {
        intent: "fallback",
        moments: [],
        text: "I'm not sure what you're asking about. I can answer questions about:\n" +
          "• Jump height, flight time and number of jumps\n" +
          "• Knee and hip bend, squat depth\n" +
          "• Knee cave-in (valgus), left vs right\n" +
          "• Hand / joint speed\n" +
          "• Left/right symmetry\n" +
          "• Distance, steps and speed across the floor\n" +
          "• Fatigue across reps\n" +
          "• An overall summary or coaching tips\n" +
          "Try one of the suggested questions below."
      };
    }

    switch (intent) {
      case "form": {
        var parts = [];
        var kd = m.kneeDrive || {}, asw = m.armSwing || {};
        if (kd.left && kd.right) {
          parts.push("Knee drive (thigh lift from vertical): left " + f(kd.left.peak, 0) + "° at " + ts(kd.left.time) + ", right " + f(kd.right.peak, 0) + "° at " + ts(kd.right.time) + ".");
          moments.push({ time: kd.left.time, label: "Left knee drive", joints: ["left_knee"] }, { time: kd.right.time, label: "Right knee drive", joints: ["right_knee"] });
        }
        if (asw.left && asw.right) parts.push("Arm swing range: left " + f(asw.left.rangeCm, 0) + " cm, right " + f(asw.right.rangeCm, 0) + " cm.");
        text = parts.join("\n") || "I couldn't measure knee drive or arm swing in this clip.";
        break;
      }
      case "travel": {
        if (!m.horizontal.moving) {
          text = "The athlete stayed essentially in place: only " + f(m.horizontal.distance, 2) + " m of horizontal movement" + (m.jumps.length ? " across " + m.jumpCount + " jump" + (m.jumpCount === 1 ? "" : "s") : "") + ".";
          break;
        }
        text = travelText(m);
        if (!m.jumps.length) text += " No jumps were detected.";
        moments = travelMoments(m);
        break;
      }
      case "jump": {
        if (!m.jumps.length) {
          text = "I didn't detect any jumps in this clip: there was no ballistic flight phase, and the pelvis stayed close to its standing height of " + f(m.standingPelvis * 100) + " cm.";
          if (m.horizontal.moving) text += " Instead, " + travelText(m).charAt(0).toLowerCase() + travelText(m).slice(1);
          moments = m.horizontal.moving ? travelMoments(m) : [];
          break;
        }
        var b = m.bestJump;
        if (m.jumps.length === 1) {
          text = "The jump reached " + f(b.pelvisRiseCm) + " cm, measured as the pelvis rise above standing. The feet cleared the ground by " + f(b.footClearanceCm) + " cm, and flight time was " + f(b.flightTime, 2) + " s.";
        } else {
          text = "The best jump was rep " + b.index + " at " + f(b.pelvisRiseCm) + " cm (pelvis rise above standing), with " + f(b.footClearanceCm) + " cm of foot clearance and " + f(b.flightTime, 2) + " s of flight time.\n" +
            "All " + m.jumps.length + " jumps: " + jumpList(m) + ".";
        }
        m.jumps.forEach(function (j) {
          moments.push({ time: j.apexTime, label: "Rep " + j.index + " apex · " + f(j.pelvisRiseCm) + " cm", joints: ["pelvis", "left_foot", "right_foot"] });
        });
        break;
      }
      case "knee": {
        var kl = m.knees.left, kr = m.knees.right;
        if (!kl && !kr) { text = "Knee joints aren't available in this clip."; break; }
        var parts = [];
        if (/hip/.test(q.toLowerCase()) && !/knee/.test(q.toLowerCase())) {
          if (m.hips.left) parts.push("The deepest left hip angle was " + f(m.hips.left.min) + "° at " + ts(m.hips.left.minTime) + ".");
          if (m.hips.right) parts.push("The deepest right hip angle was " + f(m.hips.right.min) + "° at " + ts(m.hips.right.minTime) + ".");
          if (m.hips.left) moments.push({ time: m.hips.left.minTime, label: "Deepest hip bend", joints: ["left_hip", "right_hip", "left_shoulder", "left_knee"] });
        } else {
          if (kl && side !== "right") { parts.push("The left knee bent to " + f(kl.min) + "° at its deepest (" + ts(kl.minTime) + ") and opened to " + f(kl.max) + "°."); moments.push({ time: kl.minTime, label: "Deepest left knee bend · " + f(kl.min) + "°", joints: ["left_hip", "left_knee", "left_ankle"] }); }
          if (kr && side !== "left") { parts.push("The right knee bent to " + f(kr.min) + "° at its deepest (" + ts(kr.minTime) + ") and opened to " + f(kr.max) + "°."); moments.push({ time: kr.minTime, label: "Deepest right knee bend · " + f(kr.min) + "°", joints: ["right_hip", "right_knee", "right_ankle"] }); }
          parts.push("At the deepest point the hips dropped " + f(m.squat.depthCm) + " cm below standing (" + ts(m.squat.time) + ").");
          if (m.hips.left && m.hips.right) parts.push("Hip angle at its smallest: left " + f(m.hips.left.min) + "°, right " + f(m.hips.right.min) + "°.");
        }
        text = parts.join(" ");
        break;
      }
      case "valgus": {
        var vl = m.valgus.left, vr = m.valgus.right;
        if (!vl && !vr) { text = "Knee, hip or ankle joints are missing, so I can't assess knee cave-in."; break; }
        var lines = [];
        if (vl) lines.push("left knee moved up to " + f(vl.maxInwardCm) + " cm inward of the hip-ankle line (" + ts(vl.time) + ")");
        if (vr) lines.push("right knee up to " + f(vr.maxInwardCm) + " cm (" + ts(vr.time) + ")");
        text = "The " + lines.join("; the ") + ".";
        if (vl && vr) {
          var diff = Math.abs(vl.maxInwardCm - vr.maxInwardCm);
          if (diff < 1) text += " Both knees track similarly.";
          else {
            var worse = m.valgus.worseSide;
            text += " The " + worse + " knee caves in more, by about " + f(diff) + " cm.";
            var w = worse === "left" ? vl : vr;
            if (w.maxInwardCm > 3) text += " That's worth watching on landing: cue \"knees out over the toes\" and add lateral hip-strength work.";
          }
        }
        [["left", vl], ["right", vr]].forEach(function (pr) {
          if (pr[1] && pr[1].maxInwardCm >= 0.5) moments.push({ time: pr[1].time, label: pr[0][0].toUpperCase() + pr[0].slice(1) + " knee cave-in · " + f(pr[1].maxInwardCm) + " cm", joints: [pr[0] + "_hip", pr[0] + "_knee", pr[0] + "_ankle"] });
        });
        break;
      }
      case "speed": {
        var which = side || "right";
        var hp = m.handPeaks[which];
        if (/horizontal|running|sprint|forward/.test(q.toLowerCase())) {
          text = "Peak horizontal speed of the pelvis was " + f(m.horizontal.peakSpeed, 2) + " m/s at " + ts(m.horizontal.peakTime) + ". Total horizontal travel was " + f(m.horizontal.distance, 2) + " m.";
          moments.push({ time: m.horizontal.peakTime, label: "Peak horizontal speed", joints: ["pelvis"] });
          break;
        }
        if (!hp) { text = "Hand joints aren't available in this clip."; break; }
        text = "The " + which + " hand peaked at " + f(hp.speed, 2) + " m/s at " + ts(hp.time) + ".";
        var other = m.handPeaks[which === "left" ? "right" : "left"];
        if (other && !side) text += " The " + (which === "left" ? "right" : "left") + " hand peaked at " + f(other.speed, 2) + " m/s at " + ts(other.time) + ".";
        if (m.bestJump) text += " For reference, the arm swing drives the jump: the best jump was " + f(m.bestJump.pelvisRiseCm) + " cm.";
        else if (m.horizontal.moving) text += " For reference, the pelvis peaked at " + f(m.horizontal.peakSpeed, 2) + " m/s horizontally.";
        moments.push({ time: hp.time, label: "Peak " + which + " hand speed · " + f(hp.speed, 1) + " m/s", joints: [which + "_hand", which + "_wrist", which + "_elbow"] });
        break;
      }
      case "symmetry": {
        var sy = m.symmetry;
        var out = [];
        if (sy.overall != null) out.push("Left/right symmetry of knee motion and hand speed is " + f(sy.overall, 0) + "%.");
        if (sy.kneeRom != null) out.push("Knee range of motion: left " + f(sy.kneeRomLeft) + "°, right " + f(sy.kneeRomRight) + "° (" + f(sy.kneeRom, 0) + "% symmetric).");
        if (m.handPeaks.left && m.handPeaks.right) out.push("Peak hand speed: left " + f(m.handPeaks.left.speed, 2) + " m/s, right " + f(m.handPeaks.right.speed, 2) + " m/s.");
        if (m.valgus.left && m.valgus.right) out.push("Knee cave-in: left " + f(m.valgus.left.maxInwardCm) + " cm, right " + f(m.valgus.right.maxInwardCm) + " cm" + (Math.abs(m.valgus.left.maxInwardCm - m.valgus.right.maxInwardCm) >= 1 ? ", so the " + m.valgus.worseSide + " side is the less stable one" : "") + ".");
        text = out.join(" ") || "Not enough left/right joints to compare symmetry.";
        if (m.valgus.left && m.valgus.right) {
          var ws = m.valgus.worseSide;
          moments.push({ time: m.valgus[ws].time, label: "Biggest left/right difference · " + ws + " knee", joints: ["left_knee", "right_knee"] });
        }
        break;
      }
      case "fatigue": {
        var ft = m.fatigue;
        if (!ft.available) { text = "I couldn't measure a fatigue trend in this clip."; break; }
        if (ft.basis === "jump height") {
          var ch = ft.changePct;
          text = "Jump height by rep: " + ft.perRep.map(function (v, i) { return "rep " + (i + 1) + " " + f(v) + " cm"; }).join(", ") + ". ";
          if (ch < -5) text += "The last rep" + (ft.reps > 3 ? "s were" : " was") + " " + f(Math.abs(ch), 0) + "% lower than the first, a clear sign of fatigue. Consider longer rest between efforts or stopping the set when height drops more than 10%.";
          else if (ch > 5) text += "Height went up " + f(ch, 0) + "% by the end, so no fatigue showed.";
          else text += "Height held steady (change of " + f(ch, 0) + "%), so no meaningful fatigue.";
          moments.push({ time: ft.firstRep.apexTime, label: "First rep · " + f(ft.firstRep.pelvisRiseCm) + " cm", joints: ["pelvis"] });
          moments.push({ time: ft.lastRep.apexTime, label: "Last rep · " + f(ft.lastRep.pelvisRiseCm) + " cm", joints: ["pelvis"] });
        } else {
          if (ft.basis === "movement speed") {
            text = "There are no repeated jumps to compare, so I compared movement across the floor: peak horizontal speed was " + f(ft.firstAvg, 2) + " m/s in the first third of the clip vs " + f(ft.lastAvg, 2) + " m/s in the last third";
            if (ft.firstAvg < 0.2) text += ". The athlete was mostly still early on, so this reflects when the footwork happened rather than fatigue.";
            else text += " (" + f(ft.changePct, 0) + "% change)" + (ft.changePct < -15 ? ", a drop that can indicate fatigue." : ", with no clear sign of slowing down.");
          } else {
            text = "There weren't enough jumps to compare reps, so I compared peak hand speed: " + f(ft.firstAvg, 2) + " m/s early vs " + f(ft.lastAvg, 2) + " m/s late (" + f(ft.changePct, 0) + "% change).";
          }
        }
        break;
      }
      case "reps": {
        var ql = q.toLowerCase();
        if (/step|stride/.test(ql)) {
          text = m.horizontal.moving ? "I counted about " + m.steps + " steps over " + f(m.horizontal.distance, 2) + " m of horizontal travel." : "The athlete stayed essentially in place (only " + f(m.horizontal.distance, 2) + " m of horizontal movement), so there are no strides to count.";
          if (m.horizontal.moving && m.stepEvents) m.stepEvents.forEach(function (ev, k) { if (k % 2 === 0 || m.stepEvents.length <= 6) moments.push({ time: ev.time, label: ev.foot[0].toUpperCase() + ev.foot.slice(1) + " step " + ev.direction, joints: [ev.foot + "_foot", ev.foot + "_ankle"] }); });
          break;
        }
        if (!m.jumps.length && m.horizontal.moving && !/jump/.test(ql)) {
          text = "I didn't detect any jumps, but " + travelText(m).charAt(0).toLowerCase() + travelText(m).slice(1);
          moments = travelMoments(m);
          break;
        }
        if (!m.jumps.length && m.horizontal.moving) {
          text = "I detected no jumps in this " + f(m.duration, 1) + " s clip, but " + travelText(m).charAt(0).toLowerCase() + travelText(m).slice(1);
          moments = travelMoments(m);
          break;
        }
        text = "I detected " + m.jumpCount + " jump" + (m.jumpCount === 1 ? "" : "s") + " in this " + f(m.duration, 1) + " s clip.";
        if (m.jumps.length) {
          text += " " + m.jumps.map(function (j) { return "Rep " + j.index + " took off at " + ts(j.takeoffTime) + " and landed at " + ts(j.landingTime); }).join("; ") + ".";
          m.jumps.forEach(function (j) { moments.push({ time: j.apexTime, label: "Rep " + j.index, joints: ["pelvis"] }); });
        }
        break;
      }
      case "summary": {
        var s2 = [];
        s2.push("Clip: " + f(m.duration, 1) + " s, " + m.frameCount + " frames at " + f(m.fps, 0) + " fps.");
        if (m.jumps.length) s2.push(m.jumpCount + " jump" + (m.jumpCount === 1 ? "" : "s") + ", best " + f(m.bestJump.pelvisRiseCm) + " cm (rep " + m.bestJump.index + "): " + m.jumps.map(function (j) { return f(j.pelvisRiseCm); }).join(" / ") + " cm.");
        else s2.push("No jumps detected.");
        if (m.horizontal.moving) s2.push(travelText(m));
        if (m.deepestKnee) s2.push("Deepest knee bend " + f(m.deepestKnee.angle) + "° (" + m.deepestKnee.side + "); squat depth " + f(m.squat.depthCm) + " cm.");
        if (m.valgus.left && m.valgus.right) s2.push("Knee cave-in: left " + f(m.valgus.left.maxInwardCm) + " cm, right " + f(m.valgus.right.maxInwardCm) + " cm.");
        if (m.handPeaks.right) s2.push("Peak right hand speed " + f(m.handPeaks.right.speed, 2) + " m/s.");
        if (m.symmetry.overall != null) s2.push("Knee/hand symmetry " + f(m.symmetry.overall, 0) + "%.");
        if (m.fatigue.available && m.fatigue.basis === "jump height") s2.push("Jump height changed " + f(m.fatigue.changePct, 0) + "% from first to last rep.");
        text = s2.join("\n");
        if (m.bestJump) moments.push({ time: m.bestJump.apexTime, label: "Best jump", joints: ["pelvis"] });
        else if (m.horizontal.moving) moments = travelMoments(m);
        break;
      }
      case "tips": {
        var tips = [];
        if (m.valgus.left && m.valgus.right) {
          var wv = m.valgus[m.valgus.worseSide];
          if (wv.maxInwardCm > 3) {
            tips.push("The " + m.valgus.worseSide + " knee caves in " + f(wv.maxInwardCm) + " cm on landing. Cue \"knees track over toes\", and add band walks and single-leg landing drills.");
            moments.push({ time: wv.time, label: m.valgus.worseSide + " knee cave-in", joints: [m.valgus.worseSide + "_hip", m.valgus.worseSide + "_knee", m.valgus.worseSide + "_ankle"] });
          }
        }
        if (m.fatigue.available && m.fatigue.basis === "jump height" && m.fatigue.changePct < -10) {
          tips.push("Jump height fell " + f(Math.abs(m.fatigue.changePct), 0) + "% across reps. Keep quality high: fewer reps per set with full recovery.");
          moments.push({ time: m.fatigue.lastRep.apexTime, label: "Last rep", joints: ["pelvis"] });
        }
        if (!m.jumps.length && m.horizontal.moving) {
          tips.push("Footwork: " + m.steps + " steps over " + f(m.horizontal.distance, 2) + " m" + (m.horizontal.reversals ? " with " + m.horizontal.reversals + " direction change" + (m.horizontal.reversals === 1 ? "" : "s") : "") + ". Keep the stance width consistent through advances and retreats, and stay low and balanced when changing direction.");
          if (m.deepestKnee) moments.push({ time: m.deepestKnee.time, label: "Deepest knee bend", joints: [m.deepestKnee.side + "_knee"] });
        }
        if (m.deepestKnee && m.jumps.length) {
          if (m.deepestKnee.angle > 110) tips.push("The countermovement is shallow (deepest knee " + f(m.deepestKnee.angle) + "°). A slightly deeper, quicker dip can load the legs more.");
          else if (m.deepestKnee.angle < 70) tips.push("The dip is very deep (knee " + f(m.deepestKnee.angle) + "°), which can slow the push-off.");
          else tips.push("Countermovement depth looks good (deepest knee " + f(m.deepestKnee.angle) + "°).");
        }
        if (m.handPeaks.left && m.handPeaks.right && m.symmetry.handSpeed != null && m.symmetry.handSpeed < 90) tips.push(m.jumps.length ? "Arm swing is uneven between sides; practice swinging both arms together." : "Peak hand speed differs between sides (left " + f(m.handPeaks.left.speed, 2) + " m/s, right " + f(m.handPeaks.right.speed, 2) + " m/s), which is normal if one arm leads the movement.");
        if (!tips.length) tips.push("Movement looks solid. Keep filming from the same angle to track progress over time.");
        text = tips.map(function (x, i) { return (i + 1) + ". " + x; }).join("\n");
        break;
      }
    }
    text = ageTailorAnswer(intent, text, m, ageGroup);
    return { intent: intent, text: text, moments: moments };
  }

  // Adds age-appropriate coaching notes to tips and to answers about movement-data flags.
  function ageTailorAnswer(intent, text, m, ageGroup) {
    var AGE = global.ReportKit && global.ReportKit.age;
    var g = AGE ? AGE.norm(ageGroup) : null;
    if (!g || g === "18-39" || !text) return text;
    var p = AGE.profile(g);
    var extra = [];
    var valgusFlag = !!(m.valgus && m.valgus.left && m.valgus.right && Math.max(m.valgus.left.maxInwardCm, m.valgus.right.maxInwardCm) > 3);
    var symFlag = !!(m.symmetry && m.symmetry.kneeRom != null && m.symmetry.kneeRom < 80);
    var deepFlag = !!(m.deepestKnee && m.deepestKnee.angle < 70 && (m.movement === "squat" || m.movement === "jump"));
    var flagged = intent === "valgus" ? valgusFlag : intent === "symmetry" ? symFlag : intent === "knee" ? deepFlag : (valgusFlag || symFlag || deepFlag);
    var flagIntent = intent === "valgus" || intent === "symmetry" || intent === "knee";
    if (intent === "tips") {
      if (p.guidance) extra.push("For your age group (" + AGE.label(g) + "): " + p.guidance);
      if (flagged && p.caution) extra.push(p.caution);
    } else if (flagIntent && flagged && p.caution) {
      extra.push(p.caution);
    }
    return extra.length ? text + "\n" + extra.join("\n") : text;
  }


  /* ---------------- Conversational coach ---------------- */
  var SPORTS = [
    [/\b(60|100|200|400)\s?m\b|sprint|dash/i, "sprint"],
    [/marathon|5k|10k|distance run|jog|running|\brun\b/i, "running"],
    [/fenc|epee|épée|foil|sabre|saber/i, "fencing"],
    [/basketball|dunk/i, "basketball"],
    [/volleyball|spike/i, "volleyball"],
    [/soccer/i, "soccer"],
    [/football/i, "football"],
    [/tennis/i, "tennis"],
    [/long jump|high jump|triple jump|vertical|jump/i, "jumping"],
    [/squat|lifting|gym|weight/i, "strength training"],
    [/dance|ballet/i, "dance"],
    [/baseball|softball|pitch/i, "baseball"],
    [/swim/i, "swimming"],
    [/hockey/i, "hockey"],
    [/golf/i, "golf"]
  ];
  var LEVELS = [[/beginner|new to|just start|novice|first year/i, "beginner"], [/intermediate|high school|club|varsity|a few years|couple/i, "intermediate"],
    [/advanced|elite|college|pro\b|competitive|experienced/i, "advanced"]];
  var CONCERNS = [[/\barms?\b/i, "arm swing"], [/knee drive|knees?\b.{0,12}\b(low|high|lift)|drive/i, "knee drive"], [/cave|valg|knee/i, "knee alignment"],
    [/cadence|turnover|quick feet|foot speed/i, "cadence"], [/stride|step length/i, "stride length"], [/start|accelerat|block/i, "acceleration"],
    [/posture|lean|upright/i, "posture"], [/balance|wobbl|unstable/i, "balance"], [/land/i, "landing mechanics"],
    [/depth|deep/i, "squat depth"], [/tired|fatigue|stamina|endurance|fade/i, "endurance"], [/footwork|feet/i, "footwork"],
    [/power|explos/i, "explosive power"], [/hip/i, "hip mobility"], [/symmetr|uneven|one side/i, "left right imbalance"]];
  var TYPE_SPORT = { run: "running", footwork: "footwork", jump: "jumping", squat: "squat", general: "athletic" };

  function match(list, s) { for (var i = 0; i < list.length; i++) if (list[i][0].test(s)) return list[i][1]; return null; }
  function eventName(s) {
    var e = s.match(/\b(60|100|200|400|800|1500)\s?m\b/i);
    if (e) return e[1] + "m" + (+e[1] <= 400 ? " sprint" : " run");
    return match(SPORTS, s);
  }
  function clean(s) { return String(s || "").replace(/[^\w\s'-]/g, " ").replace(/\s+/g, " ").trim(); }

  function videoRequest(q) {
    var s = q.toLowerCase();
    if (!/\b(videos?|youtube|clips? to watch|tutorials?|watch)\b/.test(s)) return null;
    if (/\b(this|my|the) (video|clip)\b/.test(s) && !/videos|youtube/.test(s)) return null;
    var topic = s.replace(/.*?\b(videos?|youtube|tutorials?)\b/, "")
      .replace(/^\s*(for|on|about|of|to|that|showing|show|me|how to|help(ing)?( me)?( with)?|improv(e|ing))\b\s*/g, "")
      .replace(/^\s*(my|the|a)\s+/, "");
    if (!clean(topic)) {
      var before = s.split(/\b(?:videos?|youtube|tutorials?)\b/)[0].replace(/\b(show|give|send|find|get|me|some|more|any|a|few|please|can you|i want|recommend|other|another)\b/g, "");
      topic = before;
    }
    topic = clean(topic).replace(/\b(please|pls|thanks|more|other|another)\b/g, "").trim();
    return { topic: topic };
  }

  function isMetricQuestion(q) {
    var s = q.toLowerCase().trim();
    if (/^(how (high|fast|far|many|deep|much|long|symmetric)|what (was|is|were|are) (my|the|her|his|their)|which|did|was|were|give me an overview|any tips)/.test(s)) return !!detectIntent(s);
    return /\?$/.test(s) && /^(how|what|which|did|is|was|were|do|does)\b/.test(s) && !/improve|better|fix|help/.test(s) && !!detectIntent(s);
  }

  function createCoach(m, pose, report, opts) {
    opts = opts || {};
    var AGE = global.ReportKit && global.ReportKit.age;
    var baseReport = report || (global.ReportKit ? global.ReportKit.build(m, pose) : null);
    var st = { stage: "safety", goal: null, sport: null, level: null, concern: null, concernText: null, asked: [], lastQuery: null, seen: {},
      ageGroup: null, ageYears: null, ageAsked: false, youthAnswer: null, pendingGoal: null, safetySeen: false };
    report = baseReport;

    function rebuildReport() {
      report = global.ReportKit ? global.ReportKit.build(m, pose, st.ageGroup) : baseReport;
    }
    function profile() { return AGE ? AGE.profile(st.ageGroup) : { guidance: "", safety: "", caution: "" }; }
    function ageLabel() { return AGE && st.ageGroup ? AGE.label(st.ageGroup) : null; }
    function isYouth() { return st.ageGroup === "under13" || st.ageGroup === "13-17"; }

    function context() {
      // An unsupported sport the user named (tennis, swimming...) keeps its own search.
      if (st.sport && !namedSport(st.sport) && match(SPORTS, st.sport)) return st.sport;
      var K = global.Kinetic, chosen = K && K.chosenSport ? K.chosenSport() : null;
      var mine = namedSport(st.sport);
      if (mine && !chosen) return SPORT_QUERY[mine];
      var app = appSport();
      if (app) return SPORT_QUERY[app];
      return st.sport || TYPE_SPORT[m.movement] || "athletic";
    }
    function pickIssue() {
      if (!report) return null;
      if (st.concern) {
        var words = st.concern.split(" ");
        var hit = report.issues.filter(function (i) { return words.some(function (w) { return w.length > 3 && (i.topic + " " + i.title).toLowerCase().indexOf(w) >= 0; }); })[0];
        if (hit) return hit;
      }
      return report.biggestIssue;
    }
    function dedupe(q) {
      var seen = {};
      return clean(q).split(" ").filter(function (w) { var k = w.toLowerCase(); if (!k || seen[k]) return false; seen[k] = 1; return true; }).join(" ");
    }
    function withAgeWords(q) {
      var w = AGE && st.ageGroup ? AGE.videoWords(st.ageGroup) : "";
      return dedupe(w ? q + " " + w : q);
    }
    function buildQuery(topic) {
      var ctx = context();
      var issue = pickIssue();
      var focus = topic || st.concern || (issue && issue.topic) || "form";
      var own = namedSport(ctx), other = namedSport(focus);
      if (own && other && other !== own) focus = "form";
      var q = ctx + " drills " + focus;
      if (st.level === "beginner") q += " beginner";
      if (st.ageGroup === "60plus") q += " low impact";
      return withAgeWords(q);
    }
    function absorb(q) {
      if (!st.sport) { st.sport = eventName(q); var ns = namedSport(q); if (ns && namedSport(st.sport || "") !== ns) st.sport = SPORT_QUERY[ns]; }
      if (!st.level) st.level = match(LEVELS, q);
      if (!st.concern) { var c = match(CONCERNS, q); if (c) { st.concern = c; st.concernText = q; } }
    }

    /* ----- safety + age ----- */
    var AGE_CHIPS = ["Under 13", "13-17", "18-39", "40-59", "60+"];
    var AGE_PRIVACY = "Your age is used to tailor advice and is only shared if you choose to join the leaderboard.";
    function safetyCard() {
      return { title: AGE ? AGE.SAFETY_TITLE : "Safety first", tips: AGE ? AGE.SAFETY_TIPS.slice() : [] };
    }
    function ageQuestion(lead) {
      st.stage = "age";
      return { text: (lead ? lead + "\n\n" : "") + "Are you a youth athlete? What's your age group?\n(" + AGE_PRIVACY + ")",
        moments: [], chips: AGE_CHIPS.slice(), intent: "age" };
    }
    function goalPrompt(lead) {
      st.stage = "goal";
      var who = ageLabel() ? "I'll tailor my advice for ages " + ageLabel() + (isYouth() ? " (youth)" : "") + ". " : "";
      var clip = report ? "I've looked at your clip. " + report.summary : "I've analyzed your clip.";
      return { text: (lead ? lead + "\n\n" : "") + who + clip + "\n\nWhat do you want to improve? For example, \"a faster 100m time\" or \"jump higher\".",
        moments: [], chips: goalChips() };
    }
    function opening() {
      var o = st.ageGroup ? goalPrompt("Hi! I'm your movement coach. Before any coaching, please read the safety tips above.")
        : ageQuestion("Hi! I'm your movement coach. Before any coaching, please read the safety tips above.");
      o.safety = safetyCard();
      return o;
    }
    function setAge(group, years) {
      group = AGE ? AGE.norm(group) : null;
      if (!group) return false;
      var changed = group !== st.ageGroup;
      st.ageGroup = group;
      if (years != null) st.ageYears = years;
      rebuildReport();
      return changed;
    }
    function ageAck(changedLater) {
      var p = profile();
      var t = (changedLater ? "Updated: " : "Thanks! ") + "Age group " + ageLabel() + (isYouth() ? " (youth athlete)" : "") + ".";
      if (p.guidance) t += " " + p.guidance;
      if (p.safety) t += " " + p.safety;
      return t;
    }
    function yearsIn(q) {
      var mm = String(q).match(/\b(\d{1,3})\b/);
      return mm && AGE && AGE.fromYears(+mm[1]) ? +mm[1] : null;
    }
    function handleAgeAnswer(q) {
      var g = AGE ? AGE.parse(q, true) : null;
      if (g) {
        setAge(g, yearsIn(q));
        var ack = ageAck(false);
        if (st.pendingGoal) {
          var goal = st.pendingGoal; st.pendingGoal = null;
          st.goal = goal; absorb(goal);
          var n = nextFollowUp();
          n.text = ack + "\n\n" + n.text;
          n.ageChanged = true;
          return n;
        }
        var o = goalPrompt(ack);
        o.ageChanged = true;
        return o;
      }
      if (/^(yes|yeah|yep|yup|i am|yes i am|yes,? i'?m a youth( athlete)?)\b/i.test(q)) {
        st.youthAnswer = "yes";
        return { text: "Great! Which youth age group are you in?\n(" + AGE_PRIVACY + ")", moments: [], chips: ["Under 13", "13-17"], intent: "age" };
      }
      if (/^(no|nope|nah|not really|i'?m not|no,? i'?m not)\b/i.test(q)) {
        st.youthAnswer = "no";
        return { text: "Thanks! Which age group are you in?\n(" + AGE_PRIVACY + ")", moments: [], chips: ["18-39", "40-59", "60+"], intent: "age" };
      }
      if (/^(skip|prefer not|rather not|no thanks)\b/i.test(q)) {
        return goalPrompt("No problem. I'll use standard advice, and you can tell me your age any time (e.g. \"I'm 15\").");
      }
      // They typed a goal instead of an age: remember it and ask once more.
      if (!st.ageAsked && q.length > 1 && !isMetricQuestion(q)) {
        st.ageAsked = true;
        st.pendingGoal = q.replace(/^(i want to|i want|i'd like to|i'd like|i wanna|help me|i need to|want to)\s+/i, "").replace(/[.!]+$/, "");
        return { text: "Got it: " + st.pendingGoal + ". Before we plan, what's your age group? You can also type your age, or say \"skip\".\n(" + AGE_PRIVACY + ")",
          moments: [], chips: AGE_CHIPS.concat(["Skip"]), intent: "age" };
      }
      if (st.ageAsked && !isMetricQuestion(q)) {
        if (st.pendingGoal == null) st.pendingGoal = null;
        var o2 = goalPrompt("No problem, we'll skip the age question for now.");
        if (st.pendingGoal) { var pg = st.pendingGoal; st.pendingGoal = null; st.goal = pg; absorb(pg); o2 = nextFollowUp(); }
        return o2;
      }
      return { text: "Please pick an age group below, or type your age (for example \"15\").\n(" + AGE_PRIVACY + ")", moments: [], chips: AGE_CHIPS.slice(), intent: "age" };
    }

    function goalChips() {
      var base = { run: ["Faster 100m time", "Better running form"], footwork: ["Quicker footwork", "Better balance"],
        jump: ["Jump higher", "Land more safely"], squat: ["Deeper squats", "Better squat form"], general: ["Better form", "More power"] }[m.movement] || ["Better form"];
      return base.concat(suggestionsFor(m).slice(0, 2));
    }
    function nextFollowUp() {
      if (!st.sport && st.asked.indexOf("sport") < 0) {
        st.asked.push("sport"); st.stage = "sport";
        return { text: "Got it: " + st.goal + ". What sport or event are you training for?", moments: [],
          chips: ["100m sprint", "Distance running", "Basketball", "Fencing", "General fitness"] };
      }
      if (!st.level && st.asked.indexOf("level") < 0 && st.asked.length < 2) {
        st.asked.push("level"); st.stage = "level";
        return { text: (st.asked.length === 1 ? "Got it: " + st.goal + ". " : "") + "How experienced are you?", moments: [],
          chips: ["Beginner", "Intermediate", "Advanced"] };
      }
      if (!st.concern && st.asked.indexOf("concern") < 0 && st.asked.length < 2) {
        st.asked.push("concern"); st.stage = "concern";
        return { text: (st.asked.length === 1 ? "Got it: " + st.goal + ". " : "") + "What feels off when you do it? It's fine to say you're not sure.", moments: [],
          chips: ["Not sure", "My arms", "My knees", "I slow down"] };
      }
      return advice();
    }
    function advice() {
      st.stage = "done";
      var issue = pickIssue();
      var lines = ["Here's my take for \"" + st.goal + "\"" + (st.level ? " (" + st.level + ")" : "") + (ageLabel() ? ", tailored for ages " + ageLabel() : "") + ":"];
      var moments = [];
      if (issue) {
        lines.push("• " + issue.title + ": " + issue.text);
        moments.push({ time: issue.time, label: issue.title, joints: issue.joints });
        if (issue.drill) lines.push("• Try this: " + issue.drill.name + ". " + issue.drill.text);
      } else if (report && report.findings[0]) {
        var f0 = report.findings[0];
        lines.push("• " + f0.title + ": " + f0.text);
        moments.push({ time: f0.time, label: f0.title, joints: f0.joints });
      }
      if (report) {
        var other = report.findings.filter(function (x) { return !issue || x.title !== issue.title; })[0];
        if (other) { lines.push("• " + other.title + ": " + other.text); moments.push({ time: other.time, label: other.title, joints: other.joints }); }
      }
      if (st.concern && (!issue || (issue.topic + " " + issue.title).toLowerCase().indexOf(st.concern.split(" ")[0]) < 0)) {
        lines.push("• You mentioned " + st.concern + ", so I focused the videos on that.");
      }
      var pg = profile();
      if (pg.guidance) lines.push("• For your age group: " + pg.guidance);
      var wantsRun = /sprint|run/.test(st.sport || "");
      if (wantsRun && m.movement !== "run") lines.push("Note: this clip doesn't look like a sprint, so film a side-on sprint next for running-specific numbers.");
      var query = buildQuery();
      st.lastQuery = query;
      lines.push("Here are some videos to help:");
      return { text: lines.join("\n"), moments: moments, videoQuery: query, intent: "coach", chips: doneChips(),
        drill: issue ? (issue.drill ? issue.drill.name + " " : "") + issue.topic + " " + issue.title : null };
    }
    function doneChips() {
      var issue = pickIssue();
      return ["More videos", "Show me videos for arm swing", "Show me videos for " + (issue ? issue.topic : "knee drive")].concat(suggestionsFor(m).slice(0, 4));
    }
    function videos(req) {
      var query;
      if (req.topic) {
        var ctx = context();
        query = clean(req.topic.indexOf(ctx) >= 0 || eventName(req.topic) ? req.topic + " drills" : ctx + " " + req.topic + " drills");
        query = dedupe(query);
      } else {
        query = st.lastQuery ? st.lastQuery + " tutorial" : buildQuery();
        if (st.lastQuery && /tutorial$/.test(st.lastQuery)) query = st.lastQuery.replace(/ tutorial$/, "") + " technique tips";
      }
      query = withAgeWords(query);
      st.lastQuery = query;
      var pre = st.stage === "age" ? "\n\nWhen you're ready, tell me your age group so I can tailor the advice." : "";
      return { text: (req.topic ? "Here are videos for " + req.topic + ":" : "Here are some more videos:") + pre, moments: [], videoQuery: query, intent: "videos",
        chips: st.stage === "done" ? doneChips() : st.stage === "age" ? AGE_CHIPS.slice() : st.stage === "goal" ? goalChips() : null };
    }

    // "Give me a demo for fencing" shows that sport's demo and matching videos right away.
    function demoReply(q) {
      var pick = demoFor({ question: q, intent: "demo" }, { state: st }, appSport(), null);
      var query = withAgeWords(demoQuery(pick));
      st.lastQuery = query;
      var pre = st.stage === "age" ? "\n\nWhen you're ready, tell me your age group so I can tailor the advice." : "";
      return { text: "Here's a " + SPORT_QUERY[pick.sport] + " demo: " + MOVE_QUERY[pick.sport][pick.id] + "." + pre, moments: [], videoQuery: query, intent: "demo",
        chips: st.stage === "done" ? doneChips() : st.stage === "age" ? AGE_CHIPS.slice() : st.stage === "goal" ? goalChips() : null };
    }

    // Age mentioned later ("I'm 15", "change age group").
    function ageChange(q) {
      if (/\b(change|update|correct)\b.{0,12}\bage\b|\bmy age group\b\?/i.test(q) && !(AGE && AGE.parse(q, false))) {
        return { text: "Sure, what's your age group now?\n(" + AGE_PRIVACY + ")", moments: [], chips: AGE_CHIPS.slice(), intent: "age", askAgeAgain: true };
      }
      if (!AGE || !AGE.isAgeStatement(q)) return null;
      var g = AGE.parse(q, false);
      if (!g) return null;
      var changed = setAge(g, yearsIn(q));
      var t = ageAck(true);
      if (!changed) t = "You're already set to age group " + ageLabel() + "." + (profile().guidance ? " " + profile().guidance : "");
      if (st.stage === "done" && report && report.biggestIssue && report.biggestIssue.drill) {
        t += "\nUpdated drill: " + report.biggestIssue.drill.name + ". " + report.biggestIssue.drill.text;
      }
      var chips = st.stage === "done" ? doneChips() : st.stage === "goal" ? goalChips() : null;
      return { text: t, moments: [], intent: "age", ageChanged: true, chips: chips };
    }

    function localAnswer(q) { return answerLocal(q, m, pose, st.ageGroup); }

    function reply(q) {
      q = String(q || "").trim();
      var reAsk = st.reAskAge;
      if (reAsk) {
        st.reAskAge = false;
        var g2 = AGE ? AGE.parse(q, true) : null;
        if (g2) { setAge(g2, yearsIn(q)); var ra = ageAck(true); return { text: ra, moments: [], intent: "age", ageChanged: true, chips: st.stage === "done" ? doneChips() : null }; }
      }
      if (isDemoRequest(q)) return demoReply(q);
      var vr = videoRequest(q);
      if (vr) return videos(vr);
      if (st.stage === "age") {
        if (isMetricQuestion(q)) {
          var am = localAnswer(q);
          am.text += "\n\nWhen you're ready, pick your age group below.";
          am.chips = AGE_CHIPS.slice();
          return am;
        }
        return handleAgeAnswer(q);
      }
      var ac = ageChange(q);
      if (ac) {
        if (ac.askAgeAgain) st.reAskAge = true;
        if (st.stage !== "done" && st.stage !== "goal") ac.text += "\n\nBack to your goal: answer my last question and I'll put together your plan.";
        return ac;
      }
      if (st.stage !== "done" && isMetricQuestion(q)) {
        var a = localAnswer(q);
        a.text += "\n\n" + (st.stage === "goal" ? "Whenever you're ready, tell me what you want to improve." : "Back to your goal: answer my last question and I'll put together your plan.");
        return a;
      }
      switch (st.stage) {
        case "goal":
          st.goal = q.replace(/^(i want to|i want|i'd like to|i'd like|i wanna|help me|i need to|want to)\s+/i, "").replace(/[.!]+$/, "");
          absorb(q);
          return nextFollowUp();
        case "sport":
          var ns = namedSport(q);
          st.sport = eventName(q) || (ns ? SPORT_QUERY[ns] : "") || clean(q).toLowerCase().slice(0, 30) || TYPE_SPORT[m.movement];
          if (ns && namedSport(st.sport) !== ns) st.sport = SPORT_QUERY[ns];
          absorb(q);
          return nextFollowUp();
        case "level":
          st.level = match(LEVELS, q) || clean(q).toLowerCase().slice(0, 20);
          absorb(q);
          return nextFollowUp();
        case "concern":
          if (!/not sure|no idea|nothing|don'?t know|idk|nope|^no$/i.test(q)) {
            st.concern = match(CONCERNS, q) || clean(q).toLowerCase().replace(/^(my|i feel|it feels)\s+/, "").slice(0, 30) || null;
            st.concernText = q;
          }
          return advice();
        default: {
          if (/\b(new goal|change (my )?goal|i want to improve|help me (get|improve))\b/i.test(q)) {
            st.goal = q; st.sport = eventName(q); st.concern = null; st.asked = [];
            absorb(q);
            return nextFollowUp();
          }
          var r = localAnswer(q);
          if (r.intent === "fallback" || r.intent === "tips") {
            var c = match(CONCERNS, q);
            if (c || r.intent === "fallback") {
              var topic = c || clean(q).toLowerCase().split(" ").filter(function (w) { return w.length > 2; }).slice(0, 6).join(" ");
              var qy = buildQuery(topic);
              st.lastQuery = qy;
              return { text: "I don't have a direct number for that, but here are videos on " + topic + ":", moments: [], videoQuery: qy, intent: "videos", chips: doneChips() };
            }
            r.videoQuery = buildQuery();
          }
          r.chips = doneChips();
          return r;
        }
      }
    }

    if (opts.ageGroup) { setAge(opts.ageGroup); st.stage = "goal"; }

    return {
      state: st, opening: opening, reply: reply, buildQuery: buildQuery, setAge: setAge, goalPrompt: goalPrompt,
      getReport: function () { return report; }, safetyCard: safetyCard,
      context: function () { return { goal: st.goal, sport: st.sport, level: st.level, concern: st.concern, stage: st.stage,
        ageGroup: st.ageGroup, ageLabel: ageLabel(), youth: st.ageGroup ? isYouth() : null }; }
    };
  }

  function config() { return global.MOVECHAT_CONFIG || {}; }

  async function ask(question, m, pose, history, coach) {
    var a = await askCoach(question, m, pose, history, coach);
    a.question = String(question || "");
    return a;
  }
  async function askCoach(question, m, pose, history, coach) {
    var endpoint = config().chatEndpoint;
    var localReply = coach ? coach.reply(question) : null;
    // Safety/age steps stay local so the age group is handled consistently (and the backend can't skip them).
    if (endpoint && localReply && (localReply.intent === "age" || localReply.ageChanged)) endpoint = null;
    if (endpoint) {
      try {
        var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, config().timeoutMs || 15000) : null;
        var res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            question: question, metricsSummary: MetricsKit.summarize(m, pose), history: history || [],
            goal: coach ? coach.state.goal : null,
            conversation: coach ? coach.context() : null,
            ageGroup: coach ? coach.state.ageGroup : null,
            ageLabel: coach && coach.state.ageGroup && global.ReportKit && global.ReportKit.age ? global.ReportKit.age.label(coach.state.ageGroup) : null,
            report: coach && coach.getReport ? coach.getReport() : (global.ReportKit ? global.ReportKit.build(m, pose) : null)
          }),
          signal: ctrl ? ctrl.signal : undefined
        });
        if (timer) clearTimeout(timer);
        if (!res.ok) throw new Error("HTTP " + res.status);
        var data = await res.json();
        if (!data || typeof data.answer !== "string" || !data.answer.trim()) throw new Error("missing answer");
        var vq = typeof data.videoQuery === "string" && data.videoQuery.trim() ? data.videoQuery.trim() : (localReply && localReply.videoQuery) || null;
        return { text: data.answer, moments: Array.isArray(data.moments) ? data.moments : [], intent: "llm", source: "llm",
          localIntent: localReply ? localReply.intent : null, drill: localReply ? localReply.drill : null,
          videoQuery: vq, chips: localReply ? localReply.chips : null };
      } catch (e) {
        var local = localReply || answerLocal(question, m, pose);
        local.source = "local";
        local.note = "AI backend unavailable (" + (e && e.message ? e.message : "error") + "); answered locally.";
        return local;
      }
    }
    var a = localReply || answerLocal(question, m, pose);
    a.source = "local";
    return a;
  }

  /* ---------------- Avatar demo matching ----------------
   * Maps drill and advice keywords to a move in demos.js. kinetic.js shows it next to the videos.
   * Order: sport or move named in the user's message, then the sport picker / analyzed clip.
   */
  // Sport names. Checked in this order, so "squat jump" is a jump and "baseball swing" is batting.
  var SPORT_NAMES = [
    [/fenc|\b[eé]p[eé]e|\bfoils?\b|\bsab(re|er)s?\b/i, "fencing"],
    [/squat[\s-]*jumps?|jump[\s-]*squats?/i, "vertical_jump"],
    [/batt(ing|er|ers)\b|\bbats?\b|\bhitt(ing|er|ers)\b|\bhit(ting)? a (base)?ball\b|baseball swing|softball swing/i, "batting"],
    [/pitch(ing|er|ers|es)?\b|\bthrow(ing|s)?\b/i, "pitching"],
    [/baseball|softball/i, "pitching"],
    [/soccer|football|\bfutbol\b/i, "soccer"],
    [/squat(s|ting)?\b|strength training/i, "squat"],
    [/vertical|\bjump(s|ing|er)?\b|basketball|volleyball|\bdunk/i, "vertical_jump"],
    [/sprint|\b(60|100|200|400)\s?m\b|\bdash\b|\brunn?(ing|er|ers|s)?\b|\bjog(ging|s)?\b|\btrack (and|&) field\b/i, "sprint"]
  ];
  // Move names that clearly belong to one sport.
  var MOVE_NAMES = [
    [/en[\s-]?garde|engarde|on[\s-]?guard|fencing (stance|guard)/i, "fencing", "engarde"],
    [/lung(e|es|ing)\b/i, "fencing", "lunge"],
    [/parr(y|ies|ying)|riposte/i, "fencing", "parry4"],
    [/fl[eè]che|flesche/i, "fencing", "fleche"],
    [/\badvanc(e|es|ing)\b(?!d)/i, "fencing", "advance"],
    [/\bretreat(s|ing)?\b/i, "fencing", "retreat"],
    [/block[\s-]*starts?|starting blocks?|sprint start/i, "sprint", "start"],
    [/high[\s-]*knees?|a[\s-]*skips?/i, "sprint", "highknees"],
    [/sprint stride|sprint(ing)? form/i, "sprint", "sprint"],
    [/\bjog(ging|s)?\b/i, "sprint", "jog"],
    [/counter[\s-]?movement|\bcmj\b/i, "vertical_jump", "cmj"],
    [/squat[\s-]*jumps?|jump[\s-]*squats?/i, "vertical_jump", "squatjump"],
    [/soft land(ing)?|land(ing)? (softly|safely)/i, "vertical_jump", "landing"],
    [/balance point|wind[\s-]?up|leg (lift|kick)|knee lift/i, "pitching", "balance"],
    [/follow[\s-]*through/i, "pitching", "follow"],
    [/batting stance|hitting stance/i, "batting", "stance"],
    [/load(ing)? (and|&) strid|batting load|\bload(ing)? up\b/i, "batting", "load"],
    [/(baseball|batting|bat) swing|swing(ing)? (a|the) bat/i, "batting", "swing"],
    [/instep|laces|shoot(ing)? (a|the) ball|\bkick(s|ing)?\b/i, "soccer", "kick"],
    [/inside[\s-]*foot|\bpass(es|ing)?\b/i, "soccer", "pass"],
    [/dribbl/i, "soccer", "dribble"],
    [/goblet/i, "squat", "goblet"],
    [/pause[d]?[\s-]*squats?/i, "squat", "pause"],
    [/body[\s-]*weight squats?|air squats?/i, "squat", "squat"]
  ];
  // Words that only pick a move once the sport is known.
  var DEMO_WORDS = {
    fencing: [[/recover/i, "recovery"], [/parr|defen[cs]e|block|riposte/i, "parry4"], [/fl[eè]che|flesche/i, "fleche"], [/retreat|back ?step/i, "retreat"],
      [/advanc(?!ed)|footwork|cadence|quick feet/i, "advance"], [/guard|stance|balance|posture|garde/i, "engarde"], [/lung|reach|attack|power|explos/i, "lunge"]],
    sprint: [[/start|accelerat|block/i, "start"], [/knee drive|high knee|knees?\b|cadence|turnover|a[\s-]*skip/i, "highknees"], [/jog|endurance|stamina|easy|relax/i, "jog"], [/stride|arm|speed|sprint|form/i, "sprint"]],
    vertical_jump: [[/land|cave|valg|align|knee/i, "landing"], [/squat[\s-]*jump|jump[\s-]*squat|static/i, "squatjump"], [/jump|counter|cmj|power|explos|arm/i, "cmj"]],
    pitching: [[/balance|wind[\s-]?up|knee lift|leg lift/i, "balance"], [/follow|finish/i, "follow"], [/pitch|throw|arm/i, "pitch"]],
    batting: [[/stance|balance|posture/i, "stance"], [/load|stride|timing/i, "load"], [/swing|bat|hit/i, "swing"]],
    soccer: [[/pass|inside[\s-]*foot/i, "pass"], [/dribbl|touch|control|footwork/i, "dribble"], [/kick|shoot|shot|strike|instep|laces/i, "kick"]],
    squat: [[/goblet|kettlebell|dumbbell|weight(?! squat)/i, "goblet"], [/pause|hold|control|depth|deep/i, "pause"], [/squat|knee|form/i, "squat"]]
  };
  var DEMO_DEFAULT = { fencing: "lunge", sprint: "sprint", vertical_jump: "cmj", pitching: "pitch", batting: "swing", soccer: "kick", squat: "squat" };
  var SPORT_QUERY = { fencing: "fencing", sprint: "sprinting", vertical_jump: "vertical jump", pitching: "baseball pitching", batting: "baseball batting", soccer: "soccer", squat: "squat" };
  var MOVE_QUERY = {
    fencing: { engarde: "en garde stance", advance: "advance footwork", retreat: "retreat footwork", lunge: "lunge", recovery: "lunge recovery", parry4: "parry 4", fleche: "fleche" },
    sprint: { sprint: "stride form", start: "block start", jog: "easy jog form", highknees: "high knees" },
    vertical_jump: { cmj: "countermovement jump", squatjump: "squat jump", landing: "soft landing" },
    pitching: { pitch: "mechanics", balance: "balance point", follow: "follow through" },
    batting: { swing: "swing", stance: "stance", load: "load and stride" },
    soccer: { kick: "instep kick", pass: "inside foot pass", dribble: "dribbling" },
    squat: { squat: "bodyweight form", goblet: "goblet squat", pause: "pause squat" }
  };

  function namedSport(s) {
    s = String(s || "");
    var sp = match(SPORT_NAMES, s);
    if (sp === "pitching" && /baseball|softball/i.test(s) && !/pitch|throw/i.test(s) && /swing|hit|bat/i.test(s)) return "batting";
    if (sp) return sp;
    for (var i = 0; i < MOVE_NAMES.length; i++) if (MOVE_NAMES[i][0].test(s)) return MOVE_NAMES[i][1];
    return null;
  }
  function namedMove(sport, s) {
    s = String(s || "");
    // "lunge recovery" should be recovery, not lunge.
    if (sport === "fencing" && /recover/i.test(s)) return "recovery";
    for (var i = 0; i < MOVE_NAMES.length; i++) if (MOVE_NAMES[i][1] === sport && MOVE_NAMES[i][0].test(s)) return MOVE_NAMES[i][2];
    return null;
  }
  function isDemoRequest(q) {
    var s = String(q || "").toLowerCase();
    if (/\b(demos?|demonstrat(e|ion|ions)|show me how|how (do i|to) (do|perform))\b/.test(s)) return true;
    return /^(can you |please |pls )?(show|teach) me\b/.test(s) && !/video|youtube|tutorial|watch/.test(s) && !!namedSport(s);
  }
  // The sport chosen in the picker, or the one detected from the analyzed clip.
  function appSport() {
    var K = global.Kinetic;
    var s = K && K.activeSport ? K.activeSport() : null;
    return DEMO_WORDS[s] ? s : null;
  }
  function demoQuery(pick) {
    var sq = SPORT_QUERY[pick.sport], mq = MOVE_QUERY[pick.sport][pick.id];
    var seen = {};
    return (sq + " " + mq + " technique tutorial").split(" ").filter(function (w) { if (seen[w]) return false; seen[w] = 1; return true; }).join(" ");
  }

  // current: the sport chosen in the app (or null when auto-detecting). fallback: the analyzed clip's sport.
  function demoFor(a, coach, current, fallback) {
    var st = (coach && coach.state) || {};
    var q = String(a.question || "");
    var kind = a.localIntent || a.intent;
    var asked = namedSport(q);
    // The plan arrives a few turns after the user typed their goal and sport.
    var fromGoal = kind === "coach" ? (namedSport(st.sport) || namedSport(st.goal)) : null;
    var sport = asked || fromGoal || current || fallback || "fencing";
    if (!DEMO_WORDS[sport]) sport = "fencing";
    var id = namedMove(sport, q) || match(DEMO_WORDS[sport], q.replace(new RegExp(SPORT_QUERY[sport], "ig"), ""));
    if (id) return { sport: sport, id: id };
    if (kind === "demo" || (asked && kind === "videos")) return { sport: sport, id: DEMO_DEFAULT[sport] };
    // Check the most specific sources first.
    var sources = kind === "videos" ? [a.text, a.videoQuery, st.concern, st.goal] : [st.concernText, a.drill, st.concern, st.goal, a.videoQuery, a.text];
    for (var i = 0; i < sources.length; i++) {
      if (!sources[i]) continue;
      var src = String(sources[i]), other = namedSport(src);
      if (other && other !== sport) continue; // advice about a different sport
      id = match(DEMO_WORDS[sport], src);
      if (id) return { sport: sport, id: id };
    }
    return { sport: sport, id: DEMO_DEFAULT[sport] };
  }

  // Keep the YouTube search on the same sport (and named move) as the avatar demo.
  function alignQuery(a, pick) {
    var vq = String(a.videoQuery || "");
    var q = String(a.question || "");
    var kind = a.localIntent || a.intent;
    var other = match(SPORTS, q);
    if (other && !namedSport(q)) return vq; // e.g. tennis
    var inQuery = namedSport(vq);
    if (kind === "coach" && a.coachSport && !namedSport(a.coachSport) && match(SPORTS, a.coachSport) && !namedSport(q)) return vq;
    if (kind === "demo" || (namedSport(q) && namedMove(pick.sport, q)) || inQuery !== pick.sport) {
      var AGE = global.ReportKit && global.ReportKit.age;
      var base = demoQuery(pick);
      if (kind !== "demo" && !namedMove(pick.sport, q)) {
        // Keep the topic the user asked about, but swap in the right sport.
        var topic = (videoRequest(q) || {}).topic || "";
        if (topic && !namedSport(topic)) base = SPORT_QUERY[pick.sport] + " " + topic + " drills";
      }
      var w = AGE && a.ageGroup ? AGE.videoWords(a.ageGroup) : "";
      return w ? base + " " + w : base;
    }
    return vq;
  }

  global.ChatKit = { demoFor: demoFor, alignQuery: alignQuery, namedSport: namedSport, createCoach: createCoach, videoRequest: videoRequest, answerLocal: answerLocal, ask: ask, detectIntent: detectIntent, SUGGESTIONS: SUGGESTIONS, suggestionsFor: suggestionsFor };
})(typeof window !== "undefined" ? window : globalThis);
