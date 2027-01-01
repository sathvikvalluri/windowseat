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
import { Player } from "@/lib/player";
import { type RecordedRoute, planTrajectory } from "@/lib/tracks";
import { type FlightQuery, PREFERENCES, parseQuery, toSearch } from "@/lib/query";
import { localDay, monthName, localTime, zoneName, zonedToUtc } from "@/lib/time";
import { ViewPainter } from "@/lib/view/painter";
import { FlightStrip } from "./FlightStrip";
import { Icon } from "./Icons";
import { Itinerary, conditions, mergeSightings, sideLabel } from "./Itinerary";
import { SaveButton, SavedList, useOfflineSupport } from "./Offline";
import type { MapSighting } from "./MapView";
import { RunwayChoice } from "./RunwayChoice";
import { SearchForm } from "./SearchForm";
import { Tabs } from "./Tabs";
import { LargeWindow, WindowView } from "./WindowView";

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
  const [player] = useState(() => new Player((t, on) => { setT(t); setPlaying(on); }));
  /** What fills the large area: the map, or one window. */
  const [stage, setStage] = useState<"map" | Side>("map");
  const [viewsFail, setViewsFail] = useState(false);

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
    const back = () => { const q = parseQuery(location.search); setQuery(q); setEditing(!q); setT(null); setPlaying(false); player.stop(); setStage("map"); };
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, [player]);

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
    const p = new ViewPainter(player, () => setViewsFail(true));
    // The painter starts a worker, so it can only be made here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPainter(p);
    return () => { p.stop(); setPainter(null); };
  }, [answered, player]);
  const airportsShown = useMemo<[Airport, Airport] | null>(() => (flight ? [flight.from, flight.to] : null), [flight]);

  // While preferences recompute, keep showing the previous result for the same flight.
  const sameFlight = (a: string, b: string) => a.replace(/&(dep|arr|prefs)=.*/, "") === b.replace(/&(dep|arr|prefs)=.*/, "");
  const rec = answer && sameFlight(answer.key, key) ? answer.rec : null;

  const verdict = rec && `${rec.verdict}, ${flight?.recorded ? "recorded" : "estimated"} route`;
  useEffect(() => { if (verdict) report("answer", verdict); }, [verdict, pair]);

  const duration = flight?.trajectory.durationS ?? 0;
  // Until someone picks a moment, show the best one: the ground at take-off says little about the flight.
  const opening = useMemo(() => (rec ? openingS(rec) : 0), [rec]);
  const t = picked ?? opening;
  const trajectory = flight?.trajectory ?? null;
  useEffect(() => { player.load(trajectory); return () => player.stop(); }, [player, trajectory]);
  useEffect(() => { if (picked === null) player.set(opening); }, [player, picked, opening]);
  const cloudMonth = showClouds ? month : null;
  const departureMs = flight?.departureMs ?? 0;
  useEffect(() => {
    if (painter && airportsShown) painter.setScene({ airports: airportsShown, cloudMonth }, departureMs);
  }, [painter, airportsShown, cloudMonth, departureMs]);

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
    player.pause();
    setT(null);
    setStage("map");
    setFailure(null);
    focusAnswer.current = true;
  }, [player]);
  /** Change something about the same flight without adding to the browser history. */
  const refine = (change: Partial<FlightQuery>) => {
    if (!query) return;
    const q = { ...query, ...change };
    history.replaceState(null, "", toSearch(q));
    setQuery(q);
  };
  const seek = useCallback((s: number) => player.seek(s, matchMedia("(prefers-reduced-motion: reduce)").matches), [player]);
  /** Play from take-off the first time, and after that from wherever the flight is. */
  const play = () => {
    if (playing) { player.pause(); return; }
    if (picked === null) player.set(0);
    player.play();
  };
  const watch = () => {
    if (!playing && stage === "map") setStage(rec?.side ?? "left");
    play();
  };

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

  const sights = (side: Side) => rec?.[side].sightings ?? [];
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
            <button className="code text-[17px]" onClick={() => { history.pushState(null, "", "/"); setQuery(null); setEditing(true); player.pause(); setT(null); setStage("map"); }}>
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
                        <span className="block">{routeLabel(flight.recorded)}</span>
                      </p>
                    </div>
                    <button className="chip shrink-0" onClick={() => setEditing(true)}>Change</button>
                  </div>
                )}

                <section aria-live="polite">
                  {!rec ? !problem && <h1 className="display text-[38px] text-muted">Working out the view</h1>
                    : <VerdictLine rec={rec} reasons={explain(rec, units, query.prefs.includes("avoid-sun"), month)} />}
                </section>

                <section aria-label="Compare sides" className="grid grid-cols-2 gap-x-5 gap-y-3">
                  {(["left", "right"] as const).map((side) => {
                    const s = inView(side);
                    return (
                      <div key={side}>
                        <div className="mb-2 flex items-baseline justify-between">
                          <h2 className={`font-semibold ${side === "left" ? "text-port" : "text-stbd"}`}>{side === "left" ? "Left" : "Right"}</h2>
                          <span className="text-[13px] text-muted" title="Scenic score, 0 to 100. It compares scenery, not certainty.">
                            score <span className="font-mono text-[15px] text-ink">{rec ? rec[side].score : "--"}</span>
                          </span>
                        </div>
                        <WindowView painter={viewsFail ? null : painter} side={side} sightings={sights(side)} units={units} clouds={showClouds}
                          open={stage === side} onOpen={() => setStage(stage === side ? "map" : side)} />
                        <p className="mt-2 min-h-[42px] text-[14px] leading-snug">
                          {s ? <>{s.landmark.name}<span className="block text-muted">{distance(s.window.distanceKm, units)} at its best</span></>
                            : <span className="text-muted">No landmark in view</span>}
                        </p>
                      </div>
                    );
                  })}
                  {viewsFail && <p className="col-span-2 text-[14px] text-muted">This browser can&apos;t draw the window views, because WebGL is turned off. Everything else works.</p>}
                  <button type="button" className="play-wide col-span-2" onClick={watch}>
                    <Icon name={playing ? "pause" : "play"} />
                    {playing ? "Pause the flight" : picked === null || t >= duration - 1 ? "Watch the flight" : "Continue the flight"}
                  </button>
                  <p className="col-span-2 text-[13px] text-muted">
                    Views are {elapsed(t)} after take-off, drawn from real elevation, satellite and building data.
                    {showClouds && ` Clouds are the ${monthName(month)} average, not a forecast, and their shapes are made up.`}
                  </p>
                </section>

                <Tabs label="About this flight" tabs={[
                  { id: "sights", label: "What you'll see", content: rec ? <Itinerary rec={rec} units={units} currentS={t} photos={photos} onSeek={seek} /> : null },
                  { id: "options", label: "Options", content: (
                    <div className="grid gap-7">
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
                      <div>
                        <h2 className="mb-2 text-[17px] font-semibold">Window views</h2>
                        <button type="button" className="chip" aria-pressed={showClouds} onClick={() => setStoredClouds(showClouds ? "off" : "on")}>
                          Show typical clouds
                        </button>
                      </div>
                    </div>
                  ) },
                  { id: "about", label: "Route and sources", content: <RouteNote recorded={flight.recorded} /> },
                ]} />

                <div className="flex flex-wrap items-center gap-2 text-[14px] text-muted">
                  <SaveButton key={key} search={key} ready={!!rec && answer?.key === key} input={() => ({
                    flight: { search: key, from: flight.from.iata, to: flight.to.iata, date: query.date, time: query.time,
                      verdict: rec?.side ? `sit on the ${rec.side}` : "either side" },
                    trajectory: flight.trajectory,
                    trackFile: flight.recorded ? (flight.recorded.borrowed?.from ?? flight.from.iata) : null,
                    photoFiles: rec ? mergeSightings(rec, 80).flatMap((x) => photos[x.landmark.id]?.[0] ?? []) : [],
                    workerFiles: [...workerFiles.current, ...(painter?.files ?? [])],
                  })} />
                  <button className="chip" onClick={() => print()}>Print flight guide</button>
                </div>
              </>
            )}
          </div>
        </main>

        <section className="stage" aria-label="Map and window views">
          {showMap && (
            <MapView theme={theme} trajectory={trajectory} from={flight?.from ?? null} to={flight?.to ?? null} player={flight ? player : null}
              state={state} sightings={mapSightings} covered={stage !== "map"} onPick={(s) => seek(s.window.bestS)} />
          )}
          {flight && stage !== "map" && !viewsFail && (
            <LargeWindow painter={painter} side={stage} sightings={sights(stage)} units={units} clouds={showClouds}>
              <button type="button" className="large-window-clouds" aria-pressed={showClouds} onClick={() => setStoredClouds(showClouds ? "off" : "on")}>
                {showClouds ? "Hide clouds" : "Show clouds"}
              </button>
            </LargeWindow>
          )}
          {flight && !viewsFail && (
            <div className="stage-switch" role="group" aria-label="What to show here">
              {([["map", "Map"], ["left", "Left window"], ["right", "Right window"]] as const).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={stage === id} onClick={() => setStage(id)}>{label}</button>
              ))}
            </div>
          )}
        </section>
        {flight && state && (
          <FlightStrip trajectory={flight.trajectory} rec={rec} state={state} departureMs={flight.departureMs}
            playing={playing} units={units} place={place} onSeek={seek} onPlay={play} sights={highlights} player={player} />
        )}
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
            ? `${routeLabel(flight.recorded)}. Flight path data: adsb.lol and AeroWhere by Root Geospatial, ODbL 1.0.`
            : "Estimated route and times."} Your flight may take another path. Clouds are counted as the average for the month. This is not a forecast.</p>
        </div>
      )}
    </>
  );
}

/** The moment to open on: the best sighting from the recommended side, away from the last minutes near the ground if possible. */
function openingS(rec: Recommendation): number {
  const side = rec.side ?? (rec.right.score > rec.left.score ? "right" : "left");
  const worth = (s: Sighting) => s.value * (s.runwayDependent ? 0.5 : 1);
  const best = rec[side].sightings.reduce<Sighting | null>((a, b) => (a && worth(a) >= worth(b) ? a : b), null);
  return best?.window.bestS ?? 0;
}

const longDate = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso));

const shortDate = (iso: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));
function routeLabel(r: RecordedRoute | null): string {
  if (!r) return "Estimated route";
  if (r.borrowed) return `Estimated route, based on a real ${r.borrowed.from} to ${r.borrowed.to} flight`;
  return `Route of a real flight, ${shortDate(r.date)}`;
}

const Out = ({ href, children }: { href: string; children: React.ReactNode }) => <a className="underline" href={href}>{children}</a>;

function RouteNote({ recorded: r }: { recorded: RecordedRoute | null }) {
  return (
    <div className="grid gap-2 text-[14px]">
      <details open>
        <summary>The route</summary>
        <p>
          {!r ? "This route is an estimate: the shortest path between the airports with a typical climb and descent. We have no recorded flight between them."
            : r.borrowed ? `This route is an estimate. We have no recorded flight between these airports, so it follows a real one from ${r.borrowed.from} to ${r.borrowed.to} on ${longDate(r.date)}, adjusted at both ends.`
              : r.flights === 1 ? `This route is a real flight recorded on ${longDate(r.date)}, the only one we have between these airports.`
                : `This route is a real flight from ${longDate(r.date)}, the most typical of the ${r.flights} we have on record.`}{" "}
          {r && r.gapMin > 0 && `No receiver heard the aircraft for about ${elapsed(r.gapMin * 60)}, so that part is drawn straight. `}
          Airlines route around weather and traffic, so yours may go another way.
        </p>
        {r && (
          <p>
            Flight paths: <Out href="https://www.adsb.lol/">adsb.lol</Out>, partly through{" "}
            <Out href="https://source.coop/root-geospatial/flight-tracks">AeroWhere by Root Geospatial</Out>,{" "}
            <Out href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</Out>.
          </p>
        )}
      </details>
      <details>
        <summary>What is real in the window views</summary>
        <p>
          Real: the shape of the ground, its colors from satellite images, the place, size and height of tall buildings, and the position of the sun.
        </p>
        <p>
          Drawn by the app: building colors and windows, the towers and cables of bridges from their published sizes, small ground details,
          the pattern of city lights, and the shapes of clouds. The amount of cloud is an average for the month, not a forecast.
        </p>
      </details>
      <details>
        <summary>Picture and cloud sources</summary>
        <p>
          Satellite colors: contains modified Copernicus Sentinel data 2019 to 2021, partly processed by{" "}
          <Out href="https://registry.opendata.aws/sentinel-s2-l2a-mosaic-120/">Sentinel Hub</Out>,{" "}
          <Out href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</Out>, and{" "}
          <Out href="https://registry.opendata.aws/sentinel-2-l2a-cogs/">Element 84</Out>.
        </p>
        <p>
          Buildings and bridges: <Out href="https://docs.overturemaps.org/attribution/">© OpenStreetMap contributors, Overture Maps Foundation</Out>,{" "}
          <Out href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</Out>.
        </p>
        <p>
          Typical clouds: contains modified Copernicus Climate Change Service information 2013 to 2022, from{" "}
          <Out href="https://doi.org/10.24381/cds.adbb2d47">ERA5</Out>.
        </p>
      </details>
    </div>
  );
}

function VerdictLine({ rec, reasons }: { rec: Recommendation; reasons: string[] }) {
  const left = rec.side === "left";
  return (
    <>
      <h1 id="verdict" tabIndex={-1} className="display text-[38px] outline-none">
        {rec.side ? <>Sit on the <span className={left ? "text-port" : "text-stbd"}>{rec.side}</span></> : "Either side works"}
      </h1>
      <p className="mt-2 text-muted">
        {rec.side ? <>{rec.verdict === "clear" ? "A clear advantage." : "A slight advantage."}{" "}
          {left ? "That is seat A." : "That is usually seat F on single-aisle jets, or J, K or L on wider ones."}</>
          : rec.sparse ? "There is little to see from this flight." : "Neither side has a meaningful advantage."}
      </p>
      {reasons.length > 0 && (
        <details className="mt-3">
          <summary>{rec.side ? `Why the ${rec.side}` : "Why"}</summary>
          <ul className="grid gap-2">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </details>
      )}
    </>
  );
}
