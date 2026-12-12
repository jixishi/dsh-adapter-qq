# 真机回归脚本（adb 模拟输入）

`scripts/qq-adb-regression.ps1` 用 adb 模拟输入驱动手机 QQ，把命令发到 DSH 机器人会话并自动截图存档，用于插件功能的真机端到端回归。

## 前提

- 手机开启 **USB 调试** 并已授权本机；`adb` 在 PATH（或用 `-AdbPath` 指定）。
- 手机 QQ 已打开与机器人的对话页并保持前台，机器人显示「在线」。
- 首次运行建议先手动确认坐标流程可用（见下文“工作原理”）。

## 用法

```powershell
# 用用例文件跑全套（推荐）
./scripts/qq-adb-regression.ps1 -Cases ./scripts/qq-adb-cases.json -WaitSec 6

# 直接给一组命令
./scripts/qq-adb-regression.ps1 -Commands '/diag','/ws','/tasks manage','/new'

# 指定设备 / 输出目录 / adb 路径
./scripts/qq-adb-regression.ps1 -Serial KB2000 -OutDir ./shots -AdbPath C:\path\to\adb.exe
```

截图默认输出到 `adb-regression/`（已在 `.gitignore` 中忽略）。

## 用例文件格式

`scripts/qq-adb-cases.json` 中每个 case 含 `name` 与 `steps`，step 支持三种：

```json
{
  "cases": [
    { "name": "diag", "steps": [{ "send": "/diag" }, { "wait": 2 }] },
    { "name": "tap-demo", "steps": [
      { "send": "/new" },
      { "tap": [0.15, 0.30] }
    ] }
  ]
}
```

- `{ "send": "文本" }`：发送一条命令（空格会自动编码为 `%s`）。
- `{ "tap": [x, y] }`：按**相对屏幕比例**（0–1）点击，用于卡片内联按钮。
- `{ "wait": 秒 }`：额外等待。

## 工作原理

对每条文本命令：`uiautomator dump` 定位输入框 → 点击 → `input text` 输入（空格转 `%s`）→ **重新 dump 定位“发送”键**（键盘弹出会让布局上移，坐标必须刷新）→ 点击发送 → 等待 → **点消息区空白处收起键盘** → `screencap` 拉回本地。

关键点：
- 坐标全部来自实时 `bounds`，不写死分辨率。
- **收键盘用“点消息区空白”实现**，不要用 `KEYCODE_BACK`——键盘已收起时 BACK 会退出会话。

## 限制

- 卡片内联按钮是 QQ **自绘控件，不在 uiautomator 无障碍树里**（`text`/`content-desc` 都查不到），无法按文字定位；`tap` 步骤采用相对坐标，需按实际截图校准（卡片位置随回复内容变化）。
- 日常回归优先用**文本等价命令**（如 `/new select-ws <id>`、`/new new-preset __default__`）更稳。
