/** Line icons for the app's own chrome. Each is decoration beside a label, or sits in a button that carries its own aria-label. */
const PATHS = {
  stream: 'M4 6h16M4 12h10M4 18h13',
  atlas: 'M8 8l8 1M7 9l3 7M16 11l-4 5M8.5 7a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM20.5 9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM13.5 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  schedule: 'M6 5h12a2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2zM4 10h16M9 3v4M15 3v4',
  board: 'M5 4h3a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM12 4h3a1 1 0 011 1v8a1 1 0 01-1 1h-3a1 1 0 01-1-1V5a1 1 0 011-1zM19 4v7',
  me: 'M15.5 9a3.5 3.5 0 11-7 0 3.5 3.5 0 017 0zM5 20a7 7 0 0114 0',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M17 11a6 6 0 11-12 0 6 6 0 0112 0zM16 16l4 4',
  attach: 'M20 11l-8 8a5 5 0 01-7-7l8-8a3.5 3.5 0 015 5l-8 8a2 2 0 01-3-3l7-7',
  send: 'M12 19V5M6 11l6-6 6 6',
  out: 'M10 5H6a1 1 0 00-1 1v12a1 1 0 001 1h4M14 8l4 4-4 4M18 12H9',
  close: 'M6 6l12 12M18 6L6 18',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
