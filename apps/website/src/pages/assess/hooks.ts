import * as React from 'react';
import faviconUrl from './assets/dk-favicon.svg';

/**
 * Makes the tab say DKS Technologies (title and icon), loads the DKS fonts, and
 * marks the page noindex. Everything is restored on unmount so client-side
 * navigation back to a Lyne page shows Lyne again.
 */
export function useAssessDocument(title: string) {
  React.useEffect(() => {
    const prevTitle = document.title;
    document.title = title;

    const touched: { el: Element; attr: string; prev: string | null }[] = [];
    const set = (el: Element | null, attr: string, value: string) => {
      if (!el) return;
      touched.push({ el, attr, prev: el.getAttribute(attr) });
      el.setAttribute(attr, value);
    };
    document.head.querySelectorAll('meta[name="robots"]').forEach((m) => set(m, 'content', 'noindex, nofollow, noarchive'));
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => set(m, 'content', '#0A0B0F'));
    document.head.querySelectorAll('link[rel="icon"]').forEach((l) => set(l, 'href', faviconUrl));
    document.head.querySelectorAll('link[rel="icon"]').forEach((l) => set(l, 'type', 'image/svg+xml'));

    const added: HTMLElement[] = [];
    if (!document.head.querySelector('meta[name="robots"]')) {
      const m = document.createElement('meta');
      m.name = 'robots';
      m.content = 'noindex, nofollow, noarchive';
      document.head.appendChild(m);
      added.push(m);
    }
    if (!document.getElementById('dkt-fonts')) {
      const l = document.createElement('link');
      l.id = 'dkt-fonts';
      l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Sora:wght@300;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap';
      document.head.appendChild(l);
      added.push(l);
    }
    return () => {
      document.title = prevTitle;
      for (const t of touched.reverse()) {
        if (t.prev === null) t.el.removeAttribute(t.attr);
        else t.el.setAttribute(t.attr, t.prev);
      }
      for (const el of added) el.remove();
    };
  }, [title]);
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(() => (typeof window !== 'undefined' ? window.matchMedia(query).matches : false));
  React.useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}
