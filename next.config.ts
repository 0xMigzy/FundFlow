import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Pages cut from the app; temporary (307) so browsers don't cache them.
  redirects() {
    return ["/perp-perp", "/alerts", "/venues"].map((source) => ({ source, destination: "/spot-perp", permanent: false }));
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
