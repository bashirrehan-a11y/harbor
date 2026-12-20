export function LogoMark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role="img" aria-label="Harbor" className="logo-mark">
      <rect width="40" height="40" rx="12" fill="#f4efe4" />
      <path d="M18.8 27.2V10.2" stroke="#153d2f" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <path d="M20.2 11.2c4.4 2.3 6.5 5.4 7 9.6h-7z" fill="#d1a85b" />
      <path
        d="M8.4 27.6c3.2-3.2 6.2-3.2 9.4 0 3.2 3.2 6.2 3.2 9.4 0 2.4-2.4 4.8-2.8 7.2-1.2"
        stroke="#153d2f"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <circle cx="11" cy="12.4" r="1.8" fill="#d1a85b" />
    </svg>
  );
}
