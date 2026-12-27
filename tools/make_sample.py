#!/usr/bin/env python3
"""Generate synthetic demo pose data for MoveChat.

~8 s at 30 fps of a person doing 3 countermovement jumps with arm swing.
Output: sample/sample.pose.json and sample/sample.pose.js (sets window.SAMPLE_POSE).

Coordinates: meters, Y up, X = subject's right, Z = subject's forward.
Joint order: SMPL 24.

Each jump: stand -> countermovement dip -> push -> flight (ballistic) ->
landing absorption (with left-knee valgus) -> recover -> stand.
Jump heights decrease across reps to simulate fatigue.
"""
import json, math, os

FPS = 30
G = 9.81
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "sample")

JOINTS = ["pelvis","left_hip","right_hip","spine1","left_knee","right_knee","spine2",
          "left_ankle","right_ankle","spine3","left_foot","right_foot","neck",
          "left_collar","right_collar","head","left_shoulder","right_shoulder",
          "left_elbow","right_elbow","left_wrist","right_wrist","left_hand","right_hand"]

# Standing proportions (m)
PELVIS_Y = 0.97
THIGH, SHANK = 0.42, 0.42
ANKLE_Y = 0.09
UPPER_ARM, FOREARM, HAND = 0.29, 0.26, 0.08

def smooth(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)

def lerp(a, b, u):
    return a + (b - a) * u

def knee_ik(hip, ankle, l1, l2, pole):
    """Two-bone IK. pole = direction the knee should point (roughly)."""
    d = [ankle[i] - hip[i] for i in range(3)]
    dist = math.sqrt(sum(c * c for c in d))
    dist = min(dist, l1 + l2 - 1e-4)
    n = [c / max(dist, 1e-9) for c in d]
    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist)
    h = math.sqrt(max(l1 * l1 - a * a, 0.0))
    # component of pole perpendicular to n
    dot = sum(pole[i] * n[i] for i in range(3))
    p = [pole[i] - dot * n[i] for i in range(3)]
    pl = math.sqrt(sum(c * c for c in p)) or 1.0
    p = [c / pl for c in p]
    return [hip[i] + a * n[i] + h * p[i] for i in range(3)]

# Jump schedule: (start_of_dip, dip_depth_m, jump_height_m, valgus_cm)
JUMPS = [
    (0.9, 0.30, 0.36, 5.0),
    (3.3, 0.29, 0.31, 5.5),
    (5.7, 0.28, 0.25, 6.0),
]
T_DIP = 0.55      # dip down
T_PUSH = 0.28     # extend to takeoff
T_LAND = 0.32     # absorb landing
T_REC = 0.45      # recover to stand

def jump_state(t, start, dip, h, valg):
    """Return dict of pose parameters at time t for one jump, or None if outside."""
    t0 = start
    t_bottom = t0 + T_DIP
    t_takeoff = t_bottom + T_PUSH
    v = math.sqrt(2 * G * h)
    t_flight = 2 * v / G
    t_land = t_takeoff + t_flight
    t_abs = t_land + T_LAND
    t_end = t_abs + T_REC
    if t < t0 or t > t_end:
        return None
    s = dict(pelvis_dy=0.0, flight=0.0, knee_flex=0.0, arm=0.0, valgus=0.0, lean=0.0)
    if t < t_bottom:  # going down; arms swing back
        u = smooth((t - t0) / T_DIP)
        s["pelvis_dy"] = -dip * u
        s["arm"] = -1.0 * u
        s["lean"] = 0.35 * u
    elif t < t_takeoff:  # push up; arms swing up fast
        u = (t - t_bottom) / T_PUSH
        us = smooth(u)
        s["pelvis_dy"] = lerp(-dip, 0.06, us)
        s["arm"] = lerp(-1.0, 1.0, us)
        s["lean"] = lerp(0.35, 0.0, us)
    elif t < t_land:  # flight: ballistic pelvis, legs tuck slightly
        tau = t - t_takeoff
        s["flight"] = max(0.0, v * tau - 0.5 * G * tau * tau) + 0.06 * math.sin(math.pi * tau / t_flight)
        s["pelvis_dy"] = 0.06 * (1 - math.sin(math.pi * tau / t_flight)) * 0.0
        s["arm"] = 1.0 - 0.15 * math.sin(math.pi * tau / t_flight)
        s["tuck"] = 0.12 * math.sin(math.pi * tau / t_flight)
    elif t < t_abs:  # landing absorption
        u = smooth((t - t_land) / T_LAND)
        s["pelvis_dy"] = lerp(0.0, -dip * 0.8, u)
        s["arm"] = lerp(1.0, -0.3, u)
        s["lean"] = 0.3 * u
        s["valgus"] = valg * math.sin(math.pi * min(1.0, (t - t_land) / (T_LAND + 0.2)))
    else:  # recover
        u = smooth((t - t_abs) / T_REC)
        s["pelvis_dy"] = lerp(-dip * 0.8, 0.0, u)
        s["arm"] = lerp(-0.3, 0.0, u)
        s["lean"] = lerp(0.3, 0.0, u)
        s["valgus"] = valg * math.sin(math.pi * min(1.0, (t - t_land) / (T_LAND + 0.2))) if (t - t_land) < (T_LAND + 0.2) else 0.0
    return s

def pose_at(t):
    st = dict(pelvis_dy=0.0, flight=0.0, arm=0.0, valgus=0.0, lean=0.0, tuck=0.0)
    for j in JUMPS:
        s = jump_state(t, *j)
        if s:
            for k, v in s.items():
                st[k] = v
    # subtle idle sway
    sway = 0.003 * math.sin(2 * math.pi * 0.4 * t)

    lift = st["flight"]
    pelvis = [sway, PELVIS_Y + st["pelvis_dy"] + lift, 0.0]
    lean = st["lean"]
    # torso leans forward during dip
    def torso(frac_y, frac_z_extra=0.0):
        return [sway, pelvis[1] + frac_y, pelvis[2] + lean * frac_y * 0.9 + frac_z_extra]

    J = {}
    J["pelvis"] = pelvis
    J["spine1"] = torso(0.10)
    J["spine2"] = torso(0.22)
    J["spine3"] = torso(0.36)
    J["neck"] = torso(0.52)
    J["head"] = torso(0.66, 0.02)
    J["left_collar"] = [J["spine3"][0] - 0.06, J["spine3"][1] + 0.05, J["spine3"][2]]
    J["right_collar"] = [J["spine3"][0] + 0.06, J["spine3"][1] + 0.05, J["spine3"][2]]
    J["left_shoulder"] = [sway - 0.19, J["spine3"][1] + 0.05, J["spine3"][2]]
    J["right_shoulder"] = [sway + 0.19, J["spine3"][1] + 0.05, J["spine3"][2]]
    J["left_hip"] = [pelvis[0] - 0.09, pelvis[1] - 0.04, pelvis[2]]
    J["right_hip"] = [pelvis[0] + 0.09, pelvis[1] - 0.04, pelvis[2]]

    tuck = st.get("tuck", 0.0)
    for side, sgn in (("left", -1), ("right", 1)):
        hip = J[side + "_hip"]
        if lift > 0:
            # feet leave the ground and tuck up a little
            ankle = [sgn * 0.10 + sway, ANKLE_Y + lift + 0.10 * tuck, 0.0 - 0.12 * tuck]
        else:
            ankle = [sgn * 0.10 + sway, ANKLE_Y, 0.0]
        knee = knee_ik(hip, ankle, THIGH, SHANK, pole=[0, 0, 1])
        if side == "left" and st["valgus"] > 0:
            knee[0] += st["valgus"] / 100.0  # medial = toward +X for left knee
        J[side + "_knee"] = knee
        J[side + "_ankle"] = ankle
        J[side + "_foot"] = [ankle[0], ankle[1] - 0.06 + (0.0 if lift == 0 else 0.0), ankle[2] + 0.14]

    # Arms: arm parameter -1 = back, 0 = down, +1 = overhead
    a = st["arm"]
    # angle from straight down, positive = forward/up, negative = back
    ang = a * math.radians(170) if a > 0 else a * math.radians(50)
    for side, sgn in (("left", -1), ("right", 1)):
        sh = J[side + "_shoulder"]
        # slight outward offset
        dx = sgn * 0.03
        dir1 = [dx, -math.cos(ang), math.sin(ang)]
        n = math.sqrt(sum(c * c for c in dir1)); dir1 = [c / n for c in dir1]
        elbow = [sh[i] + UPPER_ARM * dir1[i] for i in range(3)]
        # forearm bends a bit relative to upper arm
        ang2 = ang + math.radians(15) * (1 - abs(a) * 0.5)
        dir2 = [dx * 0.5, -math.cos(ang2), math.sin(ang2)]
        n = math.sqrt(sum(c * c for c in dir2)); dir2 = [c / n for c in dir2]
        wrist = [elbow[i] + FOREARM * dir2[i] for i in range(3)]
        hand = [wrist[i] + HAND * dir2[i] for i in range(3)]
        J[side + "_elbow"] = elbow
        J[side + "_wrist"] = wrist
        J[side + "_hand"] = hand
    return [[round(c, 4) for c in J[name]] for name in JOINTS]

def main():
    n = int(8.0 * FPS)
    frames = [{"t": round(i / FPS, 4), "joints": pose_at(i / FPS)} for i in range(n)]
    data = {
        "fps": FPS,
        "units": "m",
        "joint_names": JOINTS,
        "meta": {"source": "synthetic", "description": "3 countermovement jumps, decreasing height, left-knee valgus on landing"},
        "frames": frames,
    }
    os.makedirs(OUT, exist_ok=True)
    js = json.dumps(data, separators=(",", ":"))
    with open(os.path.join(OUT, "sample.pose.json"), "w") as f:
        f.write(js)
    with open(os.path.join(OUT, "sample.pose.js"), "w") as f:
        f.write("// Auto-generated by tools/make_sample.py. Lets the demo clip load under file:// without fetch.\n")
        f.write("window.SAMPLE_POSE = " + js + ";\n")
    print("wrote", n, "frames")

if __name__ == "__main__":
    main()
