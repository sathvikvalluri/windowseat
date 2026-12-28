import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => JSON.parse(readFileSync(`public/data/${path}`, "utf8"));

it("shows names in full, without map abbreviations or stray spaces", () => {
  const names: string[] = [
    ...read("landmarks.json").features.map((f: [string]) => f[0]),
    ...read("map/places.json").features.map((f: { properties: { n: string } }) => f.properties.n),
  ];
  expect(names.length).toBeGreaterThan(6000);
  expect(names.filter((n) => /\s\s|\b(N?PRES|NRRA|NRA|NP|NM)\b|\bFt\.|S\.A\.R\.|^[NSEWR]\. /.test(n))).toEqual([]);
});
