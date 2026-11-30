// 看每轮同步后的 proven / smooth 走势：源是在变好还是在烂掉。
//   node tools/sync-trend.mjs        最近 12 轮
//   node tools/sync-trend.mjs --n 30
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const N = Number((process.argv.find(a => a.startsWith('--n')) || '').split('=')[1] || process.argv[process.argv.indexOf('--n') + 1] || 12)
const rows = fs.readFileSync(path.join(ROOT, '.tmp-research/sync-log.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map(l => JSON.parse(l))

// "6633 → 6622" → { before, after }；顺播/缓冲是后加的字段，旧轮次没有
const pair = s => {
  const m = String(s || '').match(/(\d+)\s*(?:→|->)\s*(\d+)/)
  return m ? { before: +m[1], after: +m[2] } : null
}
const d = p => (p ? (p.after - p.before >= 0 ? '+' : '') + (p.after - p.before) : ' - ')
const local = at => new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

const tail = rows.slice(-N)
console.log(`${rows.length} 轮记录，显示最近 ${tail.length} 轮\n`)
console.log('时间'.padEnd(17) + '台数'.padStart(7) + '能播'.padStart(9) + 'Δ'.padStart(7) + '顺播'.padStart(9) + 'Δ'.padStart(7) + '缓冲'.padStart(8) + '分钟'.padStart(7) + '  探针/重建')
for (const r of tail) {
  const n = pair(r.台数)
  const p = pair(r.实测能播)
  const s = pair(r.顺播)
  const f = pair(r.缓冲撑住)
  const probe = r.steps?.find(x => x.name === '实测补测')
  const left = probe?.tail?.match(/剩 (\d+) 条留给下一轮/)
  console.log(
    local(r.at).padEnd(17) +
    String(n?.after ?? '?').padStart(7) +
    String(p?.after ?? '-').padStart(9) + d(p).padStart(7) +
    String(s?.after ?? '-').padStart(9) + d(s).padStart(7) +
    String(f?.after ?? '-').padStart(8) +
    String(r.分钟 ?? '?').padStart(7) +
    '  ' + (r.ok ? 'ok' : 'FAIL' + (r.halt ? '(' + r.halt + ')' : '')) +
    (probe ? `  探针 ${probe.secs}s${left ? ' 欠账 ' + left[1] : ''}${probe.code ? ' code' + probe.code : ''}` : '  跳过探针')
  )
}
const withSmooth = tail.filter(r => pair(r.顺播))
if (withSmooth.length > 1) {
  const a = pair(withSmooth[0].顺播).after
  const b = pair(withSmooth.at(-1).顺播).after
  console.log(`\n顺播率（顺播/能播）：${withSmooth[0] ? (a / pair(withSmooth[0].实测能播).after * 100).toFixed(0) : '?'}% → ${(b / pair(withSmooth.at(-1).实测能播).after * 100).toFixed(0)}%`)
}
