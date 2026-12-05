import asyncio
import io
import os
import pickle
import re
import threading
from pathlib import Path

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from insightface.app import FaceAnalysis
from PIL import Image
from scipy.optimize import linear_sum_assignment

MODEL_DIR = Path(os.environ.get("MODEL_DIR", "models"))
INSIGHTFACE_ROOT = os.environ.get("INSIGHTFACE_ROOT", "~/.insightface")
GROUP_RE = re.compile(r"^[A-Za-z0-9_-]+$")

DET_SIZE = (640, 640)
MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 25_000_000
MAX_SIDE = 1600
TOP_N = 3
QUEUE_TIMEOUT = 8

app = FastAPI(docs_url=None, redoc_url=None)

_slot = asyncio.Semaphore(1)
_face_lock = threading.Lock()
_clf_lock = threading.Lock()
_face = {}
_clfs = {}
_error = {"message": None}


def group_ids() -> list[str]:
    if not MODEL_DIR.is_dir():
        return []
    ids = (p.stem.removesuffix("_clf") for p in MODEL_DIR.glob("*_clf.pkl"))
    return sorted(g for g in ids if GROUP_RE.match(g))


def load_face():
    with _face_lock:
        if "app" not in _face:
            fa = FaceAnalysis(
                name="buffalo_l",
                root=INSIGHTFACE_ROOT,
                allowed_modules=["detection", "recognition"],
                providers=["CPUExecutionProvider"],
            )
            fa.prepare(ctx_id=-1, det_size=DET_SIZE)
            _face["app"] = fa
    return _face["app"]


def load_clf(group: str):
    with _clf_lock:
        if group not in _clfs:
            with open(MODEL_DIR / f"{group}_clf.pkl", "rb") as f:
                _clfs[group] = pickle.load(f)
    return _clfs[group]


def _warm_up():
    try:
        load_face()
        for g in group_ids():
            load_clf(g)
        _error["message"] = None
        print("ml: models loaded, groups:", group_ids())
    except Exception as e:
        _error["message"] = f"{type(e).__name__}: {e}"
        print("ml: could not load models:", _error["message"])


threading.Thread(target=_warm_up, daemon=True).start()


def decode(data: bytes) -> np.ndarray:
    try:
        with Image.open(io.BytesIO(data)) as probe:
            w, h = probe.size
    except Exception:
        raise HTTPException(status_code=400, detail="Not a valid image")
    if w * h > MAX_PIXELS:
        raise HTTPException(status_code=413, detail="Image dimensions too large")

    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Not a valid image")
    h, w = img.shape[:2]
    if max(h, w) > MAX_SIDE:
        s = MAX_SIDE / max(h, w)
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return img


def identify(img: np.ndarray, group: str) -> list[dict]:
    face_app = load_face()
    clf = load_clf(group)
    h, w = img.shape[:2]
    faces = face_app.get(img)
    if not faces:
        return []

    classes = [str(c) for c in clf.classes_]
    probs = clf.predict_proba(np.array([f.normed_embedding for f in faces]))
    rows, cols = linear_sum_assignment(-probs)
    assigned = dict(zip(rows.tolist(), cols.tolist()))

    results = []
    for i, face in enumerate(faces):
        x1, y1, x2, y2 = (float(v) for v in face.bbox)
        x1, y1, x2, y2 = max(x1, 0), max(y1, 0), min(x2, w), min(y2, h)
        box = [x1 / w, y1 / h, (x2 - x1) / w, (y2 - y1) / h]

        if i in assigned:
            best = assigned[i]
            order = [best] + [j for j in np.argsort(-probs[i]).tolist() if j != best]
            preds = [{"label": classes[j], "score": round(float(probs[i][j]), 4)} for j in order[:TOP_N]]
        else:
            preds = []
        results.append({"box": [round(v, 4) for v in box], "predictions": preds})
    return results


@app.get("/api/ml/health")
async def health():
    ids = group_ids()
    return {
        "ok": True,
        "groups": ids,
        "loaded": bool(ids) and "app" in _face and all(g in _clfs for g in ids),
    }


@app.get("/api/ml/groups")
async def groups():
    out = []
    for g in group_ids():
        try:
            clf = await asyncio.to_thread(load_clf, g)
            out.append({"id": g, "members": [str(c) for c in clf.classes_]})
        except Exception as e:
            print("ml: could not read", g, type(e).__name__, e)
    return {"groups": out}


@app.post("/api/ml/classify")
async def classify(group: str = "", file: UploadFile = File(...)):
    ids = group_ids()
    if not group and len(ids) == 1:
        group = ids[0]
    if group not in ids:
        raise HTTPException(status_code=404, detail="Unknown group")

    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")
    img = decode(data)

    try:
        await asyncio.wait_for(_slot.acquire(), timeout=QUEUE_TIMEOUT)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail="Busy, try again in a moment")
    try:
        faces = await asyncio.to_thread(identify, img, group)
    except Exception as e:
        print("ml failed:", type(e).__name__, e)
        raise HTTPException(status_code=503, detail="Model unavailable")
    finally:
        _slot.release()
    return {"faces": faces}