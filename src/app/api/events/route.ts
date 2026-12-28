import { EVENTS, withoutAddresses } from "@/lib/telemetry";

const MAX_BYTES = 1000;

/** Writes one line per event to the server log, where any log tool can count it. Stores nothing else. */
export async function POST(request: Request): Promise<Response> {
  if (process.env.NEXT_PUBLIC_TELEMETRY !== "on") return new Response(null, { status: 404 });
  const text = await request.text();
  if (text.length > MAX_BYTES) return new Response(null, { status: 413 });
  let event: { name?: unknown; detail?: unknown };
  try {
    event = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const name = EVENTS.find((e) => e === event?.name);
  if (!name) return new Response(null, { status: 400 });
  // JSON encoding keeps line breaks in a hostile message from forging another log line.
  const detail = typeof event.detail === "string" ? withoutAddresses(event.detail) : undefined;
  console[name === "error" ? "error" : "log"](JSON.stringify({ app: "windowseat", event: name, detail }));
  return new Response(null, { status: 204 });
}
