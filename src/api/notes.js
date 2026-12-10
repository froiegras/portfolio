const BASE = '/media/notes';

export async function getIndex(signal) {
  const res = await fetch(`${BASE}/index.json`, { signal });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || type.includes('text/html')) throw new Error('No notes have been published yet.');
  return res.json();
}

export async function getNote(slug, signal) {
  const res = await fetch(`${BASE}/notes/${encodeURIComponent(slug)}.md`, { signal });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || type.includes('text/html')) throw new Error('Could not load that note.');
  return res.text();
}