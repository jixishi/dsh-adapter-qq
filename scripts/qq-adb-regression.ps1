<#
.SYNOPSIS
  adb 模拟输入自动化：驱动手机 QQ（DSH 机器人会话）发送命令 / 点击按钮并截图存档。

.DESCRIPTION
  文本步骤：uiautomator dump 定位输入框 → 点击 → 输入（空格转 %s）→ 再次 dump 定位「发送」键 → 点击 → 等待。
  点击步骤：按相对屏幕比例（0-1）点击，用于卡片内联按钮（这类按钮是 QQ 自绘控件，不在无障碍树里，无法按文字定位）。

  依赖：adb 在 PATH（或传 -AdbPath），手机开启 USB 调试并已授权，QQ 已打开与机器人的对话。

.PARAMETER Commands
  直接给一组文本命令（与 -Cases 二选一，优先 -Cases）。

.PARAMETER Cases
  JSON 用例文件路径（如 scripts/qq-adb-cases.json）。每个 case 有 name 与 steps，step 支持
  {send:'文本'} / {tap:[x,y] 相对比例} / {wait:秒}。

.PARAMETER Serial
  目标设备 serial（多设备时必填）。

.PARAMETER OutDir
  截图输出目录（默认 .\adb-regression，自动创建）。

.PARAMETER WaitSec
  每条 send 发送后的默认等待秒数（默认 6）。

.PARAMETER AdbPath
  adb 可执行路径（默认从 PATH 查找）。

.EXAMPLE
  ./scripts/qq-adb-regression.ps1 -Serial <serial>

.EXAMPLE
  ./scripts/qq-adb-regression.ps1 -Cases .\scripts\qq-adb-cases.json -OutDir .\shots

.EXAMPLE
  ./scripts/qq-adb-regression.ps1 -Commands '/diag','/ws','/new'
#>
param(
  [string[]]$Commands = @('/diag', '/ws', '/tasks manage', '/new'),
  [string]$Cases = '',
  [string]$Serial = '',
  [string]$OutDir = '.\adb-regression',
  [int]$WaitSec = 6,
  [string]$AdbPath = ''
)

$ErrorActionPreference = 'Stop'

if (-not $AdbPath) {
  $found = Get-Command adb -ErrorAction SilentlyContinue
  if (-not $found) { throw 'adb 不在 PATH 中，请用 -AdbPath 指定 adb 可执行文件。' }
  $AdbPath = $found.Source
}
if (-not (Test-Path $AdbPath)) { throw "adb 不存在：$AdbPath" }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

$devArgs = @()
if ($Serial) { $devArgs = @('-s', $Serial) }

function Invoke-Adb {
  param([string[]]$Arguments)
  return & $AdbPath @devArgs @Arguments 2>&1
}

function Get-UiXml {
  Invoke-Adb @('shell', 'uiautomator', 'dump', '/sdcard/_uidump.xml') | Out-Null
  Start-Sleep -Milliseconds 250
  return (Invoke-Adb @('shell', 'cat', '/sdcard/_uidump.xml')) -join "`n"
}

function Find-Node {
  param([string]$Xml, [string]$Needle)
  foreach ($m in [regex]::Matches($Xml, '<node\b[^>]*>')) {
    if ($m.Value -like "*$Needle*") { return $m.Value }
  }
  return $null
}

function Get-Center {
  param([string]$Node)
  if (-not $Node) { return $null }
  $bm = [regex]::Match($Node, 'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"')
  if (-not $bm.Success) { return $null }
  $x = [int]((([int]$bm.Groups[1].Value) + ([int]$bm.Groups[3].Value)) / 2)
  $y = [int]((([int]$bm.Groups[2].Value) + ([int]$bm.Groups[4].Value)) / 2)
  return [pscustomobject]@{ x = $x; y = $y }
}

function Get-ScreenSize {
  $line = (Invoke-Adb @('shell', 'wm', 'size')) -join "`n"
  $m = [regex]::Match($line, '(\d+)x(\d+)')
  if (-not $m.Success) { return [pscustomobject]@{ w = 1080; h = 2400 } }
  return [pscustomobject]@{ w = [int]$m.Groups[1].Value; h = [int]$m.Groups[2].Value }
}

$screen = Get-ScreenSize

function Send-CommandText {
  param([string]$Text)
  $xml = Get-UiXml
  $inputNode = Find-Node $xml 'id/input'
  $inCenter = Get-Center $inputNode
  if (-not $inCenter) { throw '未找到输入框（请确认 QQ 聊天页在前台）' }
  Invoke-Adb @('shell', 'input', 'tap', "$($inCenter.x)", "$($inCenter.y)") | Out-Null
  Start-Sleep -Milliseconds 700

  # 空格 -> %s 是 adb input text 的分隔约定
  $encoded = $Text -replace ' ', '%s'
  Invoke-Adb @('shell', 'input', 'text', $encoded) | Out-Null
  Start-Sleep -Milliseconds 900

  # 键盘弹出会整体上移，必须重新 dump 取发送键坐标
  $xml2 = Get-UiXml
  $sendCenter = Get-Center (Find-Node $xml2 'id/send_btn')
  if (-not $sendCenter) { throw '未找到发送键' }
  Invoke-Adb @('shell', 'input', 'tap', "$($sendCenter.x)", "$($sendCenter.y)") | Out-Null
}

function Tap-Relative {
  param([double]$Fx, [double]$Fy)
  $x = [int]($Fx * $screen.w)
  $y = [int]($Fy * $screen.h)
  Invoke-Adb @('shell', 'input', 'tap', "$x", "$y") | Out-Null
}

function Save-Shot {
  param([string]$Label)
  $safe = ($Label -replace '[^A-Za-z0-9]+', '_').Trim('_')
  if (-not $safe) { $safe = 'shot' }
  $local = Join-Path $OutDir ("$safe.png")
  Invoke-Adb @('shell', 'screencap', '-p', '/sdcard/_shot.png') | Out-Null
  Invoke-Adb @('pull', '/sdcard/_shot.png', $local) | Out-Null
  return $local
}

# 截图前收起软键盘：点消息区空白处，QQ 会自动收起键盘（不要用 BACK，键盘已收起时 BACK 会退出会话）。
# 打开状态判定：键盘弹出会把输入框顶到屏幕中部，输入框 y 明显小于底部。
function Hide-Keyboard {
  $xml = Get-UiXml
  $center = Get-Center (Find-Node $xml 'id/input')
  if (-not $center) { return }
  if ($center.y -gt [int]($screen.h * 0.75)) { return }  # 已在底部 => 键盘已收起
  # 依次尝试几个“空白处”，每次点完复核输入框是否回到底部。
  $candidates = @(@(0.02, 0.45), @(0.02, 0.30), @(0.5, 0.18))
  foreach ($pt in $candidates) {
    Tap-Relative -Fx ([double]$pt[0]) -Fy ([double]$pt[1])
    Start-Sleep -Milliseconds 700
    $xml2 = Get-UiXml
    $c2 = Get-Center (Find-Node $xml2 'id/input')
    if (-not $c2 -or $c2.y -gt [int]($screen.h * 0.75)) { return }
  }
}

# 构建用例：优先 -Cases，其次 -Commands
$caseList = @()
if ($Cases) {
  if (-not (Test-Path $Cases)) { throw "用例文件不存在：$Cases" }
  $doc = Get-Content $Cases -Raw | ConvertFrom-Json
  foreach ($case in @($doc.cases)) {
    $caseList += [pscustomobject]@{ name = $case.name; steps = @($case.steps) }
  }
} else {
  foreach ($cmd in $Commands) {
    $caseList += [pscustomobject]@{ name = $cmd; steps = @([pscustomobject]@{ send = $cmd }, [pscustomobject]@{ wait = $WaitSec }) }
  }
}

Write-Host ("adb: " + $AdbPath + "  屏幕: " + $screen.w + "x" + $screen.h)
Invoke-Adb @('shell', 'echo', 'ready') | Out-Null

$results = @()
foreach ($case in $caseList) {
  Write-Host ("=== 用例: " + $case.name + " ===")
  try {
    foreach ($step in $case.steps) {
      if ($step.PSObject.Properties.Name -contains 'send' -and $step.send) {
        Write-Host ("  发送: " + $step.send)
        Send-CommandText -Text $step.send
        Start-Sleep -Seconds $WaitSec
      } elseif ($step.PSObject.Properties.Name -contains 'tap' -and $step.tap) {
        Write-Host ("  点击: " + ($step.tap -join ','))
        Tap-Relative -Fx ([double]$step.tap[0]) -Fy ([double]$step.tap[1])
        Start-Sleep -Seconds 2
      } elseif ($step.PSObject.Properties.Name -contains 'wait' -and $step.wait) {
        Start-Sleep -Seconds ([int]$step.wait)
      }
    }
    Hide-Keyboard
    $shot = Save-Shot -Label $case.name
    Write-Host ("  -> 截图: " + $shot)
    $results += [pscustomobject]@{ case = $case.name; screenshot = $shot; ok = $true }
  } catch {
    Write-Warning ("用例失败 " + $case.name + "：" + $_.Exception.Message)
    $results += [pscustomobject]@{ case = $case.name; screenshot = ''; ok = $false }
  }
}

Write-Host ''
Write-Host '=== 回归完成 ==='
$results | Format-Table -AutoSize
