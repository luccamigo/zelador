export function Logo({ markOnly = false }: { markOnly?: boolean }) {
  return (
    <span className="logo">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="var(--logo-bg)" />
        <rect x=".5" y=".5" width="31" height="31" rx="8.5" fill="none" stroke="var(--line)" />
        <circle cx="11" cy="21" r="3" fill="var(--accent-fill)" />
        <path
          d="M11 13a8 8 0 0 1 8 8M11 8a13 13 0 0 1 13 13"
          fill="none"
          stroke="var(--accent-fill)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </svg>
      {!markOnly && <span>Zelador</span>}
    </span>
  )
}
