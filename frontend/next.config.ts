import type { NextConfig } from "next";

const API_URL = process.env.LUMINA_API_URL ?? "http://localhost:8000";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Proxy /api/* to FastAPI so the browser only talks to one origin.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
