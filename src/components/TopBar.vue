<template>
  <header class="topbar glass">
    <div class="brand">
      <span class="dot" />
      <div class="brand-txt">
        <b>星视台</b>
        <i>TV GARDEN · 转动地球看直播</i>
      </div>
    </div>

    <nav class="tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="tab"
        :class="{ on: modelValue === t.key }"
        @click="$emit('update:modelValue', t.key)"
      >
        {{ t.label }}
        <em>{{ counts[t.key] ?? 0 }}</em>
      </button>
    </nav>

    <label class="search">
      <svg viewBox="0 0 24 24" class="ico"><path d="M10 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm11 3-4.35-4.35" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      <input
        :value="query"
        placeholder="搜索频道 / 城市 / 国家"
        @input="$emit('update:query', $event.target.value)"
      >
      <button v-if="query" class="clear" @click="$emit('update:query', '')">×</button>
    </label>

    <button
      class="fav ok"
      :class="{ on: provenOnly }"
      :title="provenOnly ? '已收起 ' + hidden + ' 个本机播不通的台，点开可全部显示' : '其中 ' + hidden + ' 个本机播不通，点开只留实测能播的'"
      @click="$emit('update:provenOnly', !provenOnly)"
    >
      <svg viewBox="0 0 24 24" class="ico"><path d="M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm-2.2-12.6v7.2L16.4 12l-6.6-3.6Z" :fill="provenOnly ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      只看可播
    </button>

    <button class="fav" :class="{ on: favOnly }" @click="$emit('update:favOnly', !favOnly)">
      <svg viewBox="0 0 24 24" class="ico"><path d="m12 17.3-6.16 3.64 1.64-7.03L2 9.24l7.19-.61L12 2l2.81 6.63 7.19.61-5.48 4.67 1.64 7.03Z" :fill="favOnly ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
      收藏
    </button>
  </header>
</template>

<script>
export default {
  name: 'TopBar',
  props: {
    modelValue: { type: String, default: 'all' },
    query: { type: String, default: '' },
    favOnly: { type: Boolean, default: false },
    provenOnly: { type: Boolean, default: true },
    hidden: { type: Number, default: 0 },
    counts: { type: Object, default: () => ({}) }
  },
  emits: ['update:modelValue', 'update:query', 'update:favOnly', 'update:provenOnly'],
  setup() {
    return {
      tabs: [
        { key: 'all', label: '全部' },
        { key: 'cctv', label: '中央台' },
        { key: 'weishi', label: '卫视' },
        { key: 'local', label: '地方台' },
        { key: 'oversea', label: '海外' }
      ]
    }
  }
}
</script>

<style scoped>
.topbar {
  position: fixed;
  top: 18px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 10px 16px;
  border-radius: 999px;
  z-index: 20;
  max-width: calc(100vw - 36px);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 4px;
}

.dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 6px var(--pin-glow), 0 0 18px var(--accent);
}

.brand-txt {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}

.brand-txt b {
  font-size: 15px;
  letter-spacing: 0.5px;
}

.brand-txt i {
  font-style: normal;
  font-size: 11px;
  color: var(--text-low);
  white-space: nowrap;
}

.tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.05);
}

.tab {
  padding: 7px 14px;
  border-radius: 999px;
  font-size: 13px;
  color: var(--text-mid);
  transition: 0.22s var(--ease);
  white-space: nowrap;
}

.tab em {
  font-style: normal;
  margin-left: 5px;
  font-size: 11px;
  color: var(--text-low);
}

.tab:hover {
  color: var(--text-hi);
}

.tab.on {
  background: var(--accent);
  color: #04140b;
  font-weight: 600;
}

.tab.on em {
  color: rgba(4, 20, 11, 0.62);
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid transparent;
  transition: 0.2s var(--ease);
  min-width: 210px;
}

.search:focus-within {
  border-color: rgba(110, 242, 164, 0.5);
  background: rgba(255, 255, 255, 0.09);
}

.search input {
  border: 0;
  outline: 0;
  background: none;
  color: var(--text-hi);
  font-size: 13px;
  width: 100%;
}

.search input::placeholder {
  color: var(--text-low);
}

.ico {
  width: 15px;
  height: 15px;
  color: var(--text-low);
  flex: none;
}

.clear {
  color: var(--text-low);
  font-size: 16px;
  line-height: 1;
}

.fav {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 13px;
  border-radius: 999px;
  font-size: 13px;
  color: var(--text-mid);
  border: 1px solid var(--line);
  white-space: nowrap;
}

.fav.on {
  color: #ffd36e;
  border-color: rgba(255, 211, 110, 0.4);
}

/* 收藏是金色，可播过滤是主题绿：两个开关并排，不能撞一个色 */
.fav.ok.on {
  color: var(--accent);
  border-color: rgba(110, 242, 164, 0.45);
}

@media (max-width: 1080px) {
  .topbar {
    flex-wrap: wrap;
    border-radius: 20px;
    justify-content: center;
  }
  .brand-txt i {
    display: none;
  }
}
</style>
