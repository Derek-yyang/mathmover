Windows x64 与 macOS Apple 芯片安装包。

- 首次启动会引导配置模型，可选 DeepSeek、自定义接口或已安装的 Agent。点「稍后配置」可先进入工作台，之后从「设置 → 帮助与快捷键」重新打开引导。
- 桌面端首次打开默认使用内置 Agent，检测到本机其他 Agent 也不会自动切换。
- 配置模型时先发一次简短请求做测试，通过后才保存。失败会指出是密钥、模型还是接口地址的问题。
- 「打开绘图示例」会填入一道示例题，并在画板上用箭头指出要拖动的滑块。
- 修复题目输入框比内容矮一行、长文本开头被滚动条挡住的问题。

升级会保留课件与模型配置。模型 API 密钥无效、权限或余额不足等上游问题仍需在服务商处处理。

- Windows：下载 `MathMover-Setup.exe`。
- macOS 12+ Apple 芯片：下载 `MathMover-mac-arm64.dmg`，打开后把 MathMover 拖到「应用程序」。Intel Mac 暂不支持。

Mac 版尚未经过 Developer ID 签名和 Apple 公证。首次打开如提示「Apple 无法验证」，请在确认安装包来自本仓库后，前往「系统设置 → 隐私与安全性 → 仍要打开」。[首次安装图文说明](https://github.com/Derek-yyang/mathmover/blob/master/docs/macos-install.md)。

**已安装 Mac 0.0.4 或更早版本的用户，需要手动安装一次本版，以启用后续自动更新。** 课件与设置会保留。

首次使用请按引导连接模型 API，或选择本机已安装并登录的 Agent。
