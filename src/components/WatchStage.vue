<template>
  <div class="stage">
    <div class="top glass">
      <ChannelLogo :logo="st.logo" :name="st.name" :size="36" />
      <div class="meta">
        <b>{{ st.name }}</b>
        <span>
          <i class="cc">{{ st.country }}</i>
          {{ st.place }}<template v-if="st.categories && st.categories.length"> · {{ st.categories.join(' / ') }}</template>
          <template v-if="st.group"> · {{ GROUP_LABEL[st.group] }}</template>
          <em v-if="lineCount > 1">线路 {{ line + 1 }}/{{ lineCount }}</em>
        </span>
      </div>

      <span class="stat" :class="status">
        <i class="dot" />{{ STATUS_TEXT[status] || '待播放' }}
      </span>

      <div v-if="levels.length > 1" class="pick">
        <button :class="{ on: level === -1 }" @click="player.setLevel(-1)">自动</button>
        <button
          v-for="l in levels"
          :key="l.index"
          :class="{ on: level === l.index }"
          @click="player.setLevel(l.index)"
        >{{ levelLabel(l) }}</button>
      </div>

      <div v-if="lineCount > 1" class="pick">
        <button
          v-for="(s, i) in streams"
          :key="s.url"
          :class="{ on: i === line }"
          :title="s.url"
          @click="player.pickLine(i)"
        >线路 {{ i + 1 }}<b v-if="s.quality"> {{ s.quality }}</b></button>
      </div>

      <div class="ops">
        <button class="ic" :title="isFull ? '退出全屏' : '全屏'" @click="toggleFull">
          <svg v-if="!isFull" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />
          </svg>
        </button>
        <button class="ic" title="关闭浮层" @click="closeStage">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M5 5l14 14M19 5L5 19" />
          </svg>
        </button>
      </div>
    </div>

    <div class="body">
      <div
        ref="fullEl"
        class="frame"
        :class="{ 'is-full': isFull }"
        @pointermove="isFull && wakeHud()"
      >
        <div class="screen">
          <video
            ref="videoRef"
            class="tv"
            playsinline
            autoplay
            @click="player.toggle()"
            @contextmenu.prevent
          />
          <div v-if="status !== 'playing'" class="veil">
            <button
              v-if="status === 'paused' || status === 'idle'"
              class="big"
              title="播放"
              @click="player.toggle()"
            >
              <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
                <path d="M8 5l11 7-11 7z" />
              </svg>
            </button>
            <template v-else-if="status === 'loading'">
              <span class="ring" />
              <p v-if="message" class="note">{{ message }}</p>
            </template>
            <div v-else class="bad">
              <b>{{ message || '这条流播不起来' }}</b>
              <button v-if="streams.length" class="op" @click="player.pickLine(0)">换第一条线路重试</button>
            </div>
          </div>

          <!-- 全屏时顶栏底栏都不在 top layer 里，退出和暂停得留在画面内 -->
          <div
            v-if="isFull"
            class="hud glass"
            :class="{ idle: hudIdle }"
            @pointerenter="holdHud"
            @pointerleave="wakeHud"
          >
            <button class="ic" :title="status === 'playing' ? '暂停' : '播放'" @click="player.toggle()">
              <svg v-if="status === 'playing'" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
              </svg>
              <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <path d="M8 5l11 7-11 7z" />
              </svg>
            </button>
            <button class="ic" title="退出全屏" @click="toggleFull">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="foot glass">
      <p class="src" :title="currentUrl">{{ currentUrl }}</p>
      <p class="hint">Esc 关闭 · 空格暂停 · 点画面切换</p>
      <button class="ic play" :title="status === 'playing' ? '暂停' : '播放'" @click="player.toggle()">
        <svg v-if="status === 'playing'" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
          <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
        </svg>
        <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
          <path d="M8 5l11 7-11 7z" />
        </svg>
      </button>
    </div>
  </div>
</template>

<script>
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChannelLogo from './ChannelLogo.vue'
import { GROUP_LABEL } from '../lib/constants'

const STATUS_TEXT = { loading: '接入中', playing: '直播中', paused: '已暂停', error: '播放失败' }
const BLANK = { name: '', logo: '', country: '', place: '' }
// 全屏控制浮层的停留时间；鼠标一动就重新计时
const HUD_DWELL = 2600

export default {
  name: 'WatchStage',
  components: { ChannelLogo },
  emits: ['close'],
  setup(props, { emit }) {
    const player = inject('player')
    const videoRef = ref(null)
    // 全屏要落在 .frame 上：样式里的 .frame:fullscreen 只认真正进 top layer 的那个元素
    const fullEl = ref(null)
    const isFull = ref(false)
    const hudIdle = ref(false)

    const st = computed(() => player.station.value || BLANK)
    const line = computed(() => player.line.value)
    const lineCount = computed(() => player.lineCount.value)
    const levels = computed(() => player.levels.value)
    const level = computed(() => player.level.value)
    const status = computed(() => player.status.value)
    const message = computed(() => player.message.value)
    const streams = computed(() => (player.station.value ? player.station.value.streams : []))
    const currentUrl = computed(() => (streams.value[line.value] || {}).url || '')

    onMounted(() => player.bindVideo(videoRef.value))
    onBeforeUnmount(() => player.bindVideo(null))

    const levelLabel = l => (l.height ? `${l.height}p` : `${Math.round((l.bitrate || 0) / 1000)}k`)

    let hudTimer = 0
    const nativeFull = () => document.fullscreenElement || document.webkitFullscreenElement || null

    function holdHud() {
      hudIdle.value = false
      clearTimeout(hudTimer)
      hudTimer = 0
    }

    // 鼠标一动就亮回来，停留期满再淡出；暂停/报错时不淡出，不然播放按钮也跟着没了
    function wakeHud() {
      holdHud()
      if (status.value !== 'playing') return
      hudTimer = setTimeout(() => { hudIdle.value = true }, HUD_DWELL)
    }

    // 全屏状态只认 fullscreenchange：Esc、浏览器工具栏、别的元素抢全屏都走这里
    const onFullChange = () => {
      isFull.value = nativeFull() === fullEl.value
      if (isFull.value) wakeHud()
      else holdHud()
    }

    watch(status, s => { if (isFull.value && s !== 'playing') holdHud() })

    const exitFull = () => {
      const exit = document.exitFullscreen || document.webkitExitFullscreen
      if (exit) Promise.resolve(exit.call(document)).catch(() => {})
    }

    const toggleFull = () => {
      if (nativeFull()) { exitFull(); return }
      const el = fullEl.value
      if (!el) return
      const request = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen
      if (request) {
        // 手势失效、页面被策略限制时会 reject，吞掉就行，不该动播放状态
        Promise.resolve(request.call(el)).catch(() => {})
        return
      }
      // iOS Safari 只肯让 <video> 自己全屏，退而求其次交给内核
      const v = videoRef.value
      if (v && v.webkitEnterFullscreen) { try { v.webkitEnterFullscreen() } catch (e) { /* 不支持就算了 */ } }
    }

    // 关掉浮层时顺手退全屏，否则画面没了还卡在全屏态里
    const closeStage = () => {
      if (nativeFull()) exitFull()
      emit('close')
    }

    onMounted(() => {
      document.addEventListener('fullscreenchange', onFullChange)
      document.addEventListener('webkitfullscreenchange', onFullChange)
    })
    onBeforeUnmount(() => {
      document.removeEventListener('fullscreenchange', onFullChange)
      document.removeEventListener('webkitfullscreenchange', onFullChange)
      clearTimeout(hudTimer)
      if (nativeFull()) exitFull()
    })

    return {
      player, st, videoRef, fullEl, line, lineCount, levels, level, status, message,
      streams, currentUrl, STATUS_TEXT, GROUP_LABEL, levelLabel,
      isFull, hudIdle, toggleFull, wakeHud, holdHud, closeStage
    }
  }
}
</script>

<style scoped>
.stage {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: 18px;
  padding: 22px clamp(16px, 4vw, 54px);
  background: rgba(4, 9, 22, 0.72);
  backdrop-filter: blur(30px) saturate(1.2);
}

.top,
.foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 18px;
  border-radius: var(--radius-lg);
}

.top {
  flex-wrap: wrap;
}

.meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.meta b {
  font-size: 16px;
}

.meta span {
  font-size: 11.5px;
  color: var(--text-mid);
  letter-spacing: 0.3px;
}

.meta em {
  font-style: normal;
  margin-left: 6px;
  color: var(--accent);
}

.stat {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-mid);
  white-space: nowrap;
}

.stat .dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.stat.playing {
  color: var(--accent);
}

.stat.playing .dot {
  animation: pulse 1.6s var(--ease) infinite;
}

.stat.loading {
  color: #ffd79a;
}

.stat.error {
  color: #ff9a9a;
}

@keyframes pulse {
  50% { opacity: 0.35; transform: scale(0.75); }
}

.pick {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: auto;
  scrollbar-width: none;
}

.pick button {
  padding: 6px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--text-mid);
  white-space: nowrap;
}

.pick button.on {
  background: var(--accent);
  color: #041018;
  font-weight: 600;
}

.pick button b {
  font-weight: 500;
  opacity: 0.7;
}

.ops {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.ic {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-hi);
  transition: 0.2s var(--ease);
}

.ic:hover {
  background: rgba(255, 255, 255, 0.15);
}

.body {
  display: grid;
  place-items: center;
  min-height: 0;
}

.frame {
  width: min(1080px, 96vw);
  aspect-ratio: 16 / 9;
  max-height: 100%;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: #000;
  box-shadow: 0 60px 130px -50px #000, 0 0 0 1px rgba(255, 255, 255, 0.08);
}

/* is-full 是按 fullscreenchange 打的标，给不认 :fullscreen 前缀的老 Safari 兜个底 */
.frame:fullscreen,
.frame.is-full {
  width: 100vw;
  height: 100vh;
  max-height: none;
  border-radius: 0;
  aspect-ratio: auto;
}

.screen {
  position: relative;
  width: 100%;
  height: 100%;
  background: #000;
}

.tv {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}

.veil {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(4, 9, 22, 0.78);
}

/* 全屏画面内的唯一出口：贴右下角，静置两秒多就淡下去，鼠标一动又回来 */
.hud {
  position: absolute;
  right: 22px;
  bottom: 24px;
  display: flex;
  gap: 6px;
  padding: 5px;
  border-radius: 999px;
  transition: opacity 0.32s var(--ease), transform 0.32s var(--ease);
}

.hud.idle {
  opacity: 0;
  transform: translateY(10px);
  pointer-events: none;
}

.big {
  width: 74px;
  height: 74px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--accent);
  color: #041018;
  box-shadow: 0 0 0 10px var(--accent-glow);
  transition: 0.24s var(--ease);
}

.big:hover {
  transform: scale(1.06);
}

.ring {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.14);
  border-top-color: var(--accent);
  animation: spin 1.1s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.note {
  margin: 0;
  max-width: 440px;
  padding: 0 20px;
  text-align: center;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-low);
}

.bad {
  display: grid;
  justify-items: center;
  gap: 14px;
  max-width: 480px;
  padding: 0 20px;
  text-align: center;
}

.bad b {
  font-size: 14px;
  font-weight: 500;
  line-height: 1.6;
  color: #ffd7d7;
}

.op {
  padding: 9px 16px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  font-size: 12px;
  transition: 0.2s var(--ease);
}

.op:hover {
  background: var(--accent);
  color: #041018;
}

.foot {
  justify-content: space-between;
}

.src {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 10.5px;
  color: var(--text-low);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint {
  font-size: 11px;
  color: var(--text-low);
  white-space: nowrap;
}

.play {
  flex: none;
}

@media (max-width: 860px) {
  .hint { display: none; }
}
</style>
