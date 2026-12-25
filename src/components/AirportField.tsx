"use client";
import { useId, useMemo, useState } from "react";
import type { Airport } from "@/engine";
import { searchAirports } from "@/lib/flights";

interface Props {
  label: string;
  airports: Airport[];
  value: Airport | null;
  onChange: (a: Airport | null) => void;
}

/** Combobox following the ARIA listbox pattern. */
export function AirportField({ label, airports, value, onChange }: Props) {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const shown = text ?? (value ? `${value.iata}  ${value.city || value.name}` : "");
  const options = useMemo(() => (text ? searchAirports(airports, text) : []), [airports, text]);

  const pick = (a: Airport) => {
    onChange(a);
    setText(null);
    setOpen(false);
  };

  return (
    <div className="relative">
      <label className="label" htmlFor={id}>{label}</label>
      <input
        id={id}
        className="field"
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="City or code"
        value={shown}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
          if (value) onChange(null);
        }}
        onBlur={() => {
          // Leaving the field with one obvious match should not lose the entry.
          if (text && options[0] && !value) pick(options[0]);
          setOpen(false);
        }}
        onKeyDown={(e) => {
          if (!open || !options.length) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(options[active]);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && text && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={label}
          className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-line bg-field shadow-lg"
        >
          {options.map((a, i) => (
            <li
              key={a.iata}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`flex cursor-pointer items-baseline gap-3 px-3 py-2 ${i === active ? "bg-bg" : ""}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); pick(a); }}
            >
              <span className="code w-10 shrink-0">{a.iata}</span>
              <span className="min-w-0">
                <span className="block truncate">{a.city || a.name}, {a.country}</span>
                <span className="block truncate text-[13px] text-muted">{a.name}</span>
              </span>
            </li>
          ))}
          {!options.length && <li className="px-3 py-2 text-muted">No airport matches “{text}”</li>}
        </ul>
      )}
    </div>
  );
}
