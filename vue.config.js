const { defineConfig } = require('@vue/cli-service')

// stream-proxy 是 ESM，vue.config.js 是 CJS，用缓存的动态 import 衔接
const loadProxy = (() => {
  let p = null
  return () => (p ||= import('./tools/stream-proxy.mjs').then(m => {
    m.loadAllowedHosts()
    return m
  }))
})()

module.exports = defineConfig({
  transpileDependencies: true,
  // dist 会被 tools/serve.mjs 直接对外托管，带上 source map 等于把源码一起公开；
  // 开发时的断点调试不受影响，dev server 那份 map 照旧
  productionSourceMap: false,
  devServer: {
    // 允许通过 cloudflared quick tunnel 域名访问（否则 webpack-dev-server 报 Invalid Host header）
    allowedHosts: ['.trycloudflare.com'],
    setupMiddlewares(middlewares) {
      // 开发服务器起来后把每日源同步排上（NOSYNC=1 可关）。
      // 同步在独立子进程里跑，不占 dev server 的事件循环
      import('./tools/auto-sync.mjs').then(m => m.startAutoSync())
      middlewares.unshift({
        name: 'stream-proxy',
        middleware: (req, res, next) => {
          if (!String(req.url).startsWith('/proxy')) return next()
          loadProxy().then(m => m.streamProxy(req, res, next))
        }
      })
      return middlewares
    }
  }
})
