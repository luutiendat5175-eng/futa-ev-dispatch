import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The circular “N” is the Next.js development indicator, not an app button.
  // Hide it so the operational dashboard has no developer-only controls.
  devIndicators: false,
  env: {
    NEXT_PUBLIC_DISPATCH_BUILD_AT: new Date().toISOString(),
    NEXT_PUBLIC_DISPATCH_BUILD_VERSION: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? '',
  },
};

export default nextConfig;
