import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Renamed pages and pages cut from the app, permanently (308) to their new home.
  redirects() {
    return [
      { source: "/spot-perp", destination: "/hedges", permanent: true },
      { source: "/perp-perp", destination: "/advanced", permanent: true },
      { source: "/alerts", destination: "/hedges", permanent: true },
      { source: "/venues", destination: "/hedges", permanent: true },
    ];
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
