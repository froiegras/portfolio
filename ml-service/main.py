import asyncio
import io
import os
import pickle
import threading

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from insightface.app import FaceAnalysis
from PIL import Image
from scipy.optimize import linear_sum_assignment

MODEL_PATH = os.environ.get("MODEL_PATH", "models/itzy_clf.pkl")
INSIGHTFACE_ROOT = os.environ.get("INSIGHTFACE_ROOT", "~/.insightface")

DET_SIZE = (640, 640)
MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 25_000_000
MAX_SIDE = 1600
TOP_N = 3
QUEUE_TIMEOUT = 8

app = FastAPI(docs_url=None, redoc_url=None)

_slot = asyncio.Semaphore(1)
_lock = threading.Lock()
_models = {}


def load_models():
    with _lock:
        if "face" not in _models:
            face = FaceAnalysis(
                name="buffalo_l",
                root=INSIGHTFACE_ROOT,
                allowed_modules=["detection", "recognition"],
                providers=["CPUExecutionProvider"],
            )
            face.prepare(ctx_id=-1, det_size=DET_SIZE)
            _models["face"] = face
        if "clf" not in _models:
            with open(MODEL_PATH, "rb") as f:
                _models["clf"] = pickle.load(f)
    return _models


def _warm_up():
    try:
        load_models()
        print("ml: models loaded")
    except Exception as e:
        print("ml: could not load models:", type(e).__name__, e)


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


def identify(img: np.ndarray) -> list[dict]:
    models = load_models()
    h, w = img.shape[:2]
    faces = models["face"].get(img)
    if not faces:
        return []

    clf = models["clf"]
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
    return {"ok": True, "loaded": "face" in _models and "clf" in _models}


@app.post("/api/ml/classify")
async def classify(file: UploadFile = File(...)):
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")
    img = decode(data)

    try:
        await asyncio.wait_for(_slot.acquire(), timeout=QUEUE_TIMEOUT)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail="Busy, try again in a moment")
    try:
        faces = await asyncio.to_thread(identify, img)
    except Exception as e:
        print("ml failed:", type(e).__name__, e)
        raise HTTPException(status_code=503, detail="Model unavailable")
    finally:
        _slot.release()
    return {"faces": faces}