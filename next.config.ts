import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  // The kernel serves this export itself. There is intentionally no Next
  // runtime in the production image.
  output: "export",
  trailingSlash: true,
};
export default nextConfig;
