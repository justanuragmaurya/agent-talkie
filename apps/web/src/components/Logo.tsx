/** Talkie's mark: a walkie-talkie, drawn in the same stroke style as Lucide icons. */
export function TalkieIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M9 7V2" />
      <rect x="6" y="7" width="12" height="15" rx="3" />
      <rect x="9" y="10" width="6" height="3.5" rx="1" />
      <path d="M9.5 17h5M9.5 19.5h5" />
      <path d="M4 11v3" />
    </svg>
  );
}

export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <span
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center rounded-lg bg-foreground text-background"
    >
      <TalkieIcon className="size-[70%]" />
    </span>
  );
}
