import React from 'react';

/** Ícones de traço simples (SVG próprio, sem dependências). */
const PATHS = {
  play: <path d="M7 4l13 8-13 8z" />,
  layers: (
    <>
      <path d="M12 3l9 5-9 5-9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  phone: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M11 18h2" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
    </>
  ),
  usb: (
    <>
      <path d="M12 2v14" />
      <path d="M9 5l3-3 3 3" />
      <path d="M12 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />
      <path d="M7 9v3l5 3M17 8v2l-5 3" />
    </>
  ),
  home: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  check: <path d="M4 12l5 5L20 6" />,
  pause: <path d="M8 5v14M16 5v14" />,
  queue: <path d="M4 6h16M4 12h16M4 18h10" />,
  alert: (
    <>
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.5" />
    </>
  ),
  wifi: (
    <>
      <path d="M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0" />
      <circle cx="12" cy="20" r="1" />
    </>
  ),
  spark: <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
  log: <path d="M5 4h14v16H5zM9 8h6M9 12h6M9 16h4" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" />
    </>
  )
} as const;

export type IconName = keyof typeof PATHS;

export const Icon: React.FC<{ name: IconName; size?: number }> = ({ name, size = 17 }) => (
  <svg className="ic" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    {PATHS[name]}
  </svg>
);
