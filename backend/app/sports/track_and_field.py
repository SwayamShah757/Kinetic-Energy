"""Track and field. Sprint and distance running have technique rules; the other events have measurements without grading.

Every published value below was checked against its source on 2026-12-27. A value is used only where the paper's definition
is close to what we can measure. Where no published limit exists, the finding says "coaching_heuristic".
"""
import numpy as np

from ..movement import SIDES, fill, pct
from . import general

KEY, LABEL = "track_and_field", "Track and field"
SIDE_ON = "Film from the side, level with the hips, with the whole body in view. Keep the camera still if you can."


def _event(label, family, support="basic", tip=SIDE_ON):
    return {"label": label, "family": family, "support": support, "filming_tip": tip}


EVENTS = {
    "sprint": _event("Sprint", "sprint", "full", SIDE_ON + " Film the part at top speed, 20 m or more after the start."),
    "distance": _event("Middle and long distance", "distance", "full", SIDE_ON + " A treadmill also works. Film 10 seconds or more."),
    "block_start": _event("Block start", "start", tip=SIDE_ON + " Include the set position and the first 5 steps."),
    "hurdles": _event("Hurdles", "hurdles", tip=SIDE_ON + " Follow one hurdle and the steps before and after it."),
    "relay": _event("Relay exchange", "hurdles"),
    "race_walk": _event("Race walking", "walk"),
    "long_jump": _event("Long jump", "jump", tip=SIDE_ON + " Include the last steps, the flight and the landing."),
    "triple_jump": _event("Triple jump", "jump"),
    "high_jump": _event("High jump", "high_jump"),
    "pole_vault": _event("Pole vault", "approach"),
    "shot_put": _event("Shot put", "throw"),
    "discus": _event("Discus", "throw"),
    "javelin": _event("Javelin", "throw"),
    "hammer": _event("Hammer", "throw"),
    "wheelchair_racing": _event("Wheelchair racing", "wheelchair"),
}

SOURCES = {
    "clark2025": {"citation": "Clark et al. 2025, Frontiers in Sports and Active Living", "url": "https://www.frontiersin.org/articles/10.3389/fspor.2025.1535798/full"},
    "paradisis2019": {"citation": "Paradisis et al. 2019, Journal of Sports Sciences", "url": "https://doi.org/10.1080/02640414.2019.1616958"},
    "heiderscheit2011": {"citation": "Heiderscheit et al. 2011, Medicine & Science in Sports & Exercise", "url": "https://pubmed.ncbi.nlm.nih.gov/20581720/"},
    "teng2014": {"citation": "Teng & Powers 2014, Journal of Orthopaedic & Sports Physical Therapy", "url": "https://pubmed.ncbi.nlm.nih.gov/25155651/"},
    "warrener2021": {"citation": "Warrener et al. 2021, Human Movement Science", "url": "https://doi.org/10.1016/j.humov.2021.102817"},
    "vanhooren2024": {"citation": "Van Hooren et al. 2024, Sports Medicine", "url": "https://link.springer.com/article/10.1007/s40279-024-01997-3"},
    "vincent2025": {"citation": "Vincent et al. 2025, Frontiers in Sports and Active Living", "url": "https://www.frontiersin.org/articles/10.3389/fspor.2025.1560756/full"},
    "mundt2024": {"citation": "Mundt et al. 2024, Scandinavian Journal of Medicine & Science in Sports", "url": "https://doi.org/10.1111/sms.14693"},
}


def measure(report, event, profile):
    family = EVENTS[event]["family"]
    if profile.get("adaptive") == "wheelchair":
        family = {"throw": "seated_throw"}.get(family, "wheelchair")
    {"sprint": _sprint, "distance": _distance, "walk": _walk, "start": _start, "hurdles": _hurdles, "jump": _jump, "high_jump": _high_jump,
     "approach": _approach, "throw": _throw, "seated_throw": _seated_throw, "wheelchair": _wheelchair}[family](report)


# ------------------------------------------------------------------ running measurements
def _gait(report, sprint):
    """Measurements of steady running. Returns the gait, or None (with the reason in `withheld`)."""
    m = report.move
    gait = m.gait()
    if not gait:
        report.withhold("step_rate", "Step rate", "There are not enough steady steps in this clip.",
                        "Film at least 6 steps in one continuous shot, and select the part where the athlete runs steadily.")
        general.speed(report)
        _lean(report)
        general.ranges(report)
        return None
    sure = "high" if gait["cv"] < 0.12 and len(gait["steps"]) >= 6 and m.quality["athlete_found"] > 0.95 else "medium"
    rate, unit = (gait["rate"], "steps/s") if sprint else (gait["rate"] * 60, "steps/min")
    report.add("step_rate", "Step rate", rate, unit, "How many steps you take. Each foot counts as one step.", "steps", confidence=sure,
               why=f"Counted from {len(gait['steps'])} steps." if sure == "high" else None, digits=2 if sprint else 0)
    report.add("step_rhythm", "Step rhythm variation", gait["cv"] * 100, "%", "How much the time from one step to the next changes. Lower is steadier.",
               "steps")
    part = slice(int(gait["start"]), int(gait["end"]) + 1)

    v = general.speed(report)
    if v is not None:
        mean = np.nanmean(v[part]) if not np.isnan(v[part]).all() else np.nan
        report.add("step_length", "Step length", mean / gait["rate"], "m", "Mean distance from one step to the next: speed divided by step rate.",
                   "steps", digits=2)
        report.add("step_length_ratio", "Step length for your leg length", mean / gait["rate"] / m.leg, "leg lengths",
                   "Step length divided by leg length, so that people of different sizes can be compared.", "steps", digits=2)
    else:
        report.withhold("step_length", "Step length", "Step length needs the distance across the ground.", general.EVEN_MORE)

    report.add("trunk_lean", "Forward trunk lean", np.nanmedian(m.lean()[part]) if not np.isnan(m.lean()[part]).all() else None, "°",
               "The angle of the upper body from vertical. Positive is forward.", "posture")

    if gait["walking"]:
        m.quality["notes"].append({"code": "LOOKS_LIKE_WALKING", "message": "This looks like walking or very slow running, so the running guide values "
                                   "were not used.", "how_to_fix": "Select a part where the athlete runs."})
    if m.fps / gait["rate"] < 5:
        for key, label in (("knee_lift", "Knee lift"), ("knee_fold", "Knee angle at its most bent"), ("foot_reach", "Furthest foot reach"),
                           ("vertical_bounce", "Vertical movement of the hips"), ("knee_symmetry", "Left-right knee difference")):
            report.withhold(key, label, f"At {m.fps:g} frames per second there are too few frames in each step to catch the peaks.",
                            "Analyze at 30 frames per second.")
        _contact(report, part)
        return gait
    lift, fold = {}, {}
    for side in SIDES:
        lift[side] = _per_step(m.thigh(side)[part], gait, m, np.nanmax)
        fold[side] = _per_step(m.angle(f"{side}_knee")[part], gait, m, np.nanmin)
    report.add("knee_lift", "Knee lift", _mean(lift), "°", "How high the thigh swings in front of you. 0 is straight down and 90 is level with the hip.",
               "legs", sides=lift, digits=0)
    report.add("knee_fold", "Knee angle at its most bent", _mean(fold), "°", "The smallest knee angle while the leg swings through. 180 is a straight leg.",
               "legs", sides=fold, digits=0)
    _symmetry(report, part)

    reach = {s: _per_step(m.ahead(f"{s}_ankle")[part], gait, m, np.nanmax) for s in SIDES}
    report.add("foot_reach", "Furthest foot reach", _mean(reach) / m.leg * 100, "% of leg length", "How far the ankle gets in front of the hips. This is "
               "in the air just before landing, so it is not the landing distance that studies report.", "legs", digits=0)
    elbows = {s: np.nanmedian(m.angle(f"{s}_elbow")[part]) for s in SIDES if not np.isnan(m.angle(f"{s}_elbow")[part]).all()}
    report.add("elbow_angle", "Typical elbow angle", _mean(elbows), "°", "The middle value of the elbow angle. 180 is a straight arm.", "arms", sides=elbows, digits=0)

    if m.pose.world:
        y = m.height("pelvis")[part]
        size = max(2, int(round(m.fps / gait["rate"])))
        bounce = [np.ptp(y[i:i + size]) for i in range(0, len(y) - size + 1, size) if not np.isnan(y[i:i + size]).any()]
        report.add("vertical_bounce", "Vertical movement of the hips", np.median(bounce) * 100 if bounce else None, "cm",
                   "How much the hips go up and down in each step.", "posture")
    else:
        report.withhold("vertical_bounce", "Vertical movement of the hips", "The local model keeps the hips at one point.", "Use the FencingAI engine.")
    _contact(report, part)
    return gait


def _per_step(x, gait, m, pick):
    """The median over strides of each stride's peak, so one bad stride does not decide the result."""
    size = max(3, int(round(2 * m.fps / gait["rate"])))
    peaks = [pick(x[i:i + size]) for i in range(0, max(1, len(x) - size + 1), size) if np.isnan(x[i:i + size]).mean() < 0.3]
    return float(np.median(peaks)) if peaks else float("nan")


def _mean(sides):
    good = [v for v in sides.values() if np.isfinite(v)]
    return float(np.mean(good)) if good else float("nan")


def _symmetry(report, part):
    m, spans = report.move, {}
    for side in SIDES:
        x = m.angle(f"{side}_knee")[part]
        spans[side] = pct(x, 95) - pct(x, 5)
    mean = _mean(spans)
    if not np.isfinite(list(spans.values())).all() or mean < 1:
        report.withhold("knee_symmetry", "Left-right knee difference", "Both knees must be visible.", SIDE_ON)
        return
    report.add("knee_symmetry", "Left-right knee difference", abs(spans["left"] - spans["right"]) / mean * 100, "%",
               "The difference between how far the left and the right knee move.", "legs", confidence="low",
               why="From one side, the body hides the far leg for part of each step, so this can come from the camera.", sides=spans)


def _contact(report, part):
    m = report.move
    if m.fps < 100:
        report.withhold("contact_time", "Ground contact time", f"This needs at least 100 frames per second, and {m.fps:g} were analyzed. One frame lasts "
                        f"{1000 / m.fps:.0f} ms, and a sprint contact lasts only about 100 ms ({SOURCES['mundt2024']['citation']}).",
                        "Record in slow motion (120 or 240 fps) and turn on high_fps.")
        return
    if not m.pose.world or not m.travels:
        report.withhold("contact_time", "Ground contact time", "This needs movement across the ground.", general.EVEN_MORE)
        return
    hips = np.nanmedian(m.path_speed[part])
    times = []
    for side in SIDES:
        foot = m.pose.joint(f"{side}_foot")
        y = m.smooth(foot[:, 1])[part]
        moves = np.stack([np.gradient(m.smooth(foot[:, k]), 1 / m.fps) for k in (0, 1, 2)], 1)
        v = m.along(moves)[part]
        down = (y < np.nanmin(y) + 0.06 * m.leg) & (np.abs(v) < 0.35 * abs(hips))
        edge = np.flatnonzero(np.diff(np.concatenate([[0], down.astype(int), [0]])))
        times += [(b - a) / m.fps for a, b in zip(edge[::2], edge[1::2]) if a > 0 and b < len(down) and 0.05 <= (b - a) / m.fps <= 0.5]
    if len(times) < 3:
        report.withhold("contact_time", "Ground contact time", "The moments of landing and push-off were not clear.", SIDE_ON)
        return
    report.add("contact_time", "Ground contact time (experimental)", np.median(times) * 1000, "ms", "How long each foot stays on the ground.", "steps",
               confidence="low", why="Estimated from the foot's height and speed. We have not checked it against a force plate.", digits=0)


# ------------------------------------------------------------------ technique rules
def _value(report, key):
    item = report.get(key)
    return item["value"] if item else None


def _at_lowest_lift(report):
    """A moment to look at: the weakest knee lift in the clip."""
    m, gait = report.move, report.move.gait()
    peaks = []
    for side in SIDES:
        x, size = m.thigh(side), max(3, int(round(2 * m.fps / gait["rate"])))
        for i in range(int(gait["start"]), int(gait["end"]) - size + 2, size):
            if not np.isnan(x[i:i + size]).any():
                j = i + int(np.argmax(x[i:i + size]))
                peaks.append((x[j], j))
    return [min(peaks)[1]] if peaks else []


def _shared_rules(report, gait):
    m = report.move
    cv, diff = _value(report, "step_rhythm"), report.get("knee_symmetry")
    if cv > 15:
        report.find("uneven_rhythm", "watch", "Uneven step rhythm", f"The time between steps varies by {cv:g}%.", "Uneven timing can come from a change "
                    "of speed, tiredness or a left-right difference. It can also come from the video.", (cv - 10) / 20, ["step_rhythm"],
                    ["Run 3 x 60 m at an easy, constant speed to a metronome beat."])
    elif cv < 7 and len(gait["steps"]) >= 8:
        report.find("steady_rhythm", "strength", "Steady rhythm", f"The time between steps varies by only {cv:g}%.",
                    "A regular rhythm makes your other measurements easier to compare between sessions.", 0.4, ["step_rhythm"])
    if diff and diff["value"] > 15 and abs(diff["sides"]["left"] - diff["sides"]["right"]) > 10:
        report.find("left_right", "watch", "The left and right knees move differently", f"Left {diff['sides']['left']:g}° and right {diff['sides']['right']:g}° "
                    f"of movement, a difference of {diff['value']:g}%.", "Small differences are normal: healthy runners average about 4 to 6% at the knee, and "
                    "there is no agreed limit. Film from the other side too. If the same leg still differs, show a coach.",
                    (diff["value"] - 15) / 30, ["knee_symmetry"], basis="published", source=SOURCES["vincent2025"])
    lean = _value(report, "trunk_lean")
    if lean is not None and lean < -3:
        report.find("leaning_back", "improve", "You lean back", f"Your trunk leans {abs(lean):g}° backward.", "A backward lean tends to put the feet further in "
                    "front of the body.", (-lean - 3) / 10 + 0.4, ["trunk_lean"], ["Wall drill: lean from the ankles with a straight body, 3 x 10 seconds.",
                                                                               "Fall forward from the ankles into a 20 m run, 5 times."])
    v = m.speeds()
    return lean, v


def _sprint(report):
    gait = _gait(report, sprint=True)
    if not gait:
        return
    lean, v = _shared_rules(report, gait)
    if gait["walking"]:
        return
    lift = _value(report, "knee_lift")
    at_speed = gait["speed"] is None or gait["speed"] >= 5
    if lift is not None and lift < 60 and at_speed:
        report.find("low_knee_lift", "improve", "Low knee lift", f"Your thighs reach {lift:g}° in front of you.", "In studies at top speed, trained sprinters "
                    "average about 70 to 76°, and team-sport athletes about 63 to 65°. If this clip is not at top speed, a lower value is normal.",
                    (65 - lift) / 25, ["knee_lift"], ["A-skips, 3 x 20 m, with a tall posture.", "Fast high knees, 3 x 15 m, with short ground contacts.",
                                                      "Wicket runs over low markers, 4 x 30 m."], at=_at_lowest_lift(report), basis="published", source=SOURCES["clark2025"])
    elif lift is not None and lift >= 70:
        report.find("good_knee_lift", "strength", "Strong knee lift", f"Your thighs reach {lift:g}° in front of you.",
                    "This is in the range that studies report for trained sprinters at top speed.", 0.6, ["knee_lift"], basis="published", source=SOURCES["clark2025"])
    if lean is not None and lean > 20:
        report.find("deep_lean", "watch", "Large forward lean", f"Your trunk leans {lean:g}° forward.", "This is correct while you accelerate. At top speed, "
                    "sprinters in one study were much more upright, about 6 to 11° from vertical.", (lean - 15) / 25, ["trunk_lean"],
                    ["Build-up runs of 60 m: come up to a tall posture by 30 m, 4 times."], basis="published", source=SOURCES["paradisis2019"])
    elbow = _value(report, "elbow_angle")
    if elbow is not None and elbow > 125:
        report.find("open_arms", "watch", "Open elbows", f"Your typical elbow angle is {elbow:g}°.", "Long, open arms swing more slowly. Many coaches teach "
                    "about 90°.", (elbow - 115) / 40, ["elbow_angle"], ["Seated arm swings, 3 x 15 seconds, hands from hip to chin height."])
    if v is not None and report.move.duration >= 3 and not np.isnan(v).all():
        good = np.flatnonzero(~np.isnan(v))
        tail, top = float(np.nanmean(v[good[-max(1, len(good) // 5):]])), float(np.nanmax(v))
        drop = (top - tail) / top * 100
        if drop > 8:
            report.find("speed_fade", "watch", "Speed drops at the end of the clip", f"The last part is {drop:.0f}% slower than your fastest half second.",
                        "You may slow down on purpose after the finish. If not, this shows how well you hold your speed.", drop / 40, ["top_speed"],
                        ["Flying sprints: 20 m build-up, then 30 m fast, 4 times with full rest."], at=[int(np.nanargmax(v))])


def _distance(report):
    gait = _gait(report, sprint=False)
    if not gait:
        return
    lean, _ = _shared_rules(report, gait)
    if gait["walking"]:
        return
    rate, speed = _value(report, "step_rate"), _value(report, "average_speed")
    if rate < 160 and (speed is None or speed >= 2.5):
        report.find("low_step_rate", "improve", "Low step rate", f"You take {rate:g} steps per minute.", "There is no perfect number. Recreational runners in one "
                    "study averaged about 173 at an easy speed. In that study, 5 to 10% more steps at the same speed put less load on the knees and hips.",
                    (170 - rate) / 40, ["step_rate"], [f"Run 5 x 1 minute at about {round(rate * 1.05):g} steps per minute (5% more) at the same speed. Use a metronome app."],
                    basis="published", source=SOURCES["heiderscheit2011"])
    if lean is not None and lean > 18:
        report.find("deep_lean", "improve", "Large forward lean", f"Your trunk leans {lean:g}° forward.", "Runners in one study chose about 4 to 11°. A much larger "
                    "lean shortened the stride and moved load to the hips in another study.", (lean - 14) / 20, ["trunk_lean"],
                    ["Run tall: imagine a string that pulls the top of your head up, 4 x 30 seconds."], basis="published", source=SOURCES["warrener2021"])
    elif lean is not None and 3 <= lean <= 12:
        report.find("good_lean", "strength", "Good posture", f"Your trunk leans {lean:g}° forward.", "This is near the lean that healthy runners chose in one study.",
                    0.5, ["trunk_lean"], basis="published", source=SOURCES["teng2014"])
    bounce = _value(report, "vertical_bounce")
    if bounce is not None and bounce > 12:
        report.find("high_bounce", "watch", "Large up-and-down movement", f"Your hips move {bounce:g} cm up and down in each step.", "A review of 51 studies links less "
                    "vertical movement to better running economy. It does not prove that a change will make you faster.", (bounce - 10) / 10, ["vertical_bounce"],
                    ["Quick, quiet steps for 4 x 30 seconds. Listen for softer landings."], basis="published", source=SOURCES["vanhooren2024"])


# ------------------------------------------------------------------ other events: measurements without grading
def _walk(report):
    _gait(report, sprint=False)


def _hurdles(report):
    general.speed(report)
    report.withhold("step_rate", "Step rate", "Hurdle and exchange steps are not regular, so a mean step rate would mislead.",
                    "To measure step rate, film flat running and select the Sprint event.")
    general.ranges(report)
    _lean(report)


def _lean(report):
    lean = report.move.lean()
    report.add("trunk_lean", "Forward trunk lean", np.nanmedian(lean) if not np.isnan(lean).all() else None, "°",
               "The middle value of the upper body's angle from vertical. Positive is forward.", "posture")


def _start(report):
    m = report.move
    v = general.speed(report, "Top speed in this clip")
    lean, size = m.lean(), max(1, int(0.2 * m.fps))
    seen = np.flatnonzero(~np.isnan(lean))
    if len(seen) > 2 * size:
        report.add("start_trunk_lean", "Trunk lean at the start", np.median(lean[seen[:size]]), "°", "The upper body's angle from vertical at the start of the clip.", "posture")
        report.add("end_trunk_lean", "Trunk lean at the end", np.median(lean[seen[-size:]]), "°", "The upper body's angle from vertical at the end of the clip.", "posture")
    if v is not None:
        fast = np.flatnonzero(v >= 1.0)
        if len(fast):
            t = m.time(np.nanargmax(v) - fast[0])
            report.add("time_to_top", "Time to top speed in this clip", t, "s", "From the first moment above 1 m/s to the fastest moment.", "speed", digits=2)
    general.ranges(report, ("knee", "hip"))


LONGEST_FLIGHT_S = 1.2       # a long jump or a high jump is in the air for about one second at most


def _airborne(report):
    """Every time when both feet are clearly above the ground: [(first frame, last frame + 1)]."""
    m = report.move
    feet = np.min(np.stack([m.height(f"{s}_{j}") - pct(m.height(f"{s}_{j}"), 5) for s in SIDES for j in ("ankle", "foot")]), axis=0)
    up = np.nan_to_num(feet, nan=0.0) > 0.07 * m.leg
    edge = np.flatnonzero(np.diff(np.concatenate([[0], up.astype(int), [0]])))
    return [(a, b) for a, b in zip(edge[::2], edge[1::2]) if a > 0]


def _flight(report):
    """The longest flight that ends on the ground, or None."""
    m = report.move
    best = max((r for r in _airborne(report) if r[1] < m.n), key=lambda r: r[1] - r[0], default=None)
    return best if best and 0.25 <= (best[1] - best[0]) / m.fps <= LONGEST_FLIGHT_S else None


def _high_jump(report):
    """The athlete lands on a raised mat, so the feet do not come back to the ground and flight time cannot be measured."""
    m = report.move
    report.withhold("flight_time", "Flight time", "The athlete lands on a raised mat, so the end of the flight is not clear.",
                    "Record the bar height by hand.")
    general.speed(report, "Top approach speed")
    y = m.height("pelvis")
    if not m.pose.world or np.isnan(y).all():
        report.withhold("jump_rise", "Rise of the hips after take-off", "This needs the FencingAI engine.", "Use the FencingAI engine.")
    else:
        top = int(np.nanargmax(y))
        flight = next((r for r in _airborne(report) if r[0] <= top < r[1]), None)
        if flight and (top - flight[0]) / m.fps <= LONGEST_FLIGHT_S / 2 and y[flight[0]] == y[flight[0]]:
            report.add("jump_rise", "Rise of the hips after take-off", (y[top] - y[flight[0]]) * 100, "cm", "How much higher the hips go after take-off. "
                       "This is not the bar height.", "jump", confidence="low", why="The moment of take-off can be wrong by one frame or more.", at=top, digits=0)
        else:
            report.withhold("jump_rise", "Rise of the hips after take-off", "No clear take-off was found.", "Include the last steps and the full flight.")
    general.ranges(report)


def _jump(report):
    m = report.move
    if not m.pose.world:
        report.withhold("flight_time", "Flight time", "The local model cannot measure jumps.", "Use the FencingAI engine.")
        general.ranges(report)
        return
    v, flight = general.speed(report, "Top approach speed"), _flight(report)
    if not flight:
        report.withhold("flight_time", "Flight time", "No clear jump was found in this clip.", "Include the last steps, the flight and the landing.")
    else:
        a, b = flight
        error = 2000 / m.fps
        why = f"Take-off and landing can each be wrong by one frame, so the error can be about {error:.0f} ms."
        report.add("flight_time", "Flight time", (b - a) / m.fps, "s", "The longest time with both feet off the ground.", "jump", confidence="low", why=why, at=a, digits=2)
        y = m.height("pelvis")
        rise = np.nanmax(y[a:b]) - y[a] if not np.isnan(y[a:b]).all() else None
        report.add("jump_rise", "Rise of the hips after take-off", None if rise is None else rise * 100, "cm", "How much higher the hips go after take-off. This is "
                   "not the official height or distance.", "jump", confidence="low", why=why, at=a + int(np.nanargmax(y[a:b])) if rise is not None else None, digits=0)
        before = slice(max(0, a - int(0.4 * m.fps)), a + 1)
        knees = {s: np.nanmin(m.angle(f"{s}_knee")[before]) for s in SIDES if not np.isnan(m.angle(f"{s}_knee")[before]).all()}
        report.add("takeoff_knee", "Most bent knee before take-off", min(knees.values()) if knees else None, "°",
                   "The smallest knee angle in the last 0.4 s before take-off. It can be the free leg.", "legs", sides=knees, digits=0)
        if v is not None and not np.isnan(v[before]).all():
            report.add("takeoff_speed", "Speed just before take-off", np.nanmean(v[before]), "m/s", "Hip speed in the last 0.4 s before take-off.", "speed", at=a, digits=2)
    general.ranges(report)


def _approach(report):
    general.speed(report, "Top approach speed")
    general.ranges(report)
    report.withhold("jump_rise", "Vault height", "The pole carries the athlete, so our jump measurements do not apply.", "Record the bar height by hand.")


def _twist(report):
    """Largest angle between the shoulder line and the hip line, seen from above."""
    m = report.move

    def line(joint):
        v = (m.pose.joint(f"left_{joint}") - m.pose.joint(f"right_{joint}"))[:, [0, 2]]
        return np.arctan2(v[:, 1], v[:, 0])

    gap = np.abs(np.degrees(np.angle(np.exp(1j * (line("shoulder") - line("hip"))))))
    gap = m.smooth(gap)
    at = None if np.isnan(gap).all() else int(np.nanargmax(gap))
    report.add("hip_shoulder_twist", "Largest hip-shoulder twist", None if at is None else gap[at], "°", "How far the shoulders turn compared with the hips, seen from above.",
               "posture", confidence="low", why="Rotation toward the camera is the least exact direction from one camera.", at=at, digits=0)


def _throw(report):
    best = general.hands(report)
    if best:
        elbow = report.move.angle(f"{best[2]}_elbow")[best[1]]
        report.add("release_elbow", "Elbow angle at peak hand speed", elbow, "°", "180 is a straight arm.", "arms", at=best[1], digits=0)
    _twist(report)
    general.ranges(report, ("knee", "hip"))
    report.withhold("release_angle", "Release angle and distance", "We track the body, not the implement.", "Record the distance by hand.")


def _seated_throw(report):
    general.hands(report)
    _twist(report)
    general.ranges(report, ("elbow", "shoulder"))


def _wheelchair(report):
    """Pushing: the hands' forward-backward cycle. Leg measurements would mean nothing here."""
    m = report.move
    left, right = (m.ahead(f"{s}_wrist") for s in SIDES)
    hands = (left + right) / 2
    rate = _cycles_per_minute(hands, m.fps)
    if rate:
        report.add("push_rate", "Push rate", rate, "pushes/min", "How many times you push the rims each minute.", "arms", digits=0)
    else:
        report.withhold("push_rate", "Push rate", "No regular pushing rhythm was found.", "Film at least 5 pushes from the side.")
    general.speed(report)
    general.ranges(report, ("elbow", "shoulder"))
    lean = m.lean()
    report.add("trunk_range", "Trunk movement", pct(lean, 95) - pct(lean, 5), "°", "How much the upper body moves forward and back.", "posture", digits=0)


def _cycles_per_minute(x, fps):
    x = x[~np.isnan(x)]
    low, high = int(0.3 * fps), int(2.0 * fps)
    if len(x) < 3 * low or np.ptp(x) < 0.08:
        return None
    x = x - np.polyval(np.polyfit(np.arange(len(x)), x, 1), np.arange(len(x)))
    ac = np.array([np.corrcoef(x[:-k], x[k:])[0, 1] if len(x) - k > low else -1 for k in range(1, min(high, len(x) - low) + 2)])
    peaks = [k for k in range(max(1, low - 1), len(ac) - 1) if ac[k] >= ac[k - 1] and ac[k] > ac[k + 1] and ac[k] > 0.4]
    # The first peak close to the best one is the cycle itself; later peaks are two or three cycles.
    if not peaks:
        return None
    best = max(ac[k] for k in peaks)
    return 60 * fps / (next(k for k in peaks if ac[k] > 0.8 * best) + 1)
