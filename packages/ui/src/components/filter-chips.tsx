"use client";

export interface FilterChipsProps<T extends string = string> {
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  counts?: Partial<Record<T, number>>;
}

export function FilterChips<T extends string>({ options, value, onChange, counts }: FilterChipsProps<T>) {
  return (
    <div
      style={{
        display: "flex",
        gap: 4,
        padding: 3,
        background: "var(--bg-sunken)",
        border: "1px solid var(--border)",
        borderRadius: 8,
      }}
    >
      {options.map((o) => {
        const active = o === value;
        return (
          <button
            key={o}
            type="button"
            onClick={() => onChange(o)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: 28,
              padding: "0 11px",
              fontSize: 12,
              fontWeight: active ? 600 : 500,
              borderRadius: 5,
              background: active ? "var(--bg-elev)" : "transparent",
              color: active ? "var(--fg)" : "var(--fg-muted)",
              boxShadow: active ? "var(--shadow-1)" : "none",
              border: 0,
              cursor: "pointer",
            }}
          >
            {o}
            {counts && counts[o] != null && (
              <span
                style={{
                  fontSize: 10.5,
                  padding: "0 5px",
                  height: 16,
                  lineHeight: "16px",
                  borderRadius: 999,
                  background: active ? "var(--bg-sunken)" : "transparent",
                  color: "var(--fg-subtle)",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {counts[o]}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
