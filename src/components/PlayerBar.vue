<template>
  <transition name="rise">
    <div v-if="station" class="player glass">
      <span class="art">
        <ChannelLogo :logo="station.logo" :name="station.name" :size="46" />
        <i class="live" :class="status" :title="STATUS_TEXT[status] || ''" />
      </span>

      <div class="meta">
        <div class="name">{{ station.name }}</div>
        <div class="sub" :class="{ warn: status === 'error', dim: status === 'loading' }">
          <template v-if="status === 'error' || status === 'loading'">
            <span>{{ message }}</span>
          </template>
          <template v-else>
            <span><i class="cc">{{ station.country }}</i> {{ station.place }} · {{ GROUP_LABEL[station.group] }}</span>
            <span v-if="stream" class="q">{{ stream.quality || '自动' }}</span>
          </template>
        </div>
      </div>

      <div class="ctrls">
        <button title="上一个" @click="$emit('prev')">⟨</button>
        <button class="main" :title="playing ? '暂停' : '播放'" @click="$emit('toggle')">
          {{ playing ? '❚❚' : '▶' }}
        </button>
        <button title="下一个" @click="$emit('next')">⟩</button>
      </div>

      <div class="vol">
        <button class="mute" @click="$emit('toggle-mute')">{{ muted ? '🕉' : '🔊' }}</button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="volume"
          @input="$emit('update:volume', +$event.target.value)"
        >
      </div>

      <button class="expand" @click="$emit('expand')">展开画面 ↗</button>
      <button class="close" title="关闭" @click="$emit('close')">×</button>
    </div>
  </transition>
</template>

<script>
import { computed } from 'vue'
import ChannelLogo from './ChannelLogo.vue'
import { GROUP_LABEL } from '../lib/constants'

export default {
  name: 'PlayerBar',
  components: { ChannelLogo },
  props: {
    station: { type: Object, default: null },
    playing: { type: Boolean, default: false },
    status: { type: String, default: 'idle' },
    message: { type: String, default: '' },
    line: { type: Number, default: 0 },
    volume: { type: Number, default: 0.8 },
    muted: { type: Boolean, default: false }
  },
  emits: ['toggle', 'toggle-mute', 'prev', 'next', 'expand', 'close', 'update:volume'],
  setup(props) {
    const STATUS_TEXT = { loading: '接入中', playing: '直播中', paused: '已暂停', error: '播放失败' }
    const stream = computed(() => (props.station ? props.station.streams[props.line] : null))
    return { stream, STATUS_TEXT, GROUP_LABEL }
  }
}
</script>

<style scoped>
.player {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  border-radius: 999px;
  z-index: 22;
  max-width: calc(100vw - 32px);
}

.art {
  position: relative;
  display: grid;
  place-items: center;
}

.cc {
  font-style: normal;
  font-size: 9.5px;
  letter-spacing: 0.6px;
  padding: 1px 4px;
  margin-right: 3px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-low);
}

.live {
  position: absolute;
  right: -2px;
  top: -2px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--text-low);
}

.live.playing {
  background: var(--accent);
  box-shadow: 0 0 0 4px var(--pin-glow);
  animation: beat 1.5s infinite;
}

.live.loading {
  background: #ffd79a;
  box-shadow: 0 0 0 4px rgba(255, 215, 154, 0.16);
}

.live.error {
  background: #ff7b7b;
  box-shadow: 0 0 0 4px rgba(255, 123, 123, 0.18);
}

.live.paused {
  background: #9aa6bd;
}

@keyframes beat {
  50% { box-shadow: 0 0 0 8px rgba(110, 242, 164, 0); }
}

.meta {
  min-width: 128px;
  max-width: 240px;
}

.name {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sub {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-low);
  margin-top: 3px;
}

.sub.warn,
.sub.dim {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sub.warn {
  color: #ff9a9a;
}

.q {
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(76, 194, 255, 0.16);
  color: #9fd8ff;
  font-size: 10px;
}

.ctrls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ctrls button {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  color: var(--text-mid);
  font-size: 15px;
  transition: 0.2s var(--ease);
}

.ctrls button:hover {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-hi);
}

.ctrls .main {
  width: 44px;
  height: 44px;
  background: var(--accent);
  color: #04140b;
  font-size: 14px;
  box-shadow: 0 0 26px rgba(110, 242, 164, 0.35);
}

.ctrls .main:hover {
  background: #86ffb6;
  color: #04140b;
}

.vol {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mute {
  font-size: 14px;
  opacity: 0.75;
}

.vol input {
  width: 84px;
  accent-color: var(--accent);
}

.expand {
  font-size: 12px;
  color: var(--text-mid);
  padding: 8px 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  white-space: nowrap;
}

.expand:hover {
  border-color: rgba(110, 242, 164, 0.45);
  color: var(--accent);
}

.close {
  color: var(--text-low);
  font-size: 19px;
}

.rise-enter-active,
.rise-leave-active {
  transition: 0.4s var(--ease);
}

.rise-enter-from,
.rise-leave-to {
  opacity: 0;
  transform: translate(-50%, 26px);
}

@media (max-width: 860px) {
  .vol, .expand { display: none; }
}
</style>
