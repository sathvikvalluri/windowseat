import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/events/route";
import { withoutAddresses } from "@/lib/telemetry";

const send = (body: string) => POST(new Request("https://example.test/api/events", { method: "POST", body }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("telemetry", () => {
  it("is off by default", async () => {
    expect((await send('{"name":"open"}')).status).toBe(404);
  });
  it("logs known events on one line and rejects the rest", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY", "on");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await send('{"name":"answer","detail":"clear\\nrecorded"}')).status).toBe(204);
    expect(log.mock.calls[0][0]).not.toContain("\n");
    expect((await send('{"name":"other"}')).status).toBe(400);
    expect((await send("null")).status).toBe(400);
    expect((await send("x".repeat(2000))).status).toBe(413);
  });
  it("strips addresses, which hold the flight", () => {
    const clean = withoutAddresses("Failed https://a.test/?from=SEA&to=PDX in /?from=SEA&date=2026-06-20");
    expect(clean).not.toMatch(/SEA|PDX|2026/);
  });
});
