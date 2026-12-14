import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

// Which help view is open, kept in the URL (?topic=… or ?section=…) so the
// browser's Back button works and a single answer can be linked to.

function toTop() {
  // The app scrolls inside its own layout, not always the window.
  requestAnimationFrame(() => document.getElementById('help-top')?.scrollIntoView({ block: 'start' }));
}

export function useHelpNav() {
  const [params, setParams] = useSearchParams();

  const openTopic = useCallback((id) => { setParams({ topic: id }); toTop(); }, [setParams]);
  const openSection = useCallback((id) => { setParams({ section: id }); toTop(); }, [setParams]);
  const home = useCallback(() => { setParams({}); toTop(); }, [setParams]);

  return { topic: params.get('topic'), section: params.get('section'), openTopic, openSection, home };
}
