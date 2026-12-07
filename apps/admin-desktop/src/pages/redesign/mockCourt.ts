/**
 * Invented data for the dev-only redesign preview: one fictional court and its
 * courtrooms. Nothing here is real.
 */
export const COURT = 'Justice Row Courthouse';

export const ROOMS = [
  { key: 'c9', name: 'Court No. 9', clerk: 'Harvey Specter', judge: 'Justice S. Thistlewood', division: 'Criminal' },
  { key: 'c11', name: 'Court No. 11', clerk: 'Jessica Pearson', judge: 'Justice R. Calloway', division: 'Criminal' },
  { key: 'c18', name: 'Court No. 18', clerk: 'Kerry-Ann Dunmore', judge: 'Justice D. Ormsby', division: 'Civil' },
  { key: 'c20', name: 'Court No. 20', clerk: 'Jermaine Kilbride', judge: 'Justice P. Hartigan', division: 'Traffic' },
  { key: 'ch', name: 'Chambers', clerk: 'Sophia Everleigh', judge: 'Master K. Fenwick', division: 'Civil' },
  { key: 'vc', name: 'Video Conference', clerk: 'Louis Litt', judge: 'Justice A. Merriweather', division: 'Family' },
] as const;
