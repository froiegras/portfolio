import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { getIndex, getNote } from '../../api/notes';
import useIsDesktop from '../../hooks/useIsDesktop';
import Icon from '../../components/Shared/Icons/Icons';
import './Notes.css';

const START_NOTE = 'index';

const safeUrl = (url) => (/^(note:|https?:|mailto:|#|\/media\/)/i.test(url) ? url : '');
const byTitle = (a, b) => a.title.localeCompare(b.title);

function buildTree(notes) {
  const root = { folders: {}, notes: [] };
  notes.forEach((n) => {
    let node = root;
    (n.folder ? n.folder.split('/') : []).forEach((part) => {
      node.folders[part] = node.folders[part] || { folders: {}, notes: [] };
      node = node.folders[part];
    });
    node.notes.push(n);
  });
  return root;
}

function NoteButton({ note, active, onOpen }) {
  return (
    <button
      className={`nt-item${active ? ' active' : ''}`}
      onClick={() => onOpen(note.slug)}
      aria-current={active ? 'page' : undefined}
    >
      <span aria-hidden="true"><Icon name="document" /></span>
      <span className="nt-item-title">{note.title}</span>
    </button>
  );
}

function Tree({ node, current, onOpen, depth = 0 }) {
  const folders = Object.entries(node.folders).sort(([a], [b]) => a.localeCompare(b));
  return (
    <>
      {folders.map(([name, child]) => (
        <details key={name} className="nt-folder" open={depth === 0}>
          <summary>{name}</summary>
          <div className="nt-folder-body">
            <Tree node={child} current={current} onOpen={onOpen} depth={depth + 1} />
          </div>
        </details>
      ))}
      {[...node.notes].sort(byTitle).map((n) => (
        <NoteButton key={n.slug} note={n} active={n.slug === current} onOpen={onOpen} />
      ))}
    </>
  );
}

function NoteView({ meta, bySlug, onOpen, onTag }) {
  const [state, setState] = useState({ slug: '', text: '', error: '' });
  const top = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    getNote(meta.slug, controller.signal)
      .then((text) => setState({ slug: meta.slug, text, error: '' }))
      .catch((e) => {
        if (e.name !== 'AbortError') setState({ slug: meta.slug, text: '', error: e.message });
      });
    top.current?.scrollTo?.(0, 0);
    top.current?.scrollIntoView?.({ block: 'start' });
    return () => controller.abort();
  }, [meta.slug]);

  const components = useMemo(() => ({
    a: ({ node, href = '', children }) => {
      if (href.startsWith('note:')) {
        return (
          <button className="note-link" onClick={() => onOpen(href.slice(5))}>{children}</button>
        );
      }
      const external = /^https?:/i.test(href);
      return (
        <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noreferrer' : undefined}>
          {children}
        </a>
      );
    },
    img: ({ node, src, alt }) => <img className="note-img" src={src} alt={alt || ''} loading="lazy" />,
  }), [onOpen]);

  const ready = state.slug === meta.slug;
  const backlinks = meta.backlinks.map((s) => bySlug.get(s)).filter(Boolean);

  return (
    <article className="nt-note" ref={top}>
      <header className="nt-head">
        <h1>{meta.title}</h1>
        {meta.tags.length > 0 && (
          <ul className="nt-tags">
            {meta.tags.map((t) => (
              <li key={t}><button onClick={() => onTag(t)}>#{t}</button></li>
            ))}
          </ul>
        )}
      </header>

      {!ready && <p className="nt-muted">Loading…</p>}
      {ready && state.error && <p className="nt-error">{state.error}</p>}
      {ready && !state.error && (
        <div className="note-body">
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={safeUrl} components={components}>
            {state.text}
          </ReactMarkdown>
        </div>
      )}

      {backlinks.length > 0 && (
        <footer className="nt-back">
          <h2>Linked from</h2>
          <ul>
            {backlinks.map((b) => (
              <li key={b.slug}><button className="note-link" onClick={() => onOpen(b.slug)}>{b.title}</button></li>
            ))}
          </ul>
        </footer>
      )}
    </article>
  );
}

export default function Notes() {
  const isDesktop = useIsDesktop();
  const [data, setData] = useState({ status: 'loading', notes: [], error: '' });
  const [nav, setNav] = useState({ stack: [], pos: -1 });
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    getIndex(controller.signal)
      .then((d) => {
        const notes = (d.notes || []).map((n) => ({ ...n, tags: n.tags || [], backlinks: n.backlinks || [] }));
        setData({ status: 'ready', notes, error: '' });
        if (window.matchMedia('(min-width: 768px)').matches && notes.some((n) => n.slug === START_NOTE)) {
          setNav({ stack: [START_NOTE], pos: 0 });
        }
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setData({ status: 'error', notes: [], error: e.message });
      });
    return () => controller.abort();
  }, []);

  const open = useCallback((slug) => {
    setNav((n) => {
      if (n.stack[n.pos] === slug) return n;
      const stack = [...n.stack.slice(0, n.pos + 1), slug];
      return { stack, pos: stack.length - 1 };
    });
  }, []);
  const back = () => setNav((n) => ({ ...n, pos: Math.max(0, n.pos - 1) }));
  const forward = () => setNav((n) => ({ ...n, pos: Math.min(n.stack.length - 1, n.pos + 1) }));
  const toList = () => setNav({ stack: [], pos: -1 });

  const pickTag = (t) => {
    setTag((cur) => (cur === t ? '' : t));
    setQuery('');
    if (!isDesktop) toList();
  };

  const bySlug = useMemo(() => new Map(data.notes.map((n) => [n.slug, n])), [data.notes]);
  const tree = useMemo(() => buildTree(data.notes), [data.notes]);
  const recent = useMemo(
    () => [...data.notes].sort((a, b) => (b.updated || '').localeCompare(a.updated || '')).slice(0, 6),
    [data.notes]
  );
  const tagCounts = useMemo(() => {
    const m = new Map();
    data.notes.forEach((n) => n.tags.forEach((t) => m.set(t, (m.get(t) || 0) + 1)));
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14);
  }, [data.notes]);

  const q = query.trim().toLowerCase();
  const filtering = Boolean(q || tag);
  const results = useMemo(
    () =>
      filtering
        ? data.notes
            .filter(
              (n) =>
                (!tag || n.tags.includes(tag)) &&
                (!q || `${n.title} ${n.tags.join(' ')} ${n.excerpt}`.toLowerCase().includes(q))
            )
            .sort(byTitle)
        : [],
    [data.notes, q, tag, filtering]
  );

  if (data.status === 'loading') return <p className="nt-muted">Loading notes…</p>;
  if (data.status === 'error') return <p className="nt-error">{data.error}</p>;

  const currentSlug = nav.stack[nav.pos];
  const current = currentSlug ? bySlug.get(currentSlug) : null;
  const showSide = isDesktop || !currentSlug;
  const showMain = isDesktop || Boolean(currentSlug);

  return (
    <div className="nt">
      {showSide && (
        <aside className="nt-side">
          <input
            className="nt-search"
            type="search"
            placeholder="Search notes"
            aria-label="Search notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {tagCounts.length > 0 && (
            <ul className="nt-tags">
              {tagCounts.map(([t, n]) => (
                <li key={t}>
                  <button className={tag === t ? 'on' : ''} onClick={() => pickTag(t)} aria-pressed={tag === t}>
                    #{t} <span>{n}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <nav className="nt-nav" aria-label="Notes">
            {filtering ? (
              results.length > 0 ? (
                results.map((n) => <NoteButton key={n.slug} note={n} active={n.slug === currentSlug} onOpen={open} />)
              ) : (
                <p className="nt-muted">No matching notes.</p>
              )
            ) : (
              <Tree node={tree} current={currentSlug} onOpen={open} />
            )}
          </nav>
        </aside>
      )}

      {showMain && (
        <section className="nt-main">
          <div className="nt-toolbar">
            {isDesktop ? (
              <>
                <button onClick={back} disabled={nav.pos <= 0} aria-label="Back">←</button>
                <button onClick={forward} disabled={nav.pos >= nav.stack.length - 1} aria-label="Forward">→</button>
              </>
            ) : (
              <button onClick={toList}>← All notes</button>
            )}
          </div>

          {current && <NoteView meta={current} bySlug={bySlug} onOpen={open} onTag={pickTag} />}
          {!current && currentSlug && <p className="nt-muted">That note isn't published.</p>}
          {!currentSlug && (
            <div className="nt-note">
              <h1>Notes</h1>
              <p className="nt-muted">{data.notes.length} notes. Pick one from the list, or start with a recent one:</p>
              <ul className="nt-recent">
                {recent.map((n) => (
                  <li key={n.slug}>
                    <button className="note-link" onClick={() => open(n.slug)}>{n.title}</button>
                    <span className="nt-muted"> {n.updated}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}