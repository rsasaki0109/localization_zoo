"""Trajectory metrics of the IIT DLS proprioceptive benchmark, without evo.

Nistico et al. (arXiv:2605.11674) compute their Table I with evo
(`convert_to_tum.py` prints the commands).  This module ports exactly what
those commands compute, so the benchmark needs only numpy:

  evo_ape tum gt est -a                         -> ate()
  evo_rpe tum gt est --delta 1 --delta_unit m --pose_relation point_distance -a
                                                -> rpe(..., "m", "point_distance")
  ... --delta 1 --delta_unit f ...              -> rpe(..., "f", ...)
  ... --pose_relation angle_deg ... --pose_relation rot_part -a
                                                -> rpe(..., "rot_part")

Notes on what evo does (evo 1.38):
  * association: nearest timestamp within 0.01 s, iterating over the shorter
    trajectory (sync.associate_trajectories);
  * -a: Umeyama SE(3) alignment of the estimate positions onto the reference;
  * RPE pairs: consecutive poses whose accumulated path length *of the
    estimate* reaches delta (filters.filter_pairs_by_path, all_pairs=False);
  * point_distance: | |ref_i - ref_j| - |est_i - est_j| |, a difference of
    distances, not of vectors;
  * the paper's degree row passes --pose_relation twice; argparse keeps the
    last one, rot_part = ||R_E - I||_F, which is unitless.
"""

from __future__ import annotations

import numpy as np


def load_tum(path):
    a = np.loadtxt(path)
    if a.ndim != 2 or a.shape[1] != 8:
        raise ValueError(f"{path}: expected 8 TUM columns")
    return a


def quat_to_rot(q):
    """q: (N, 4) as x, y, z, w -> (N, 3, 3)."""
    q = q / np.linalg.norm(q, axis=1, keepdims=True)
    x, y, z, w = q.T
    R = np.empty((len(q), 3, 3))
    R[:, 0, 0] = 1 - 2 * (y * y + z * z)
    R[:, 0, 1] = 2 * (x * y - z * w)
    R[:, 0, 2] = 2 * (x * z + y * w)
    R[:, 1, 0] = 2 * (x * y + z * w)
    R[:, 1, 1] = 1 - 2 * (x * x + z * z)
    R[:, 1, 2] = 2 * (y * z - x * w)
    R[:, 2, 0] = 2 * (x * z - y * w)
    R[:, 2, 1] = 2 * (y * z + x * w)
    R[:, 2, 2] = 1 - 2 * (x * x + y * y)
    return R


def matching_time_indices(stamps_1, stamps_2, max_diff=0.01):
    """Port of evo.core.sync.matching_time_indices for sorted stamps_2."""
    if not np.all(np.diff(stamps_2) >= 0):
        raise ValueError("timestamps must be sorted")
    idx2 = np.searchsorted(stamps_2, stamps_1, side="right")
    idx2 = np.minimum(idx2, len(stamps_2) - 1)
    diff_ub = stamps_2[idx2] - stamps_1
    prev = np.maximum(idx2 - 1, 0)
    diff_lb = np.where(idx2 > 0, stamps_1 - stamps_2[prev], np.inf)
    in_range = (stamps_1 >= stamps_2[0] - max_diff) & (stamps_1 <= stamps_2[-1] + max_diff)
    take_ub = (diff_ub <= max_diff) & (diff_ub < diff_lb)
    take_lb = ~take_ub & (diff_lb <= max_diff) & (diff_lb <= diff_ub)
    ok = in_range & (take_ub | take_lb)
    best = np.where(take_ub, idx2, idx2 - 1)
    return np.nonzero(ok)[0], best[ok]


def associate(ref, est, max_diff=0.01):
    """Return (ref, est) reduced to matching rows, as evo does."""
    if len(est) > len(ref):
        i_ref, i_est = matching_time_indices(ref[:, 0], est[:, 0], max_diff)
    else:
        i_est, i_ref = matching_time_indices(est[:, 0], ref[:, 0], max_diff)
    if len(i_ref) == 0:
        raise ValueError("no matching timestamps")
    return ref[i_ref], est[i_est]


def umeyama(src, dst):
    """R, t minimising |dst - (R src + t)| (Umeyama 1991, no scale)."""
    mu_s, mu_d = src.mean(0), dst.mean(0)
    cov = (dst - mu_d).T @ (src - mu_s) / len(src)
    U, _, Vt = np.linalg.svd(cov)
    S = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        S[2, 2] = -1
    R = U @ S @ Vt
    return R, mu_d - R @ mu_s


def ate(ref, est, align=True):
    """evo_ape (translation part) RMSE [m]."""
    ref, est = associate(ref, est)
    p_est = est[:, 1:4]
    if align:
        R, t = umeyama(p_est, ref[:, 1:4])
        p_est = p_est @ R.T + t
    err = np.linalg.norm(p_est - ref[:, 1:4], axis=1)
    return float(np.sqrt(np.mean(err ** 2)))


def _pairs(positions, delta, unit):
    if unit == "f":
        ids = np.arange(0, len(positions), int(delta))
        return ids[:-1], ids[1:]
    step = np.linalg.norm(np.diff(positions, axis=0), axis=1)
    ids = [0]
    acc = 0.0
    for i, s in enumerate(step, start=1):
        acc += float(s)
        if acc >= delta:
            ids.append(i)
            acc = 0.0
    ids = np.asarray(ids)
    return ids[:-1], ids[1:]


def rpe(ref, est, delta, unit, relation):
    """evo_rpe RMSE.  unit: "m" or "f"; relation: point_distance,
    rot_part or angle_deg.  The -a flag of the paper's commands does not
    change any of these relations, so no alignment is applied."""
    ref, est = associate(ref, est)
    i, j = _pairs(est[:, 1:4], delta, unit)
    if relation == "point_distance":
        dr = np.linalg.norm(ref[j, 1:4] - ref[i, 1:4], axis=1)
        de = np.linalg.norm(est[j, 1:4] - est[i, 1:4], axis=1)
        err = np.abs(dr - de)
    else:
        Rr, Re = quat_to_rot(ref[:, 4:8]), quat_to_rot(est[:, 4:8])
        # E = (Q_i^-1 Q_j)^-1 (P_i^-1 P_j), rotation part only.
        rel_ref = np.einsum("nji,njk->nik", Rr[i], Rr[j])
        rel_est = np.einsum("nji,njk->nik", Re[i], Re[j])
        E = np.einsum("nji,njk->nik", rel_ref, rel_est)
        if relation == "rot_part":
            err = np.linalg.norm(E - np.eye(3), axis=(1, 2))
        elif relation == "angle_deg":
            c = np.clip((np.trace(E, axis1=1, axis2=2) - 1) / 2, -1, 1)
            err = np.degrees(np.arccos(c))
        else:
            raise ValueError(relation)
    return float(np.sqrt(np.mean(err ** 2)))


def _log_so3(R):
    c = np.clip((np.trace(R, axis1=1, axis2=2) - 1) / 2, -1, 1)
    th = np.arccos(c)
    v = np.stack([R[:, 2, 1] - R[:, 1, 2], R[:, 0, 2] - R[:, 2, 0], R[:, 1, 0] - R[:, 0, 1]], 1)
    s = np.sin(th)
    scale = np.where(s > 1e-9, th / (2 * np.maximum(s, 1e-12)), 0.5)
    return v * scale[:, None]


def rpe_deg_body_aligned(ref, est, delta=1.0):
    """Rotational RPE [deg] after removing a constant rotation X between the
    estimate's body frame and the reference body frame.

    Not part of the paper's protocol.  The estimators report the IMU frame
    and the GrandTour reference is the CPT7 frame; evo compares the relative
    rotations of the two without that mounting, which dominates the paper's
    rotational RPE.  X solves rel_ref = X rel_est X^T in the least-squares
    sense on rotation vectors (Park & Martin 1994): alpha_i = X beta_i is a
    Kabsch problem.  X is fitted on the same pairs it is evaluated on, so the
    value is a lower bound for an independently calibrated mounting."""
    ref, est = associate(ref, est)
    i, j = _pairs(est[:, 1:4], delta, "m")
    Rr, Re = quat_to_rot(ref[:, 4:8]), quat_to_rot(est[:, 4:8])
    rel_ref = np.einsum("nji,njk->nik", Rr[i], Rr[j])
    rel_est = np.einsum("nji,njk->nik", Re[i], Re[j])
    a, b = _log_so3(rel_ref), _log_so3(rel_est)
    U, _, Vt = np.linalg.svd(a.T @ b)
    S = np.eye(3)
    if np.linalg.det(U) * np.linalg.det(Vt) < 0:
        S[2, 2] = -1
    X = U @ S @ Vt
    rel_est_in_ref = np.einsum("ij,njk,lk->nil", X, rel_est, X)
    E = np.einsum("nji,njk->nik", rel_ref, rel_est_in_ref)
    c = np.clip((np.trace(E, axis1=1, axis2=2) - 1) / 2, -1, 1)
    return float(np.sqrt(np.mean(np.degrees(np.arccos(c)) ** 2)))


def paper_metrics(ref, est):
    """The six rows of Table I that are pose metrics, plus the true degree
    value of the rotational RPE."""
    return {
        "ate_m": ate(ref, est),
        "rpe_1m_m": rpe(ref, est, 1.0, "m", "point_distance"),
        "rpe_1f_m": rpe(ref, est, 1, "f", "point_distance"),
        "rpe_1m_rot_part": rpe(ref, est, 1.0, "m", "rot_part"),
        "rpe_1f_rot_part": rpe(ref, est, 1, "f", "rot_part"),
        "rpe_1m_deg": rpe(ref, est, 1.0, "m", "angle_deg"),
        "rpe_1m_deg_body_aligned": rpe_deg_body_aligned(ref, est),
    }
