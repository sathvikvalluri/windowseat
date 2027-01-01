"use client";
import type { Feature, FeatureCollection, Position } from "geojson";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import {
  type Airport, type Sighting, type Trajectory, type TrajectorySample, destination, norm180,
} from "@/engine";
import { type Theme, mapStyle, planeElement } from "@/lib/map-style";
import type { Player } from "@/lib/player";
import { PolarInset, nearPole } from "./PolarInset";
import { loadTerrainTile } from "@/lib/tiles";

maplibregl.setWorkerUrl("/vendor/maplibre-gl-worker.mjs");
maplibregl.addProtocol("terrain", (request, abort) => loadTerrainTile(request.url, abort));

export interface MapSighting extends Sighting {
  near: boolean;
}

interface Props {
  theme: Theme;
  trajectory: Trajectory | null;
  from: Airport | null;
  to: Airport | null;
  state: TrajectorySample | null;
  /** Moves the plane on every frame. */
  player: Player | null;
  /** Hidden behind a window, so it can rest. */
  covered: boolean;
  sightings: MapSighting[];
  onPick: (s: MapSighting) => void;
}

const collection = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });

/** Keep longitudes continuous so a line can cross the date line without wrapping round the globe. */
function unwrap(points: { lat: number; lon: number }[]): Position[] {
  const out: Position[] = [];
  for (const p of points) {
    const prev = out.at(-1)?.[0];
    out.push([prev === undefined ? p.lon : prev + norm180(p.lon - prev), p.lat]);
  }
  return out;
}

function viewWedge(s: TrajectorySample, side: "left" | "right"): Feature {
  const reach = Math.min(170, 12 + s.altM / 70);
  const axis = s.headingDeg + (side === "right" ? 90 : -90);
  const ring = [{ lat: s.lat, lon: s.lon }];
  for (let a = -58; a <= 58; a += 6) ring.push(destination(s, axis + a, reach));
  ring.push(ring[0]);
  return { type: "Feature", properties: { side }, geometry: { type: "Polygon", coordinates: [unwrap(ring)] } };
}

const webgl = () => {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
};

export default function MapView({ theme, trajectory, from, to, state, player, covered, sightings, onPick }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(0);
  const [supported] = useState(webgl);
  const [follow, setFollow] = useState(false);
  const [terrain3d, setTerrain3d] = useState(false);
  const latest = useRef({ sightings, onPick, theme });
  useEffect(() => { latest.current = { sightings, onPick, theme }; });

  useEffect(() => {
    if (!box.current || !supported) return;
    const map = new maplibregl.Map({
      container: box.current,
      style: mapStyle(latest.current.theme),
      center: [-96, 34],
      zoom: matchMedia("(max-width: 900px)").matches ? 1.1 : 2.4,
      maxPitch: 75,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.on("style.load", () => {
      setReady((n) => n + 1);
    });
    map.on("click", "landmarks", (e) => {
      const id = e.features?.[0]?.properties.id;
      const hit = latest.current.sightings.find((s) => s.landmark.id === id);
      if (hit) latest.current.onPick(hit);
    });
    map.on("mouseenter", "landmarks", () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "landmarks", () => { map.getCanvas().style.cursor = ""; });
    map.on("dragstart", () => setFollow(false));
    return () => { map.remove(); mapRef.current = null; };
  }, [supported]);

  const firstTheme = useRef(theme);
  useEffect(() => {
    if (firstTheme.current === theme) return;
    firstTheme.current = theme;
    mapRef.current?.setStyle(mapStyle(theme), { diff: false });
  }, [theme]);

  const setData = (id: string, features: Feature[]) =>
    mapRef.current?.getSource<maplibregl.GeoJSONSource>(id)?.setData(collection(features));

  // Frame the whole route when it changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !trajectory) return;
    const line = unwrap(trajectory.samples);
    const mid = line[line.length >> 1];
    const bounds = new maplibregl.LngLatBounds();
    line.forEach((p) => bounds.extend(p as [number, number]));
    const long = trajectory.distanceKm > 5500;
    map.stop();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (long) map.easeTo({ center: mid as [number, number], zoom: 1.9, pitch: 0, bearing: 0, duration: reduce ? 0 : 1600 });
    else map.fitBounds(bounds, { padding: 70, maxZoom: 7.5, pitch: 0, bearing: 0, duration: reduce ? 0 : 1600 });
  }, [ready, trajectory]);

  useEffect(() => {
    if (!ready || covered) return;
    if (!trajectory || !state) {
      for (const id of ["route", "view"]) setData(id, []);
      return;
    }
    const line = (points: Position[], flown: boolean): Feature[] =>
      points.length > 1 ? [{ type: "Feature", properties: { flown }, geometry: { type: "LineString", coordinates: points } }] : [];
    const past = trajectory.samples.filter((s) => s.t < state.t);
    const next = trajectory.samples.filter((s) => s.t > state.t);
    setData("route", [...line(unwrap([state, ...next]), false), ...line(unwrap([...past, state]), true)]);
    setData("view", [viewWedge(state, "left"), viewWedge(state, "right")]);
  }, [ready, trajectory, state, covered]);

  // The plane, and the map under it while following, move with the screen and not with React.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !player || !trajectory || covered) return;
    const marker = new maplibregl.Marker({ element: planeElement(theme), rotationAlignment: "map", pitchAlignment: "map" });
    let added = false;
    const move = () => {
      const s = player.state;
      if (!s) return;
      marker.setLngLat([s.lon, s.lat]).setRotation(s.headingDeg);
      if (!added) { marker.addTo(map); added = true; }
      if (follow) map.jumpTo({ center: [s.lon, s.lat], bearing: s.headingDeg });
    };
    move();
    const stop = player.listen(move);
    return () => { stop(); marker.remove(); };
  }, [player, trajectory, follow, covered, theme, supported]);

  useEffect(() => {
    if (!ready) return;
    setData("landmarks", sightings.map((s) => ({
      type: "Feature",
      properties: { id: s.landmark.id, name: s.landmark.name, side: s.both ? "both" : s.side, value: s.value, near: s.near },
      geometry: { type: "Point", coordinates: [s.window.point.lon, s.window.point.lat] },
    })));
  }, [ready, sightings]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setTerrain(terrain3d ? { source: "dem-3d", exaggeration: 1.6 } : null);
  }, [ready, terrain3d]);

  const toggleFollow = () => {
    const map = mapRef.current;
    if (!map || !state) return;
    if (!follow) map.jumpTo({ center: [state.lon, state.lat], zoom: 7.2, pitch: 62, bearing: state.headingDeg });
    else map.easeTo({ pitch: 0, bearing: 0, zoom: Math.min(map.getZoom(), 4), duration: 900 });
    setFollow(!follow);
  };

  if (!supported) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-muted">
        The map needs WebGL, which this browser has turned off. The recommendation and itinerary still work.
      </div>
    );
  }
  return (
    <div className="relative h-full min-h-0">
      {trajectory && state && nearPole(state) && (
        <PolarInset theme={theme} trajectory={trajectory} state={state} sightings={sightings} />
      )}
      <div ref={box} className="h-full w-full" role="region"
        aria-label={from && to ? `Map of the estimated route from ${from.city} to ${to.city}` : "World map"} />
      {trajectory && (
        <div className="map-buttons absolute right-3 top-3 flex gap-2">
          <button className="map-button" aria-pressed={follow} onClick={toggleFollow}>Follow plane</button>
          <button className="map-button" aria-pressed={terrain3d} onClick={() => setTerrain3d(!terrain3d)}>3D terrain</button>
        </div>
      )}
    </div>
  );
}
