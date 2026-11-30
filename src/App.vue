<template>
  <div class="app">
    <GlobeCanvas
      v-if="!loading"
      :countries="countries"
      :pins="pins"
      :active-id="current ? current.id : ''"
      :active-country="regionKey"
      :focus="focus"
      @pin-click="onPin"
      @pin-hover="hover = $event"
      @country-click="onCountry"
      @blank-click="closeRegion"
    />

    <div v-if="loading" class="boot">
      <span class="ring" />
      <p>正在铺开这颗星球…</p>
    </div>

    <p v-if="error" class="err glass">{{ error }}</p>

    <TopBar
      v-model="group"
      v-model:query="query"
      v-model:fav-only="favOnly"
      v-model:proven-only="provenOnly"
      :counts="counts"
      :hidden="hidden"
    />

    <div class="legend glass">
      <span><i class="lg big" />央视 · 各国综合台</span>
      <span><i class="lg" />卫视 · 垂类频道</span>
      <span><i class="lg small" />地方台 · 小众台</span>
      <span><i class="lg on" />正在观看</span>
      <span><i class="lg dim" />空心圈 · 本机播不通，原因写在徽标上</span>
      <b>{{ legendFoot }}</b>
    </div>

    <button class="ride glass" :class="{ tuck: panelOpen }" :title="HINTS[1]" @click="randomRide">
      <span class="balloon">◉</span>
      <span>随机起飞</span>
    </button>

    <p class="tip">{{ HINTS[0] }}</p>

    <div v-if="hover" ref="hoverEl" class="hover glass" :style="hoverStyle">
      <b>{{ hover.name }}</b>
      <span v-if="hover.en && hover.en !== hover.name" class="en">{{ hover.en }}</span>
      <span><i class="cc">{{ hover.country }}</i> {{ hover.place || '坐标未标定' }} · {{ GROUP_LABEL[hover.group] }}</span>
      <span>{{ hoverMeta }}</span>
    </div>

    <StationPanel
      :open="panelOpen"
      :title="panelTitle"
      :items="panelItems"
      :active-id="current ? current.id : ''"
      :favorites="favorites"
      :proven-only="provenOnly"
      @close="closeRegion"
      @pick="play"
      @toggle-fav="toggleFavorite"
      @show-all="provenOnly = false"
      @random="randomRide"
    />

    <PlayerBar
      :station="current"
      :playing="playing"
      :status="status"
      :message="message"
      :line="line"
      :volume="volume"
      :muted="muted"
      @toggle="player.toggle()"
      @update:volume="player.setVolume"
      @toggle-mute="player.toggleMute()"
      @prev="step(-1)"
      @next="step(1)"
      @expand="stage = true"
      @close="stopAll"
    />

    <transition name="fade">
      <WatchStage v-show="stage" @close="stage = false" />
    </transition>
  </div>
</template>

<script>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import GlobeCanvas from './components/GlobeCanvas.vue'
import TopBar from './components/TopBar.vue'
import StationPanel from './components/StationPanel.vue'
import PlayerBar from './components/PlayerBar.vue'
import WatchStage from './components/WatchStage.vue'
import { useStations } from './composables/useStations'
import { usePlayer } from './composables/usePlayer'
import { DEAD_LABEL, GROUP_LABEL, HINTS } from './lib/constants'

export default {
  name: 'App',
  components: { GlobeCanvas, TopBar, StationPanel, PlayerBar, WatchStage },
  setup() {
    const {
      stations, countries, loading, error, group, query, favorites,
      provenOnly, hidden, visible, counts, load, toggleFavorite
    } = useStations()
    const player = usePlayer()
    provide('player', player)

    const place = ref('')
    const region = ref(null)
    const favOnly = ref(false)
    const hover = ref(null)
    const hoverEl = ref(null)
    const hoverStyle = ref({ left: '0px', top: '0px' })
    const current = ref(null)
    const stage = ref(false)
    const focus = ref(null)

    const { playing, status, message, line, volume, muted } = player

    // 悬停卡跟着光标走。地球上有近七千个光点，本就在勉强维持帧数，所以位置
    // 更新用 rAF 合帧：一帧最多写一次样式，鼠标事件再密也不会堆成两次重排。
    const TIP_GAP = 16
    let lastPt = { x: 0, y: 0 }
    let tipFrame = 0

    function placeTip() {
      tipFrame = 0
      const el = hoverEl.value
      if (!el) return
      const w = el.offsetWidth
      const h = el.offsetHeight
      // 靠边就翻到光标另一侧，不然卡片的下半截永远看不全
      let x = lastPt.x + TIP_GAP
      let y = lastPt.y + TIP_GAP
      if (x + w > window.innerWidth - 8) x = lastPt.x - TIP_GAP - w
      if (y + h > window.innerHeight - 8) y = lastPt.y - TIP_GAP - h
      hoverStyle.value = { left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` }
    }

    function onPointerMove(e) {
      lastPt = { x: e.clientX, y: e.clientY }
      if (!hover.value || tipFrame) return
      tipFrame = requestAnimationFrame(placeTip)
    }

    watch(hover, s => { if (s) nextTick(placeTip) })

    const hoverMeta = computed(() => {
      const s = hover.value
      if (!s) return ''
      const n = (s.streams || []).length
      const q = (s.streams || []).map(x => x.quality).filter(Boolean)
      const best = ['4K', '2160p', '1080p', '720p', '480p', '360p'].find(k => q.includes(k)) || q[0]
      // 空心圈不能只说「没试通」：公网镜像失效和跨境被掐是两回事，前者换网络也没用
      const why = s.proven ? '' : ' · ' + (DEAD_LABEL[s.dead] || DEAD_LABEL.unk)[0]
      return `${n} 条线路${best ? ' · 实测最高 ' + best : ''}${why}`
    })

    const pins = computed(() => (favOnly.value
      ? visible.value.filter(s => favorites.value.has(s.id))
      : visible.value))

    // 过滤一开光点少一半，得说清楚，不然像数据挂了
    const legendFoot = computed(() =>
      `${pins.value.length} 光点 · ${countries.value.length} 国家和地区 · 点一块地列出它的频道` +
      (provenOnly.value && hidden.value ? ` · 已收起 ${hidden.value} 个本机播不通的` : ''))

    const regionKey = computed(() => (region.value ? region.value.iso || region.value.name : ''))

    const panelItems = computed(() => {
      if (query.value.trim()) return pins.value
      if (place.value) return pins.value.filter(s => s.place === place.value)
      if (region.value) {
        const r = region.value
        return pins.value.filter(s => s.country === r.iso || (!r.iso && s.place === r.name))
      }
      return []
    })

    const panelTitle = computed(() => {
      if (query.value.trim()) return `搜索「${query.value.trim()}」`
      if (place.value) return place.value
      if (region.value) return region.value.name
      return '频道'
    })

    const panelOpen = computed(() => !!(query.value.trim() || place.value || region.value))

    const closeRegion = () => {
      region.value = null
      place.value = ''
      query.value = ''
    }

    const play = s => {
      current.value = s
      player.playStation(s)
      stage.value = true
      place.value = s.place
      focus.value = { lat: s.lat, lng: s.lng, k: Date.now() }
    }

    const stopAll = () => {
      player.stop()
      current.value = null
      stage.value = false
    }

    const onPin = s => {
      if (!s) return
      const same = s.place === place.value && panelOpen.value
      place.value = s.place
      // 点的是刚选中的那个国家里的台，凸起就留着
      if (region.value && region.value.iso && region.value.iso !== s.country) region.value = null
      focus.value = { lat: s.lat, lng: s.lng, k: Date.now() }
      if (!same) play(s)
    }

    const onCountry = c => {
      if (!c) return closeRegion()
      const key = c.iso || c.name
      if (regionKey.value === key) return closeRegion()
      region.value = c
      place.value = ''
      query.value = ''
    }

    const randomRide = () => {
      const pool = pins.value
      if (!pool.length) return
      play(pool[Math.floor(Math.random() * pool.length)])
    }

    const step = dir => {
      const list = panelItems.value.length > 1 ? panelItems.value : pins.value
      if (!list.length) return
      const i = current.value ? list.findIndex(s => s.id === current.value.id) : -1
      play(list[(i + dir + list.length) % list.length])
    }

    const onKey = e => {
      if (e.key === 'Escape') {
        // 全屏时 Esc 归浏览器用来退出；有些内核会连带派发一条 keydown，
        // 再往下走就是一次 Esc 关掉两层
        if (document.fullscreenElement || document.webkitFullscreenElement) return
        if (stage.value) stage.value = false
        else if (panelOpen.value) closeRegion()
        return
      }
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.isContentEditable)) return
      if (e.code === 'Space') { e.preventDefault(); player.toggle() }
      else if (e.key === 'm' || e.key === 'M') player.toggleMute()
    }

    watch(favOnly, on => {
      if (on && !favorites.value.size) favOnly.value = false
    })

    onMounted(() => {
      load()
      window.addEventListener('keydown', onKey)
      // 捕获阶段：画布上的 pointermove 谁都能半路拦下，冒泡监听不一定收得到；
      // 挂在 window 捕获上则每步必到，位置也就比画布处理更早一步
      window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true })
    })
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointermove', onPointerMove, { capture: true })
      if (tipFrame) cancelAnimationFrame(tipFrame)
    })

    return {
      stations, countries, loading, error, group, query, favorites, visible, counts,
      provenOnly, hidden, legendFoot,
      pins, place, region, regionKey, favOnly, panelItems, panelTitle, panelOpen,
      hover, hoverEl, hoverStyle, hoverMeta, current, stage,
      focus, player, playing, status, message, line, volume, muted,
      onPin, onCountry, closeRegion, play, stopAll, randomRide, step,
      toggleFavorite, GROUP_LABEL, HINTS
    }
  }
}
</script>

<style scoped>
.app {
  position: fixed;
  inset: 0;
  overflow: hidden;
}

.boot {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 16px;
  color: var(--text-mid);
}

.ring {
  width: 54px;
  height: 54px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.1);
  border-top-color: var(--accent);
  animation: spin 1.1s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.boot p {
  margin: 0;
  font-size: 13px;
  letter-spacing: 1px;
}

.err {
  position: absolute;
  top: 96px;
  left: 50%;
  transform: translateX(-50%);
  padding: 12px 18px;
  border-radius: var(--radius-md);
  font-size: 13px;
  color: #ffd7d7;
  z-index: 25;
}

.legend {
  position: fixed;
  left: 20px;
  bottom: 26px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 13px 16px;
  border-radius: var(--radius-md);
  font-size: 12px;
  color: var(--text-mid);
  z-index: 16;
}

.legend span {
  display: flex;
  align-items: center;
  gap: 8px;
}

.lg {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--pin);
  box-shadow: 0 0 0 4px var(--pin-glow);
}

.lg.big {
  width: 10px;
  height: 10px;
}

.lg.small {
  width: 5px;
  height: 5px;
  box-shadow: 0 0 0 3px var(--pin-glow);
}

.lg.on {
  background: var(--live-red);
  box-shadow: 0 0 0 4px var(--live-glow);
}

/* 和画布上的空心圈同一套画法，图例才说得上话 */
.lg.dim {
  width: 7px;
  height: 7px;
  background: transparent;
  border: 1px solid rgba(110, 242, 164, 0.72);
  box-shadow: none;
}

.legend b {
  margin-top: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-low);
}

.ride {
  position: fixed;
  right: 22px;
  bottom: 116px;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 17px;
  border-radius: 999px;
  font-size: 13px;
  z-index: 17;
  transition: 0.26s var(--ease);
}

.ride:hover {
  transform: translateY(-2px);
  border-color: rgba(110, 242, 164, 0.5);
  color: var(--accent);
}

.ride.tuck {
  right: 384px;
}

.balloon {
  color: var(--accent);
  animation: float 3.4s ease-in-out infinite;
}

@keyframes float {
  50% { transform: translateY(-3px); }
}

.tip {
  position: fixed;
  left: 20px;
  top: 96px;
  margin: 0;
  font-size: 12px;
  color: var(--text-low);
  letter-spacing: 0.4px;
  z-index: 15;
}

.hover {
  /* left/top 由脚本按光标位置写，这里只管外观 */
  position: fixed;
  left: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-width: 300px;
  padding: 9px 14px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  pointer-events: none;
  z-index: 19;
  /* 每帧都在动的位置上用 backdrop-filter，等于每帧重采样一次背景；
     地球本身一直在重绘，这里直接换成不透明底，省掉这份开销 */
  background: var(--panel-strong);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  box-shadow: 0 12px 30px -14px rgba(0, 0, 0, 0.8);
  animation: tip-in 0.12s var(--ease);
}

@keyframes tip-in {
  from { opacity: 0; }
}

.hover b {
  font-size: 13px;
}

.hover span {
  color: var(--text-low);
}

.hover .en {
  font-style: italic;
}

.cc {
  font-style: normal;
  font-size: 9.5px;
  letter-spacing: 0.6px;
  padding: 1px 4px;
  margin-right: 3px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.12);
  color: var(--text-hi);
}

@media (max-width: 860px) {
  .legend, .tip { display: none; }
  .hover { display: none; }
}
</style>
