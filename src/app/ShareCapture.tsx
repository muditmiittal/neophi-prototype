import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { drainShares, nativeShares, onNative } from '../lib/nativeShares';
import { sharedUrl } from '../lib/shareTarget';
import { capture, flushLocal, getState } from '../store/store';

function saveShared(url: string, payload: { id?: string; title?: string; text?: string; createdAt?: string }) {
  return capture({
    url, note: '', noteLanguage: getState().settings.noteLanguage, chosenIntent: null, isPrivate: false,
    channel: 'share', nativeShareId: payload.id, sharedTitle: payload.title, sharedText: payload.text,
    createdAt: payload.createdAt && Number.isFinite(Date.parse(payload.createdAt)) ? payload.createdAt : undefined,
  });
}

export function ShareCapture({ notify }: { notify: (text: string) => void }) {
  const { pathname, search, key } = useLocation();
  const navigate = useNavigate();
  const usedLocation = useRef<string>();
  const navigation = useRef(navigate);
  useEffect(() => { navigation.current = navigate; }, [navigate]);
  useEffect(() => {
    if (pathname !== '/app/share' || usedLocation.current === key) return;
    usedLocation.current = key;
    const params = new URLSearchParams(search);
    const url = sharedUrl(params);
    if (!url) {
      navigate('/app/capture', { replace: true });
      notify('This share did not contain a web link. You can paste one here.');
      return;
    }
    const result = saveShared(url, { title: params.get('title') ?? undefined, text: params.get('text') ?? undefined });
    void flushLocal().then((saved) => {
      navigate('/app/inbox', { replace: true });
      notify(!saved ? 'The link is in this session. Device storage is unavailable.' : result.duplicate ? 'This link is already in your library.' : 'Link saved to your Inbox.');
    });
  }, [key, navigate, notify, pathname, search]);

  useEffect(() => {
    if (!onNative) return;
    let disposed = false;
    let busy = false;
    let again = false;
    const pull = async () => {
      if (disposed) return;
      if (busy) { again = true; return; }
      busy = true;
      try {
        do {
          again = false;
          let added = 0;
          const { count, persisted } = await drainShares(nativeShares, (url, payload) => {
            if (!saveShared(url, payload).duplicate) added++;
          }, flushLocal);
          if (!disposed && count) {
            if (added) navigation.current('/app/inbox', { replace: true });
            if (!persisted) notify('Device storage is unavailable. Shared links will retry the next time you open the app.');
            else if (added) notify(added === 1 ? 'Link saved to your Inbox.' : `${added} links saved to your Inbox.`);
          }
        } while (again && !disposed);
      } catch {
        if (!disposed) notify('The shared links could not be read. Try opening the app again.');
      } finally {
        busy = false;
      }
    };
    const foreground = () => { if (document.visibilityState === 'visible') void pull(); };
    const listener = nativeShares.addListener('sharePending', () => void pull()).catch(() => undefined);
    document.addEventListener('visibilitychange', foreground);
    void pull();
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', foreground);
      void listener.then((handle) => handle?.remove());
    };
  }, [notify]);
  return null;
}
