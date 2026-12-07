const PATHS = {
  Play: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M12 3v3.5",
  Tail: "M8 4h9a3 3 0 0 1 3 3v9 M4 8h10a2 2 0 0 1 2 2v10H6a2 2 0 0 1-2-2z",
  Live: "M3 17l5-6 4 3 6-8 3 3",
  Discuss: "M4 5h16v11H9l-5 4z",
  You: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0",
  Insights: "M4 20h16 M7 16v-5 M12 16V5 M17 16v-8",
  SoundOn: "M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6 M18.5 6.5a7.5 7.5 0 0 1 0 11",
  SoundOff: "M4 9v6h4l5 4V5L8 9z M16.5 9.5l5 5 M21.5 9.5l-5 5",
  Sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4L6 18 M18 6l1.4-1.4",
  Bell: "M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z M10 20a2 2 0 0 0 4 0",
  Trophy: "M8 4h8v5a4 4 0 0 1-8 0z M8 6H5v1a3 3 0 0 0 3 3 M16 6h3v1a3 3 0 0 1-3 3 M12 13v4 M8.5 20h7",
  Moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z",
  Close: "M6 6l12 12 M18 6L6 18",
  Back: "M15 5l-7 7 7 7",
  Chevron: "M6 9l6 6 6-6",
  Next: "M9 5l7 7-7 7",
  Check: "M5 12.5l4.5 4.5L19 7.5",
  Search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M16 16l4.5 4.5",
  Alert: "M12 4l9 16H3z M12 10v4 M12 17v.01",
  Info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5 M12 8v.01",
  Ask: "M4 5h16v11H9l-5 4z M10.2 9.2a1.9 1.9 0 1 1 2.6 1.8c-.6.3-.8.6-.8 1.2 M12 13.6v.01",
  Inbox: "M4 13l2-8h12l2 8v6H4z M4 13h5a3 3 0 0 0 6 0h5",
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "", size = 20 }: { name: IconName; className?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={`icon ${className}`}>
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
