/** Changes whenever anything in public/data does, so a cached file is never stale. Set in next.config.ts. */
export const DATA_VERSION = process.env.NEXT_PUBLIC_DATA_VERSION ?? "dev";

/** Address of a file in public/data. */
export const dataUrl = (path: string) => `/data/${path}?v=${DATA_VERSION}`;
