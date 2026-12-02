# 贡献指南

感谢你愿意为奶龙桌宠提交 Issue 或 Pull Request。这个项目首先是个人非商业二创作品，请在参与前阅读 [LICENSE](LICENSE)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 与 [ASSETS_NOTICE.md](ASSETS_NOTICE.md)。

## 提交 Issue

- Bug 请使用仓库的 Bug report 模板，写清 Windows 版本、显示缩放、奶龙桌宠版本与复现步骤。
- 请先搜索已有 Issue，避免重复。
- 请勿在公开 Issue 中上传个人路径、用户名、聊天记录、未授权素材或安全漏洞细节。

## 提交 Pull Request

1. 从 `main` 创建分支，保持改动聚焦。
2. 不提交 `node_modules/`、`dist/`、`src-tauri/target/`、安装包、日志或本地开发素材。
3. 不提交来源不明或未获授权的角色素材、字体、音频与视频。
4. 提交前至少运行：

```powershell
npm ci
npm run build
cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc
```

5. 在 PR 描述中说明改动、影响范围与验证方式。涉及界面的改动请附截图（注意遮挡个人信息）。

## 代码风格

- TypeScript 使用现有缩进与命名习惯，不引入新的格式化工具链。
- Rust 使用 `cargo fmt` 默认风格；提交前运行 `cargo fmt --check`。
- 文档使用简体中文，命令与路径保持可复制。

## 版权

提交 PR 即表示你确认自己有权提交相应代码或素材，并同意按本仓库的 [LICENSE](LICENSE) 分发你的贡献。请勿提交你无权授权的第三方内容。
