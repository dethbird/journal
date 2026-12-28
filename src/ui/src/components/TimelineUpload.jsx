import React, { useCallback, useEffect, useRef, useState } from 'react';
import { clearDigestCache } from '../utils/cache';

const active = status => ['uploading', 'pending', 'running'].includes(status);
const statusText = upload => {
  if (!upload) return 'No Timeline export uploaded yet.';
  if (upload.status === 'uploading') return 'Confirming upload…';
  if (upload.status === 'pending') return 'Uploaded. Import is queued…';
  if (upload.status === 'running') return 'Importing your timeline…';
  if (upload.status === 'failed') return 'Import needs attention. You can retry the stored export below.';
  return `Import complete: ${upload.insertedCount} new events, ${upload.skippedCount} duplicates skipped.`;
};

export default function TimelineUpload() {
  const [state, setState] = useState(null);
  const [file, setFile] = useState(null);
  const [operation, setOperation] = useState(null);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);
  const mounted = useRef(true);
  const completion = useRef(null);

  const load = useCallback(async () => {
    const response = await fetch('/api/timeline/upload', { credentials: 'include', cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not check Timeline status.');
    if (!mounted.current) return body;
    setState(body);
    if (body.upload?.status === 'completed' && body.upload.lastImportedAt !== completion.current) {
      completion.current = body.upload.lastImportedAt;
      clearDigestCache();
      window.dispatchEvent(new Event('collector-status-changed'));
    }
    return body;
  }, []);

  useEffect(() => {
    mounted.current = true;
    let timer;
    const poll = async () => {
      let result;
      try { result = await load(); }
      catch (err) { if (mounted.current) setError(err.message); }
      if (mounted.current) timer = setTimeout(poll, active(result?.upload?.status) ? 2000 : 15000);
    };
    poll();
    return () => { mounted.current = false; clearTimeout(timer); };
  }, [load]);

  const submit = async retry => {
    if (!retry && !file) return;
    if (!retry && file.size > state.maxBytes) {
      setError(`Choose a file smaller than ${Math.round(state.maxBytes / 1048576)} MiB.`);
      return;
    }
    setOperation(retry ? 'retry' : 'upload');
    setError(null);
    try {
      let body;
      if (!retry) { body = new FormData(); body.append('file', file); }
      const response = await fetch(retry ? '/api/timeline/import' : '/api/timeline/upload', {
        method: 'POST', credentials: 'include', ...(body ? { body } : {}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Timeline upload failed. Please try again.');
      if (!mounted.current) return;
      setState(previous => ({ ...previous, upload: result.upload }));
      if (!retry) { setFile(null); if (inputRef.current) inputRef.current.value = ''; }
      window.dispatchEvent(new Event('collector-status-changed'));
      await load();
    } catch (err) {
      if (mounted.current) { setError(err.message); await load().catch(() => {}); }
    } finally { if (mounted.current) setOperation(null); }
  };

  const upload = state?.upload;
  const busy = Boolean(operation) || (active(upload?.status) && !(upload?.status === 'uploading' && upload.error));
  return (
    <section className="box mt-4" aria-labelledby="timeline-upload-title">
      <h2 id="timeline-upload-title" className="title is-5">Timeline upload</h2>
      <p className="mb-3">Upload your Google Timeline export. This replaces your previous file and imports new timeline activity automatically.</p>
      <p className="help mb-3">This updates your entire timeline, regardless of the journal date selected. Your previously imported events stay in your journal.</p>
      {!state && !error && <p role="status">Loading upload settings…</p>}
      {state && !state.available && <p className="notification is-warning is-light">Timeline storage is not configured yet.</p>}
      {state?.available && <>
        <div className="field">
          <label className="label is-small" htmlFor="timeline-json">Google Timeline JSON export</label>
          <input id="timeline-json" ref={inputRef} type="file" accept=".json,application/json" disabled={busy}
            onChange={event => { setFile(event.target.files?.[0] || null); setError(null); }} />
          <p className="help">Maximum {Math.round(state.maxBytes / 1048576)} MiB.{file ? ` Selected: ${file.name} (${(file.size / 1048576).toFixed(1)} MiB).` : ''}</p>
        </div>
        <div className="buttons mt-3">
          <button type="button" className={`button is-primary${operation === 'upload' ? ' is-loading' : ''}`}
            disabled={!file || busy} onClick={() => submit(false)}>Upload timeline.json</button>
          {upload?.generation && ['failed', 'pending'].includes(upload.status) &&
            <button type="button" className={`button is-light${operation === 'retry' ? ' is-loading' : ''}`}
              disabled={Boolean(operation) || upload.status === 'running'} onClick={() => submit(true)}>Retry import</button>}
        </div>
        <p role="status" aria-live="polite">{operation === 'upload' ? 'Uploading and validating your export…' : statusText(upload)}</p>
        {upload?.uploadedAt && <p className="help">Last uploaded {new Date(upload.uploadedAt).toLocaleString()}.</p>}
        {upload?.unsupportedCount > 0 && <p className="help">{upload.unsupportedCount} unsupported segments skipped.</p>}
        {upload?.enrichmentFailures > 0 && <p className="help">Timeline imported. Weather is unavailable for {upload.enrichmentFailures} events and can be backfilled later.</p>}
        {upload?.error && <p className="help is-warning">{upload.error}</p>}
      </>}
      {error && <p className="help is-danger" role="alert">{error}</p>}
    </section>
  );
}
