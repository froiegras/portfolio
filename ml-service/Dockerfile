FROM python:3.11-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN python -m venv /venv && /venv/bin/pip install --no-cache-dir -r requirements.txt
RUN /venv/bin/python -c "from insightface.app import FaceAnalysis; a = FaceAnalysis(name='buffalo_l', root='/opt/insightface', allowed_modules=['detection','recognition'], providers=['CPUExecutionProvider']); a.prepare(ctx_id=-1, det_size=(640,640))"

FROM python:3.11-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 INSIGHTFACE_ROOT=/opt/insightface MODEL_PATH=/models/itzy_clf.pkl PATH="/venv/bin:$PATH"
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /venv /venv
COPY --from=build /opt/insightface /opt/insightface
COPY main.py .
RUN useradd --create-home --uid 1000 app && chown -R app /app
USER app
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]