import { defineConfig, loadEnv } from 'vite';

// 开发和预览时在同一个端口上提供 /api/*（账号、记录、照片、盲盒）。上线时由 server/index.js 提供。
const api = () => {
  // 不能返回 use() 的结果：Vite 会把钩子的返回值当作“稍后执行的函数”来调用
  const mount = (server) => {
    server.middlewares.use(async (req, res, next) => {
      const { apiMiddleware } = await import('./server/api.js');
      apiMiddleware(req, res, next);
    });
  };
  return { name: 'meiri-api', configureServer: mount, configurePreviewServer: mount };
};

export default defineConfig(({ mode }) => {
  // 让 .env 里的密钥只进入服务端进程，不暴露给前端代码
  const env = loadEnv(mode, process.cwd(), ['ANTHROPIC_', 'MEIRI_']);
  for (const [k, v] of Object.entries(env)) process.env[k] ??= v;
  return {
    plugins: [api()],
    // 数据库文件变化不要触发页面刷新
    server: { watch: { ignored: ['**/data/**'] } },
  };
});
