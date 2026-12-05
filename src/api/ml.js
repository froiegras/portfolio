export async function getGroups(signal) {
  const res = await fetch('/api/ml/groups', { signal });
  if (!res.ok) throw new Error('Could not load the groups.');
  return res.json();
}

export async function classifyImage(blob, group, signal) {
  const form = new FormData();
  form.append('file', blob, 'frame.jpg');

  const url = `/api/ml/classify${group ? `?group=${encodeURIComponent(group)}` : ''}`;
  const res = await fetch(url, { method: 'POST', body: form, signal });
  if (res.status === 413) throw new Error('That image is too large.');
  if (res.status === 429) throw new Error('Too many requests. Try again in a minute.');
  if (res.status === 503) throw new Error('The model is busy or still loading. Try again in a moment.');
  if (!res.ok) throw new Error('The model could not process that image.');
  return res.json();
}