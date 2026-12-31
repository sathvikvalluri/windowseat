"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  type Airport, type Landmark, type Recommendation, type Side, type Sighting, distanceKm,
  sampleAt,
} from "@/engine";
import { type Photo, loadAirports, loadLandmarks, loadPhotos, loadRecordedRoute, loadRunways } from "@/lib/client-data";
import type { EngineRequest, EngineResponse } from "@/lib/engine.worker";
import { type RunwayFile, decodeRunways } from "@/lib/decode";
import { explain } from "@/lib/explain";
import { type Units, coordinates, distance, elapsed } from "@/lib/format";
import type { Theme } from "@/lib/map-style";
import { report, watchErrors } from "@/lib/telemetry";
import { type RecordedRoute, planTrajectory } from "@/lib/tracks";
import { type FlightQuery, PREFERENCES, parseQuery, toSearch } from "@/lib/query";
import { localDay, monthName, localTime, zoneName, zonedToUtc } from "@/lib/time";
import { FlightStrip } from "./FlightStrip";
import { Itinerary, conditions, mergeSightings, sideLabel } from "./Itinerary";
import { SaveButton, SavedList, useOfflineSupport } from "./Offline";
import type { MapSighting } from "./MapView";
import { RunwayChoice } from "./RunwayChoice";
import { SearchForm } from "./SearchForm";
import { ViewPainter, WindowView } from "./WindowView";

const MapView = dynamic(() => import("./MapView"), { ssr: false });

const EXAMPLES = [
  { from: "SEA", to: "PDX", note: "volcanoes" },
  { from: "ZRH", to: "MXP", note: "over the Alps" },
  { from: "EWR", to: "SFO", note: "coast to coast" },
];

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => matchMedia(query).matches,
    () => false,
  );
}

function useStored(key: string): [string | null, (v: string) => void] {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    // Read after hydration so the server and client markup agree.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    try { setValue(localStorage.getItem(key)); } catch { /* storage may be blocked */ }
  }, [key]);
  return [value, (v) => { setValue(v); try { localStorage.setItem(key, v); } catch { /* same */ } }];
}

export function WindowSeat() {
  const [airports, setAirports] = useState<Airport[] | null>(null);
  const [landmarks, setLandmarks] = useState<Landmark[]>([]);
  const [painter, setPainter] = useState<ViewPainter | null>(null);
  const [query, setQuery] = useState<FlightQuery | null>(null);
  const [editing, setEditing] = useState(true);
  const [answer, setAnswer] = useState<{ key: string; rec: Recommendation } | null>(null);
  const [photos, setPhotos] = useState<Record<string, Photo>>({});
  const [runways, setRunways] = useState<RunwayFile>({});
  const [route, setRoute] = useState<{ key: string; recorded: RecordedRoute | null } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** Seconds after take-off, or null until someone picks a moment. */
  const [picked, setT] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  useOfflineSupport();
  useEffect(() => { report("open"); return watchErrors(); }, []);

  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const [storedTheme, setStoredTheme] = useStored("theme");
  const theme: Theme = storedTheme === "dark" || storedTheme === "light" ? storedTheme : systemDark ? "dark" : "light";
  const [storedUnits, setUnits] = useStored("units");
  const [storedClouds, setStoredClouds] = useStored("clouds");
  const showClouds = storedClouds !== "off";
  const units: Units = storedUnits === "km" ? "km" : "mi";

  // Start the worker and the route download first: once the map starts drawing, it holds up everything else.
  const worker = useRef<Worker | null>(null);
  const workerFiles = useRef<string[]>([]);
  useEffect(() => {
    worker.current = new Worker(new URL("../lib/engine.worker.ts", import.meta.url), { type: "module" });
    worker.current.onerror = () => setFailure("The recommendation could not start. Reload the page to try again.");
    const q = parseQuery(location.search);
    if (q) void loadRecordedRoute(q.from, q.to);
    return () => { worker.current?.terminate(); worker.current = null; };
  }, []);

  useEffect(() => {
    loadAirports().then((list) => {
      setAirports(list);
      const q = parseQuery(location.search);
      if (q) { setQuery(q); setEditing(false); }
    }).catch((e) => setFailure(e.message));
    loadLandmarks().then(setLandmarks, () => {});
    loadPhotos().then(setPhotos, () => {});
    loadRunways().then(setRunways, () => {});
    const back = () => { const q = parseQuery(location.search); setQuery(q); setEditing(!q); setT(null); };
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, []);

  const pair = query ? `${query.from}-${query.to}` : "";
  useEffect(() => {
    if (!pair) return;
    let current = true;
    const [from, to] = pair.split("-");
    loadRecordedRoute(from, to).then((recorded) => { if (current) setRoute({ key: pair, recorded }); });
    return () => { current = false; };
  }, [pair]);

  const plan = useMemo(() => {
    if (!query || !airports || route?.key !== pair) return null;
    const from = airports.find((a) => a.iata === query.from);
    const to = airports.find((a) => a.iata === query.to);
    if (!from || !to) return { error: "One of those airport codes isn't in the list." } as const;
    const departureMs = zonedToUtc(query.date, query.time, from.timeZone);
    if (departureMs === null) return { error: "That date or time isn't valid." } as const;
    const known = { departureDeg: query.departureRunway, arrivalDeg: query.arrivalRunway };
    try {
      return { from, to, departureMs, known, recorded: route.recorded, trajectory: planTrajectory(from, to, route.recorded, known) } as const;
    } catch {
      return { error: "Those airports are too close together to model a flight." } as const;
    }
  }, [query, airports, route, pair]);
  const flight = plan && !("error" in plan) ? plan : null;
  const key = query ? toSearch(query) : "";
  const month = query ? Number(query.date.slice(5, 7)) : 0;

  useEffect(() => {
    const w = worker.current;
    if (!flight || !query || !w) return;
    const id = Date.now() + Math.random();
    const done = (e: MessageEvent<EngineResponse>) => {
      if (e.data.id !== id) return;
      if (e.data.ok) {
        performance.measure("recommend", { start: performance.now() - e.data.ms, duration: e.data.ms });
        workerFiles.current = e.data.files;
        setAnswer({ key, rec: e.data.result });
        setFailure(null);
      } else setFailure(e.data.error);
    };
    w.addEventListener("message", done);
    w.postMessage({
      id, from: flight.from, to: flight.to, recorded: flight.recorded, known: flight.known, departureMs: flight.departureMs, month, preferences: query.prefs,
    } satisfies EngineRequest);
    return () => w.removeEventListener("message", done);
  }, [flight, query, key, month]);

  // The answer comes first, so the pictures start loading after it.
  const answered = !!answer;
  useEffect(() => {
    if (!answered) return;
    const p = new ViewPainter();
    setPainter(p);
    return () => { p.stop(); setPainter(null); };
  }, [answered]);
  const airportsShown = useMemo<[Airport, Airport] | null>(() => (flight ? [flight.from, flight.to] : null), [flight]);

  // While preferences recompute, keep showing the previous result for the same flight.
  const sameFlight = (a: string, b: string) => a.replace(/&(dep|arr|prefs)=.*/, "") === b.replace(/&(dep|arr|prefs)=.*/, "");
  const rec = answer && sameFlight(answer.key, key) ? answer.rec : null;

  const verdict = rec && `${rec.verdict}, ${flight?.recorded ? "recorded" : "estimated"} route`;
  useEffect(() => { if (verdict) report("answer", verdict); }, [verdict, pair]);

  const duration = flight?.trajectory.durationS ?? 0;
  // Until someone picks a moment, show the best one: the ground at take-off says little about the flight.
  const t = picked ?? (rec ? openingS(rec) : 0);
  useEffect(() => {
    if (!playing || !duration) return;
    // A whole flight plays in 40 to 90 seconds, whatever its length.
    const rate = duration / Math.min(90, Math.max(40, duration / 200));
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      // Keep to time on slow devices, without a jump after the page was in the background.
      const dt = Math.min(500, now - last) / 1000;
      last = now;
      setT((v) => {
        const next = (v ?? 0) + dt * rate;
        if (next >= duration) { setPlaying(false); return duration; }
        return next;
      });
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, duration]);

  const state = useMemo(() => (flight ? sampleAt(flight.trajectory, t) : null), [flight, t]);
  // Searching removes the form, which would drop keyboard focus to the top of the page.
  const focusAnswer = useRef(false);
  useEffect(() => {
    if (!rec || !focusAnswer.current) return;
    focusAnswer.current = false;
    document.getElementById("verdict")?.focus({ preventScroll: true });
  }, [rec]);
  const go = useCallback((q: FlightQuery) => {
    history.pushState(null, "", toSearch(q));
    setQuery(q);
    setEditing(false);
    setT(null);
    setPlaying(false);
    setFailure(null);
    focusAnswer.current = true;
  }, []);
  /** Change something about the same flight without adding to the browser history. */
  const refine = (change: Partial<FlightQuery>) => {
    if (!query) return;
    const q = { ...query, ...change };
    history.replaceState(null, "", toSearch(q));
    setQuery(q);
  };
  const seek = useCallback((s: number) => { setPlaying(false); setT(s); }, []);

  const highlights = useMemo(() => (rec ? mergeSightings(rec, 40) : []), [rec]);
  const nearKey = highlights.filter((s) => t >= s.window.startS && t <= s.window.endS).map((s) => s.landmark.id).join();
  const mapSightings: MapSighting[] = useMemo(() => {
    const near = new Set(nearKey.split(",").map(Number));
    return highlights.map((s) => ({ ...s, near: nearKey !== "" && near.has(s.landmark.id) }));
  }, [highlights, nearKey]);

  const cities = useMemo(() => landmarks.filter((l) => l.category === "city"), [landmarks]);
  const place = useMemo(() => {
    if (!state) return "";
    let best: Landmark | null = null;
    let km = 100;
    for (const c of cities) {
      const p = c.points[0];
      if (Math.abs(p.lat - state.lat) > 1.3) continue;
      const d = distanceKm(state, p);
      if (d < km) { km = d; best = c; }
    }
    const at = coordinates(state.lat, state.lon);
    return best ? `${at}, near ${best.name}` : at;
  }, [state, cities]);

  // Name one thing to look for: a single peak or city says more than the range around it.
  const inView = (side: Side) => {
    const now = rec?.[side].sightings.filter((s) => t >= s.window.startS - 30 && t <= s.window.endS + 30) ?? [];
    return now.find((s) => s.landmark.points.length === 1) ?? now[0];
  };

  const epochMs = flight ? flight.departureMs + t * 1000 : 0;
  const problem = failure ?? (plan && "error" in plan ? plan.error : null);
  const loading = !!query && !!airports && route?.key !== pair;
  // On a slow device the map can delay the answer by seconds, so the first answer comes before it.
  const [showMap, setShowMap] = useState(false);
  if (!showMap && (problem || (airports && (!query || rec)))) setShowMap(true);
  const showForm = editing || (!flight && !loading);

  return (
    <>
      {flight && <a className="skip" href="#timeline">Skip to the flight timeline</a>}
      <div className="shell" data-state={flight ? "flight" : "search"}>
        <main className="panel">
          <header className="flex items-center justify-between px-6 pt-5">
            <button className="code text-[17px]" onClick={() => { history.pushState(null, "", "/"); setQuery(null); setEditing(true); setPlaying(false); }}>
              WindowSeat
            </button>
            <div className="flex gap-1 text-[14px]">
              <button className="px-2 py-1.5 text-muted hover:text-ink" onClick={() => setUnits(units === "mi" ? "km" : "mi")}>
                {units === "mi" ? "Use km" : "Use miles"}
              </button>
              <button className="px-2 py-1.5 text-muted hover:text-ink"
                onClick={() => { const next = theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = next; setStoredTheme(next); }}>
                {theme === "dark" ? "Light" : "Dark"}
              </button>
            </div>
          </header>

          <div className="grid gap-7 px-6 pb-10 pt-6">
            {showForm && (
              <section className="grid gap-5">
                {!flight && (
                  <div>
                    <h1 className="display text-[38px]">Which side should you sit on?</h1>
                    <p className="mt-3 text-muted">
                      Enter your flight to see what passes each window, worked out from the route, the terrain and the sun.
                    </p>
                  </div>
                )}
                {airports ? <SearchForm key={key} airports={airports} initial={query} onSubmit={(q) => go({ ...q, prefs: query?.prefs ?? [] })} />
                  : !problem && <p className="text-muted">Loading airports</p>}
                {airports && !flight && <SavedList onOpen={(search) => { const q = parseQuery(search); if (q) go(q); }} />}
                {airports && !flight && (
                  <div>
                    <p className="label">Or try a daytime flight</p>
                    <ul>
                      {EXAMPLES.map((e) => (
                        <li key={e.from} className="border-t border-line">
                          <button className="flex w-full items-baseline gap-3 px-1 py-2.5 text-left hover:bg-bg"
                            onClick={() => go({ from: e.from, to: e.to, date: new Date().toISOString().slice(0, 10), time: "11:00", prefs: [] })}>
                            <span className="code">{e.from} to {e.to}</span>
                            <span className="text-muted">{e.note}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}
            {problem && <p role="alert" className="rounded-md border border-line bg-field px-3 py-2">{problem}</p>}

            {flight && query && state && (
              <>
                {!editing && (
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="code text-[19px]">{flight.from.iata} to {flight.to.iata}{query.flight && <span className="text-muted"> {query.flight}</span>}</p>
                      <p className="text-[14px] text-muted">
                        {localDay(flight.departureMs, flight.from.timeZone)}, {localTime(flight.departureMs, flight.from.timeZone)}{" "}
                        {zoneName(flight.departureMs, flight.from.timeZone)}
                        <span className="block">About {elapsed(duration)}, {distance(flight.trajectory.distanceKm, units)}</span>
                      </p>
                    </div>
                    <button className="chip shrink-0" onClick={() => setEditing(true)}>Change</button>
                  </div>
                )}

                <section aria-live="polite">
                  {!rec ? !problem && <h1 className="display text-[38px] text-muted">Working out the view</h1> : <VerdictLine rec={rec} />}
                </section>

                <section aria-label="Compare sides" className="grid grid-cols-2 gap-5">
                  {(["left", "right"] as const).map((side) => {
                    const s = inView(side);
                    return (
                      <div key={side}>
                        <div className="mb-2 flex items-baseline justify-between">
                          <h2 className={`font-semibold ${side === "left" ? "text-port" : "text-stbd"}`}>{side === "left" ? "Left" : "Right"}</h2>
                          <span className="font-mono text-[15px]" title="Scenic score, 0 to 100">{rec ? rec[side].score : "--"}</span>
                        </div>
                        <WindowView painter={painter} side={side} state={state} epochMs={epochMs} cloudMonth={showClouds ? month : null}
                          airports={airportsShown!} playing={playing} />
                        <p className="mt-2 min-h-[42px] text-[14px] leading-snug">
                          {s ? <>{s.landmark.name}<span className="block text-muted">{distance(s.window.distanceKm, units)} at its best</span></>
                            : <span className="text-muted">No landmark in view</span>}
                        </p>
                      </div>
                    );
                  })}
                  <div className="col-span-2 grid gap-2 text-[13px] text-muted">
                    <button type="button" className="chip justify-self-start" aria-pressed={showClouds} onClick={() => setStoredClouds(showClouds ? "off" : "on")}>
                      Show typical clouds
                    </button>
                    <p>
                      Views are for {elapsed(t)} after take-off, drawn from elevation data and summer satellite images, with small ground details filled in.{" "}
                      {showClouds && `The amount of cloud is the ${monthName(month)} average, not a forecast, and its shapes are made up. `}
                      Scores run from 0 to 100 and compare scenery, not certainty.
                    </p>
                  </div>
                </section>

                {rec && (
                  <ul className="grid gap-2">
                    {explain(rec, units, query.prefs.includes("avoid-sun"), month).map((r) => <li key={r}>{r}</li>)}
                  </ul>
                )}

                <fieldset>
                  <legend className="mb-2 text-[17px] font-semibold">What matters to you</legend>
                  <div className="flex flex-wrap gap-2">
                    {PREFERENCES.map((p) => {
                      const on = query.prefs.includes(p.id);
                      return (
                        <button key={p.id} type="button" className="chip" aria-pressed={on}
                          onClick={() => refine({ prefs: on ? query.prefs.filter((x) => x !== p.id) : [...query.prefs, p.id] })}>
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <RunwayChoice from={flight.from} to={flight.to} departures={decodeRunways(runways, flight.from.iata)}
                  arrivals={decodeRunways(runways, flight.to.iata)} query={query} onChange={refine} />

                {rec && <Itinerary rec={rec} units={units} currentS={t} photos={photos} onSeek={seek} />}

                <section className="grid gap-3 text-[14px] text-muted">
                  <div className="flex flex-wrap items-center gap-2">
                    <SaveButton key={key} search={key} ready={!!rec && answer?.key === key} input={() => ({
                      flight: { search: key, from: flight.from.iata, to: flight.to.iata, date: query.date, time: query.time,
                        verdict: rec?.side ? `sit on the ${rec.side}` : "either side" },
                      trajectory: flight.trajectory,
                      recorded: !!flight.recorded,
                      photoFiles: rec ? mergeSightings(rec, 80).flatMap((x) => photos[x.landmark.id]?.[0] ?? []) : [],
                      workerFiles: [...workerFiles.current, ...(painter?.files ?? [])],
                    })} />
                    <button className="chip" onClick={() => print()}>Print flight guide</button>
                  </div>
                  <RouteNote recorded={flight.recorded} />
                </section>
              </>
            )}
          </div>
        </main>

        <div className="stage">
          {showMap && (
            <MapView theme={theme} trajectory={flight?.trajectory ?? null} from={flight?.from ?? null} to={flight?.to ?? null}
              state={state} sightings={mapSightings} onPick={(s) => seek(s.window.bestS)} />
          )}
          {flight && state && (
            <FlightStrip trajectory={flight.trajectory} rec={rec} state={state} departureMs={flight.departureMs}
              playing={playing} units={units} place={place} onSeek={seek}
              onPlay={() => { if (!playing && (picked === null || t >= duration)) setT(0); setPlaying(!playing); }} />
          )}
        </div>
      </div>

      {flight && rec && query && (
        <div className="print-guide">
          <h1 style={{ fontSize: "20pt", fontWeight: 700 }}>
            {flight.from.city} to {flight.to.city}: {rec.side ? `sit on the ${rec.side}` : "either side"}
          </h1>
          <p>{query.flight} {localDay(flight.departureMs, flight.from.timeZone)}, {localTime(flight.departureMs, flight.from.timeZone)} local. About {elapsed(duration)}.</p>
          {explain(rec, units, query.prefs.includes("avoid-sun"), month).map((r) => <p key={r}>{r}</p>)}
          <table style={{ width: "100%", marginTop: "12pt", borderCollapse: "collapse" }}>
            <thead><tr>{["After take-off", "Side", "Landmark", "Distance", "Notes"].map((h) => <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #000" }}>{h}</th>)}</tr></thead>
            <tbody>
              {mergeSightings(rec, 30).map((s) => (
                <tr key={s.landmark.id} style={{ borderBottom: "1px solid #bbb", breakInside: "avoid" }}>
                  <td>{elapsed(s.window.bestS)}</td><td>{sideLabel(s)}</td><td>{s.landmark.name}</td>
                  <td>{distance(s.window.distanceKm, units)}</td><td>{conditions(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ marginTop: "12pt" }}>{flight.recorded
            ? `Route from a flight recorded on ${longDate(flight.recorded.date)}. Data: AeroWhere by Root Geospatial and adsb.lol, ODbL 1.0.`
            : "Estimated route and times."} Your flight may take another path. Clouds are counted as the average for the month. This is not a forecast.</p>
        </div>
      )}
    </>
  );
}

/** The moment to open on: the best sighting from the recommended side. */
function openingS(rec: Recommendation): number {
  const side = rec.side ?? (rec.right.score > rec.left.score ? "right" : "left");
  const best = rec[side].sightings.reduce<Sighting | null>((a, b) => (a && a.value >= b.value ? a : b), null);
  return best?.window.bestS ?? 0;
}

const longDate = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));

function RouteNote({ recorded }: { recorded: RecordedRoute | null }) {
  const pictures = (
    <p>
      Satellite colors: contains modified Copernicus Sentinel data 2019, processed by{" "}
      <a className="underline" href="https://registry.opendata.aws/sentinel-s2-l2a-mosaic-120/">Sentinel Hub</a>,{" "}
      <a className="underline" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Typical clouds: contains modified
      Copernicus Climate Change Service information 2013 to 2022, from{" "}
      <a className="underline" href="https://doi.org/10.24381/cds.adbb2d47">ERA5</a>.
    </p>
  );
  if (!recorded) {
    return (
      <>
      <p>
        This route is an estimate: the shortest path between the airports with a typical climb and descent. Airlines route
        around weather and traffic, and clouds can hide everything.
      </p>
      {pictures}
      </>
    );
  }
  return (
    <>
      <p>
        {recorded.flights === 1
          ? `This route is a real flight recorded on ${longDate(recorded.date)}, the only one we have between these airports.`
          : `This route is a real flight from ${longDate(recorded.date)}, the most typical of the ${recorded.flights} we have on record.`}{" "}
        Yours may go another way, and clouds can hide everything.
      </p>
      <p>
        Flight paths: <a className="underline" href="https://source.coop/root-geospatial/flight-tracks">AeroWhere by Root Geospatial</a>,
        from <a className="underline" href="https://www.adsb.lol/">adsb.lol</a>,{" "}
        <a className="underline" href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>.
      </p>
      {pictures}
    </>
  );
}

function VerdictLine({ rec }: { rec: Recommendation }) {
  if (!rec.side) {
    return (
      <>
        <h1 id="verdict" tabIndex={-1} className="display text-[38px] outline-none">Either side works</h1>
        <p className="mt-2 text-muted">{rec.sparse ? "There is little to see from this flight." : "Neither side has a meaningful advantage."}</p>
      </>
    );
  }
  const left = rec.side === "left";
  return (
    <>
      <h1 id="verdict" tabIndex={-1} className="display text-[38px] outline-none">Sit on the <span className={left ? "text-port" : "text-stbd"}>{rec.side}</span></h1>
      <p className="mt-2 text-muted">
        {rec.verdict === "clear" ? "A clear advantage." : "A slight advantage."}{" "}
        {left ? "That is seat A." : "That is usually seat F on single-aisle jets, or J, K or L on wider ones."}
      </p>
    </>
  );
}
