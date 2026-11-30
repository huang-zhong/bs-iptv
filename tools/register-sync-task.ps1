# 注册/卸载「每天凌晨同步 iptv-org」计划任务。
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\register-sync-task.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\register-sync-task.ps1 -At 04:10
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\register-sync-task.ps1 -Remove
#
# node 路径在注册时就写死：计划任务的环境变量跟你终端里的不是一套，
# 只写 node 的话哪天 PATH 变了任务会静默失败，日志里连个报错都没有。
#
# 本文件必须存成「UTF-8 带 BOM」。Windows PowerShell 5.1 不带 BOM 就按 GBK 读，
# 中文注释会被拆出半个字，param 块直接报 Unexpected token。
param(
  [string]$At = '03:20',
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$name = 'bs-iptv-daily-sync'
$root = Split-Path -Parent $PSScriptRoot

if ($Remove) {
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    "已删除计划任务 $name"
  } else {
    "本机没有 $name 这个任务，不用删"
  }
  return
}

$node = (Get-Command node -ErrorAction Stop).Source
$vbs = Join-Path $PSScriptRoot 'run-sync-hidden.vbs'
# 走 wscript 而不是 cmd：任务引擎给 cmd 分的那块隐藏控制台一旦被关掉（会话切换、
# 锁屏、窗口站变化），整棵进程树会收到 CTRL_CLOSE，node 以 0xC000013A 半路死掉，
# 日志里只留一个 ^C。wscript 是 GUI 宿主，没有控制台可以关。
# 内层命令不带双引号（VBS 传参会把 "" 吃掉），所以路径里有空格就先报错，别让它静默拆开
if ($root -match ' ' -or $node -match ' ') { throw "路径里含空格，run-sync-hidden.vbs 传参会拆错：$root | $node" }
$inner = "cmd /c cd /d $root && $node tools\daily-sync.mjs >> .tmp-research\sync-cron.log 2>&1"
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`" `"$inner`""
# -StartWhenAvailable：凌晨机器睡着错过的这一轮，开机后补跑，不至于整天空在旧数据上。
# 电池那两个开关是默认反着的：笔记本拔了电跑 15 分钟探针会被系统直接掐掉
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3)
$trigger = New-ScheduledTaskTrigger -Daily -At $At

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force `
  -Description "每天 $At 从 iptv-org 与国内合集同步直播源，实测补测后重建 public/data" | Out-Null

"已注册 $name：每天 $At，工作目录 $root"
"日志 .tmp-research\sync-cron.log，逐轮汇总 .tmp-research\sync-log.jsonl"
"注意：不带管理员权限建出来的任务是 Interactive 登录态，注销掉账号就不会跑（锁屏不算注销）"
"立刻试跑一轮： Start-ScheduledTask -TaskName $name"
"删掉： 同样的命令加 -Remove"
