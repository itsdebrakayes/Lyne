/**
 * Lint rules that turn the owner's corrections into errors. Every message is
 * written to the agent reading it: what is wrong and what to do instead.
 * Run from the repo root: npm --prefix tools/checks run lint
 */
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

const TIMER_FIX =
  'Raw timers are banned in UI code. A timer that "waits a beat" hides a race and gets copied. ' +
  'If you are waiting for something (a render, a load, a paint, an animation, focus), wait for THAT: an effect on the state, onLoad, ' +
  'requestAnimationFrame, fonts.ready, an animation callback, autoFocus. If the delay is the feature (a clock, a countdown, ' +
  'a "Saved" flash, a request deadline), use the named helper in src/lib/timing.ts: useNow, useInterval, useTimeout, deadline, abortAfter, revokeSoon (afterNextPaint for "after the next frame").';

const timerBan = {
  'no-restricted-globals': ['error',
    { name: 'setTimeout', message: TIMER_FIX },
    { name: 'setInterval', message: TIMER_FIX },
    { name: 'requestIdleCallback', message: TIMER_FIX },
  ],
  'no-restricted-properties': ['error',
    ...['window', 'globalThis', 'global'].flatMap((object) => [
      { object, property: 'setTimeout', message: TIMER_FIX },
      { object, property: 'setInterval', message: TIMER_FIX },
    ]),
  ],
};

const shortDelay = {
  selector: "CallExpression[callee.name='useTimeout'] > Literal[value<500]",
  message: 'A delay under 500 ms is a timing patch, not a feature. Wait for the event you actually need (see src/lib/timing.ts header).',
};

/* 4 Dec 2026: a DATE column leaves the API as "YYYY-MM-DD" (apps/backend/src/db/pool.js).
   new Date("2026-12-03") is midnight UTC, the evening of the 2nd in Jamaica. */
const DATE_FIELDS = '/^(summary_date|visit_date|queue_date|session_date|assignment_date|holiday_date|starts_on|ends_on|target_date|next_date|first_date|last_date|guest_dob|certified_on|last_note_on|first_visit|last_visit|week_start)$/';
const DATE_ONLY_FIX =
  'This field is a calendar day, sent as "YYYY-MM-DD". new Date() reads that as midnight UTC, which in Jamaica is the evening before, ' +
  'so the label shows the wrong day. Use parseDateOnly() from src/lib/dates.ts, or build it from its parts: new Date(y, m - 1, d).';
const dateOnly = ['', 'ChainExpression > ', "CallExpression[callee.name='String'] > "].map((via) => ({
  selector: `NewExpression[callee.name='Date'] > ${via}MemberExpression[property.name=${DATE_FIELDS}]`,
  message: DATE_ONLY_FIX,
}));

/* 9 Dec 2026: React Native reads a transformOrigin string with /\d+(%|px)/, whole
   numbers only, so "35.45%" became "45454545454545%" and the kiosk's hand left the
   screen. */
const ORIGIN_FIX =
  'React Native reads a transformOrigin string as keywords and whole-number % or px only: "37.5%" is read as "5%", ' +
  'and a computed string can send the view off screen. Give the point in numbers instead: transformOrigin: [x, y, 0], in points.';
const originAsNumbers = [
  { selector: "Property[key.name='transformOrigin'][value.type=/^(TemplateLiteral|Identifier|BinaryExpression|CallExpression|ConditionalExpression)$/]", message: ORIGIN_FIX },
  { selector: "Property[key.name='transformOrigin'][value.type='Literal'][value.value=/\\d\\.\\d/]", message: ORIGIN_FIX },
];

/* 9 Dec 2026: every phone screen guessed its own bottom padding (40, 56, 140, 150,
   190), so screens with nothing over them ended in a band of empty canvas, and short
   screens stopped halfway down. The owner had to find and fix them one by one. */
const END_FIX =
  'A phone screen does not pad the end of its own scroll. Use <ScreenScroll over=...> from components/ScreenScroll.tsx: ' +
  'over="tabBar" on a tab screen, over="nothing" on a pushed screen, over={footer.height} with useFooterRoom() under a pinned bar. ' +
  'It ends the content at what really floats over it (Android buttons included) and stretches short content to the screen; ' +
  'give the part that should take the spare height flexGrow: 1.';
const screenEnds = [
  { selector: "JSXOpeningElement[name.name=/^(ScrollView|ScreenScroll|FlatList|SectionList)$/]:not(:has(JSXAttribute[name.name='horizontal'])) > JSXAttribute[name.name='contentContainerStyle'] Property[key.name=/^(paddingBottom|paddingVertical|padding)$/]", message: END_FIX },
  { selector: "Identifier[name='TAB_BAR_CLEARANCE']", message: END_FIX },
];

const FIT_FIX =
  'adjustsFontSizeToFit does nothing on the web: React Native Web ignores it and cuts the text with "…", which is how the '
  + "kiosk's web build (the one Lyne Station shows) lost the end of its titles. Use <FitText> from src/components/FitText.tsx, "
  + 'which shrinks to fit on iOS, Android and the web.';
const fitText = [{ selector: "JSXAttribute[name.name='adjustsFontSizeToFit']", message: FIT_FIX }];

const RAIL_FIX =
  'A row that scrolls sideways is <Rail> from components/Rail.tsx, not <ScrollView horizontal>. React Native gives every ' +
  'ScrollView flexGrow 1, so inside a screen that stretches to the phone a sideways row takes the spare height and opens a gap under it.';
const railOnly = [
  { selector: "JSXOpeningElement[name.name='ScrollView']:has(JSXAttribute[name.name='horizontal'])", message: RAIL_FIX },
];

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.test-build/**', '**/ios/**', '**/android/**'] },

  {
    files: ['apps/**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: { '@typescript-eslint': tseslint.plugin, 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      '@typescript-eslint/ban-ts-comment': ['error', {
        'ts-ignore': true, 'ts-nocheck': true, 'ts-expect-error': 'allow-with-description',
      }],
      /* A hook after an early return crashed the kiosk on the frame it signed out. */
      'react-hooks/rules-of-hooks': 'error',
    },
  },

  /* UI code: no raw timers. The one sanctioned home is src/lib/timing.ts. */
  {
    files: ['apps/admin-desktop/src/**/*.{ts,tsx}', 'apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['apps/*/src/lib/timing.ts'],
    rules: { ...timerBan, 'no-restricted-syntax': ['error', shortDelay, ...dateOnly] },
  },
  {
    files: ['apps/mobile/src/**/*.{ts,tsx}'],
    ignores: ['apps/*/src/lib/timing.ts', 'apps/mobile/src/components/Rail.tsx', 'apps/mobile/src/components/FitText.tsx'],
    rules: { 'no-restricted-syntax': ['error', shortDelay, ...dateOnly, ...originAsNumbers, ...railOnly, ...fitText] },
  },
  {
    files: ['apps/mobile/src/screens/**/*.tsx'],
    ignores: ['apps/mobile/src/screens/kiosk/**'],
    rules: { 'no-restricted-syntax': ['error', shortDelay, ...dateOnly, ...originAsNumbers, ...railOnly, ...screenEnds, ...fitText] },
  },

  /* Admin desktop: the window (src/) and the Electron main process (electron/) are two
     programs. They talk only through the preload bridge. */
  {
    files: ['apps/admin-desktop/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: 'electron', message: 'The window cannot use Electron directly. Expose what you need in electron/preload.js and call it through window.lyne.' }],
        patterns: [{ regex: '^(\\.\\./)+electron(/|$)', message: 'Window code must not import main-process code. Go through the preload bridge.' }],
      }],
    },
  },
  {
    files: ['apps/admin-desktop/electron/**/*.{js,cjs,mjs}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^(\\.\\./)+src(/|$)', message: 'Main-process code must not import window code. Pass data over IPC.' }] }],
    },
  },

  /* Apps never reach into each other's source. */
  {
    files: ['apps/mobile/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['**/admin-desktop/**', '**/backend/**', '**/website/**'], message: 'The mobile app cannot import another app. Copy the type, or call the API.' }] }],
    },
  },

  /* Backend: one service-role client, one key name; one database pool. */
  {
    files: ['apps/backend/src/**/*.js'],
    ignores: ['apps/backend/src/lib/supabaseAdmin.js', 'apps/backend/src/db/pool.js'],
    languageOptions: { sourceType: 'commonjs' },
    rules: {
      'no-restricted-syntax': ['error', {
        selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^SUPABASE_SERVICE/]",
        message: 'Use supabaseAdmin() from src/lib/supabaseAdmin.js. It reads SUPABASE_SERVICE_KEY (the name production passes) and returns null when unset, so answer 503 rather than crash or fall back to a placeholder.',
      }, {
        selector: "CallExpression[callee.name='require'] > Literal[value=/^mysql2(\\/promise)?$/]",
        message: 'Use the shared pool (src/db/pool.js). It seals and opens encrypted fields (src/lib/fieldCrypto.js); a connection of your own would store walk-in phone numbers in plain text.',
      }],
    },
  },
);
