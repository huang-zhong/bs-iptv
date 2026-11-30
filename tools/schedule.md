# 每天凌晨同步 iptv-org

## 流水线

`tools/daily-sync.mjs`（也可以 `npm run sync`）按顺序跑五步，任一步挂掉都不影响
`public/data` 里上一轮的好结果：

| 步骤 | 干什么 | 典型耗时 |
| --- | --- | --- |
| `fetch-iptv-org.mjs` | 拉 iptv-org/api 七个 JSON，转成 build-data 认的 CSV | ~30s |
| `fetch-sources.mjs` | 重抓国内 25 个合集（无 v6 出口时自动跳过 2 个纯 v6 源） | ~10s |
| `build-data.mjs`（预打包） | 新抓的线路先上一版，探针才看得见它们 | ~5s |
| `probe-quality.mjs --limit=3000` | 增量实测（`CONC=12`，同主机错峰）：名额六成给过期活源（从最老的开始复测），四成给从没测过的、偶发失败的和硬死的；私网/组播地址直接判内网不发包 | ~50min |
| `build-data.mjs` | 重算线路排名与死因，写 `public/data/*.json` | ~5s |

`--limit=0` 是全量重测（几小时），`--skip-probe` 只换源重建。一轮下来的台数/实测能播/顺播/
靠缓冲撑住的台数追加进 `.tmp-research/sync-log.jsonl`，`node tools/sync-trend.mjs` 直接排成走势表。

## 定时触发：跟着服务走（默认）

服务启动后 `tools/auto-sync.mjs` 就把每天的同步排上，到点由 Node 进程拉起一轮：

- 开发：`npm run serve`（vue.config.js 里挂的）；生产：`node tools/serve.mjs`。
- 只想开定时器、不开界面：`npm run sync:daemon`。
- 同步跑在**独立子进程**里：一次 50 分钟也不占服务的事件循环，服务重启不影响正在跑的一轮。
- 并发保护：进程内状态 + `.tmp-research/sync.lock`，两个实例同时起来也只跑一轮。

可调的环境变量：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `SYNC_AT` | `03:20` | 每天几点触发（`HH:MM`，按本机时区算墙钟） |
| `SYNC_CATCHUP_H` | `26` | 启动时若上次成功同步超过这么多小时，30 秒后补一轮；`0` 关掉补跑 |
| `NOSYNC` | 未设 | 设 `1` 就不排定时同步（只想看界面时用） |

输出：`.tmp-research/sync-cron.log`（子进程 stdout 全量）、`.tmp-research/sync-log.jsonl`（逐轮汇总）。
调度器自己的 stdout 一定要另指文件（如 `auto-sync.log`）：和 `sync-cron.log` 指同一个文件会撞上
Windows 文件锁，子进程输出整轮丢失——11/27 03:20 那轮就是 `EBUSY` 把调度进程崩掉的。

## 可选：服务不开也要跑

只想让系统来管，就注册 Windows 计划任务（默认 03:20，会自动唤醒睡眠）：

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File tools\register-sync-task.ps1
:: -At 04:10 改时间，-Remove 删掉
```

它和上面的服务内定时**可以并存**：`sync.lock` 会让后到的那一个跳过，不会重复跑。
任务用 `tools/run-sync-hidden.vbs` 经 `wscript.exe` 启动，没有 cmd 控制台窗口——
任务引擎分给 cmd 的隐藏控制台一旦被关（会话切换/锁屏/窗口站变化），整棵进程树会收到
CTRL_CLOSE，node 以 `0xC000013A` 半路死掉，日志里只留一个 `^C`。

## 已知的坑

1. **停计划任务要用 `schtasks /End /TN bs-iptv-daily-sync`**（或管理员任务管理器结束整棵树）。
   `Stop-ScheduledTask` 可能只杀外壳进程，node 探针会变成孤儿继续跑、继续写 quality.json，
   撞上下一轮还会互相抢文件。确认干净：任务管理器里搜 `node.exe` 的 `probe-quality` 进程。
2. **纯 IPv6 源会自动跳过**：`fetch-sources.mjs` 检测本机有没有全局 v6 地址，没有就跳过
   `suxuang-ipv6` / `fanmingming-ipv6` 并清掉旧缓存——否则每条 v6 连接都要熬完整超时，
   一轮探针会从 50 分钟拖到 4 小时。
3. **计划任务是 Interactive 登录态**：锁屏照跑，注销/切用户就不跑了。真要无人值守，
   用管理员终端重建一次并给 `-User` + 密码（`LogonType` 变 Password）。服务内定时没这个问题——
   但服务本身得一直开着。
4. **彻底关机不会补跑**：要么靠 `WakeToRun` 唤醒睡眠，要么靠 `SYNC_CATCHUP_H` 在下次启动时补。
5. **结果只在这台机器上**：`public/data/*.json` 是生成物、没进版本库；换机器要么提交数据，
   要么在新机器上再跑一轮。

探针另有 `--budget=秒` 墙钟预算，`daily-sync` 里设 8400（2 小时 20 分），到点收工照样走重建，
不会卡在半路。

## 换了网络之后

国内台能不能播跟出口网络强相关（移动 IPTV 内网地址只在那种宽带里应答）。换环境后先全量重测，
把上一环境的结论刷掉再交给定时任务：

```bat
node tools\probe-quality.mjs --all
node tools\build-data.mjs
```