/* report.js — turns movement metrics into a plain-English coaching report.
 * Exposes window.ReportKit.build(metrics, pose, ageGroup?) -> report
 *   { type, title, summary, findings:[{kind, title, text, time, joints, topic, score}], drills:[{name, text, topic}], biggestIssue,
 *     safety:{title, tips:[...]}, ageGroup, ageLabel, ageGuidance }
 *   ageGroup is one of "under13", "13-17", "18-39", "40-59", "60plus" (or null for the standard adult report).
 *   ReportKit.age (groups, labels, parse, profile, videoWords, safety tips) is shared with chat.js.
 */
(function (global) {
  "use strict";

  function f(v, d) { return v == null || !isFinite(v) ? "n/a" : Number(v).toFixed(d == null ? 1 : d); }
  function ts(t) { return f(t, 1) + "s"; }
  function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }

  var TITLES = { run: "Running report", footwork: "Footwork report", jump: "Jump report", squat: "Squat report", general: "Movement report" };

  function build(m, pose, ageGroup) {
    var type = m.movement || "general";
    var cands = [];
    // score: how much this matters (higher = more important). Issues with high scores drive video picks.
    function add(kind, score, title, text, time, joints, topic, drill, flag) {
      cands.push({ kind: kind, score: score, title: title, text: text,
        time: isFinite(time) ? +time : 0, joints: joints || [], topic: topic, drill: drill || null, flag: flag || null });
    }
    var g = m.gait, h = m.horizontal, dk = m.deepestKnee;
    var summary = "In this " + f(m.duration) + "-second clip, ";

    if (type === "jump") {
      var b = m.bestJump;
      summary += "you made " + plural(m.jumpCount, "jump") + ". Your best reached " + f(b.pelvisRiseCm) + " cm at " + ts(b.apexTime) +
        " with " + f(b.flightTime, 2) + " s in the air.";
      add(b.pelvisRiseCm >= 35 ? "strength" : "issue", b.pelvisRiseCm >= 35 ? 60 : 70, "Jump height",
        "Best jump was " + f(b.pelvisRiseCm) + " cm with " + f(b.flightTime, 2) + " s of flight time.", b.apexTime, ["pelvis"],
        "vertical jump height", { name: "Countermovement jumps", text: "3 sets of 5 explosive jumps with a full arm swing. Rest 90 s between sets." });
      var worst = null;
      m.jumps.forEach(function (j) { if (j.landingValgus && (!worst || j.landingValgus.cm > worst.cm)) worst = j.landingValgus; });
      if (worst && worst.cm > 3) add("issue", 85 + Math.min(10, worst.cm), "Landing knee cave-in",
        "Your " + worst.side + " knee moved " + f(worst.cm) + " cm inward on landing. Keep the knee tracking over the toes.",
        worst.time, [worst.side + "_knee"], "knee valgus landing",
        { name: "Stick landings", text: "Jump and freeze the landing for 2 s with knees over toes. 3 sets of 5." });
      else if (worst) add("strength", 55, "Stable landings",
        "Knees stayed in line on landing (at most " + f(worst.cm) + " cm inward).", worst.time, [worst.side + "_knee"], "landing mechanics");
      if (m.fatigue.available && m.fatigue.basis === "jump height") {
        var c = m.fatigue.changePct;
        if (c < -8) add("issue", 75, "Drop-off across reps",
          "Jump height fell " + f(-c, 0) + "% from the first to the last reps (" + f(m.fatigue.firstAvg) + " → " + f(m.fatigue.lastAvg) + " cm).",
          m.fatigue.lastRep.apexTime, ["pelvis"], "jump power endurance",
          { name: "Quality-over-quantity jumps", text: "Do fewer reps per set (3–4) with full rest so every jump is near your max." });
        else add("strength", 50, "Consistent reps", "Jump height held steady across reps (" + f(c, 0) + "% change).",
          m.fatigue.lastRep.apexTime, ["pelvis"], "jump consistency");
      }
      if (dk) {
        if (dk.angle > 115) add("issue", 60, "Shallow dip", "Your deepest knee bend was only " + f(dk.angle, 0) + "°. A slightly deeper, quicker dip loads the legs more.",
          dk.time, [dk.side + "_knee"], "countermovement jump technique", { name: "Dip-and-drive", text: "Practice a fast quarter-squat dip straight into the jump. 3 sets of 5." });
        else add("strength", 45, "Countermovement depth", "You dipped to a " + f(dk.angle, 0) + "° knee angle before jumping.",
          dk.time, [dk.side + "_knee"], "countermovement jump technique");
      }
    } else if (type === "run" || type === "footwork") {
      var isRun = type === "run";
      if (isRun) {
        summary += "you ran " + f(h.forward || h.distance) + " m in " + plural(m.steps, "step") +
          (g.cadence ? " at about " + f(g.cadence, 0) + " steps per minute" : "") +
          ". Top speed along your line of travel was " + f(g.peakSpeed, 1) + " m/s at " + ts(g.peakTime) + ".";
        add("strength", 50, "Speed", "Average " + f(g.avgSpeed, 1) + " m/s and top " + f(g.peakSpeed, 1) + " m/s along your line of travel.",
          g.peakTime, ["pelvis"], "acceleration");
        if (g.cadence) {
          var lowCad = g.cadence < 160;
          add(lowCad ? "issue" : "strength", lowCad ? 72 : 48, "Cadence",
            f(g.cadence, 0) + " steps per minute" + (g.stepLength ? " with a " + f(g.strideLength, 2) + " m stride" : "") +
            (lowCad ? ". Quicker turnover can help you accelerate." : "."),
            m.stepEvents[0].time, ["left_foot", "right_foot"], "cadence stride frequency",
            { name: "Fast feet", text: "3 × 10 s of quick, light steps in place, then jog out." });
        }
      } else {
        var first = m.stepEvents.length ? m.stepEvents[0].startFrame / m.fps : (h.segments[0] ? h.segments[0].start_s : 0);
        summary += (first > 1 ? "you held your stance for the first " + f(first) + " s, then " : "you ") +
          "took " + plural(m.steps, "step") + ", covering " + f(h.forward, 1) + " m forward" +
          (h.backward > 0.1 ? " and " + f(h.backward, 1) + " m back" : "") +
          (h.reversals ? " with " + plural(h.reversals, "change") + " of direction" : "") +
          ". Your quickest movement was " + f(g.peakSpeed, 2) + " m/s at " + ts(g.peakTime) + ".";
        add("strength", 50, "Footwork speed",
          plural(m.steps, "step") + (g.footTravel ? " averaging " + f(g.footTravel * 100, 0) + " cm each" : "") +
          ", peaking at " + f(g.peakSpeed, 2) + " m/s along your line of travel.",
          g.peakTime, ["pelvis", "left_foot", "right_foot"], "footwork speed");
        if (h.reversals && h.segments.length > 1) {
          var turn = h.segments[1];
          add("strength", 46, "Change of direction", "You switched direction " + plural(h.reversals, "time") + ", first at " + ts(turn.start_s) + ".",
            turn.start_s, ["pelvis"], "change of direction");
        }
        if (m.stance) {
          var ratio = m.stance.minCm / Math.max(1, m.stance.medianCm);
          if (ratio < 0.5) add("issue", 78, "Stance width",
            "Your feet were usually " + f(m.stance.medianCm, 0) + " cm apart but narrowed to " + f(m.stance.minCm, 0) +
            " cm mid-movement. Keep a steadier base so you stay balanced.",
            m.stance.minTime, ["left_ankle", "right_ankle"], "footwork stance balance",
            { name: "Fixed-stance footwork", text: "Advance and retreat while keeping the same gap between your feet. 3 × 30 s." });
          else add("strength", 52, "Steady stance", "Your stance stayed close to " + f(m.stance.medianCm, 0) + " cm wide.",
            m.stance.minTime, ["left_ankle", "right_ankle"], "stance balance");
        }
      }
      var dl = m.kneeDrive.left, dr = m.kneeDrive.right;
      if (dl && dr) {
        var low = dl.peak < dr.peak ? "left" : "right", hiS = low === "left" ? "right" : "left";
        var lo = m.kneeDrive[low], hi = m.kneeDrive[hiS];
        if (isRun && hi.peak < 55) add("issue", 80, "Knee drive",
          "Your thigh lifted at most " + f(hi.peak, 0) + "° from vertical. Driving the knee higher helps lengthen your stride.",
          hi.time, [hiS + "_knee"], "knee drive", { name: "A-skips", text: "3 × 20 m of A-skips, driving the knee to hip height." });
        else if (isRun) add("strength", 55, "Knee drive", "Your thigh drove up to " + f(hi.peak, 0) + "° from vertical.",
          hi.time, [hiS + "_knee"], "knee drive");
        if (hi.peak - lo.peak > 12) add("issue", isRun ? 70 : 62, "Uneven leg drive",
          "Your " + hiS + " thigh lifted to " + f(hi.peak, 0) + "° while the " + low + " reached " + f(lo.peak, 0) + "°.",
          lo.time, [low + "_knee"], "leg drive symmetry",
          { name: "Single-leg knee drives", text: "2 × 10 knee drives per leg, starting with the weaker side." });
      }
      var al = m.armSwing.left, ar = m.armSwing.right;
      if (al && ar) {
        var big = al.rangeCm >= ar.rangeCm ? "left" : "right", small = big === "left" ? "right" : "left";
        var B = m.armSwing[big], S = m.armSwing[small];
        if (isRun && B.rangeCm < 30) add("issue", 74, "Arm swing", "Your hands only swung " + f(B.rangeCm, 0) + " cm front to back.",
          B.time, [big + "_wrist"], "arm swing", { name: "Seated arm swings", text: "3 × 15 s of fast arm swings from cheek to hip." });
        else if (B.rangeCm - S.rangeCm > 10) add("issue", isRun ? 68 : 58, "Uneven arm swing",
          "Your " + big + " arm swung " + f(B.rangeCm, 0) + " cm and your " + small + " arm " + f(S.rangeCm, 0) + " cm" +
          (isRun ? "." : ". That's fine if one arm leads your sport; otherwise even them out."),
          S.time, [small + "_wrist"], "arm swing", { name: "Arm-swing rhythm", text: "3 × 15 s of controlled arm swings in front of a mirror." });
        else if (isRun) add("strength", 50, "Arm swing", "Both arms swung about " + f(B.rangeCm, 0) + " cm front to back.", B.time, [big + "_wrist"], "arm swing");
      }
      if (m.lean && m.lean.max > 30) add("issue", 60, "Torso lean", "Your torso leaned up to " + f(m.lean.max, 0) + "° from upright.",
        m.lean.time, ["neck"], "posture", { name: "Wall drills", text: "3 × 10 knee drives leaning on a wall with a straight body line." });
      if (!isRun && dk) add(dk.angle > 140 ? "issue" : "strength", dk.angle > 140 ? 64 : 48, "Athletic stance",
        "Your deepest knee bend was " + f(dk.angle, 0) + "° on the " + dk.side + (dk.angle > 140 ? ". Sitting lower helps you push off faster." : "."),
        dk.time, [dk.side + "_knee"], "athletic stance", { name: "Low-stance holds", text: "3 × 20 s holding a low, balanced stance." });
    } else if (type === "squat") {
      var reps = m.squatReps;
      summary += "you did " + plural(reps.length, "squat") + ". Your hips dropped up to " + f(m.squat.depthCm) + " cm at " + ts(m.squat.time) + ".";
      var deepest = reps.reduce(function (a, r) { return r.kneeAngle < a.kneeAngle ? r : a; }, reps[0]);
      var shallow = deepest.kneeAngle > 100;
      add(shallow ? "issue" : "strength", shallow ? 75 : 60, "Squat depth",
        "Deepest rep reached a " + f(deepest.kneeAngle, 0) + "° knee angle and " + f(deepest.depthCm) + " cm of hip drop.",
        deepest.bottomTime, ["left_knee", "right_knee"], "squat depth", { name: "Box squats", text: "3 × 8 controlled squats to a box just below parallel." });
      if (m.valgus.left && m.valgus.right) {
        var ws = m.valgus.worseSide, wv = m.valgus[ws];
        if (wv.maxInwardCm > 3) add("issue", 85, "Knee cave-in", "Your " + ws + " knee moved " + f(wv.maxInwardCm) + " cm inward.",
          wv.time, [ws + "_knee"], "knee valgus squat", { name: "Banded squats", text: "3 × 10 squats with a band above the knees, pushing outward." });
        else add("strength", 50, "Knee tracking", "Knees stayed in line (at most " + f(wv.maxInwardCm) + " cm inward).", wv.time, [ws + "_knee"], "squat form");
      }
      if (reps.length >= 2) {
        var r0 = reps[0], r1 = reps[reps.length - 1];
        if (r1.depthCm < r0.depthCm * 0.85) add("issue", 65, "Depth faded", "Depth went from " + f(r0.depthCm) + " cm to " + f(r1.depthCm) + " cm by the last rep.",
          r1.bottomTime, ["pelvis"], "squat endurance", { name: "Tempo squats", text: "3 × 6 squats with a 3-second lowering phase." });
      }
    } else {
      summary += "you mostly stayed in place. ";
      var top = m.ranges.slice().sort(function (a, b) { return b.range - a.range; })[0];
      summary += top ? "The biggest movement was your " + top.name.toLowerCase() + ", which moved through " + f(top.range, 0) + "°." : "I tracked your joints frame by frame.";
      if (top) add("strength", 50, top.name + " range", top.name + " moved from " + f(top.min, 0) + "° to " + f(top.max, 0) + "°.",
        top.minTime, [top.joint], "range of motion");
      var hp = [m.handPeaks.left, m.handPeaks.right].filter(Boolean).sort(function (a, b) { return b.speed - a.speed; })[0];
      if (hp) add("strength", 45, "Hand speed", "Your " + hp.joint.split("_")[0] + " hand peaked at " + f(hp.speed, 1) + " m/s.", hp.time, [hp.joint], "hand speed");
    }

    // General checks for every type.
    var sym = m.symmetry;
    if (sym.kneeRom != null && dk) {
      if (sym.kneeRom < 80) add("issue", type === "footwork" ? 55 : 70, "Left/right knee balance",
        "Left knee moved through " + f(sym.kneeRomLeft, 0) + "° and right through " + f(sym.kneeRomRight, 0) + "° (" + f(sym.kneeRom, 0) + "% symmetric).",
        dk.time, ["left_knee", "right_knee"], "left right leg imbalance",
        { name: "Split squats", text: "3 × 8 split squats per leg, matching depth on both sides." });
      else add("strength", 44, "Left/right balance", "Both knees moved through a similar range (" + f(sym.kneeRom, 0) + "% symmetric).",
        dk.time, ["left_knee", "right_knee"], "balance");
    }
    if (type !== "jump" && type !== "squat" && m.valgus.left && m.valgus.right) {
      var vs = m.valgus.worseSide, vv = m.valgus[vs];
      if (vv.maxInwardCm > 4) add("issue", 66, "Knee cave-in", "Your " + vs + " knee moved " + f(vv.maxInwardCm) + " cm inward.",
        vv.time, [vs + "_knee"], "knee valgus", { name: "Banded lateral walks", text: "3 × 10 steps each way with a band above the knees." });
    }
    if (m.fatigue.available && m.fatigue.basis === "movement speed" && m.fatigue.changePct < -25 && type === "run") {
      add("issue", 64, "Slowing down", "Your speed dropped " + f(-m.fatigue.changePct, 0) + "% from the start to the end of the clip.",
        m.duration * 0.85, ["pelvis"], "speed endurance", { name: "Tempo runs", text: "4 × 100 m at 75% effort with 60 s rest." });
    }

    // Pick 3: the top issues plus at least one strength when there is one.
    cands.sort(function (a, b) { return b.score - a.score; });
    var issues = cands.filter(function (c) { return c.kind === "issue"; });
    var strengths = cands.filter(function (c) { return c.kind === "strength"; });
    var findings = issues.slice(0, strengths.length ? 2 : 3);
    if (strengths.length) findings.unshift(strengths[0]);
    cands.forEach(function (c) { if (findings.length < 3 && findings.indexOf(c) < 0) findings.push(c); });
    // Fill from joint ranges if still short.
    m.ranges.slice().sort(function (a, b) { return b.range - a.range; }).forEach(function (r) {
      if (findings.length >= 3) return;
      if (findings.some(function (x) { return x.title === r.name + " range"; })) return;
      findings.push({ kind: "strength", score: 20, title: r.name + " range", text: r.name + " moved from " + f(r.min, 0) + "° to " + f(r.max, 0) + "°.",
        time: r.minTime, joints: [r.joint], topic: "range of motion", drill: null });
    });

    var drills = [];
    issues.forEach(function (c) { if (c.drill && drills.length < 3) drills.push({ name: c.drill.name, text: c.drill.text, topic: c.topic }); });
    var fallback = {
      run: [["Wall drills", "3 × 10 knee drives leaning on a wall.", "running form"], ["Build-up sprints", "4 × 40 m accelerating smoothly to full speed.", "acceleration"]],
      footwork: [["Ladder footwork", "4 passes through an agility ladder with quick, light steps.", "agility footwork"], ["Reaction starts", "6 short bursts from your stance on a partner's cue.", "reaction speed"]],
      jump: [["Box jumps", "3 × 5 jumps onto a low box, stepping down each time.", "vertical jump"], ["Pogo hops", "3 × 15 s of quick, stiff ankle hops.", "plyometrics"]],
      squat: [["Goblet squats", "3 × 10 squats holding a weight at your chest.", "squat form"], ["Pause squats", "3 × 5 squats with a 2-second pause at the bottom.", "squat strength"]],
      general: [["Dynamic warm-up", "5 minutes of leg swings, lunges and arm circles.", "mobility"], ["Core stability", "3 × 30 s planks and side planks.", "core stability"]]
    }[type];
    fallback.forEach(function (d) { if (drills.length < 2) drills.push({ name: d[0], text: d[1], topic: d[2] }); });

    var biggest = issues[0] || null;
    if (biggest) summary += " The main thing to work on: " + biggest.title.toLowerCase() + ".";
    else summary += " Nothing stood out as a major problem.";

    var age = tailorForAge(ageGroup, type, findings, issues, drills, m);

    return {
      type: type, title: TITLES[type], summary: summary,
      findings: findings.map(function (c) { return { kind: c.kind, title: c.title, text: c.text, time: c.time, joints: c.joints, topic: c.topic, score: c.score }; }),
      issues: issues.map(function (c) { return { kind: c.kind, title: c.title, text: c.text, time: c.time, joints: c.joints, topic: c.topic, score: c.score, drill: c.drill }; }),
      drills: drills,
      biggestIssue: biggest ? { title: biggest.title, text: biggest.text, time: biggest.time, joints: biggest.joints, topic: biggest.topic, drill: biggest.drill } : null,
      safety: { title: AGE.SAFETY_TITLE, tips: AGE.SAFETY_TIPS.slice() },
      ageGroup: age.group, ageLabel: age.label, ageGuidance: age.guidance
    };
  }

  /* ---------------- Age groups, safety tips and age-based tailoring ---------------- */
  var AGE = (function () {
    var GROUPS = ["under13", "13-17", "18-39", "40-59", "60plus"];
    var LABELS = { under13: "Under 13", "13-17": "13-17", "18-39": "18-39", "40-59": "40-59", "60plus": "60+" };
    var SAFETY_TITLE = "Safety first";
    var SAFETY_TIPS = [
      "Warm up for 5–10 minutes (easy jogging, leg swings, arm circles) before hard efforts.",
      "Stop if you feel sharp pain, dizziness or chest pain, and tell an adult or coach.",
      "Drink water before and after training.",
      "Wear the right shoes for your sport and train on a safe, even surface.",
      "Clear your space and film safely: never film while running near traffic, and have someone else hold the camera.",
      "Build up gradually and keep rest days. This is coaching guidance, not medical advice; see a doctor or physio for pain or injury."
    ];

    // Per-age coaching profile. volume = share of the standard sets/reps kept in drills.
    var PROFILES = {
      under13: {
        volume: 0.6, youth: true, videoWords: "for kids",
        guidance: "For under-13s, technique and fun come first. Keep sessions short, skip maximal or heavy loading, rest plenty, and play different sports. Have an adult supervise jumps and sprints.",
        safety: "Extra reminder for young athletes: train with an adult or coach watching, keep it playful, and stop if anything hurts.",
        caution: "At this age, technique and safe landings matter more than pushing hard, so keep the volume low and practise it with an adult or coach watching."
      },
      "13-17": {
        volume: 0.75, youth: true, videoWords: "youth teen athletes",
        guidance: "For ages 13–17, learn the technique before adding load, and keep high-impact volume (jump and landing reps) moderate. During growth spurts, knee or heel pain (sometimes called Osgood-Schlatter or Sever's) is a sign to rest and tell a coach or parent. Protect sleep and recovery, and train with a coach.",
        safety: "",
        caution: "For teen athletes this is worth a look with a coach: keep high-impact reps moderate, and if you get knee or heel pain during a growth spurt, rest and tell a coach or parent."
      },
      "18-39": {
        volume: 1, youth: false, videoWords: "",
        guidance: "", safety: "", caution: ""
      },
      "40-59": {
        volume: 0.85, youth: false, videoWords: "masters over 40",
        guidance: "For ages 40–59, take a longer warm-up (10 minutes or more), progress gradually, keep recovery days between hard sessions, and add mobility work.",
        safety: "",
        caution: "Build up to this gradually, with a thorough warm-up and recovery days between sessions."
      },
      "60plus": {
        volume: 0.6, youth: false, videoWords: "seniors over 60",
        guidance: "For ages 60+, focus on balance and joint-friendly, low-impact progressions. Check with a doctor before high-intensity work, and have support nearby for balance drills.",
        safety: "",
        caution: "This is worth a look: choose the low-impact version, keep the volume low, and check with a coach or physio if it feels unstable or painful."
      }
    };

    function norm(g) { return g && PROFILES[g] ? g : null; }
    function profile(g) { return PROFILES[norm(g) || "18-39"]; }
    function label(g) { return LABELS[norm(g)] || null; }
    function fromYears(n) {
      if (!isFinite(n) || n < 3 || n > 110) return null;
      if (n < 13) return "under13";
      if (n <= 17) return "13-17";
      if (n <= 39) return "18-39";
      if (n <= 59) return "40-59";
      return "60plus";
    }

    // Reads an age group from a chip label or typed text ("I'm 15", "15 years old", "teen").
    // bareOk: a message that is just a number ("15") counts, used while the coach is asking for age.
    function parse(text, bareOk) {
      var s = String(text || "").toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[–—]/g, "-").trim();
      if (!s) return null;
      var plain = s.replace(/[.!]+$/, "").trim();
      var chip = { "under 13": "under13", "under13": "under13", "13-17": "13-17", "18-39": "18-39", "40-59": "40-59", "60+": "60plus", "60 plus": "60plus" }[plain];
      if (chip) return chip;
      var m;
      if ((m = s.match(/\b(\d{1,3})\s*(?:-|to)\s*(\d{1,3})\b/)) && !/\d\s*(?:-|to)\s*\d+\s*m\b/.test(s)) {
        var a = +m[1];
        if (a === 13) return "13-17"; if (a === 18) return "18-39"; if (a === 40) return "40-59";
      }
      if (/\bunder\s*13\b|\bbelow\s*13\b/.test(s)) return "under13";
      if (/\b(60\s*\+|60 plus|over\s*60|60 or older|senior)\b/.test(s)) return "60plus";
      if (/\b(over\s*40|masters)\b/.test(s)) return "40-59";
      m = s.match(/\b(?:i'?m|i am|im|age(?:d)?(?: is)?|he's|she's|they're|he is|she is|they are|my (?:son|daughter|kid|child|athlete) is)\s*(?:about\s*)?(\d{1,3})\b(?!\s*(?:m\b|km|cm|meters?|metres?|%|s\b|seconds?|reps?|sets?|kg|lbs?|minutes?|min\b))/);
      if (!m) m = s.match(/\b(\d{1,3})\s*(?:years?[- ]old|yrs?[- ]old|years? of age|yo|y\/o|years?)\b/);
      if (!m && bareOk) m = s.match(/^(?:age\s*)?(\d{1,3})\s*(?:years?|yrs?)?[.!]?$/);
      if (m) { var g = fromYears(+m[1]); if (g) return g; }
      if (/\b(teen|teenager|teenage|adolescent)\b/.test(s)) return "13-17";
      if (/\b(kid|child)\b/.test(s) && /\b(i'?m|i am|my)\b/.test(s)) return "under13";
      return null;
    }

    // True when the message is mainly about age (so it isn't mistaken for a goal).
    function isAgeStatement(text) {
      var s = String(text || "").toLowerCase();
      s = s.replace(/[\u2018\u2019\u02bc]/g, "'");
      return /\b(age|aged|years? old|yrs? old|yo|teen|teenager|under 13|60\+|senior|masters|over 40|over 60)\b/.test(s) ||
        /\b(i'?m|i am|im)\s*(about\s*)?\d{1,3}\b(?!\s*(m\b|km|cm|%|s\b|seconds?))/.test(s) ||
        /^(under 13|13-17|18-39|40-59|60\+|yes|no|yeah|yep|nope)$/i.test(s.trim().replace(/[.!]+$/, ""));
    }

    function videoWords(g) { return profile(g).videoWords; }

    return { GROUPS: GROUPS, LABELS: LABELS, SAFETY_TITLE: SAFETY_TITLE, SAFETY_TIPS: SAFETY_TIPS, PROFILES: PROFILES,
      norm: norm, profile: profile, label: label, fromYears: fromYears, parse: parse, isAgeStatement: isAgeStatement, videoWords: videoWords };
  })();

  // Which movement-data flags deserve stronger caution for younger and older athletes.
  function flagOf(c, m) {
    var t = (c.title + " " + c.topic).toLowerCase();
    if (c.kind !== "issue") return null;
    if (/cave-in|valgus/.test(t)) return "valgus";
    if (/left\/right|uneven|imbalance|symmetry/.test(t)) return "asymmetry";
    if (/squat depth|athletic stance/.test(t) && m.deepestKnee && m.deepestKnee.angle < 80) return "deepKnee";
    return null;
  }

  var IMPACT = /jump|hop|landing|sprint|bound|plyo|explosive|burpee/i;
  var HIGH_IMPACT_SWAP = {
    under13: { "Box jumps": ["Low box step-ups", "Step up onto a low, stable box or step and step back down with control. Keep it light and fun, with an adult watching."] },
    "60plus": { "Box jumps": ["Step-ups", "Step up onto a low, stable step, holding a rail or wall if needed, and step back down slowly."],
      "Pogo hops": ["Heel raises", "Slow heel raises, holding a wall or chair for balance."],
      "Build-up sprints": ["Brisk walk-jog build-ups", "4 × 40 m building from a brisk walk to an easy jog, only as fast as feels comfortable."] }
  };

  function scaleNum(n, factor, min) { return Math.max(min, Math.round(n * factor)); }

  // Scales "3 × 5", "3 sets of 5", "4 passes", "6 short bursts" style volumes.
  function scaleVolume(text, factor) {
    if (factor >= 1) return text;
    var out = text.replace(/(\d+)(\s*(?:×|x)\s*)(\d+)(\s*s\b)?/g, function (_, a, sep, b, sec) {
      return scaleNum(+a, factor, 1) + sep + scaleNum(+b, factor, sec ? 10 : 3) + (sec || "");
    });
    out = out.replace(/(\d+)(\s*sets of\s*)(\d+)/gi, function (_, a, sep, b) {
      return scaleNum(+a, factor, 1) + sep + scaleNum(+b, factor, 3);
    });
    out = out.replace(/\b(\d+)(\s*(?:passes|short bursts|reps)\b)/gi, function (_, a, rest) {
      return scaleNum(+a, factor, 2) + rest;
    });
    out = out.replace(/\((\d+)[–-](\d+)\)/g, function (_, a, b) {
      var x = scaleNum(+a, factor, 2), y = scaleNum(+b, factor, 2);
      return "(" + (x === y ? "about " + x : x + "–" + y) + ")";
    });
    return out;
  }

  function tailorForAge(ageGroup, type, findings, issues, drills, m) {
    var g = AGE.norm(ageGroup);
    var p = AGE.profile(g);
    var all = findings.concat(issues);
    all.forEach(function (c) { if (!c.flag) c.flag = flagOf(c, m); });
    // Deep loaded knee: a very deep knee bend while squatting or landing.
    if (m.deepestKnee && m.deepestKnee.angle < 70 && (type === "squat" || type === "jump")) {
      all.forEach(function (c) { if (!c.flag && /depth|dip|countermovement/i.test(c.title)) c.flag = "deepKnee"; });
    }
    var flagged = all.filter(function (c) { return c.flag; });

    if (g && g !== "18-39") {
      var seen = [];
      flagged.forEach(function (c) {
        if (seen.indexOf(c) >= 0 || !p.caution) return;
        seen.push(c);
        if (c.text.indexOf(p.caution) < 0) c.text = c.text + " " + p.caution;
      });
      // Gentler wording for the youngest athletes.
      if (g === "under13") all.concat(drills, issues.map(function (c) { return c.drill; })).forEach(function (c) {
        if (!c) return;
        c.text = c.text.replace(/explosive jumps/g, "bouncy jumps").replace(/near your max/g, "smooth and controlled");
      });
    }

    drills.forEach(function (d) {
      var swap = g && HIGH_IMPACT_SWAP[g] && HIGH_IMPACT_SWAP[g][d.name];
      if (swap) { d.name = swap[0]; d.text = swap[1]; }
      var factor = p.volume;
      if (g === "13-17" && IMPACT.test(d.name + " " + d.text + " " + d.topic)) factor = 0.6;
      d.text = scaleVolume(d.text, factor);
      if (g === "under13") d.text += " Keep it fun, and have an adult or coach watching.";
      if (g === "60plus") d.text += " Go at a comfortable pace, with support nearby for balance.";
    });
    if (g === "under13") issues.forEach(function (c) { if (c.drill) c.drill.text = scaleVolume(c.drill.text, p.volume); });

    // Keep the drill copies used in chat advice (issue.drill) in step with the scaled report drills.
    issues.forEach(function (c) {
      if (!c.drill) return;
      var d = drills.filter(function (x) { return x.topic === c.topic; })[0];
      if (d) c.drill = { name: d.name, text: d.text };
      else if (g && g !== "18-39" && g !== "under13") c.drill = { name: c.drill.name, text: scaleVolume(c.drill.text, p.volume) };
    });

    return { group: g, label: AGE.label(g), guidance: g ? p.guidance : "" };
  }

  global.ReportKit = { build: build, age: AGE };
})(typeof window !== "undefined" ? window : globalThis);
