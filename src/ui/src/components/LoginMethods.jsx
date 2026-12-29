import React, { useEffect, useState } from 'react';

export default function LoginMethods({ user }) {
  const google = user?.loginMethods?.find(method => method.provider === 'google');
  const [cleanup, setCleanup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  useEffect(() => {
    let mounted = true;
    fetch('/api/auth/google/grant-status', { credentials: 'include', cache: 'no-store' })
      .then(response => { if (!response.ok) throw new Error('Could not check previous Google permissions.'); return response.json(); })
      .then(state => { if (mounted) setCleanup(state.requiresCleanup); })
      .catch(err => { if (mounted) setError(err.message); });
    return () => { mounted = false; };
  }, []);

  const link = async () => {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/auth/google/link', { method: 'POST', credentials: 'include' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not link Google.');
      window.location.assign(body.authorizeUrl);
    } catch (err) { setError(err.message); setBusy(false); }
  };
  const retire = async () => {
    if (!window.confirm('Remove the previous Google permissions? This can also sign you out of other apps in the same Google Cloud project. Your Journal account and data will stay.')) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const response = await fetch('/api/auth/google/retire-grant', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledgeProjectImpact: true }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || 'Could not remove previous permissions.');
      setCleanup(false); setMessage('Previous permissions removed. Your next Google sign-in will request only basic identity information.');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return (
    <div className="box">
      <h2 className="title is-5">Login methods</h2>
      <p className="mb-3">Google is used only to sign in. Journal does not request access to your Google Drive.</p>
      {google ? <p>Google login linked{google.email ? `: ${google.email}` : ''}.</p>
        : <button type="button" className={`button is-primary${busy ? ' is-loading' : ''}`} disabled={busy} onClick={link}>Link Google login</button>}
      {google && cleanup && <div className="mt-4">
        <p className="mb-2">Previous Google permissions still need cleanup. Removing them keeps your Journal login and history intact.</p>
        <button type="button" className="button is-light" disabled={busy} onClick={retire}>Remove previous Google permissions</button>
      </div>}
      {message && <p className="help is-success" role="status">{message}</p>}
      {error && <p className="help is-danger" role="alert">{error}</p>}
    </div>
  );
}
