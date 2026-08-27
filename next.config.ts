import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Bolt driver is a server-only dependency. Keeping it external stops
  // Next from trying to bundle its Node built-ins into the serverless output.
  serverExternalPackages: ["neo4j-driver"],
};

export default nextConfig;
