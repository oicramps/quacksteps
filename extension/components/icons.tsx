import type { ReactNode } from 'react';

// 16px line icons matching the design files: 1.5px strokes, round caps.
function Icon({ size = 16, children, className }: { size?: number; children: ReactNode; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}

type P = { size?: number; className?: string };

export const ChevronDown = (p: P) => (
  <Icon {...p}>
    <path d="M4.5 6.5L8 10l3.5-3.5" />
  </Icon>
);
export const ChevronRight = (p: P) => (
  <Icon {...p}>
    <path d="M6.5 4.5L10 8l-3.5 3.5" />
  </Icon>
);
export const Check = (p: P) => (
  <Icon {...p}>
    <path d="M3.5 8.5l3 3 6-7" />
  </Icon>
);
export const Circle = (p: P) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="5.25" />
  </Icon>
);
export const Spinner = ({ size = 16, className = '' }: P) => (
  <Icon size={size} className={`spinner ${className}`}>
    <path d="M8 2.75A5.25 5.25 0 1 1 2.75 8" />
  </Icon>
);
export const Search = (p: P) => (
  <Icon {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="M10.25 10.25L13.5 13.5" />
  </Icon>
);
export const FileIcon = (p: P) => (
  <Icon {...p}>
    <path d="M4 1.75h5l3 3v9.5H4z" />
    <path d="M9 1.75v3h3" />
  </Icon>
);
export const Terminal = (p: P) => (
  <Icon {...p}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
    <path d="M4.5 6.5L6.5 8l-2 1.5M8 10h3" />
  </Icon>
);
export const CopyIcon = (p: P) => (
  <Icon {...p}>
    <rect x="5.25" y="5.25" width="8" height="8" rx="1.5" />
    <path d="M10.75 5.25V3.5a.75.75 0 0 0-.75-.75H3.5a.75.75 0 0 0-.75.75V10c0 .41.34.75.75.75h1.75" />
  </Icon>
);
export const Retry = (p: P) => (
  <Icon {...p}>
    <path d="M13 8a5 5 0 1 1-1.46-3.54" />
    <path d="M13 2.75v2.5h-2.5" />
  </Icon>
);
export const ArrowUp = (p: P) => (
  <Icon {...p}>
    <path d="M8 13V3.5M4 7.5l4-4 4 4" />
  </Icon>
);
export const StopSquare = ({ size = 10 }: P) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 10 10">
    <rect width="10" height="10" rx="1.5" fill="currentColor" />
  </svg>
);
export const Warning = (p: P) => (
  <Icon {...p}>
    <path d="M8 2l6.5 11.5h-13z" />
    <path d="M8 6.5v3M8 11.5v.5" />
  </Icon>
);

export const Close = (p: P) => (
  <Icon {...p}>
    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
  </Icon>
);
export const CollapsePanel = (p: P) => (
  <Icon {...p}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M10 2.5v11M5.5 6.5L7 8l-1.5 1.5" />
  </Icon>
);
export const Plus = (p: P) => (
  <Icon {...p}>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
);
/** A cog with teeth, drawn on a 24 grid and scaled down, so it doesn't read as a sun (theme). */
export const Gear = (p: P) => (
  <Icon {...p}>
    <g transform="scale(0.6667)" strokeWidth="2.25">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </g>
  </Icon>
);
export const Folder = (p: P) => (
  <Icon {...p}>
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.5 1.5h4.9A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
  </Icon>
);
export const ExternalLink = (p: P) => (
  <Icon {...p}>
    <path d="M9.5 3.5h3v3M12.5 3.5L7.5 8.5M11 9.5V12a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V5.5A.5.5 0 0 1 4 5h2.5" />
  </Icon>
);
export const Files = (p: P) => (
  <Icon {...p}>
    <path d="M5.5 2.5h4l3 3v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" />
    <path d="M9.5 2.5v3h3M2.5 5v8a1 1 0 0 0 1 1h6" />
  </Icon>
);
export const ImageIcon = (p: P) => (
  <Icon {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M2.5 11.5l3.5-3.5 2.5 2.5 2-2 3 3" />
  </Icon>
);
export const Pen = (p: P) => (
  <Icon {...p}>
    <path d="M10.75 2.75l2.5 2.5-7.5 7.5H3.25v-2.5z" />
    <path d="M9 4.5l2.5 2.5" />
  </Icon>
);

export const Robot = (p: P) => (
  <Icon {...p}>
    <rect x="2.75" y="5.5" width="10.5" height="7.75" rx="2" />
    <path d="M8 5.5V2.75M6 8.75v1M10 8.75v1" />
  </Icon>
);
/** PRs that build on each other. */
export const Commit = (p: P) => (
  <Icon {...p}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M1.5 8h3.75M10.75 8h3.75" />
  </Icon>
);
export const Stack = (p: P) => (
  <Icon {...p}>
    <path d="M8 2.5l5.5 2.75L8 8 2.5 5.25zM2.5 8.25L8 11l5.5-2.75M2.5 11L8 13.75 13.5 11" />
  </Icon>
);
/** Saves something onto this computer. */
export const Download = (p: P) => (
  <Icon {...p}>
    <path d="M8 2.5V10M4.75 7L8 10.25 11.25 7M3 13.25h10" />
  </Icon>
);
