/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  serverExternalPackages: ['adm-zip', 'archiver'],
  webpack: (config) => {
    // 移植自 story-outliner 的 ESM TS 代码使用 "./x.js" 后缀 import，
    // 让 webpack 把 .js 解析回 .ts 源文件
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
    };
    return config;
  },
};
export default nextConfig;
