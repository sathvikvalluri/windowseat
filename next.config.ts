import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { NextConfig } from "next";

/** Fingerprint of public/data. It goes into every data address, so browsers can keep files for good. */
function dataVersion(): string {
  const hash = createHash("sha256");
  const files = readdirSync("public/data", { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files.map((x) => `${x.parentPath}/${x.name}`).sort()) hash.update(f).update(readFileSync(f));
  return hash.digest("hex").slice(0, 10);
}

const config: NextConfig = {
  // The Docker image sets this; plain "next start" does not support it.
  output: process.env.BUILD_STANDALONE ? "standalone" : undefined,
  env: { NEXT_PUBLIC_DATA_VERSION: dataVersion() },
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/data/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};
export default config;
