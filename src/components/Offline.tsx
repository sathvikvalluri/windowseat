"use client";
import { useEffect, useState } from "react";
import { type SaveInput, type SavedFlight, offlineSupported, refreshSaved, removeFlight, saveFlight, savedFlights } from "@/lib/offline";
import { report } from "@/lib/telemetry";

/** Registers the service worker, in production only so development never serves old files. */
export function useOfflineSupport() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !offlineSupported()) return;
    navigator.serviceWorker.register("/sw.js").then(() => (navigator.onLine ? refreshSaved() : undefined)).catch(() => {});
  }, []);
}

export function SaveButton({ search, ready, input }: { search: string; ready: boolean; input: () => SaveInput }) {
  // Remounted by key when the flight changes, so this reads the stored list once per flight.
  const [status, setStatus] = useState<"no" | "saving" | "saved" | "failed">(() =>
    savedFlights().some((s) => s.search === search) ? "saved" : "no");
  if (!offlineSupported()) return null;
  const save = async () => {
    setStatus("saving");
    try {
      await saveFlight(input());
      setStatus("saved");
      report("offline-save");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <>
      <button className="chip" disabled={!ready || status === "saving"}
        onClick={() => (status === "saved" ? removeFlight(search).then(() => setStatus("no")) : save())}>
        {status === "saving" ? "Saving" : status === "saved" ? "Remove from this device" : "Save for offline"}
      </button>
      <p role="status" className="basis-full empty:hidden">
        {status === "saved" && "Saved. Open WindowSeat in this browser and it will work in the air, with less detail in the window views."}
        {status === "failed" && "This flight couldn't be saved. Check your connection and free space, then try again."}
      </p>
    </>
  );
}

export function SavedList({ onOpen }: { onOpen: (search: string) => void }) {
  const [list, setList] = useState<SavedFlight[]>(savedFlights);
  if (!list.length) return null;
  return (
    <div>
      <p className="label">Saved on this device</p>
      <ul>
        {list.map((s) => (
          <li key={s.search} className="flex items-center border-t border-line">
            <button className="flex flex-1 items-baseline gap-3 px-1 py-2.5 text-left hover:bg-bg" onClick={() => onOpen(s.search)}>
              <span className="code">{s.from} to {s.to}</span>
              <span className="text-muted">{s.date}, {s.verdict}</span>
            </button>
            <button className="px-2 py-2.5 text-[14px] text-muted hover:text-ink" aria-label={`Remove ${s.from} to ${s.to}`}
              onClick={() => { void removeFlight(s.search); setList(list.filter((x) => x !== s)); }}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
