export async function classifyImage(blob, signal) {
  const form = new FormData();
  form.append('file', blob, 'frame.jpg');

  const res = await fetch('/api/ml/classify', { method: 'POST', body: form, signal });
  if (res.status === 413) throw new Error('That image is too large.');
  if (res.status === 429) throw new Error('Too many requests. Try again in a minute.');
  if (res.status === 503) throw new Error('The model is busy or still loading. Try again in a moment.');
  return res.json();
}