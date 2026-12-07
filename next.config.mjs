/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
  },
  // GramJS uses raw TCP sockets and dynamic requires; keep it out of the server bundle.
  serverExternalPackages: ['pg', 'telegram', 'undici', 'fetch-socks'],
  // The server applies pending migrations on its first query, so the SQL files must ship with every function.
  outputFileTracingIncludes: {
    '/**': ['./db/migrations/*.sql'],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          {
            key: 'Content-Security-Policy-Report-Only',
            value: "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'",
          },
        ],
      },
    ]
  },
}

export default nextConfig
