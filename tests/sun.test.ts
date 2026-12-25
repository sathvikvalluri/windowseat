import * as Astronomy from "astronomy-engine";
import { describe, expect, it } from "vitest";
import { norm180, sunPosition } from "@/engine";

describe("solar position", () => {
  it("agrees with astronomy-engine to 0.05 degrees across places, seasons and years", () => {
    let worst = 0;
    for (const lat of [-78, -33.9, 0.5, 40.7, 71]) {
      for (const lon of [-179.9, -74, 0, 151, 179.9]) {
        for (let k = 0; k < 24; k++) {
          const ms = Date.UTC(2025, k % 12, 3 + k, (k * 7) % 24, 13) + k * 86_400_000 * 97;
          const time = new Astronomy.AstroTime(new Date(ms));
          const obs = new Astronomy.Observer(lat, lon, 0);
          const eq = Astronomy.Equator(Astronomy.Body.Sun, time, obs, true, true);
          const ref = Astronomy.Horizon(time, obs, eq.ra, eq.dec);
          const got = sunPosition(ms, lat, lon);
          worst = Math.max(worst, Math.abs(got.elevationDeg - ref.altitude));
          if (Math.abs(ref.altitude) < 80) {
            worst = Math.max(worst, Math.abs(norm180(got.azimuthDeg - ref.azimuth)) * Math.cos((ref.altitude * Math.PI) / 180));
          }
        }
      }
    }
    expect(worst).toBeLessThan(0.05);
  });
  it("has midnight sun in the Arctic summer", () => {
    expect(sunPosition(Date.UTC(2026, 5, 21, 0), 78, 15).elevationDeg).toBeGreaterThan(10);
  });
});
