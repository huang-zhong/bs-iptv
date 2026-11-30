<template>
  <span class="logo" :style="box">
    <b>{{ text }}</b>
    <img
      v-if="logo && !broken"
      :src="logo"
      :class="{ ready: loaded }"
      :alt="name"
      loading="lazy"
      @load="loaded = true"
      @error="broken = true"
    >
  </span>
</template>

<script>
import { computed, ref, watch } from 'vue'

export default {
  name: 'ChannelLogo',
  props: {
    logo: { type: String, default: '' },
    name: { type: String, default: '' },
    size: { type: Number, default: 38 }
  },
  setup(props) {
    const broken = ref(false)
    const loaded = ref(false)
    watch(() => props.logo, () => {
      broken.value = false
      loaded.value = false
    })
    const box = computed(() => ({
      width: props.size + 'px',
      height: props.size + 'px',
      borderRadius: Math.round(props.size * 0.29) + 'px',
      fontSize: Math.round(props.size * 0.32) + 'px'
    }))
    const text = computed(() => {
      const n = (props.name || '?').replace(/[（(].*$/, '').trim()
      return /[一-龥]/.test(n) ? n.slice(0, 2) : n.slice(0, 3).toUpperCase()
    })
    return { broken, loaded, box, text }
  }
}
</script>

<style scoped>
.logo {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}

.logo b {
  font-weight: 600;
  color: var(--text-mid);
  letter-spacing: 0.5px;
}

.logo img {
  position: absolute;
  inset: 1px;
  width: calc(100% - 2px);
  height: calc(100% - 2px);
  object-fit: contain;
  opacity: 0;
  transition: opacity 0.3s var(--ease);
}

.logo img.ready {
  opacity: 1;
}
</style>
