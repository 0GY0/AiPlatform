import type { PageKey } from "../pages/registry";

const ICONS: Record<PageKey | "notifications", string[]> = {
  home: ["M3.5 10.5 12 3.5l8.5 7", "M5.5 9.5V20h13V9.5", "M9.5 20v-6h5v6"],
  favorites: ["M6.5 3.5h11v17L12 16.6 6.5 20.5z"],
  models: ["M4 20V11", "M10 20V4.5", "M16 20v-6", "M3 20h18"],
  quota: ["M3.5 7.5h17v12h-17z", "M3.5 7.5 6 4h12l2.5 3.5", "M15.5 13.5h3"],
  calendar: ["M4 5.5h16v15H4z", "M4 9.5h16", "M8 3.5v4", "M16 3.5v4"],
  launcher: [
    "M4 4h6v6H4z",
    "M14 4h6v6h-6z",
    "M4 14h6v6H4z",
    "M14 14h6v6h-6z",
  ],
  settings: [
    "M4 7.5h9",
    "M17 7.5h3",
    "M4 16.5h3",
    "M11 16.5h9",
    "M15 5.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
    "M9 14.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  ],
  notifications: [
    "M6.5 10a5.5 5.5 0 0 1 11 0c0 4.5 1.8 5.8 1.8 5.8H4.7S6.5 14.5 6.5 10z",
    "M10 19a2 2 0 0 0 4 0",
  ],
};

export default function NavIcon({
  name,
  className,
}: {
  name: PageKey | "notifications";
  className?: string;
}) {
  return (
    <svg
      className={className ? `nav-icon ${className}` : "nav-icon"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
