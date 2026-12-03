/**
 * RedesignPreview — DEV-ONLY: screens drawn from the owner's reference designs,
 * for approval before they are built. Registered only when import.meta.env.DEV
 * is true. Every name and number is invented.
 *
 * Only Targets waits here now. History, the Matters watch lists, Settings, Ask
 * Lyne and the setup wizard are built into the app; Clerk Assignment is live
 * and at /board-preview.
 */
import { useState } from 'react';
import { MapPin, MessageCircle, Target } from 'lucide-react';
import { Head, Note, Shell, type QxNav } from '@/design/ui';
import { COURT, ROOMS } from './mockCourt';
import { TargetsMock } from './TargetsMock';
import './redesign.css';

const NAV: QxNav[] = [
  { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
];

export default function RedesignPreview() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [asked, setAsked] = useState(false);

  return (
    <Shell brand="Lyne" brandSub="Pearson Specter" nav={NAV} active="targets" onNav={() => undefined}
      theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      account={{ name: 'Rachel Zane', role: 'Court Administrator' }}
      context={<><MapPin size={13} /><span>{COURT}</span><b>· {ROOMS.length} Courtrooms</b></>}
      head={<Head title="Targets" sub="Where the court stands against the Judiciary's targets, and what is in the way" live="Preview" />}>
      {asked ? <Note icon={MessageCircle} title="Ask Lyne Is Built" body="In the app it opens from the sidebar card and the page head on every court screen, and answers from the court's own data." /> : null}
      <TargetsMock onAsk={() => setAsked(true)} />
    </Shell>
  );
}
