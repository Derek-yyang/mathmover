## MathMover v0.1.0

内置绘图助手改用 Pi Agent Core，直接在工作台中运行。安装包更小，生成课件时无需再单独启动 OpenCode 进程。

- 沿用已有的模型接口和密钥设置。安装在电脑上的 Claude Code、Codex 和 dsh 仍可选用。
- 继续修改旧课件时，内置助手会读取当前构造和最近保存的对话。需要再次参考旧题图时，请重新附图。仅保存在旧 OpenCode 会话中的内容不会自动导入。
- 画板会向助手反馈对象能否直接拖动，帮助它区分可拖动的点与随构造变化的点。

升级会保留本机课件和模型配置。升级后可能会再次看到使用引导，可直接跳过。

## 下载与安装

- Windows：下载 `MathMover-Setup.exe`。
- macOS 12+ Apple 芯片：下载 `MathMover-mac-arm64.dmg`，打开后把 MathMover 拖到「应用程序」。Intel Mac 暂不支持。

Mac 版尚未经过 Developer ID 签名和 Apple 公证。首次打开如提示「Apple 无法验证」，请在确认安装包来自本仓库后，前往「系统设置 → 隐私与安全性 → 仍要打开」。[首次安装图文说明](https://github.com/Derek-yyang/mathmover/blob/master/docs/macos-install.md)。

**已安装 Mac 0.0.4 或更早版本的用户，需要手动安装一次本版，以启用后续自动更新。** 课件与设置会保留。

首次使用请按引导连接模型 API，或选择本机已安装并登录的 Agent。
