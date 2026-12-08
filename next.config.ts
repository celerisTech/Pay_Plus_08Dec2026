import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  output: process.env.VERCEL ? undefined : 'standalone',
  outputFileTracingRoot: path.join(__dirname),
  outputFileTracingExcludes: {
    '*': [
      '**/node_modules/next/dist/compiled/@ampproject/remapping/**/*',
      '**/node_modules/next/dist/compiled/webpack/**/*',
      '**/AppData/**/*',
      '**/.next/cache/**/*',
      '**/payroll.sqlite',
      '**/payroll.db'
    ]
  },
  experimental: {
    webpackBuildWorker: false,
  },
  serverExternalPackages: ['pdf-parse', 'pdfjs-dist', '@napi-rs/canvas'],
  reactStrictMode: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Credentials', value: 'true' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,DELETE,PATCH,POST,PUT,OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Client-Type, X-Business-Id, x-company-id, x-database-name' },
        ],
      },
    ];
  },
};

export default nextConfig;
