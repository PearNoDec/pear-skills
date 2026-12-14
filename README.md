[English](./README.en.md) | [简体中文](./README.md)

# pear-skills

![skills](https://img.shields.io/badge/skills-7-8A2BE2) ![license](https://img.shields.io/badge/license-MIT-blue)

**一个分享实用 AI 编程代理技能的仓库。**

同一个活儿反复做，就把做法沉淀下来。这里的每个 Skill 都在真实项目里跑过、踩过坑、改到能用，装进代理即插即用，不必每次从零解释规则。

适用于 ZCode、Claude Code、Cursor 等支持 Agent Skills 的工具。

## 技能列表

| 技能 | 版本 | 一句话 |
| ---- | :--: | ------ |
| [premium-frontend-design](./premium-frontend-design) | 4.0.0 | 根据真实内容和用户任务设计、实现与评审官网、SaaS 和中后台，验证关键交互与响应式布局 |
| [git-commit](./git-commit) | 1.0.0 | 统一提交规范：Conventional Commits 标题 + 中文要点正文，按主题分批 |
| [github-mirror](./github-mirror) | 1.0.0 | GitHub 下载加速：链接前拼 gh-proxy 前缀，自动探活切换，支持断点续传 |
| [huggingface-mirror](./huggingface-mirror) | 1.0.0 | HuggingFace 下载加速：按镜像顺序选站，失败或低速自动切 |
| [panel-terminal](./panel-terminal) | 1.2.1 | 宝塔 / 1Panel 终端读写：覆盖 /xterm 页、业务页弹框与 1Panel，读 xterm 文本、走面板 WebSocket 发命令 |
| [image-compress](./image-compress) | 1.0.0 | 图片压缩默认通道：走 PearAPI 压缩接口，保持尺寸，默认原地覆盖原图 |
| [file-upload-takeover](./file-upload-takeover) | 1.0.0 | 网页文件上传接管：任何浏览器控制插件都能把本地文件直接送进 `<input type=file>`、showOpenFilePicker 或拖拽区，附 CDP/Playwright/Puppeteer/Selenium 配方与系统对话框兜底 |

## 安装使用

```bash
npx skills add PearNoDec/pear-skills
```

重启会话后，用自然语言描述任务即可触发，例如「帮我重新设计这个 SaaS 的落地页」。

## 收录方向

持续收录新技能，重点在能直接解决问题的方向：安全测试、代码审计、逆向工程、文档生成。欢迎 Star 关注更新。

## 许可协议

[MIT](./LICENSE)
