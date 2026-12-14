import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // "use cache" entries shared by every serverless instance through Turso (see the file's header).
  cacheHandlers: { default: require.resolve("./cache-handlers/turso.mjs") },
  // Renamed pages and pages cut from the app, permanently (308) to their new home.
  redirects() {
    return [
      { source: "/hedges", destination: "/earn", permanent: true },
      { source: "/spot-perp", destination: "/earn", permanent: true },
      { source: "/discover", destination: "/", permanent: true },
      { source: "/advanced", destination: "/scan", permanent: true },
      { source: "/perp-perp", destination: "/scan", permanent: true },
      { source: "/alerts", destination: "/scan", permanent: true },
      { source: "/venues", destination: "/scan", permanent: true },
    ];
  },
  // Portfolio's share card draws the coin's CoinGecko logo on a canvas: the
  // image optimizer serves it same-origin so the canvas stays exportable.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "coin-images.coingecko.com", pathname: "/coins/images/**" },
      { protocol: "https", hostname: "assets.coingecko.com", pathname: "/coins/images/**" },
    ],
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
