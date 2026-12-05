import React, { useState, useRef, useMemo, useEffect } from 'react';
import { classifyImage, getGroups } from '../../api/ml';
import './KpopDemo.css';

const MAX_IMAGE_MB = 10;
const MAX_VIDEO_MB = 60;
const MAX_SIDE = 1024;
const VIDEO_FRAMES = 8;
const LOW_CONFIDENCE = 0.5;

const revokeAll = (list) => {
  list.forEach((u) => URL.revokeObjectURL(u));
  list.length = 0;
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read that image. Try a JPG or PNG.'));
    img.src = url;
  });
}

function loadVideo(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new Error('Could not read that video. Try an MP4.'));
    v.src = url;
  });
}

function seek(video, time) {
  return new Promise((resolve) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = time;
  });
}

function frameToBlob(source, w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

function Bars({ predictions }) {
  if (predictions.length === 0) {
    return <p className="demo-low">No member left to assign to this face.</p>;
  }
  const top = predictions[0];
  return (
    <div>
      {top && top.score < LOW_CONFIDENCE && (
        <p className="demo-low">Not confident: no strong match.</p>
      )}
      <ul className="demo-bars">
        {predictions.map((p) => (
          <li key={p.label}>
            <span className="demo-label">{p.label}</span>
            <span className="demo-bar"><span style={{ width: `${Math.round(p.score * 100)}%` }} /></span>
            <span className="demo-pct">{Math.round(p.score * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function KpopDemo() {
  const [status, setStatus] = useState('idle');
  const [progress, setProgress] = useState('');
  const [frames, setFrames] = useState([]);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const [kind, setKind] = useState('image');
  const [dragging, setDragging] = useState(false);
  const [groups, setGroups] = useState([]);
  const [group, setGroup] = useState('');
  const lastFile = useRef(null);
  const urls = useRef([]);
  const input = useRef(null);
  const run = useRef(0);

  useEffect(() => () => revokeAll(urls.current), []);

  useEffect(() => {
    const controller = new AbortController();
    getGroups(controller.signal)
      .then((d) => {
        setGroups(d.groups || []);
        setGroup((cur) => cur || d.groups?.[0]?.id || '');
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const track = (blobOrFile) => {
    const url = URL.createObjectURL(blobOrFile);
    urls.current.push(url);
    return url;
  };

  const fail = (message) => {
    setError(message);
    setStatus('error');
  };

  const reset = () => {
    run.current += 1;
    revokeAll(urls.current);
    setFrames([]);
    setFileName('');
    setError('');
    setStatus('idle');
  };

  async function analyse(file) {
    if (!file) return;
    const isVideo = file.type.startsWith('video/');
    const isImage = file.type.startsWith('image/');
    if (!isImage && !isVideo) return fail('Please choose an image or a video.');
    const limitMb = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB;
    if (file.size > limitMb * 1024 * 1024) return fail(`That file is over ${limitMb} MB.`);

    const id = run.current + 1;
    run.current = id;
    revokeAll(urls.current);
    setFrames([]);
    setError('');
    setFileName(file.name);
    setKind(isVideo ? 'video' : 'image');
    setProgress(isVideo ? 'Reading the video…' : 'Analysing…');
    setStatus('working');

    try {
      const url = track(file);
      const out = [];

      if (!isVideo) {
        const img = await loadImage(url);
        const blob = await frameToBlob(img, img.naturalWidth, img.naturalHeight);
        const src = track(blob);
        if (id !== run.current) return;
        setFrames([{ src, label: '', result: { faces: [] }, pending: true }]);
        const result = await classifyImage(blob, group);
        out.push({ src, label: '', result });
      } else {
        const video = await loadVideo(url);
        const duration = Number.isFinite(video.duration) ? video.duration : 0;
        if (!duration) throw new Error('Could not read that video.');
        const count = Math.min(VIDEO_FRAMES, Math.max(1, Math.floor(duration)));

        for (let i = 0; i < count; i += 1) {
          if (id !== run.current) return;
          setProgress(`Analysing frame ${i + 1} of ${count}…`);
          const time = (duration * (i + 0.5)) / count;
          await seek(video, time);
          const blob = await frameToBlob(video, video.videoWidth, video.videoHeight);
          const result = await classifyImage(blob);
          out.push({ src: track(blob), label: `${time.toFixed(1)}s`, result });
          setFrames([...out]);
        }
      }

      if (id !== run.current) return;
      setFrames(out);
      setStatus('done');
    } catch (e) {
      if (id === run.current) fail(e.message || 'Something went wrong.');
    }
  }

  const summary = useMemo(() => {
    if (frames.length < 2) return null;
    const counts = new Map();
    frames.forEach((f) => {
      const seen = new Set();
      f.result.faces.forEach((face) => {
        const top = face.predictions[0];
        if (top && top.score >= LOW_CONFIDENCE) seen.add(top.label);
      });
      seen.forEach((label) => counts.set(label, (counts.get(label) || 0) + 1));
    });
    if (counts.size === 0) return null;
    return [...counts].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
  }, [frames]);

  const showResults = status === 'working' || frames.length > 0;
  const waitingOnPhoto = frames.some((f) => f.pending);

  return (
    <div
      className={`demo${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        analyse(e.dataTransfer.files[0]);
      }}
    >
      <input
        ref={input}
        type="file"
        accept="image/*,video/*"
        hidden
        onChange={(e) => {
          analyse(e.target.files[0]);
          e.target.value = '';
        }}
      />

      {groups.length > 1 && (
        <label className="demo-group">
          Group
          <select
            value={group}
            onChange={(e) => {
              setGroup(e.target.value);
              if (lastFile.current) analyse(lastFile.current, e.target.value);
            }}
          >
            {groups.map((g) => <option key={g.id} value={g.id}>{g.id}</option>)}
          </select>
        </label>
      )}

      {status === 'error' && <p className="demo-error" role="alert">{error}</p>}

      {!showResults ? (
        <div className="demo-drop">
          <p className="demo-title">Drop a photo or a short video here</p>
          <button className="demo-btn" onClick={() => input.current.click()}>
            Choose a file
          </button>
          <p className="demo-fine">
            Trained on ITZY members only. A fun demo, so results can be wrong. Photos aren't
            stored, and from a video only a few frames are analysed. Only upload photos you have
            the right to use.
          </p>
        </div>
      ) : (
        <>
          <div className="demo-top">
            <span className="demo-file" title={fileName}>{fileName}</span>
            <div className="demo-actions">
              <button className="demo-btn" onClick={() => input.current.click()}>
                Upload another {kind === 'video' ? 'video' : 'image'}
              </button>
              <button className="demo-btn ghost" onClick={reset}>Reset</button>
            </div>
          </div>

          {status === 'working' && !waitingOnPhoto && (
            <p className="demo-note" role="status">{progress}</p>
          )}

          {summary && (
            <section className="demo-summary">
              <h2>Members spotted</h2>
              <ul className="demo-counts">
                {summary.map((s) => (
                  <li key={s.label}>{s.label}: {s.n} of {frames.length} frames</li>
                ))}
              </ul>
            </section>
          )}

          <ul className={`demo-frames${frames.length === 1 ? ' single' : ''}`}>
            {frames.map((f, i) => (
              <li key={f.src} className="demo-frame">
                <div className="demo-shot">
                  <img src={f.src} alt={`Analysed frame ${i + 1}`} />
                  {f.result.faces.map((face, j) => (
                    <span
                      key={j}
                      className="demo-box"
                      style={{
                        left: `${face.box[0] * 100}%`,
                        top: `${face.box[1] * 100}%`,
                        width: `${face.box[2] * 100}%`,
                        height: `${face.box[3] * 100}%`,
                      }}
                    >
                      {j + 1}
                    </span>
                  ))}
                </div>

                <div className="demo-preds">
                  {f.label && <p className="demo-time">{f.label}</p>}
                  {f.pending ? (
                    <p className="demo-note" role="status">
                      {status === 'working' ? 'Analysing…' : 'No result.'}
                    </p>
                  ) : (
                    <>
                      {f.result.faces.length === 0 && <p className="demo-note">No face found.</p>}
                      {f.result.faces.map((face, j) => (
                        <div key={j}>
                          {f.result.faces.length > 1 && <p className="demo-face">Face {j + 1}</p>}
                          <Bars predictions={face.predictions.slice(0, 3)} />
                        </div>
                      ))}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}