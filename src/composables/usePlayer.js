import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'

const HLS_MIME = 'application/vnd.apple.mpegurl'
let HlsCtor = null
let hlsLoadFailed = false

// 跨源流必须由 /proxy 转发（源站几乎不发 CORS 头），UA/ref 也交给代理带上
export function sourceUrl(s) {
  let u
  try { u = new URL(s.url, window.location.href) } catch (e) { return '' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  if (u.origin === window.location.origin) return u.href
  const q = new URLSearchParams({ u: s.url })
  if (s.ua) q.set('ua', s.ua)
  if (s.ref) q.set('ref', s.ref)
  return '/proxy?' + q.toString()
}

// 走 /proxy 时真实地址是 urlencode 进 u 参数的，直接拿整串去匹配会把
// 「.m3u8?auth=xxx」看成「.m3u8%3Fauth%3Dxxx」而漏判，跨境 GSLB 那批卫视源全带查询串，
// 一旦被当成非 HLS 直链，Chromium 放不出来，画面就停在第一帧不动
const isM3u8 = u => {
  const m = /[?&]u=([^&]+)/.exec(u || '')
  const target = m ? decodeURIComponent(m[1]) : (u || '')
  return /\.m3u8(?:$|\?)/i.test(target)
}

export function usePlayer() {
  const videoEl = shallowRef(null)
  const station = shallowRef(null)
  const status = ref('idle') // idle | loading | playing | paused | error
  const message = ref('')
  const fatal = ref('')
  const line = ref(0)
  const levels = ref([])
  const level = ref(-1) // -1 表示自动
  const volume = ref(0.8)
  const muted = ref(false)

  let hls = null
  let token = 0
  let reason = ''
  let mediaRetries = 0
  // 换台瞬间旧引擎拆 MediaSource 会在 <video> 上冒一个 error 事件；那会儿新的
  // hls 实例可能还没建好（动态 import 是异步的），单看 hls 是否为 null 会把它
  // 当成「新线路加载失败」，连健康的新台都直接报「线路都试过了」
  let engineMode = '' // hls | direct
  let directUrl = ''
  let mountAt = 0
  // 直播源断流是常态，先原地重连几次再考虑换线路；按线路计数，换线路等于重新机会
  const NET_RETRY = 2
  let netRetries = 0
  let netRetryLine = -1
  // hls.js 的分片超时是 20s×2 次重试，慢线能静默转一分钟；用户只会以为卡死。
  // 挂载后迟迟不出画面就先自己换线，报错比干等强
  const START_MS = 18000
  let startTimer = 0

  const lineCount = computed(() => (station.value ? station.value.streams.length : 0))
  const playing = computed(() => status.value === 'playing')

  function clearStartTimer() {
    if (startTimer) { clearTimeout(startTimer); startTimer = 0 }
  }

  function watchStart(my) {
    clearStartTimer()
    startTimer = setTimeout(() => {
      startTimer = 0
      if (my !== token || status.value === 'playing' || status.value === 'error') return
      advance('响应太慢')
    }, START_MS)
  }

  function destroyEngine() {
    clearStartTimer()
    if (hls) { hls.destroy(); hls = null }
    levels.value = []
    level.value = -1
    mediaRetries = 0
  }

  // my 是本次挂载的令牌：换台/换线路/失败之后，旧 play() 的拒绝不该再改状态
  function attemptPlay(my, left = 2) {
    const v = videoEl.value
    if (!v) return
    const p = v.play()
    if (!p || !p.catch) return
    p.catch(err => {
      if (my !== token) return
      const name = err && err.name
      if (name === 'AbortError') { // 被 load() 打断，等缓冲就绪后再推一把
        if (left > 0) setTimeout(() => { if (my === token) attemptPlay(my, left - 1) }, 500)
        return
      }
      if (name === 'NotAllowedError') {
        muted.value = true
        v.muted = true
        v.play().catch(() => advance('浏览器拒绝播放'))
        return
      }
      advance('播放器无法启动')
    })
  }

  function fail(msg) {
    token += 1
    destroyEngine()
    status.value = 'error'
    message.value = msg
  }

  // 当前线路失败：还有备用线路就自动顺延，全试完才报错
  function advance(why) {
    reason = why
    const st = station.value
    const next = line.value + 1
    if (st && next < st.streams.length) {
      line.value = next
      mount(`第 ${next} 条线路${why}，正在切到第 ${next + 1} 条`)
      return
    }
    const n = st ? st.streams.length : 1
    fail(n > 1 ? `${n} 条线路都试过了：${reason}` : reason)
  }

  async function mount(note = '') {
    const st = station.value
    const v = videoEl.value
    if (!st || !v) return
    const s = st.streams[line.value]
    const url = s ? sourceUrl(s) : ''
    destroyEngine()
    token += 1
    const my = token
    mountAt = Date.now()
    status.value = 'loading'
    // 探针量过这条线跑不满码率：先说实话，别让用户以为在正常加载
    message.value = note || (s && s.rt === false ? '这条线路实测带宽不足，可能一直缓冲' : '')
    reason = ''
    fatal.value = ''
    if (!url) return fail('线路地址不可用')

    v.muted = muted.value
    v.volume = volume.value

    if (isM3u8(url)) {
      engineMode = 'hls'
      if (hlsLoadFailed) {
        if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = url; v.src = url; attemptPlay(my); watchStart(my); return }
        return fail('hls.js 未能加载，且浏览器不能原生播放 HLS')
      }
      let Hls = HlsCtor
      if (!Hls) {
        try {
          const m = await import('hls.js')
          Hls = m.default || m.Hls
          HlsCtor = Hls
        } catch (e) {
          hlsLoadFailed = true
          if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = url; v.src = url; attemptPlay(my); watchStart(my); return }
          return fail('hls.js 未能加载，且浏览器不能原生播放 HLS')
        }
      }
      if (my !== token) return
      // Chromium 会把 mpegurl 报成 canPlayType="maybe" 却根本放不出来，
      // 所以只要 MSE 可用就一律走 hls.js，原生 HLS 只留给没有 MSE 的浏览器
      if (!Hls.isSupported()) {
        if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = url; v.src = url; attemptPlay(my); watchStart(my); return }
        return fail('浏览器既不支持 MSE，也无法原生播放 HLS')
      }

      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 15,
        // 3 个分片的老起点看着「稳」，实际是让用户多等一整片的时间才出画面
        liveSyncDurationCount: 2,
        // 死镜像的挂起要早点判负，好顺延到下一条线路
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 0,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 2
      })
      hls.attachMedia(v)
      hls.on(Hls.Events.MANIFEST_PARSED, (e, data) => {
        if (my !== token) return
        // 用数组下标而不是 l.level：hls 会按码率重排、还可能丢掉重复码率，
        // l.level 是原始清单里的序号，拿它当 currentLevel 会越界
        levels.value = (data.levels || []).map((l, i) => ({
          index: i,
          bitrate: l.bitrate,
          height: l.height || 0,
          name: l.name || ''
        }))
        attemptPlay(my)
        watchStart(my)
      })
      hls.on(Hls.Events.LEVEL_SWITCHED, (e, data) => { if (my === token) level.value = data.level })
      hls.on(Hls.Events.ERROR, (e, data) => { if (my === token) onHlsError(data, my) })
      hls.loadSource(url)
      return
    }

    return fallbackDirect(v, url, my)
  }

  // 非 m3u8（mp4/ts 直链）交给浏览器自己加载
  function fallbackDirect(v, url, my) {
    engineMode = 'direct'
    directUrl = url
    v.src = url
    watchStart(my)
    v.addEventListener('loadedmetadata', () => { if (my === token) attemptPlay(my) }, { once: true })
  }

  // 恢复动作要落在“还活着的那个实例”上：换台/换线路之后旧的延时不能再生效。
  // recoverMediaError 会重挂一个空的 MediaSource，不重新拉流并推一把播放，画面就停在 0
  function reloadAfter(delay, my) {
    const eng = hls
    setTimeout(() => {
      if (eng !== hls || my !== token || !videoEl.value) return
      eng.startLoad()
      attemptPlay(my)
    }, delay)
  }

  function onHlsError(data, my) {
    const T = HlsCtor.ErrorTypes
    // 非致命错误（卡顿、轻微解码问题）hls.js 自己会重试，这里再插一手反而不停重置
    if (!data.fatal) return
    fatal.value = `${data.type}/${data.details}`
    if (data.type === T.MEDIA_ERROR && mediaRetries < 2) {
      mediaRetries += 1
      hls.recoverMediaError()
      reloadAfter(400, my)
      return
    }
    if (data.type === T.NETWORK_ERROR) {
      const d = data.details
      if (line.value !== netRetryLine) { netRetryLine = line.value; netRetries = 0 }
      // 播到一半断的流，换线路往往同样断；先让 hls 自己接着拉
      if (netRetries < NET_RETRY) {
        netRetries += 1
        status.value = 'loading'
        message.value = `源站连接中断，正在重连（${netRetries}/${NET_RETRY}）`
        reloadAfter(1500, my)
        return
      }
      advance(d === 'manifestLoadError' || d === 'manifestLoadTimeOut'
        ? '拉不到播放清单（可能已失效或需要防盗链签名）'
        : '与源站连接中断')
      return
    }
    advance(data.details === 'internalException' ? '播放内核异常' : '无法解码该流')
  }

  function playStation(st) {
    if (!st || !st.streams || !st.streams.length) return
    station.value = st
    line.value = 0
    mount()
  }

  function pickLine(i) {
    const st = station.value
    if (!st || i < 0 || i >= st.streams.length || i === line.value) return
    line.value = i
    mount()
  }

  function toggle() {
    const v = videoEl.value
    if (!v || !station.value) return
    if (status.value === 'error' || status.value === 'idle') { line.value = 0; mount(); return }
    if (status.value === 'playing') v.pause()
    else attemptPlay(token)
  }

  function stop() {
    destroyEngine()
    token += 1
    const v = videoEl.value
    if (v) { v.removeAttribute('src'); v.load() }
    station.value = null
    line.value = 0
    status.value = 'idle'
    message.value = ''
    fatal.value = ''
    reason = ''
  }

  function setLevel(i) {
    level.value = i
    if (hls) hls.currentLevel = i
  }

  function setVolume(v) {
    const x = Math.max(0, Math.min(1, Number(v) || 0))
    volume.value = x
    muted.value = x === 0
    if (videoEl.value) {
      videoEl.value.volume = x
      videoEl.value.muted = x === 0
    }
  }

  function toggleMute() {
    setMuted(!muted.value)
    if (!muted.value && !volume.value) setVolume(0.6)
  }

  function setMuted(m) {
    muted.value = !!m
    if (videoEl.value) videoEl.value.muted = !!m
  }

  function bindVideo(el) {
    videoEl.value = el
    if (!el) return
    el.addEventListener('playing', () => {
      clearStartTimer()
      if (status.value === 'error') return
      status.value = 'playing'
      fatal.value = '' // 重连成功就别再挂着上一次的错误
      if (message.value) message.value = ''
    })
    el.addEventListener('pause', () => { if (status.value === 'playing') status.value = 'paused' })
    el.addEventListener('waiting', () => { if (status.value === 'playing') status.value = 'loading' })
    el.addEventListener('error', () => {
      if (status.value === 'error' || engineMode === 'hls') return // hls.js 的致命错误自有回调处理
      // 换台瞬间旧 MediaSource 的拆卸错误可能晚一步冒出来；新线路是直链时
      // currentSrc 还没换成新地址，这种也一律不算数
      if (Date.now() - mountAt < 800) return
      if (directUrl && el.currentSrc !== directUrl) return
      advance('源无法加载')
    })
    el.volume = volume.value
    el.muted = muted.value
  }

  onBeforeUnmount(() => destroyEngine())

  const playerApi = {
    videoEl, station, status, message, playing, fatal,
    line, lineCount, levels, level, volume, muted,
    bindVideo, playStation, pickLine, mount, toggle, stop,
    setLevel, setVolume, setMuted, toggleMute
  }

  // 供开发期调试与浏览器自动化断言使用
  if (process.env.NODE_ENV === 'development') window.__player = playerApi

  return playerApi
}
