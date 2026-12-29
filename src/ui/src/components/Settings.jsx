import React, { useEffect, useState } from 'react';
import Select from 'react-select';
import { CONNECT_PROVIDERS } from '../constants';
import LoginMethods from './LoginMethods';
import githubIcon from '../assets/github.ico';
import spotifyIcon from '../assets/spotify.ico';
import steamIcon from '../assets/steam.ico';

const PROVIDER_ICONS = {
  github: githubIcon,
  spotify: spotifyIcon,
  steam: steamIcon,
};

const formatDateTime = (value) => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString();
  } catch (e) {
    return value;
  }
};

function ConnectedAccountRow({ provider, connected, onDisconnect }) {
  const iconSrc = PROVIDER_ICONS[provider.id];
  
  return (
    <div className="box">
      <div className="level">
        <div className="level-left">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '1rem' }}>
            {iconSrc && (
              <img 
                src={iconSrc} 
                alt={provider.name} 
                className="section-icon"
              />
            )}
            <div>
              <p className="is-size-6 has-text-weight-semibold">{provider.name}</p>
              <p>{connected.displayName || connected.providerAccountId}</p>
              {connected.scopes && (
                <div className="scope-tags">
                  {connected.scopes
                    .split(/\s+/)
                    .filter(Boolean)
                    .map((s, i) => (
                      <span key={i} className="scope-tag is-size-7 has-text-grey">
                        {s}
                      </span>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="level-right">
          <div className="buttons">
            <button
              className="button is-light"
              onClick={async () => {
                try {
                  await onDisconnect(provider.id);
                } catch (e) {
                  /* ignore */
                }
              }}
            >
              <span className="icon">
                <i className="fa-solid fa-unlink" />
              </span>
              <span>Disconnect</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function EmailBookmarkSettingsForm() {
  const [settings, setSettings] = useState({
    host: '',
    port: 993,
    secure: true,
    mailbox: 'INBOX',
    processedMailbox: 'INBOX/Processed',
    username: '',
    password: '',
    passwordPresent: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/email-bookmark/settings', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (data.settings) {
            setSettings((prev) => ({ ...prev, ...data.settings, password: '' }));
          }
        }
      } catch (e) {
        // ignore load errors for now
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const payload = { ...settings };
      if (!payload.password) delete payload.password;
      const res = await fetch('/api/email-bookmark/settings', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      const data = await res.json();
      if (data.settings) {
        setSettings((prev) => ({ ...prev, ...data.settings, password: '' }));
      }
      setMessage('Saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 2500);
    }
  };

  if (loading) return <p className="subtitle">Loading email settings…</p>;

  return (
    <div className="box mt-4">
      <p className="is-size-5 has-text-weight-semibold">Email bookmarks</p>
      <form className="mt-3" onSubmit={handleSubmit}>
        <div className="columns is-multiline">
          <div className="column is-half">
            <label className="label">Host</label>
            <input
              className="input"
              value={settings.host}
              onChange={(e) => setSettings({ ...settings, host: e.target.value })}
              required
            />
          </div>
          <div className="column is-one-quarter">
            <label className="label">Port</label>
            <input
              className="input"
              type="number"
              value={settings.port}
              onChange={(e) => setSettings({ ...settings, port: Number(e.target.value) })}
              required
            />
          </div>
          <div className="column is-one-quarter">
            <label className="label">Secure</label>
            <label className="checkbox mt-2">
              <input
                type="checkbox"
                checked={settings.secure}
                onChange={(e) => setSettings({ ...settings, secure: e.target.checked })}
              />{' '}
              Use TLS/SSL
            </label>
          </div>
          <div className="column is-half">
            <label className="label">Mailbox</label>
            <input
              className="input"
              value={settings.mailbox}
              onChange={(e) => setSettings({ ...settings, mailbox: e.target.value })}
            />
          </div>
          <div className="column is-half">
            <label className="label">Processed mailbox</label>
            <input
              className="input"
              value={settings.processedMailbox}
              onChange={(e) => setSettings({ ...settings, processedMailbox: e.target.value })}
            />
          </div>
          <div className="column is-half">
            <label className="label">Username</label>
            <input
              className="input"
              value={settings.username}
              onChange={(e) => setSettings({ ...settings, username: e.target.value })}
              required
            />
          </div>
          <div className="column is-half">
            <label className="label">Password {settings.passwordPresent ? '(leave blank to keep existing)' : ''}</label>
            <input
              className="input"
              type="password"
              value={settings.password}
              onChange={(e) => setSettings({ ...settings, password: e.target.value })}
              placeholder={settings.passwordPresent ? '••••••••' : ''}
            />
          </div>
        </div>
        <div className="field is-grouped">
          <div className="control">
            <button className={`button is-primary${saving ? ' is-loading' : ''}`} type="submit">
              Save
            </button>
          </div>
          {message && <p className="help is-success">{message}</p>}
          {error && <p className="help is-danger">{error}</p>}
        </div>
      </form>
    </div>
  );
}

function EmailDeliverySettingsForm() {
  const [settings, setSettings] = useState({
    provider: 'smtp',
    fromEmail: '',
    fromName: '',
    digestSubject: 'Your Daily Digest',
    host: '',
    port: 587,
    secure: false,
    username: '',
    password: '',
    replyTo: '',
    enabled: true,
    lastSentAt: null,
    passwordPresent: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/email-delivery', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
            if (data.settings)
              setSettings((prev) => ({ ...prev, ...data.settings, password: '', passwordPresent: !!data.settings.passwordPresent }));
        }
      } catch (e) {
        // ignore initial load failure
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const payload = { ...settings };
      if (!payload.password) delete payload.password;
      const res = await fetch('/api/email-delivery', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      const data = await res.json();
      if (data.settings) setSettings((prev) => ({ ...prev, ...data.settings }));
      setMessage('Saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 2500);
    }
  };

  if (loading) return <p className="subtitle">Loading email delivery…</p>;

  return (
    <div className="box mt-4">
      <p className="is-size-5 has-text-weight-semibold">Email delivery</p>
      <form className="mt-3" onSubmit={handleSubmit}>
        <div className="columns is-multiline">
          <div className="column is-half">
            <label className="label">From email</label>
            <input className="input" type="email" value={settings.fromEmail} onChange={(e) => setSettings({ ...settings, fromEmail: e.target.value })} required />
          </div>
          <div className="column is-half">
            <label className="label">From name</label>
            <input className="input" value={settings.fromName} onChange={(e) => setSettings({ ...settings, fromName: e.target.value })} />
          </div>

          <div className="column is-half">
            <label className="label">Digest subject</label>
            <input className="input" value={settings.digestSubject} onChange={(e) => setSettings({ ...settings, digestSubject: e.target.value })} />
          </div>

          <div className="column is-half">
            <label className="label">Host</label>
            <input className="input" value={settings.host} onChange={(e) => setSettings({ ...settings, host: e.target.value })} />
          </div>
          <div className="column is-one-quarter">
            <label className="label">Port</label>
            <input className="input" type="number" value={settings.port} onChange={(e) => setSettings({ ...settings, port: Number(e.target.value) })} />
          </div>
          <div className="column is-one-quarter">
            <label className="label">Secure</label>
            <label className="checkbox mt-2">
              <input type="checkbox" checked={settings.secure} onChange={(e) => setSettings({ ...settings, secure: e.target.checked })} /> Use TLS/SSL
            </label>
          </div>

          <div className="column is-half">
            <label className="label">Username</label>
            <input className="input" value={settings.username} onChange={(e) => setSettings({ ...settings, username: e.target.value })} />
          </div>
          <div className="column is-half">
            <label className="label">Password {settings.passwordPresent ? '(leave blank to keep existing)' : ''}</label>
            <input className="input" type="password" value={settings.password} onChange={(e) => setSettings({ ...settings, password: e.target.value })} placeholder={settings.passwordPresent ? '••••••••' : ''} />
          </div>

          <div className="column is-half">
            <label className="label">Reply-To</label>
            <input className="input" value={settings.replyTo} onChange={(e) => setSettings({ ...settings, replyTo: e.target.value })} />
          </div>

          <div className="column is-one-quarter">
            <label className="label">Enabled</label>
            <label className="checkbox mt-2">
              <input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} />{' '}
              Send digest emails
            </label>
          </div>

          {settings.lastSentAt ? (
            <div className="column is-full">
              <p className="is-size-7 has-text-grey">Last sent: {formatDateTime(settings.lastSentAt)}</p>
            </div>
          ) : null}
        </div>
        <div className="field is-grouped">
          <div className="control">
            <button className={`button is-primary${saving ? ' is-loading' : ''}`} type="submit">
              Save
            </button>
          </div>
          {message && <p className="help is-success">{message}</p>}
          {error && <p className="help is-danger">{error}</p>}
        </div>
      </form>
    </div>
  );
}


function TrelloSettingsForm() {
  const [state, setState] = useState({
    loading: true,
    saving: false,
    loadingBoards: false,
    configured: false,
    memberId: '',
    trackedBoardIds: [],
    trackedListNames: ['Done', 'Doing', 'Applied'],
    enabled: true,
    boards: [],
    message: null,
    error: null,
  });

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/trello/settings', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          setState((prev) => ({
            ...prev,
            loading: false,
            configured: data.configured,
            memberId: data.settings?.memberId || '',
            trackedBoardIds: data.settings?.trackedBoardIds || [],
            trackedListNames: data.settings?.trackedListNames?.length ? data.settings.trackedListNames : ['Done', 'Doing', 'Applied'],
            enabled: data.settings?.enabled ?? true,
          }));
        } else {
          setState((prev) => ({ ...prev, loading: false }));
        }
      } catch (e) {
        setState((prev) => ({ ...prev, loading: false, error: e.message }));
      }
    };
    load();
  }, []);

  const handleFetchBoards = async () => {
    setState((prev) => ({ ...prev, loadingBoards: true, error: null }));
    try {
      const res = await fetch('/api/trello/boards', { credentials: 'include' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Failed to fetch boards (${res.status})`);
      }
      const data = await res.json();
      setState((prev) => ({ ...prev, loadingBoards: false, boards: data.boards || [] }));
    } catch (err) {
      setState((prev) => ({ ...prev, loadingBoards: false, error: err.message }));
    }
  };

  const handleToggleBoard = (boardId) => {
    setState((prev) => {
      const tracked = prev.trackedBoardIds.includes(boardId)
        ? prev.trackedBoardIds.filter((id) => id !== boardId)
        : [...prev.trackedBoardIds, boardId];
      return { ...prev, trackedBoardIds: tracked };
    });
  };

  const handleListNamesChange = (e) => {
    const names = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
    setState((prev) => ({ ...prev, trackedListNames: names }));
  };

  const handleSave = async () => {
    setState((prev) => ({ ...prev, saving: true, message: null, error: null }));
    try {
      const res = await fetch('/api/trello/settings', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: state.memberId || null,
          trackedBoardIds: state.trackedBoardIds,
          trackedListNames: state.trackedListNames,
          enabled: state.enabled,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      setState((prev) => ({ ...prev, saving: false, message: 'Saved' }));
      setTimeout(() => setState((prev) => ({ ...prev, message: null })), 2500);
    } catch (err) {
      setState((prev) => ({ ...prev, saving: false, error: err.message }));
    }
  };

  if (state.loading) return <p className="subtitle">Loading Trello settings…</p>;

  return (
    <div className="box mt-4">
      <p className="is-size-5 has-text-weight-semibold">Trello integration</p>
      {!state.configured && (
        <p className="help is-warning mt-2">
          Add TRELLO_API_KEY and TRELLO_TOKEN to your .env file to enable Trello integration.
          <br />
          <a href="https://trello.com/power-ups/admin" target="_blank" rel="noreferrer">
            Get your API key here
          </a>
        </p>
      )}

      <div className="mt-3">
        <div className="field">
          <label className="label">Trello Member ID (optional)</label>
          <div className="control">
            <input
              type="text"
              className="input"
              value={state.memberId}
              onChange={(e) => setState((prev) => ({ ...prev, memberId: e.target.value }))}
              placeholder="e.g. dethbird (leave blank for 'me')"
            />
          </div>
          <p className="help">Your Trello username or member ID. Leave blank to use the authenticated user.</p>
        </div>

        <div className="field mt-3">
          <label className="label">Tracked list names</label>
          <div className="control">
            <input
              type="text"
              className="input"
              value={state.trackedListNames.join(', ')}
              onChange={handleListNamesChange}
              placeholder="Done, Doing, Applied"
            />
          </div>
          <p className="help">Comma-separated list of column/list names to track card movements into.</p>
        </div>

        <div className="field mt-3">
          <label className="label">Tracked boards</label>
          <div className="control">
            <button
              type="button"
              className={`button is-info is-small${state.loadingBoards ? ' is-loading' : ''}`}
              onClick={handleFetchBoards}
              disabled={!state.configured || state.loadingBoards}
            >
              <span className="icon">
                <i className="fa-solid fa-rotate" />
              </span>
              <span>Fetch boards from Trello</span>
            </button>
          </div>
          {state.boards.length > 0 && (
            <div className="mt-2">
              {state.boards.map((board) => (
                <div key={board.id} className="is-flex is-align-items-center mb-1">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={state.trackedBoardIds.includes(board.id)}
                      onChange={() => handleToggleBoard(board.id)}
                      className="mr-2"
                    />
                    <a href={board.url} target="_blank" rel="noreferrer">{board.name}</a>
                  </label>
                </div>
              ))}
            </div>
          )}
          {state.trackedBoardIds.length > 0 && state.boards.length === 0 && (
            <p className="help has-text-grey mt-1">{state.trackedBoardIds.length} board(s) selected</p>
          )}
        </div>

        <div className="field mt-3">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={state.enabled}
              onChange={(e) => setState((prev) => ({ ...prev, enabled: e.target.checked }))}
            />{' '}
            Enable Trello collector
          </label>
        </div>

        <div className="field is-grouped mt-4">
          <div className="control">
            <button
              type="button"
              className={`button is-primary${state.saving ? ' is-loading' : ''}`}
              onClick={handleSave}
            >
              Save
            </button>
          </div>
          {state.message && <p className="help is-success">{state.message}</p>}
          {state.error && <p className="help is-danger">{state.error}</p>}
        </div>
      </div>
    </div>
  );
}

function UserGeneralSettings() {
  const [settings, setSettings] = useState({
    timezone: 'UTC',
    displayName: '',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  // List of common timezones
  const timezones = [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'America/Anchorage',
    'Pacific/Honolulu',
    'Europe/London',
    'Europe/Paris',
    'Europe/Berlin',
    'Europe/Moscow',
    'Asia/Dubai',
    'Asia/Kolkata',
    'Asia/Shanghai',
    'Asia/Tokyo',
    'Asia/Seoul',
    'Australia/Sydney',
    'Pacific/Auckland',
  ];

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/user/settings', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          setSettings({
            timezone: data.timezone || 'UTC',
            displayName: data.displayName || '',
          });
        }
      } catch (e) {
        console.error('Failed to load user settings', e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch('/api/user/settings', {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Save failed (${res.status})`);
      }
      const data = await res.json();
      setSettings({
        timezone: data.timezone || 'UTC',
        displayName: data.displayName || '',
      });
      setMessage('Settings saved successfully');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
      setTimeout(() => setMessage(null), 2500);
    }
  };

  if (loading) return <p className="subtitle">Loading settings…</p>;

  return (
    <div className="box">
      <p className="is-size-5 has-text-weight-semibold">General Settings</p>
      <form className="mt-3" onSubmit={handleSubmit}>
        <div className="field">
          <label className="label">Display Name</label>
          <div className="control">
            <input
              className="input"
              type="text"
              value={settings.displayName}
              onChange={(e) => setSettings({ ...settings, displayName: e.target.value })}
              placeholder="Your name"
            />
          </div>
        </div>

        <div className="field">
          <label className="label">Timezone</label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
                value={settings.timezone}
                onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
              >
                {timezones.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="help">
            Used for Steam snapshots and other daily collection activities. Data is stored in UTC.
          </p>
        </div>

        <div className="field is-grouped">
          <div className="control">
            <button className={`button is-primary${saving ? ' is-loading' : ''}`} type="submit">
              Save
            </button>
          </div>
          {message && <p className="help is-success">{message}</p>}
          {error && <p className="help is-danger">{error}</p>}
        </div>
      </form>
    </div>
  );
}

export default function Settings({ user, onDisconnect }) {
  const connectedAccounts = user?.connectedAccounts || [];
  const [activeTab, setActiveTab] = useState('general');

  const tabs = [
    { id: 'general', label: 'General', icon: 'fa-solid fa-user' },
    { id: 'accounts', label: 'Connected Accounts', icon: 'fa-solid fa-link' },
    { id: 'trello', label: 'Trello', icon: 'fa-brands fa-trello' },
    { id: 'email-delivery', label: 'Email Delivery', icon: 'fa-solid fa-envelope' },
    { id: 'email-bookmarks', label: 'Email Bookmarks', icon: 'fa-solid fa-bookmark' },
    { id: 'login-methods', label: 'Login methods', icon: 'fa-solid fa-key' },
  ];

  const customSelectStyles = {
    control: (base) => ({
      ...base,
      borderColor: '#dbdbdb',
      '&:hover': { borderColor: '#b5b5b5' },
    }),
    option: (base, state) => ({
      ...base,
      backgroundColor: state.isSelected ? '#3273dc' : state.isFocused ? '#f5f5f5' : 'white',
      color: state.isSelected ? 'white' : '#4a4a4a',
      display: 'flex',
      alignItems: 'center',
      padding: '8px 12px',
    }),
  };

  const formatOptionLabel = ({ label, icon }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <i className={icon} style={{ width: '16px' }} />
      <span>{label}</span>
    </div>
  );

  return (
    <div>
      <h1 className="title is-3">Settings</h1>
      
      {/* Desktop tabs */}
      <div className="tabs is-boxed is-hidden-mobile">
        <ul>
          {tabs.map((tab) => (
            <li key={tab.id} className={activeTab === tab.id ? 'is-active' : ''}>
              <a onClick={() => setActiveTab(tab.id)}>
                <span className="icon is-small"><i className={tab.icon} /></span>
                <span>{tab.label}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>

      {/* Mobile select with react-select */}
      <div className="is-hidden-tablet mb-4">
        <Select
          options={tabs}
          value={tabs.find(t => t.id === activeTab)}
          onChange={(option) => setActiveTab(option.id)}
          formatOptionLabel={formatOptionLabel}
          styles={customSelectStyles}
          isSearchable={false}
          getOptionValue={(option) => option.id}
        />
      </div>

      {activeTab === 'general' && <UserGeneralSettings />}
      
      {activeTab === 'accounts' && (
        <div className="box">
          <p className="is-size-5 has-text-weight-semibold mb-4">Connected accounts</p>
          <div className="mt-2">
            {CONNECT_PROVIDERS.map((p) => {
              const connected = connectedAccounts.find((acc) => acc.provider === p.id);
              if (connected) return <ConnectedAccountRow key={p.id} provider={p} connected={connected} onDisconnect={onDisconnect} />;

              const iconSrc = PROVIDER_ICONS[p.id];
              
              return (
                <div key={p.id} className="mt-2">
                  <a className="button is-primary" href={p.start}>
                    {iconSrc ? (
                      <span className="icon">
                        <img 
                          src={iconSrc} 
                          alt={p.name} 
                          style={{ width: '20px', height: '20px', objectFit: 'cover' }}
                        />
                      </span>
                    ) : (
                      <span className="icon">
                        <i className={`fa-brands fa-${p.id}`} />
                      </span>
                    )}
                    <span>Authorize {p.name}</span>
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'trello' && <TrelloSettingsForm />}
      {activeTab === 'email-delivery' && <EmailDeliverySettingsForm />}
      {activeTab === 'email-bookmarks' && <EmailBookmarkSettingsForm />}
      {activeTab === 'login-methods' && <LoginMethods user={user} />}
    </div>
  );
}
