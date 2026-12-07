/**
 * SettingsMenu — Settings with its own menu: "Find a setting", whose settings
 * these are, then the sections in groups. The chosen section fills the right.
 * The manager's and the executive's Settings both use it, so a section is one
 * entry in a list, never a second layout.
 */
import { useState, type ElementType, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { avatarStyle, initials } from '@/design/ui';
import './settings-menu.css';

export type SettingsSection = {
  key: string; group: string; label: string; icon: ElementType;
  /** Other words someone might search for this by. */
  find?: string;
  body: ReactNode;
};

export function SettingsMenu({ scope, sections }: { scope: { name: string; sub?: string }; sections: SettingsSection[] }) {
  const [at, setAt] = useState(sections[0]?.key);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const shown = sections.filter((s) => !needle || `${s.label} ${s.group} ${s.find || ''}`.toLowerCase().includes(needle));
  const groups = [...new Set(shown.map((s) => s.group))];
  const current = sections.find((s) => s.key === at) || sections[0];

  return (
    <div className="sm-wrap">
      <nav className="qx-card sm-nav" aria-label="Settings">
        <label className="sm-find">
          <Search />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a setting" aria-label="Find a setting"
            onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) setAt(shown[0].key); }} />
        </label>
        <div className="sm-eb">Settings For</div>
        <div className="sm-scope">
          <span className="qx-av" style={avatarStyle(scope.name)}>{initials(scope.name)}</span>
          <span><b>{scope.name}</b>{scope.sub ? <small>{scope.sub}</small> : null}</span>
        </div>
        {groups.map((g) => (
          <div key={g} className="sm-group">
            <div className="sm-eb">{g}</div>
            {shown.filter((s) => s.group === g).map((s) => (
              <button key={s.key} type="button" className={`sm-item${current?.key === s.key ? ' on' : ''}`}
                aria-current={current?.key === s.key ? 'page' : undefined} onClick={() => setAt(s.key)}>
                <s.icon />{s.label}
              </button>
            ))}
          </div>
        ))}
        {!shown.length ? <p className="sm-none">No setting matches “{q}”.</p> : null}
      </nav>
      <section className="qx-grid sm-body" key={current?.key}>{current?.body}</section>
    </div>
  );
}
