/**
 * RedesignPreview — DEV-ONLY: the screens drawn from the owner's reference
 * designs, for approval before any is built. Registered only when
 * import.meta.env.DEV is true. Every name and number is invented.
 *
 * History, the Matters watch list, Targets and Settings are in the sidebar;
 * Ask Lyne opens over any of them; the setup wizard opens from the card at the
 * bottom of the sidebar. Clerk Assignment is live in the app and at /board-preview.
 */
import { useState } from 'react';
import { BarChart3, Eye, History, MapPin, MessageCircle, Settings, Target, Wand2 } from 'lucide-react';
import { Head, Shell, type QxNav } from '@/design/ui';
import { AskLyne } from './AskLyne';
import { HistoryMock } from './HistoryMock';
import { LyneMascot } from './LyneMascot';
import { SettingsMock } from './SettingsMock';
import { SetupWizard } from './SetupWizard';
import { TargetsMock } from './TargetsMock';
import { WatchListMock } from './WatchListMock';
import './redesign.css';

const NAV: QxNav[] = [
  { key: 'history', label: 'History', icon: History, group: 'Main' },
  { key: 'matters', label: 'Matters', icon: Eye, group: 'Main' },
  { key: 'targets', label: 'Targets', icon: Target, group: 'Analyse' },
  { key: 'stats', label: 'Statistics', icon: BarChart3, group: 'Analyse' },
  { key: 'settings', label: 'Settings', icon: Settings, group: 'Account' },
];
const HEAD: Record<string, [string, string]> = {
  history: ['History', 'Every matter your courtrooms dealt with this week, day by day'],
  matters: ['Matters', 'Watch lists of matters that keep coming back'],
  targets: ['Targets', 'Where the court stands against the Judiciary\'s targets, and what is in the way'],
  stats: ['Statistics', 'Unchanged in this preview'],
  settings: ['Settings', 'This court\'s courtrooms, screens, people and connections'],
};

export default function RedesignPreview() {
  const [screen, setScreen] = useState('history');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [asking, setAsking] = useState(false);
  const [wizard, setWizard] = useState(false);
  const [find, setFind] = useState('');
  const [title, sub] = HEAD[screen];

  if (wizard) return <div className="qx" data-theme={theme}><SetupWizard onClose={() => setWizard(false)} /></div>;

  return (
    <>
      <Shell brand="Lyne" brandSub="Pearson Specter" nav={NAV} active={screen} onNav={(k) => setScreen(k === 'stats' ? screen : k)}
        search={{ value: find, onChange: setFind, placeholder: 'Search matters, courtrooms, clerks…' }}
        theme={theme} onTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        account={{ name: 'Rachel Zane', role: 'Court Administrator' }}
        context={<><MapPin size={13} /><span>Justice Row Courthouse</span><b>· 6 Courtrooms</b></>}
        railCard={(
          <div className="qx-railcard rd-railcard">
            <LyneMascot size={58} />
            <b>Ask Lyne</b>
            <p>Questions about today's lists, in plain words.</p>
            <button type="button" onClick={() => setAsking(true)}><MessageCircle size={13} />Ask Lyne</button>
            <button type="button" className="rd-railghost" onClick={() => setWizard(true)}><Wand2 size={13} />Set Up A Court</button>
          </div>
        )}
        head={<Head title={title} sub={sub} live="Preview" right={screen !== 'settings'
          ? <button type="button" className="qx-btn ghost" onClick={() => setAsking(true)}><MessageCircle />Ask Lyne</button> : undefined} />}>
        {screen === 'history' ? <HistoryMock />
          : screen === 'matters' ? <WatchListMock onBack={() => setScreen('history')} />
            : screen === 'targets' ? <TargetsMock onAsk={() => setAsking(true)} />
              : <SettingsMock />}
      </Shell>
      {asking ? <div className="qx rd-overlay" data-theme={theme}><AskLyne onClose={() => setAsking(false)} /></div> : null}
    </>
  );
}
