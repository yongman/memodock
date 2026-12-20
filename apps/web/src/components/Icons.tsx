import { ReactNode } from 'react';

export type IconName =
  | 'inbox'
  | 'library'
  | 'star'
  | 'star-filled'
  | 'archive'
  | 'reader'
  | 'collection'
  | 'tag'
  | 'spark'
  | 'discover'
  | 'review'
  | 'search'
  | 'ai'
  | 'settings'
  | 'plus'
  | 'arrow-up'
  | 'arrow-up-right'
  | 'close'
  | 'menu'
  | 'check'
  | 'chevron'
  | 'chevron-right'
  | 'sun'
  | 'moon'
  | 'monitor'
  | 'grid'
  | 'list'
  | 'note'
  | 'link'
  | 'clip'
  | 'image'
  | 'file'
  | 'paperclip'
  | 'mic'
  | 'stop'
  | 'edit'
  | 'trash'
  | 'share'
  | 'copy'
  | 'refresh'
  | 'lock'
  | 'shield'
  | 'clock'
  | 'history'
  | 'template'
  | 'eval'
  | 'keyboard'
  | 'logout'
  | 'sliders'
  | 'highlighter'
  | 'message';

const iconPaths: Record<IconName, ReactNode> = {
  inbox: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 13.5h4.3a1.5 1.5 0 0 1 1.35.85l.45.9a1.5 1.5 0 0 0 1.35.85h2.1a1.5 1.5 0 0 0 1.35-.85l.45-.9a1.5 1.5 0 0 1 1.35-.85h4.3" />
    </>
  ),
  library: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M8 8.5h8M8 12h8M8 15.5h5" />
    </>
  ),
  star: <path d="m12 3.4 2.55 5.18 5.72.83-4.14 4.03.98 5.7L12 16.45l-5.11 2.69.98-5.7-4.14-4.03 5.72-.83Z" />,
  'star-filled': (
    <path
      d="m12 3.4 2.55 5.18 5.72.83-4.14 4.03.98 5.7L12 16.45l-5.11 2.69.98-5.7-4.14-4.03 5.72-.83Z"
      fill="currentColor"
    />
  ),
  archive: (
    <>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1" />
      <path d="M5 8.5v9.5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5M9.5 13h5" />
    </>
  ),
  reader: (
    <>
      <path d="M4 5.5c2.5-.9 5-.6 8 1.2v12.2c-3-1.7-5.5-2-8-1.1z" />
      <path d="M20 5.5c-2.5-.9-5-.6-8 1.2v12.2c3-1.7 5.5-2 8-1.1z" />
    </>
  ),
  collection: (
    <>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </>
  ),
  tag: (
    <>
      <path d="M4.5 10.5V5.5a1 1 0 0 1 1-1h5l8.8 8.8a1.4 1.4 0 0 1 0 2l-4 4a1.4 1.4 0 0 1-2 0z" />
      <circle cx="8.5" cy="8.5" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  spark: (
    <>
      <path d="m12 3 1.45 5.55L19 10l-5.55 1.45L12 17l-1.45-5.55L5 10l5.55-1.45z" />
      <path d="m18.5 15.5.6 2.1 2.1.6-2.1.6-.6 2.1-.6-2.1-2.1-.6 2.1-.6z" />
    </>
  ),
  discover: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9z" />
    </>
  ),
  review: (
    <>
      <path d="M8 7h11M8 12h11M8 17h7" />
      <path d="m4 7 1 1 2-2M4 12l1 1 2-2M4 17l1 1 2-2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.8" />
      <path d="m16.2 16.2 4.3 4.3" />
    </>
  ),
  ai: (
    <>
      <path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6.2 6.2l1.8 1.8M16 16l1.8 1.8M17.8 6.2 16 8M8 16l-1.8 1.8" />
      <circle cx="12" cy="12" r="3.4" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06-1.8 1.8-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V20h-2.5v-.1a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06-1.8-1.8.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H4v-2.5h.1a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06 1.8-1.8.06.06a1.65 1.65 0 0 0 1.82.33 1.65 1.65 0 0 0 1-1.51V4h2.5v.1a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06 1.8 1.8-.06.06a1.65 1.65 0 0 0-.33 1.82 1.65 1.65 0 0 0 1.51 1H20v2.5h-.1a1.65 1.65 0 0 0-1.5 1z" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  'arrow-up': <path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" />,
  'arrow-up-right': <path d="M7 17 17 7M9 7h8v8" />,
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  check: <path d="m5 12.5 4.2 4.2L19 7" />,
  chevron: <path d="m7 10 5 5 5-5" />,
  'chevron-right': <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M3 12h2M19 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </>
  ),
  moon: <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z" />,
  monitor: (
    <>
      <rect x="3.5" y="4.5" width="17" height="12" rx="2" />
      <path d="M8.5 20h7M12 16.5V20" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  list: <path d="M4.5 7h15M4.5 12h15M4.5 17h15" />,
  note: (
    <>
      <path d="M6 4h9l4 4v11.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-14A1.5 1.5 0 0 1 6 4z" />
      <path d="M14.5 4v4.5H19M8.5 12h7M8.5 15.5h5" />
    </>
  ),
  link: (
    <>
      <path d="M10.5 13.5a4 4 0 0 0 5.66 0l2.12-2.12a4 4 0 0 0-5.66-5.66l-1.2 1.2" />
      <path d="M13.5 10.5a4 4 0 0 0-5.66 0l-2.12 2.12a4 4 0 1 0 5.66 5.66l1.2-1.2" />
    </>
  ),
  clip: (
    <>
      <rect x="5" y="4" width="14" height="16" rx="2" />
      <path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="9.5" r="1.4" />
      <path d="m20.5 15.5-4.5-4.5-6.5 6.5" />
    </>
  ),
  file: (
    <>
      <path d="M6.5 4h7.5l4 4v11.5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 19.5v-14A1.5 1.5 0 0 1 6.5 4z" />
      <path d="M14 4v4.5h4.5" />
    </>
  ),
  paperclip: <path d="m18.5 11.2-7.4 7.4a4.2 4.2 0 0 1-6-6l8.2-8.2a2.8 2.8 0 0 1 4 4L9.1 16.6a1.4 1.4 0 0 1-2-2l7.4-7.4" />,
  mic: (
    <>
      <rect x="9" y="3.5" width="6" height="10.5" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" />
    </>
  ),
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none" />,
  edit: (
    <>
      <path d="m14.8 5.2 4 4-9.8 9.8H5v-4z" />
      <path d="m12.8 7.2 4 4" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.9 12a1.8 1.8 0 0 0 1.8 1.6h5.6a1.8 1.8 0 0 0 1.8-1.6l.9-12" />
    </>
  ),
  share: (
    <>
      <circle cx="17.5" cy="5.5" r="2.2" />
      <circle cx="6.5" cy="12" r="2.2" />
      <circle cx="17.5" cy="18.5" r="2.2" />
      <path d="m8.4 13.1 7.2 4.3M15.6 6.6 8.4 10.9" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </>
  ),
  shield: <path d="M12 3.5 5 6.5v5.3c0 4.5 3 7.7 7 8.9 4-1.2 7-4.4 7-8.9V6.5z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3.2 2" />
    </>
  ),
  history: (
    <>
      <path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.7" />
      <path d="M4 4.5v4.2h4.2M12 8v4.2l2.8 1.6" />
    </>
  ),
  template: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path d="M3.5 9.5h17M9.5 9.5v10" />
    </>
  ),
  eval: (
    <>
      <path d="M4.5 19.5h15" />
      <rect x="6.5" y="11" width="3" height="6" rx=".8" />
      <rect x="11" y="7" width="3" height="10" rx=".8" />
      <rect x="15.5" y="9.5" width="3" height="7.5" rx=".8" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2" />
      <path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M7.5 14h9" />
    </>
  ),
  logout: (
    <>
      <path d="M10 19H5.5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2H10" />
      <path d="m15 16 4-4-4-4M19 12H9.5" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h16M4 12h16M4 17h16" />
      <circle cx="9" cy="7" r="1.8" fill="var(--surface)" />
      <circle cx="15" cy="12" r="1.8" fill="var(--surface)" />
      <circle cx="10.5" cy="17" r="1.8" fill="var(--surface)" />
    </>
  ),
  highlighter: (
    <>
      <path d="m9 15-4 4h4.5l9.5-9.5-4.5-4.5L5 14.5" />
      <path d="m13 6.5 4.5 4.5" />
    </>
  ),
  message: (
    <>
      <path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-4.5 3.5z" />
    </>
  )
};

export function Icon({ name, size = 16, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {iconPaths[name]}
    </svg>
  );
}

export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      className="brand-logo-svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="8.5" fill="var(--accent)" />
      <path
        d="M8.5 9.5A1.5 1.5 0 0 1 10 8h12a1.5 1.5 0 0 1 1.5 1.5v14.1a.6.6 0 0 1-.97.47L16 19.2l-6.53 4.87a.6.6 0 0 1-.97-.47V9.5Z"
        fill="rgba(255,255,255,0.16)"
        stroke="#FFFFFF"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M12.5 13h7M12.5 16h4.5" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function itemTypeIcon(type: string): IconName {
  switch (type) {
    case 'link': return 'link';
    case 'clip': return 'clip';
    case 'image': return 'image';
    case 'file': return 'file';
    default: return 'note';
  }
}
