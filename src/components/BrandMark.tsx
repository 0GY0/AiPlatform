interface BrandMarkProps {
  size?: number;
  variant?: "ink" | "tile";
  className?: string;
}

export default function BrandMark({
  size = 28,
  variant = "ink",
  className,
}: BrandMarkProps) {
  const tile = variant === "tile";
  return (
    <span
      className={`brand-logo${tile ? " tile" : ""}${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="16 16 64 64" focusable="false">
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth="8"
          strokeLinecap="round"
        >
          <path d="M72 46v10a16 16 0 0 1-16 16H40a16 16 0 0 1-16-16V40a16 16 0 0 1 16-16h6" />
        </g>
        <rect
          x="35"
          y="35"
          width="26"
          height="26"
          rx="7"
          fill="currentColor"
          opacity={tile ? 0.3 : 0.16}
        />
        <circle cx="68" cy="28" r="6.5" fill={tile ? "#ffffff" : "#2f5bff"} />
      </svg>
    </span>
  );
}
