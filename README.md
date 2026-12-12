[English](./README.en.md) | [简体中文](./README.md)

# pear-skills

![skills](https://img.shields.io/badge/skills-5-8A2BE2) ![license](https://img.shields.io/badge/license-MIT-blue)

**一个分享实用 AI 编程代理技能的仓库。**

同一个活儿反复做，就把做法沉淀下来。这里的每个 Skill 都在真实项目里跑过、踩过坑、改到能用，装进代理即插即用，不必每次从零解释规则。

适用于 ZCode、Claude Code、Cursor 等支持 Agent Skills 的工具。

## 技能列表

| 技能 | 版本 | 一句话 |
| ---- | :--: | ------ |
| [premium-frontend-design](./premium-frontend-design) | 3.0.0 | 企业级前端设计与实现：官网、SaaS、后台管理系统 |
| [git-commit](./git-commit) | 1.0.0 | 统一提交规范：Conventional Commits 标题 + 中文要点正文，按主题分批 |
| [github-mirror](./github-mirror) | 1.0.0 | GitHub 下载加速：链接前拼 gh-proxy 前缀，自动探活切换，支持断点续传 |
| [huggingface-mirror](./huggingface-mirror) | 1.0.0 | HuggingFace 下载加速：按镜像顺序选站，失败或低速自动切 |
| [panel-terminal](./panel-terminal) | 1.1.0 | 宝塔 / 1Panel 终端读写：读 xterm 文本，走面板自己的 WebSocket 发命令 |

## 安装使用

```bash
npx skills add PearNoDec/pear-skills
```

重启会话后，用自然语言描述任务即可触发，例如「帮我重新设计这个 SaaS 的落地页」。

## 使用提示

`premium-frontend-design` 的 `assets/tokens.schema.css` 提供的是**结构，不是数值**。一份带完整配色的 token 文件会被原样复制，于是所有基于它的项目长得一模一样——这正是本技能要避免的问题，只是从「AI 模板味」变成了「本技能味」。架构照抄，数值必须从项目品牌推导。

面向中文产品时，`standards/cjk-typography.md` 是必读项：行高、字重合成（假粗）、字体栈顺序、标点挤压、禁则换行，以及中文网络字体 3–10MB 的子集化问题。直接套用拉丁文排版默认值，中文界面会又挤又糊。

## 收录方向

持续收录新技能，重点在能直接解决问题的方向：安全测试、代码审计、逆向工程、文档生成。欢迎 Star 关注更新。

## 许可协议

[MIT](./LICENSE)
