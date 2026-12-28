import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "WindowSeat",
    short_name: "WindowSeat",
    description: "Which side of the plane to sit on",
    start_url: "/",
    display: "standalone",
    background_color: "#f6f9f9",
    theme_color: "#f6f9f9",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
