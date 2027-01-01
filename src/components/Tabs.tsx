"use client";
import { type KeyboardEvent, type ReactNode, useId, useState } from "react";

export interface Tab { id: string; label: string; content: ReactNode }

/** Tabs that follow the usual keyboard pattern: arrow keys move, Tab goes on to the content. */
export function Tabs({ tabs, label }: { tabs: Tab[]; label: string }) {
  const [chosen, setChosen] = useState(tabs[0].id);
  const base = useId();
  const keys = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === chosen);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const tab = tabs[(to + tabs.length) % tabs.length];
    setChosen(tab.id);
    document.getElementById(`${base}-${tab.id}`)?.focus();
  };
  return (
    <div>
      <div role="tablist" aria-label={label} className="tabs" onKeyDown={keys}>
        {tabs.map((t) => (
          <button key={t.id} id={`${base}-${t.id}`} role="tab" aria-selected={t.id === chosen} aria-controls={`${base}-${t.id}-panel`}
            tabIndex={t.id === chosen ? 0 : -1} onClick={() => setChosen(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={`${base}-${t.id}-panel`} role="tabpanel" aria-labelledby={`${base}-${t.id}`} hidden={t.id !== chosen}
          tabIndex={-1} className="pt-5">
          {t.content}
        </div>
      ))}
    </div>
  );
}
