/**
 * Lyne's mascot (dev-only preview). A queue ticket with a face: the notches on
 * its sides are a ticket's, the three dots on its front are people in line, and
 * the light on its antenna is the "you're next" signal. Drawn in the one QX
 * blue, so it sits in light and dark without new colours.
 */
export function LyneMascot({ size = 96, wave = false, title = 'Lyne' }: { size?: number; wave?: boolean; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={title} className={`rd-mascot${wave ? ' wave' : ''}`}>
      <defs>
        <linearGradient id="lm-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2E6FC7" />
          <stop offset="1" stopColor="#1B4B8F" />
        </linearGradient>
        <radialGradient id="lm-glow" cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#BFD6F7" />
          <stop offset="1" stopColor="#6FA0E6" stopOpacity="0" />
        </radialGradient>
        <mask id="lm-notch">
          <rect width="120" height="120" fill="#fff" />
          <circle cx="22" cy="72" r="7" fill="#000" />
          <circle cx="98" cy="72" r="7" fill="#000" />
        </mask>
      </defs>
      <ellipse cx="60" cy="112" rx="30" ry="4.5" fill="#12203A" opacity=".14" />
      <line x1="60" y1="24" x2="60" y2="12" stroke="#1B4B8F" strokeWidth="3" strokeLinecap="round" />
      <circle cx="60" cy="9" r="11" fill="url(#lm-glow)" className="rd-mascot-light" />
      <circle cx="60" cy="9" r="5" fill="#86A9DB" stroke="#1B4B8F" strokeWidth="2" />
      <rect x="44" y="98" width="10" height="11" rx="5" fill="#1B4B8F" />
      <rect x="66" y="98" width="10" height="11" rx="5" fill="#1B4B8F" />
      <g mask="url(#lm-notch)">
        <rect x="22" y="22" width="76" height="80" rx="24" fill="url(#lm-body)" />
      </g>
      <rect x="32" y="33" width="56" height="40" rx="17" fill="#F4F8FE" />
      <ellipse cx="50" cy="52" rx="4.6" ry="6.2" fill="#12203A" />
      <ellipse cx="70" cy="52" rx="4.6" ry="6.2" fill="#12203A" />
      <circle cx="51.6" cy="49.6" r="1.6" fill="#fff" />
      <circle cx="71.6" cy="49.6" r="1.6" fill="#fff" />
      <circle cx="41" cy="61" r="3.6" fill="#86A9DB" opacity=".55" />
      <circle cx="79" cy="61" r="3.6" fill="#86A9DB" opacity=".55" />
      <path d="M53 62 Q60 68.5 67 62" fill="none" stroke="#12203A" strokeWidth="2.8" strokeLinecap="round" />
      <circle cx="49" cy="86" r="3.2" fill="#F4F8FE" />
      <circle cx="60" cy="86" r="3.2" fill="#F4F8FE" opacity=".7" />
      <circle cx="71" cy="86" r="3.2" fill="#F4F8FE" opacity=".4" />
      <g className="rd-mascot-arm">
        <rect x="95" y="52" width="9" height="24" rx="4.5" fill="#1B4B8F" transform="rotate(-28 99.5 70)" />
      </g>
      <rect x="16" y="60" width="9" height="22" rx="4.5" fill="#1B4B8F" transform="rotate(14 20.5 64)" />
    </svg>
  );
}
