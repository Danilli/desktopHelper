#!/usr/bin/env python3
"""Numeric check: vectorized rig_rotations / seam blend vs the upstream per-joint loops.

Run with the probe venv python on Honor (needs numpy + scipy): python test_vec.py
"""
import numpy as np
from scipy.spatial.transform import Rotation

rng = np.random.default_rng(7)
T = 13
HAND_JOINTS = frozenset({"leftHand", "rightHand"})
UPPER_ARM_JOINTS = frozenset({"leftUpperArm", "rightUpperArm"})
names = ["spine", "chest", "upperChest", "neck", "head", "leftShoulder", "leftUpperArm",
         "leftLowerArm", "leftHand", "rightShoulder", "rightUpperArm", "rightLowerArm",
         "rightHand"] + ["finger%d" % i for i in range(30)]


def rand_quats(n, frames):
    q = rng.normal(size=(n, frames, 4))
    q /= np.linalg.norm(q, axis=-1, keepdims=True)
    q[..., 0] *= np.sign(q[..., 0]) + (q[..., 0] == 0)
    return q


quats = rand_quats(len(names), T)
ref = rand_quats(len(names), 1).reshape(len(names), 4)
rotations = {n: quats[i].copy() for i, n in enumerate(names)}
reference = {n: ref[i].reshape(1, 4).copy() for i, n in enumerate(names)}
env = np.abs(rng.normal(size=T)).astype(np.float32)
torso_gain, arm_gain, hand_gain, smooth_amt = 0.26, 0.14, 0.07, 0.50
rhythm = (0.90 + 0.10 * np.sin(np.arange(T) * 0.53) + 0.06 * np.sin(np.arange(T) * 1.19))
ema_old, ema_new = {}, {}


def old_rig():
    rotations = {n: quats[i].copy() for i, n in enumerate(names)}
    alpha_idle = 1.0 - 0.86 * smooth_amt
    for name in list(rotations):
        if name in HAND_JOINTS:
            idle_gain = hand_gain
        elif name in UPPER_ARM_JOINTS:
            idle_gain = arm_gain
        else:
            idle_gain = torso_gain
        idle_gain *= rhythm
        active_target = np.maximum(1.0, idle_gain)
        gains = idle_gain + (active_target - idle_gain) * env
        if np.any(np.abs(gains - 1.0) > 1e-3) or smooth_amt > 0.01:
            neutral = Rotation.from_quat(reference[name])
            rel = neutral.inv() * Rotation.from_quat(rotations[name])
            rv = rel.as_rotvec()
            if smooth_amt > 0.01:
                prev = ema_old.get(name, rv[0].copy())
                filtered = np.empty_like(rv)
                for i in range(len(rv)):
                    a = alpha_idle + (1.0 - alpha_idle) * float(env[i])
                    prev = a * rv[i] + (1.0 - a) * prev
                    filtered[i] = prev
                ema_old[name] = prev.copy()
                rv = filtered
            else:
                ema_old[name] = rv[-1].copy()
            rotations[name] = (neutral * Rotation.from_rotvec(gains[:, None] * rv)).as_quat()
    return rotations


def new_rig():
    rotations = {n: quats[i].copy() for i, n in enumerate(names)}
    alpha_idle = 1.0 - 0.86 * smooth_amt
    names_l = list(rotations)
    q = np.stack([np.asarray(rotations[n], dtype=np.float64) for n in names_l])
    Tn = q.shape[1]
    idle_base = np.array(
        [hand_gain if n in HAND_JOINTS else arm_gain if n in UPPER_ARM_JOINTS else torso_gain for n in names_l],
        dtype=np.float64,
    )
    env64 = env.astype(np.float64)
    rhythm64 = np.asarray(rhythm, dtype=np.float64)
    if rhythm64.ndim == 0:
        idle = idle_base[:, None] * float(rhythm64) + np.zeros((1, Tn))
    else:
        idle = idle_base[:, None] * rhythm64[None, :Tn]
    active_target = np.maximum(1.0, idle)
    gains = idle + (active_target - idle) * env64[None, :]
    touched = (np.abs(gains - 1.0) > 1e-3).any(axis=1) | (smooth_amt > 0.01)
    refs = np.stack([np.asarray(reference[n], dtype=np.float64).reshape(4) for n in names_l])
    neutral_f = Rotation.from_quat(np.repeat(refs, Tn, axis=0))
    rel = neutral_f.inv() * Rotation.from_quat(q.reshape(-1, 4))
    rv = rel.as_rotvec().reshape(len(names_l), Tn, 3)
    if smooth_amt > 0.01:
        prev = np.stack([np.asarray(ema_new.get(n, rv[i, 0]), dtype=np.float64).reshape(3)
                         for i, n in enumerate(names_l)])
        filtered = np.empty_like(rv)
        a = alpha_idle + (1.0 - alpha_idle) * env64
        for i in range(Tn):
            prev = a[i] * rv[:, i] + (1.0 - a[i]) * prev
            filtered[:, i] = prev
        rv = filtered
    else:
        for i, n in enumerate(names_l):
            if touched[i]:
                ema_new[n] = rv[i, -1].copy()
    out = (neutral_f * Rotation.from_rotvec((gains[:, :, None] * rv).reshape(-1, 3))).as_quat().reshape(
        len(names_l), Tn, 4)
    if smooth_amt > 0.01:
        for i, n in enumerate(names_l):
            if touched[i]:
                ema_new[n] = prev[i].copy()
    for i, n in enumerate(names_l):
        if touched[i]:
            rotations[n] = out[i]
    return rotations


a, b = old_rig(), new_rig()
diff = max(float(np.max(np.abs(np.asarray(a[n]) - np.asarray(b[n])))) for n in names)
ema_diff = max(float(np.max(np.abs(ema_old[n] - ema_new[n]))) for n in ema_old)
print("rig_rotations max|diff| = %.3e, ema max|diff| = %.3e, names %d" % (diff, ema_diff, len(a)))

# ── seam blend: upstream per-joint loop vs batched ───────────────────────────
B = 12
window_q = {n: rand_quats(1, B).reshape(B, 4) for n in names}
start_q = {n: window_q[n][0].copy() for n in names}
last_q = {n: rand_quats(1, 1).reshape(4) for n in names}


def old_blend():
    w = [{n: window_q[n][i].copy() for n in names} for i in range(B)]
    start = {n: start_q[n].copy() for n in names}
    gap = {n: Rotation.from_quat(last_q[n]) * Rotation.from_quat(start[n]).inv() for n in start}
    blend = min(len(w), 8)
    for index in range(blend):
        left = 1 - (index + 1) / (blend + 1)
        left = left * left * (3 - 2 * left)
        for n, turn in gap.items():
            eased = Rotation.from_rotvec(turn.as_rotvec() * left)
            w[index][n] = (eased * Rotation.from_quat(w[index][n])).as_quat()
    return w


def new_blend():
    w = [{n: window_q[n][i].copy() for n in names} for i in range(B)]
    nm = list(start_q)
    gap = (Rotation.from_quat(np.stack([np.asarray(last_q[n], dtype=np.float64).reshape(4) for n in nm]))
           * Rotation.from_quat(np.stack([np.asarray(start_q[n], dtype=np.float64).reshape(4) for n in nm])).inv())
    gap_rv = gap.as_rotvec()
    wq = np.stack([np.stack([np.asarray(w[i][n], dtype=np.float64).reshape(4) for n in nm]) for i in range(len(w))])
    blend = min(len(w), 8)
    for index in range(blend):
        left = 1 - (index + 1) / (blend + 1)
        left = left * left * (3 - 2 * left)
        eased = Rotation.from_rotvec(gap_rv * left)
        wq[index] = (eased * Rotation.from_quat(wq[index])).as_quat()
    return [{n: wq[i][k] for k, n in enumerate(nm)} for i in range(len(w))]


wa, wb = old_blend(), new_blend()
bdiff = max(max(float(np.max(np.abs(np.asarray(wa[i][n]) - np.asarray(wb[i][n])))) for n in names) for i in range(B))
print("blend_seam max|diff| = %.3e" % bdiff)

# quaternions sign: element-wise difference above may show q vs -q for identical rotation; check too
def angle_diff(x, y):
    qa = Rotation.from_quat(np.asarray(x).reshape(-1, 4))
    qb = Rotation.from_quat(np.asarray(y).reshape(-1, 4))
    return float(np.max((qa.inv() * qb).magnitude()))


print("rig angle max (deg) = %.3e, blend angle max (deg) = %.3e" % (
    np.degrees(max(angle_diff(a[n], b[n]) for n in names)),
    np.degrees(max(angle_diff(wa[i][n], wb[i][n]) for i in range(B) for n in names)),
))
