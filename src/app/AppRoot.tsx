import { APP_NAME } from '../meta';
import '../styles/app.css';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { ThemeToggle, Wordmark } from '../components/SiteLayout';
import { hasFeature } from '../lib/entitlements';
import { screenTitle, showsWelcome } from '../lib/firstRun';
import { inboxQueue } from '../lib/inbox';
import { retryPendingSave, startStorage, storageConflict, storageFailed, storageReady, storageReason, useStore } from '../store/store';
import { CommandPalette } from './CommandPalette';
import { Detail } from './Detail';
import { Inbox } from './Inbox';
import { InboxSync } from './InboxSync';
import { Today } from './Today';
import { DeviceReminders } from './DeviceReminders';
import { InstallHint } from './InstallHint';
import { Library } from './Library';
import { Paywall } from './Paywall';
import { Onboarding } from './Onboarding';
import { ProjectDetail, Projects } from './Projects';
import { SearchPage } from './SearchPage';
import { ShareCapture } from './ShareCapture';
import { SettingsPage } from './SettingsPage';
import { PlatformView } from './PlatformView';
import { EmptyState, ToastContext, useOnline } from './ui';

export default function AppRoot() {
  const state = useStore();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4200);
  }, []);
  const [q, setQ] = useState('');

  useEffect(() => {
    void startStorage();
  }, []);
  useEffect(() => {
    document.title = `${screenTitle(pathname)} · ${APP_NAME}`;
    if (!pathname.startsWith('/app/m/')) window.scrollTo(0, 0);
  }, [pathname]);

  if (!storageReady) return <p className="app-boot" role="status">Opening your library</p>;
  const showOnboarding = showsWelcome(pathname, state);
  const onSearchPage = pathname.startsWith('/app/search');

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    navigate(`/app/search?q=${encodeURIComponent(q)}`);
  };
  const projectsOn = state.settings.features.projects;
  const inboxCount = inboxQueue(state.memories).length;

  return (
    <ToastContext.Provider value={notify}>
      <ShareCapture notify={notify} />
      {showOnboarding ? <><InstallHint /><Onboarding /></> : <div className="app">
        <a className="skip" href="#app-main">
          Skip to content
        </a>
        <header className={`app-bar${onSearchPage ? ' is-search-page' : ''}`}>
          <a href="/" className="brand" aria-label={`${APP_NAME}, back to the site`}>
            <Wordmark />
          </a>
          <form className="app-search" role="search" onSubmit={onSearch}>
            <Icon name="search" />
            <input className="input" type="search" placeholder="Search your saves" aria-label="Search your library" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
          <nav className="app-nav" aria-label="App">
            <NavLink to="/app/today"><Icon name="sun" /><span>Today</span></NavLink>
            <NavLink to="/app/inbox" aria-label={inboxCount ? `Inbox, ${inboxCount} waiting` : 'Inbox'}>
              <Icon name="inbox" />
              <span>Inbox</span>
              {inboxCount > 0 && <span className="nav-count tnum" aria-hidden="true">{inboxCount > 99 ? '99+' : inboxCount}</span>}
            </NavLink>
            <NavLink to="/app/library">
              <Icon name="grid" />
              <span>Library</span>
            </NavLink>
            <NavLink to="/app/search">
              <Icon name="search" />
              <span>Search</span>
            </NavLink>
            <Link to="/app/capture" className="app-nav-add">
              <Icon name="plus" />
              <span>Save</span>
            </Link>
            {projectsOn && (
              <NavLink to="/app/projects">
                <Icon name="flag" />
                <span>Projects</span>
              </NavLink>
            )}
            <NavLink to="/app/settings">
              <Icon name="settings" />
              <span>Settings</span>
            </NavLink>
          </nav>
          <button type="button" className="palette-open" onClick={() => window.dispatchEvent(new Event('neophi:palette'))} aria-label="Open the command palette">
            <kbd>Ctrl K</kbd>
          </button>
          <ThemeToggle />
        </header>

        {!online && (
          <p className="app-banner" role="status">
            <Icon name="offline" /> You are offline. You can still save links and search your library.
          </p>
        )}
        {storageFailed && (
          <p className="app-banner app-banner-warn" role="alert">
            <Icon name="question" /> <span>{storageReason ?? (storageConflict
              ? 'Your library changed in another window. Export this session from Settings or retry to merge safely.'
              : 'Device storage is unavailable. Export from Settings to keep a copy of changes made in this session.')}{' '}
            <button type="button" className="link-btn" style={{ color: 'inherit', textDecoration: 'underline' }} onClick={() => void retryPendingSave()}>Retry save</button>{' '}
            <Link to="/app/settings" style={{ color: 'inherit', textDecoration: 'underline' }}>Export backup</Link></span>
          </p>
        )}

        <main id="app-main" className="app-main">
          <Routes>
            <Route index element={state.memories.length ? <Navigate to="/app/today" replace /> : <Library capture={false} />} />
            <Route path="today" element={<Today />} />
            <Route path="inbox" element={<Inbox />} />
            <Route path="library" element={<Library capture={false} />} />
            <Route path="share" element={<p role="status">Saving shared link</p>} />
            <Route path="capture" element={hasFeature('capture') ? <Library capture /> : <Navigate to="/app/library" replace />} />
            <Route path="m/:id" element={<Detail />} />
            <Route path="p/:platform" element={<PlatformView />} />
            <Route path="search" element={hasFeature('search') ? <SearchPage /> : <Navigate to="/app/library" replace />} />
            <Route path="projects" element={<Projects />} />
            <Route path="projects/:id" element={<ProjectDetail />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="pro" element={<Paywall />} />
            <Route
              path="*"
              element={
                <EmptyState title="Nothing at this address" icon="question">
                  <p>That part of the app does not exist.</p>
                  <Link className="btn" to="/app">
                    Back to the library
                  </Link>
                </EmptyState>
              }
            />
          </Routes>
        </main>

        <InstallHint />
        <DeviceReminders />
        <CommandPalette />
        <InboxSync notify={notify} />

        <div className="toast-region" aria-live="polite">
          {toast && <p className="toast">{toast}</p>}
        </div>
      </div>}
    </ToastContext.Provider>
  );
}
