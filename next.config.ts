import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The circular “N” is the Next.js development indicator, not an app button.
  // Hide it so the operational dashboard has no developer-only controls.
  devIndicators: false,
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    ] }];
  },
  env: {
    NEXT_PUBLIC_DISPATCH_BUILD_AT: new Date().toISOString(),
    NEXT_PUBLIC_DISPATCH_BUILD_VERSION: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? '',
  },
};

export default nextConfig;
