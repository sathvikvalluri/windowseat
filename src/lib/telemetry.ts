/**
 * Optional, anonymous counts and error reports. Off unless NEXT_PUBLIC_TELEMETRY is "on" at build time.
 * Nothing identifies a person or a trip: no cookies, no identifiers, no airports, dates or addresses.
 */
export const EVENTS = ["open", "answer", "offline-save", "error"] as const;
export interface TelemetryEvent {
  name: (typeof EVENTS)[number];
  /** For "answer": the verdict and whether the route was recorded. For "error": the kind and place. */
  detail?: string;
}

const enabled = process.env.NEXT_PUBLIC_TELEMETRY === "on";
const sent = new Set<string>();

/** Error text can quote an address, and an address holds the traveler's flight. */
export const withoutAddresses = (text: string) => text.replace(/\bhttps?:\/\/\S+|\?\S*/g, "[address]").slice(0, 200);

export function report(name: TelemetryEvent["name"], detail?: string): void {
  if (!enabled || typeof navigator === "undefined") return;
  const privacy = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (privacy.globalPrivacyControl || navigator.doNotTrack === "1") return;
  const body = JSON.stringify({ name, detail: detail && withoutAddresses(detail) } satisfies TelemetryEvent);
  // The same error can repeat many times a second. Once per visit is enough.
  if (name === "error" && (sent.has(body) || sent.size >= 10)) return;
  if (name === "error") sent.add(body);
  navigator.sendBeacon?.("/api/events", new Blob([body], { type: "application/json" }));
}

/** Report uncaught errors. Returns a function that stops. */
export function watchErrors(): () => void {
  if (!enabled) return () => {};
  const failed = (e: ErrorEvent) => report("error", `${e.message} at ${e.filename?.split("/").pop() ?? "?"}:${e.lineno}`);
  const rejected = (e: PromiseRejectionEvent) => report("error", `rejection: ${e.reason instanceof Error ? e.reason.message : "unknown"}`);
  addEventListener("error", failed);
  addEventListener("unhandledrejection", rejected);
  return () => { removeEventListener("error", failed); removeEventListener("unhandledrejection", rejected); };
}
