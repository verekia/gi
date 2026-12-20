/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  reactCompiler: true,
  output: 'export',
  trailingSlash: true,
  allowedDevOrigins: ['rc.dev'],
}

export default nextConfig
