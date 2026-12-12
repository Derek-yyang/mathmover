# MathMover 工作台与官网

本目录包含三个 Next.js 入口。主应用的 `/dashboard` 提供本机工作台，`site/` 构建静态官网，`online/` 提供独立的在线体验。桌面端完整启动步骤见[仓库说明](../README.md#从源码运行)。

## 本地开发

使用 Node.js 24，在仓库根目录执行 `npm ci`，再进入 `math-mover-next` 执行以下命令。

```sh
npm ci
npm run ggb:install
npm run dev
```

默认首页为 [localhost:3000](http://localhost:3000)，[工作台](http://localhost:3000/dashboard) 的本地画板通信、课件和 Agent 工具依赖 daemon。要一起启动本地服务和桌面端，请按仓库说明在 `desktop/` 下运行 `npm run dev`。

## 本地 GeoGebra 资源

`ggb:check` 离线校验所有资源，开发、构建和启动前会自动执行。安装后画板从本机加载，刷新时无需访问 GeoGebra CDN。

运行库放在 `public/vendor/geogebra/`，未纳入 Git。换电脑或重新克隆后需安装一次，也可以使用已下载的 ZIP：`npm run ggb:install -- <ZIP路径>`。安装脚本固定官方版本并验证 SHA-256，保留原始文件与字体许可；Windows 使用自带 PowerShell，Linux/macOS 需要 `unzip`。升级时需同步更新 `geogebra-runtime.json` 中的版本、地址和校验值。

这只保证项目内画板本地加载与已有课件交互。AI 生成功能仍需联网；导出的 HTML 仍使用在线运行库；引用网络图片或在线素材的课件仍需要其对应资源。

运行库使用 [GeoGebra 许可](https://www.geogebra.org/license)，不等同于无条件可商用；商业分发前应核实授权。加载方式遵循 [官方离线部署文档](https://geogebra.github.io/docs/reference/en/GeoGebra_Apps_Embedding/)。

## 构建与验证

- `npm run build` 构建本机工作台，输出 Next.js standalone 产物。
- `npm run build:site` 构建静态官网，复制演示图和固定版本的 GeoGebra 资源到 `site/out/`，并检查发布内容。[Cloudflare Pages 部署说明](site/README.md)
- `npm run lint` 检查前端源码，`node --test tests/*.test.mjs` 运行工作台测试。
- 在线体验有独立的构建步骤和 WebSocket 服务。[在线体验部署说明](online/README.md)
