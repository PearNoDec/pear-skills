[English](./README.en.md) | [简体中文](./README.md)

# pear-skills

![skills](https://img.shields.io/badge/skills-7-8A2BE2) ![license](https://img.shields.io/badge/license-MIT-blue)

**A collection of practical skills for AI coding agents.**

When you do the same job repeatedly, distill the method. Every skill here has run in real projects, hit real problems, and been reworked until it worked. Drop one into your agent and it behaves like someone who has done the job before — no re-explaining the rules each time.

Works with ZCode, Claude Code, Cursor, and any tool that supports Agent Skills.

## Skills

| Skill | Version | What it does |
| ----- | :-----: | ------------ |
| [premium-frontend-design](./premium-frontend-design) | 4.0.0 | Design, build and review corporate sites, SaaS and admin tools around real content and user tasks. Verify key flows and responsive layouts. |
| [git-commit](./git-commit) | 1.0.0 | One commit convention everywhere: Conventional Commits titles with Chinese bullet bodies, split by topic |
| [github-mirror](./github-mirror) | 1.0.0 | GitHub download acceleration: prefix URLs with a gh-proxy endpoint, probe and fail over automatically, resume with Range |
| [huggingface-mirror](./huggingface-mirror) | 1.0.0 | HuggingFace download acceleration: pick a mirror by order, switch when it fails or slows down |
| [panel-terminal](./panel-terminal) | 1.2.1 | Terminal read/write for BT Panel and 1Panel: /xterm pages, in-page modals and 1Panel; read xterm text and send commands over the panel's WebSocket |
| [image-compress](./image-compress) | 1.0.0 | Default image compression: PearAPI endpoint, same dimensions, overwrites the original in place by default |
| [file-upload-takeover](./file-upload-takeover) | 1.0.0 | Take over web file uploads from any browser-control plugin: feed local files into `<input type=file>`, showOpenFilePicker or dropzones, with CDP/Playwright/Puppeteer/Selenium recipes and an OS-dialog fallback |

## Installation

```bash
npx skills add PearNoDec/pear-skills
```

Restart your session and describe the task in natural language, e.g. "redesign this SaaS landing page".

## Roadmap

New skills land continuously, focused on directions that solve real problems: security testing, code auditing, reverse engineering, documentation generation. Star the repo to follow along.

## License

[MIT](./LICENSE)
