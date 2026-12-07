import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: false,
  poweredByHeader: false,
  serverExternalPackages: ['pg', 'sharp', 'ssh2', 'ssh2-sftp-client', 'nodemailer', 'bcryptjs'],
  experimental: {
    authInterrupts: true,
    serverActions: { bodySizeLimit: '8mb' },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'geolocation=(), microphone=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
