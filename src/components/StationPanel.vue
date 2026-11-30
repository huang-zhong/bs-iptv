<template>
  <aside class="panel glass" :class="{ open }">
    <div class="head">
      <div>
        <h3>{{ title }}</h3>
        <p>{{ items.length }} 个频道 · {{ provenOnly ? '全是实测能播' : proven + ' 个实测能播' }}</p>
      </div>
      <button class="x" @click="$emit('close')">×</button>
    </div>

    <div v-if="!items.length" class="empty">
      这里没有信号。<br>
      <template v-if="provenOnly">
        当前只列实测能播的台，<button class="link" @click="$emit('show-all')">把播不了的也放出来</button>；或者
      </template>
      试试转动地球、换个分组，或直接
      <button class="link" @click="$emit('random')">随机起飞</button>。
    </div>

    <ul v-else class="list">
      <li
        v-for="s in shown"
        :key="s.id"
        class="row"
        :class="{ on: s.id === activeId }"
        @click="$emit('pick', s)"
      >
        <ChannelLogo :logo="s.logo" :name="s.name" :size="38" />
        <span class="meta">
          <span class="name">{{ s.name }}</span>
          <span class="sub">
            <i class="cc">{{ s.country }}</i>
            {{ s.place }}
            <em v-if="s.streams[0] && s.streams[0].quality">{{ s.streams[0].quality }}</em>
            <em
              v-if="!s.proven"
              class="warn"
              :title="deadWhy(s)[1]"
            >{{ deadWhy(s)[0] }}</em>
          </span>
        </span>
        <button
          class="star"
          :class="{ on: favorites.has(s.id) }"
          :title="favorites.has(s.id) ? '取消收藏' : '收藏'"
          @click.stop="$emit('toggle-fav', s.id)"
        >★</button>
        <span class="go">▶</span>
      </li>
      <li v-if="items.length > shown.length" class="more" @click="more">
        再载入 {{ Math.min(PAGE, items.length - shown.length) }} 个 · 还有 {{ items.length - shown.length }} 个未显示
      </li>
    </ul>
  </aside>
</template>

<script>
import { computed, ref, watch } from 'vue'
import ChannelLogo from './ChannelLogo.vue'
import { DEAD_LABEL } from '../lib/constants'

// 一次铺一千多行，滚动和首帧都会被 DOM 拖住；搜索/城市列表按需载入就够了
const PAGE = 60

export default {
  name: 'StationPanel',
  components: { ChannelLogo },
  props: {
    open: { type: Boolean, default: false },
    title: { type: String, default: '频道' },
    items: { type: Array, default: () => [] },
    activeId: { type: String, default: '' },
    favorites: { type: Object, default: () => new Set() },
    provenOnly: { type: Boolean, default: false }
  },
  emits: ['close', 'pick', 'toggle-fav', 'show-all', 'random'],
  setup(props) {
    const limit = ref(PAGE)
    watch(() => props.items, () => { limit.value = PAGE })
    const shown = computed(() => props.items.slice(0, limit.value))
    // 淡点台占了一大半，列表里说一句「多少个实测能播」比只报总数有用
    const proven = computed(() => props.items.reduce((a, s) => a + (s.proven ? 1 : 0), 0))
    // 死因是 build-data 按实测 note 归好类的，这里只管取措辞
    const deadWhy = s => DEAD_LABEL[s.dead] || DEAD_LABEL.unk
    return {
      PAGE, shown, proven, deadWhy, more: () => { limit.value += PAGE }
    }
  }
}
</script>

<style scoped>
.panel {
  position: fixed;
  top: 92px;
  right: 18px;
  bottom: 132px;
  width: 344px;
  max-width: calc(100vw - 36px);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transform: translateX(calc(100% + 26px));
  opacity: 0;
  transition: transform 0.42s var(--ease), opacity 0.3s var(--ease);
  z-index: 18;
}

.panel.open {
  transform: none;
  opacity: 1;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 18px 18px 12px;
  border-bottom: 1px solid var(--line);
}

.head h3 {
  margin: 0;
  font-size: 17px;
  letter-spacing: 0.3px;
}

.head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-low);
}

.x {
  font-size: 20px;
  line-height: 1;
  color: var(--text-low);
  padding: 0 4px;
}

.x:hover {
  color: var(--text-hi);
}

.list {
  list-style: none;
  margin: 0;
  padding: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.row {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 9px 10px;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: 0.18s var(--ease);
}

.more {
  margin: 4px 4px 2px;
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--line);
  text-align: center;
  font-size: 12px;
  color: var(--text-mid);
  cursor: pointer;
}

.more:hover {
  color: var(--accent);
  border-color: rgba(110, 242, 164, 0.45);
}

.row:hover {
  background: rgba(255, 255, 255, 0.06);
}

.row.on {
  background: rgba(255, 69, 83, 0.13);
  box-shadow: inset 3px 0 0 var(--live-red), inset 0 0 0 1px rgba(255, 69, 83, 0.3);
}

.row.on .name {
  color: #ffdfe2;
}

.row.on .go {
  color: var(--live-red);
  opacity: 1;
}

.meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.name {
  font-size: 13.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sub {
  font-size: 11.5px;
  color: var(--text-low);
  display: flex;
  align-items: center;
  gap: 5px;
}

.cc {
  font-style: normal;
  font-size: 9.5px;
  letter-spacing: 0.6px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-low);
}

.sub em {
  font-style: normal;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(76, 194, 255, 0.15);
  color: #9fd8ff;
  font-size: 10px;
}

/* 和清晰度标签抢同一个位置，颜色必须拉开：那是「好消息」，这是「可能放不出来」 */
.sub em.warn {
  background: rgba(255, 178, 76, 0.16);
  color: #ffc98a;
}

.star {
  font-size: 14px;
  color: rgba(255, 255, 255, 0.18);
  transition: 0.18s;
}

.star:hover,
.star.on {
  color: #ffd36e;
}

.go {
  font-size: 10px;
  color: var(--text-low);
}

.row:hover .go {
  color: var(--accent);
}

.row.on:hover .go {
  color: var(--live-red);
}

.empty {
  padding: 30px 22px;
  font-size: 13px;
  line-height: 1.9;
  color: var(--text-low);
  text-align: center;
}

.link {
  color: var(--accent);
  text-decoration: underline;
}
</style>
