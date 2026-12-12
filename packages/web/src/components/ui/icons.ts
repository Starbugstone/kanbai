/**
 * Stroke icons on a 24×24 grid, ported from v1 (`legacy/symfony:frontend/src/components/ui/AppIcon.vue`).
 * The icons of teams, developers and invitations are gone with those features.
 */
export const ICON_PATHS = {
  backlog: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4 6h1', 'M4 12h1', 'M4 18h1'],
  kanban: ['M4 5h4v14H4z', 'M10 5h4v9h-4z', 'M16 5h4v12h-4z'],
  sprints: ['M12 8v4l3 2', 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18'],
  projects: ['M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z'],
  types: [
    'M7 7h.01',
    'M3 5v5.6a2 2 0 0 0 .6 1.4l8.4 8.4a2 2 0 0 0 2.8 0l5.6-5.6a2 2 0 0 0 0-2.8L12 3.6A2 2 0 0 0 10.6 3H5a2 2 0 0 0-2 2',
  ],
  settings: [
    'M4 6h8',
    'M16 6h4',
    'M4 12h2',
    'M10 12h10',
    'M4 18h11',
    'M19 18h1',
    'M14 4v4',
    'M8 10v4',
    'M17 16v4',
  ],
  logout: [
    'M14 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2',
    'M9 12h12',
    'M18 9l3 3l-3 3',
  ],
  plus: ['M12 5v14', 'M5 12h14'],
  attach: [
    'M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3l6.5-6.5a3 3 0 0 0-6-6l-6.5 6.5a4.5 4.5 0 0 0 9 9l6.5-6.5',
  ],
  dots: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  lock: ['M6 11h12v9H6z', 'M8 11V7a4 4 0 1 1 8 0v4'],
  check: ['M5 12l5 5L20 7'],
  chevron: ['M6 9l6 6l6-6'],
  poker: [
    'M10 5h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
    'M14.5 9.5 17 13l-2.5 3.5L12 13Z',
    'M5 18 2 6a2 2 0 0 1 1.5-2.4L11 2',
  ],
  meeting: ['M3 4h18', 'M4 4v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V4', 'M12 15v4', 'M9 21l3-2l3 2'],
  grip: ['M9 5h.01', 'M9 12h.01', 'M9 19h.01', 'M15 5h.01', 'M15 12h.01', 'M15 19h.01'],
  layout: ['M4 5h4v14H4z', 'M10 5h4v9h-4z', 'M16 5h4v12h-4z'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  archive: ['M3 4h18v4H3z', 'M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8', 'M10 12h4'],
  restore: ['M3 12a9 9 0 1 0 3-6.7', 'M3 4v5h5'],
  play: ['M7 5l12 7l-12 7z'],
  pause: ['M8 5v14', 'M16 5v14'],
  trash: [
    'M4 7h16',
    'M10 11v6',
    'M14 11v6',
    'M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12',
    'M9 7V4h6v3',
  ],
  // New in v2.
  refresh: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v5h-5'],
  alert: [
    'M12 9v4',
    'M12 17h.01',
    'M10.3 4.2L2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0',
  ],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  arrowUp: ['M12 19V5', 'M6 11l6-6l6 6'],
  arrowDown: ['M12 5v14', 'M6 13l6 6l6-6'],
  markdown: ['M3 6h18v12H3z', 'M7 15V9l2 2l2-2v6', 'M15 9v6', 'M13 13l2 2l2-2'],
  copy: [
    'M8 10a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2z',
    'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2',
  ],
  external: [
    'M12 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
    'M11 13l9-9',
    'M15 4h5v5',
  ],
  github: [
    'M9 19c-4.3 1.4-4.3-2.5-6-3',
    'M15 21v-3.5c0-1 .1-1.4-.5-2c2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2a4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6c-.6.6-.6 1.2-.5 2V21',
  ],
  gitlab: ['M21 14l-9 7l-9-7l3-11l3 7h6l3-7z'],
  review: [
    'M6 3a3 3 0 1 0 0 6a3 3 0 0 0 0-6',
    'M6 15a3 3 0 1 0 0 6a3 3 0 0 0 0-6',
    'M18 15a3 3 0 1 0 0 6a3 3 0 0 0 0-6',
    'M6 9v6',
    'M18 15V9a3 3 0 0 0-3-3h-4',
    'M13 4l-2 2l2 2',
  ],
} as const;

export type IconName = keyof typeof ICON_PATHS;
