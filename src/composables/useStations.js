import { computed, ref, watch } from 'vue'

const FAV_KEY = 'bs-iptv:favorites'
const PROVEN_KEY = 'bs-iptv:proven-only'

export function useStations() {
  const stations = ref([])
  const countries = ref([])
  const loading = ref(true)
  const error = ref('')
  const group = ref('all')
  const query = ref('')
  const favorites = ref(new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')))
  // 一半的台在这台机器上点不开（转载镜像失效、跨境链路被掐）。默认先把它们收起来，
  // 顶栏开关随时放回来；记忆一下，别每次进来都把人挡在门外
  const provenOnly = ref(localStorage.getItem(PROVEN_KEY) !== '0')
  watch(provenOnly, on => localStorage.setItem(PROVEN_KEY, on ? '1' : '0'))

  const load = async () => {
    try {
      const [w, s] = await Promise.all([
        fetch('data/world.json').then(r => r.json()),
        fetch('data/stations.json').then(r => r.json())
      ])
      countries.value = w.countries
      stations.value = s
    } catch (e) {
      error.value = '频道数据未生成，请先执行 node tools/build-data.mjs'
    } finally {
      loading.value = false
    }
  }

  const visible = computed(() => {
    const q = query.value.trim().toLowerCase()
    return stations.value.filter(s => {
      if (provenOnly.value && !s.proven) return false
      if (group.value !== 'all' && s.group !== group.value) return false
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        (s.en || '').toLowerCase().includes(q) ||
        (s.place || '').toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q)
      )
    })
  })

  const byPlace = computed(() => {
    const map = new Map()
    for (const s of visible.value) {
      const key = s.place || s.country
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(s)
    }
    return map
  })

  const toggleFavorite = id => {
    const next = new Set(favorites.value)
    next.has(id) ? next.delete(id) : next.add(id)
    favorites.value = next
    localStorage.setItem(FAV_KEY, JSON.stringify([...next]))
  }

  // 分组数字跟着「只看可播」一起变：写着「卫视 1200」却只列得出 600，那数字就不算话
  const countable = computed(() => (provenOnly.value ? stations.value.filter(s => s.proven) : stations.value))
  const hidden = computed(() => stations.value.length - countable.value.length)
  const counts = computed(() => {
    const n = g => countable.value.filter(s => s.group === g).length
    return { all: countable.value.length, cctv: n('cctv'), weishi: n('weishi'), local: n('local'), oversea: n('oversea') }
  })

  return {
    stations, countries, loading, error, group, query, favorites, provenOnly, hidden,
    visible, byPlace, counts, load, toggleFavorite
  }
}
