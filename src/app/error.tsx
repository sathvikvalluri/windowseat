"use client";
import { useEffect } from "react";
import { report } from "@/lib/telemetry";

export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => report("error", `render: ${error.message}`), [error]);
  return (
    <main className="mx-auto grid max-w-md gap-4 p-8">
      <h1 className="display text-[38px]">Something broke</h1>
      <p>The page hit an error and stopped. Your saved flights are safe.</p>
      <button className="chip justify-self-start" onClick={reset}>Try again</button>
    </main>
  );
}
