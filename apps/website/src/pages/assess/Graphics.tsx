import type { RunView } from './api';

const C = {
  text: '#eceef5',
  text2: '#b4b7c9',
  text3: '#8c90a6',
  line: 'rgba(255,255,255,0.14)',
  dusk: '#8f9cff',
  coral: '#ff6b7d',
  orchid: '#f07ab4',
  pass: '#3ddc97',
};

/**
 * Level 1 incident, drawn from the synthetic trace: what each party saw, in
 * order. It restates the evidence; it does not explain the cause.
 */
export function IncidentDiagram() {
  const X = { app: 128, gw: 262, db: 392 };
  const lanes: [keyof typeof X, string][] = [['app', 'Customer app'], ['gw', 'Gateway'], ['db', 'Ticket store']];
  type Msg = { y: number; at?: string; from: keyof typeof X; to: keyof typeof X; label: string; tone: 'dusk' | 'coral' | 'text'; lost?: boolean };
  const msgs: Msg[] = [
    { y: 86, at: '10:00:00', from: 'app', to: 'gw', label: 'send R17', tone: 'dusk' },
    { y: 120, at: '10:00:01', from: 'gw', to: 'db', label: 'insert R17', tone: 'text' },
    { y: 156, at: '10:00:02', from: 'gw', to: 'app', label: 'confirmation lost', tone: 'coral', lost: true },
    { y: 230, at: '10:01:02', from: 'app', to: 'gw', label: 'retry R17', tone: 'dusk' },
    { y: 264, from: 'gw', to: 'db', label: 'insert R17', tone: 'text' },
    { y: 314, at: '10:02:00', from: 'app', to: 'gw', label: 'send R18, same text', tone: 'dusk' },
    { y: 348, from: 'gw', to: 'db', label: 'insert R18', tone: 'text' },
  ];
  const stored: { y: number; id: string; color: string }[] = [
    { y: 120, id: 'T401', color: C.pass },
    { y: 264, id: 'T402', color: C.orchid },
    { y: 348, id: 'T403', color: C.dusk },
  ];
  const color = (tone: Msg['tone']) => (tone === 'dusk' ? C.dusk : tone === 'coral' ? C.coral : C.text2);

  return (
    <figure className="m-0">
      <svg viewBox="0 0 440 372" className="w-full h-auto" role="img" aria-labelledby="dkt-incident-title dkt-incident-desc">
        <title id="dkt-incident-title">Level 1 incident sequence</title>
        <desc id="dkt-incident-desc">
          At 10:00:00 the app sends R17. At 10:00:01 the gateway inserts ticket T401. At 10:00:02 the confirmation back to the app is lost. At 10:01:02 the app retries R17 and the gateway inserts T402. At 10:02:00 the app sends R18 with the same wording and the gateway inserts T403.
        </desc>
        <defs>
          {(['dusk', 'coral', 'text'] as const).map((tone) => (
            <marker key={tone} id={`dkt-arrow-${tone}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill={color(tone)} />
            </marker>
          ))}
        </defs>

        {lanes.map(([k, name]) => (
          <g key={k}>
            <rect x={X[k] - 52} y={10} width={104} height={32} rx={9} fill="rgba(255,255,255,0.05)" stroke={C.line} />
            <text x={X[k]} y={31} textAnchor="middle" fontSize="13" fontWeight="600" fill={C.text}>{name}</text>
            <line x1={X[k]} y1={46} x2={X[k]} y2={364} stroke={C.line} strokeDasharray="3 5" />
          </g>
        ))}

        {msgs.map((m, i) => {
          const dir = X[m.to] > X[m.from] ? 1 : -1;
          const x1 = X[m.from] + dir * 4;
          const x2 = X[m.to] - dir * (m.to === 'db' ? 30 : 6);
          const mid = (X[m.from] + X[m.to]) / 2;
          const c = color(m.tone);
          return (
            <g key={i}>
              {m.at ? <text x={4} y={m.y + 4} fontSize="11.5" fill={C.text3} fontFamily="JetBrains Mono, monospace">{m.at}</text> : null}
              <line x1={x1} y1={m.y} x2={m.lost ? mid + 14 : x2} y2={m.y} stroke={c} strokeWidth="1.8" strokeDasharray={m.lost ? '5 4' : undefined} markerEnd={m.lost ? undefined : `url(#dkt-arrow-${m.tone})`} />
              <text x={m.to === 'db' || m.from === 'db' ? (X.gw + X.db - 30) / 2 : mid} y={m.y - 8} textAnchor="middle" fontSize="12.5" fill={c} fontWeight="500">{m.label}</text>
              {m.lost ? <path d={`M${mid + 2} ${m.y - 6}l12 12M${mid + 14} ${m.y - 6}l-12 12`} stroke={C.coral} strokeWidth="2.4" strokeLinecap="round" /> : null}
            </g>
          );
        })}

        <text x={X.app} y={196} textAnchor="middle" fontSize="12" fill={C.text3} fontStyle="italic">times out, taps Send again</text>

        {stored.map((s) => (
          <g key={s.id}>
            <rect x={X.db - 28} y={s.y - 12} width={56} height={24} rx={7} fill="#12131b" stroke={s.color} strokeWidth="1.6" />
            <text x={X.db} y={s.y + 4.5} textAnchor="middle" fontSize="12.5" fontWeight="700" fill={s.color} fontFamily="JetBrains Mono, monospace">{s.id}</text>
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 text-[12px] text-[color:var(--dk-text-3)]">
        Drawn from the synthetic runtime trace. Every call returned successfully, so service health stayed green.
      </figcaption>
    </figure>
  );
}

function probesFrom(run: RunView | undefined, id: string) {
  const c = run?.checks.find((x) => x.id === id);
  return c?.probes ?? null;
}

/**
 * Level 2 runtime comparison: probes for a late lookup at two log sizes, on a
 * log scale so 2 and 2,048 both read clearly.
 */
export function RuntimeComparison({ run }: { run?: RunView }) {
  const L = 84;
  const R = 372;
  const max = 12; // log2(4096)
  const sx = (v: number) => L + (Math.log2(Math.max(1, v)) / max) * (R - L);
  const ticks = [1, 4, 16, 64, 256, 1024, 4096];
  const groups = [
    { n: 256, id: 'l2_lookup_256', y: 22 },
    { n: 2048, id: 'l2_lookup_2048', y: 128 },
  ];
  const yours = groups.map((g) => probesFrom(run, g.id));
  const label = groups
    .map((g, i) => `${g.n.toLocaleString('en-US')} records: starter ${g.n.toLocaleString('en-US')} probes, target at most 2, your last run ${yours[i]?.late ?? 'not run yet'}`)
    .join('. ');

  return (
    <figure className="m-0">
      <svg viewBox="0 0 440 252" className="w-full h-auto" role="img" aria-label={`Late lookup probes. ${label}.`}>
        <defs>
          <linearGradient id="dkt-sunset-bar" x1="0" x2="1">
            <stop offset="0" stopColor="#4a5be0" />
            <stop offset="0.5" stopColor="#d23c84" />
            <stop offset="1" stopColor="#ff8a6b" />
          </linearGradient>
        </defs>
        {ticks.map((tk) => (
          <g key={tk}>
            <line x1={sx(tk)} y1={30} x2={sx(tk)} y2={222} stroke="rgba(255,255,255,0.06)" />
            <text x={sx(tk)} y={240} textAnchor="middle" fontSize="11.5" fill={C.text3} fontFamily="JetBrains Mono, monospace">
              {tk >= 1024 ? `${tk / 1024}K` : tk}
            </text>
          </g>
        ))}
        {groups.map((g, gi) => {
          const mine = yours[gi];
          const rows = [
            { name: 'Starter', v: g.n as number | null, fill: 'rgba(255,107,125,0.6)', text: g.n.toLocaleString('en-US'), target: false },
            { name: 'Target', v: 2 as number | null, fill: 'none', text: '≤ 2', target: true },
            { name: 'You', v: mine?.late ?? null, fill: mine && (mine.late ?? 99) <= 2 ? C.pass : 'url(#dkt-sunset-bar)', text: mine?.late === null || mine?.late === undefined ? 'run the tests' : mine.late.toLocaleString('en-US'), target: false },
          ];
          return (
            <g key={g.n}>
              <text x={0} y={g.y} fontSize="13" fontWeight="600" fill={C.text}>
                {g.n.toLocaleString('en-US')} records <tspan fill={C.text3} fontWeight="400">· late lookup</tspan>
              </text>
              {rows.map((r, ri) => {
                const y = g.y + 12 + ri * 24;
                const w = r.v === null ? 0 : Math.max(4, sx(r.v) - L);
                return (
                  <g key={r.name}>
                    <text x={L - 10} y={y + 12.5} textAnchor="end" fontSize="12.5" fill={C.text2}>{r.name}</text>
                    {r.target ? (
                      <rect x={L} y={y + 1} width={w + 2} height={16} rx={4} fill="rgba(61,220,151,0.14)" stroke={C.pass} strokeDasharray="3 3" />
                    ) : r.v === null ? (
                      <rect x={L} y={y + 1} width={R - L} height={16} rx={4} fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.1)" strokeDasharray="2 4" />
                    ) : (
                      <rect x={L} y={y + 1} width={w} height={16} rx={4} fill={r.fill} />
                    )}
                    <text x={r.v === null ? L + 10 : L + w + (r.target ? 10 : 8)} y={y + 13.5} fontSize="12.5" fontWeight="600" fill={r.v === null ? C.text3 : r.target ? C.pass : C.text} fontFamily="JetBrains Mono, monospace">
                      {r.text}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-[12px] text-[color:var(--dk-text-3)]">
        Probes per lookup, log scale.{' '}
        {yours.some(Boolean)
          ? `Your last run, missing-request lookup: ${groups.map((g, i) => `${(yours[i]?.missing ?? '—').toLocaleString()} at ${g.n.toLocaleString('en-US')}`).join(', ')} probes.`
          : 'Counts come from the simulator, so they are identical on every machine. Run the tests to plot yours.'}
      </figcaption>
    </figure>
  );
}
