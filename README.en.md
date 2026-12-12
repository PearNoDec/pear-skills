[English](./README.en.md) | [简体中文](./README.md)

# pear-skills

![skills](https://img.shields.io/badge/skills-5-8A2BE2) ![license](https://img.shields.io/badge/license-MIT-blue)

**A collection of practical skills for AI coding agents.**

When you do the same job repeatedly, distill the method. Every skill here has run in real projects, hit real problems, and been reworked until it worked. Drop one into your agent and it behaves like someone who has done the job before — no re-explaining the rules each time.

Works with ZCode, Claude Code, Cursor, and any tool that supports Agent Skills.

## Skills

| Skill | Version | What it does |
| ----- | :-----: | ------------ |
| [premium-frontend-design](./premium-frontend-design) | 3.0.0 | Enterprise-grade frontend design and implementation: corporate sites, SaaS products, admin systems |
| [git-commit](./git-commit) | 1.0.0 | One commit convention everywhere: Conventional Commits titles with Chinese bullet bodies, split by topic |
| [github-mirror](./github-mirror) | 1.0.0 | GitHub download acceleration: prefix URLs with a gh-proxy endpoint, probe and fail over automatically, resume with Range |
| [huggingface-mirror](./huggingface-mirror) | 1.0.0 | HuggingFace download acceleration: pick a mirror by order, switch when it fails or slows down |
| [panel-terminal](./panel-terminal) | 1.1.0 | Terminal read/write for BT Panel and 1Panel: read xterm text, send commands over the panel's own WebSocket |

## Installation

```bash
npx skills add PearNoDec/pear-skills
```

Restart your session and describe the task in natural language, e.g. "redesign this SaaS landing page".

## Notes

`premium-frontend-design` ships `assets/tokens.schema.css` with **structure, not values**. A token file with a working palette gets copied verbatim, and then every project built from it looks the same — the exact failure this skill exists to prevent, just relocated one level up. Copy the architecture; derive the values from your brand.

For Chinese-language products, `standards/cjk-typography.md` is required reading: line height, synthetic bold, font stack order, punctuation compression, line-breaking rules, and subsetting 3–10MB web fonts. Latin typography defaults cramp and blur a Chinese interface.

## Roadmap

New skills land continuously, focused on directions that solve real problems: security testing, code auditing, reverse engineering, documentation generation. Star the repo to follow along.

## License

[MIT](./LICENSE)
