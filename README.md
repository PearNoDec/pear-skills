[English](./README.md) | [简体中文](./README.zh-CN.md)

# pear-skills

![skills](https://img.shields.io/badge/skills-5-8A2BE2) ![license](https://img.shields.io/badge/license-MIT-blue)

**A curated collection of AI coding agent skills.**

Battle-tested Agent Skills that give AI coding agents (ZCode, Claude Code, Cursor, etc.) plug-and-play domain expertise in your workflow, instead of starting from scratch every time.

---

## What is a Skill?

A Skill is a modular capability extension for an agent: a folder with `SKILL.md` as its entry point, containing structured instructions, domain standards, workflows and templates. The agent loads it when a relevant task is triggered, so it works like a senior expert instead of guessing.

A good skill typically has:

- **Clear trigger conditions** — the agent knows when to use it
- **Distilled domain knowledge** — expert experience distilled into reusable rules and workflows
- **Structured reference files** — a lean entry point, details on demand
- **Portable** — copy the folder into any supporting agent and it works

## Skills

| Skill | Version | Description |
| ----- | :-----: | ----------- |
| [premium-frontend-design](./premium-frontend-design) | 3.0.0 | Enterprise-grade frontend design and implementation skill for corporate websites, SaaS products, dashboards and admin systems |
| [panel-terminal](./panel-terminal) | 1.1.0 | Screenshot-free terminal read/write for BT Panel and 1Panel — read xterm text and send commands over the panel's own WebSocket |
| [git-commit](./git-commit) | 1.0.0 | Enforces a single commit convention everywhere: Conventional Commits titles with Chinese bullet bodies, split by topic into as many commits as the change warrants |
| [github-mirror](./github-mirror) | 1.0.0 | GitHub download acceleration: prefix original URLs with a gh-proxy endpoint, with ordered failover across verified prefixes and Range-based resume |
| [huggingface-mirror](./huggingface-mirror) | 1.0.0 | HuggingFace model/dataset download acceleration: default to aifasthub, fall through hf-mirror endpoints, switch automatically on failure or slow throughput |

## Installation

Install with a single command:

```bash
npx skills add PearNoDec/pear-skills
```

After restarting your session, just describe the task in natural language, e.g. "redesign this SaaS landing page".

> [!TIP]
> For precise control, specify the mode explicitly:
> *"Use premium-frontend-design in CORPORATE mode to redesign the homepage."*

> [!NOTE]
> If your agent doesn't support modular skills, use `premium-frontend-design/SKILL.md` directly as a project rule file, with the other files as deep references.

## Directory Structure

```text
pear-skills/
├── LICENSE
├── premium-frontend-design/   # Enterprise-grade frontend design skill
├── git-commit/                # Commit convention: message format + topic-based splitting
│   └── SKILL.md               # Entry point: format, batching rules, execution flow
├── github-mirror/             # GitHub download acceleration (prefix-style proxies)
│   ├── SKILL.md               # Entry point: prefix order, four operations, failure matrix
│   ├── references/            # proxies.md — capability matrix, speed, LFS gap
│   └── scripts/               # gh_mirror.py — probe / prefix / fetch / clone / api
├── huggingface-mirror/        # HuggingFace download acceleration (host-replace mirrors)
│   ├── SKILL.md               # Entry point: mirror order, three-stage flow, hard rules
│   ├── references/            # mirrors.md — protocol diffs, aifasthub pitfalls
│   └── scripts/               # hf_mirror.py — endpoint / env / download / speedtest / resolve
└── panel-terminal/            # Browser-panel terminal read/write channel (BT / 1Panel)
    ├── SKILL.md               # Entry point: API, detection, workflow, fallback ladder
    ├── references/            # 1panel.md, bt-panel.md — protocol and pitfalls
    └── scripts/               # inject-1panel.js, inject-bt.js — full injectors
```

> [!IMPORTANT]
> `assets/tokens.schema.css` ships **structure, not values**. A token file with a
> working palette gets copied verbatim, and then every project built from it looks
> the same — which is the failure this skill exists to prevent, just relocated one
> level up. Copy the architecture; derive the values from your brand.

## Roadmap

New skills are added continuously — planned areas include security testing, code auditing, reverse engineering and documentation generation. Star the repo to stay tuned.

## License

[MIT](./LICENSE)
