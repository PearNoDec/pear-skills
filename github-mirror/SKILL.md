---
name: github-mirror
description: >-
  GitHub 下载与克隆的加速。用户提示词出现 github.com、raw.githubusercontent.com、github release、
  gist、clone 仓库、下载 release、下载源码包、gh-proxy 时加载。默认在原始链接前拼接 gh-proxy 前缀
  （v4.gh-proxy.org → gh-proxy.org → v6 → cdn → axisnow），按顺序探活第一个可用的；
  用户说「直连」「不要代理」时走 github.com 原站或 7890 代理。下载慢或失败自动切下一个前缀。
  工具：scripts/gh_mirror.py probe|prefix|fetch|clone|api。
version: "1"
---

# Skill: github-mirror

> GitHub 默认挂 gh-proxy 前缀。前缀是拼接式，不改原始 URL 的路径。

## 1. 触发与默认行为

提示词命中 `github.com` / `raw.githubusercontent.com` / `github release` / `gist` / `clone 仓库` /
`下载 release` / `下载源码包` / `gh-proxy` 任一 → 走本技能。

- **默认**：在**完整原始 URL 前**拼接前缀，`https://<prefix>/https://github.com/...`。
- **用户说「直连」「不要代理」**：走 `https://github.com`；直连失败再挂 `127.0.0.1:7890`。
- **用户点名某前缀**：`--prefix <host>`，跳过探活直接用。
- **失败或慢**：按顺序切下一个前缀，不重头下（Release 支持 Range 断点续传）。

## 2. 前缀顺序（2026-12-13 本机实测）

| 顺位 | 前缀 | API | raw | release | 实测速度 |
|---|---|---|---|---|---|
| 1 | `https://v4.gh-proxy.org/` | 200 | 200 | 200 / 206 | 5.0–6.2 MB/s |
| 2 | `https://gh-proxy.org/` | 200 | 200 | 200 | 同源 |
| 3 | `https://v6.gh-proxy.org/` | 200 | 200 | 200 | 同源 |
| 4 | `https://cdn.gh-proxy.org/` | 200 | 200 | 200 | 同源 |
| 5 | `https://axisnow.gh-proxy.org/` | 200 | 200 | 200 | 1.4s 首字节，偏慢 |
| 备 | `https://ghfast.top/` | **403** | 200 | 200 | 不支持 API |
| 备 | `https://gh-proxy.com/` | 200 | 200 | 200 | 可用 |
| 备 | `https://ghproxy.net/` | 200 | — | — | 可用，偏慢 |
| 已失效 | `https://gh.llkk.cc/`、`https://ghproxy.vip/` | — | — | — | 全部超时 |

前五个是同一簇（`gh-proxy.org` 的子域），任选其一即可；`v4` 排第一是实测最快。

## 3. 用法

**① 拼前缀** — 取当前可用前缀：

```bash
python3 -I scripts/gh_mirror.py prefix                    # 打印可用前缀（含末尾 /）
python3 -I scripts/gh_mirror.py prefix --fastest          # 竞速后取最快
python3 -I scripts/gh_mirror.py fetch <原始URL> -o 文件名   # 自动拼前缀下载
```

**② 下载** — Release 资源、raw 文件、归档包：

```bash
python3 -I scripts/gh_mirror.py fetch \
  https://github.com/xishang0128/xxx/releases/download/1.26.5/xxx-setup.exe -o xxx-setup.exe
python3 -I scripts/gh_mirror.py fetch \
  https://raw.githubusercontent.com/PearNoDec/pear-skills/main/README.md
python3 -I scripts/gh_mirror.py fetch \
  https://github.com/PearNoDec/pear-skills/archive/refs/heads/main.tar.gz -o pear-skills.tar.gz
```

**③ 克隆** — 前缀对 git 协议同样有效：

```bash
python3 -I scripts/gh_mirror.py clone https://github.com/PearNoDec/pear-skills.git ./pear-skills
python3 -I scripts/gh_mirror.py clone <url> <dir> --depth 1
```

**④ API** — api.github.com 也要拼前缀（注意 `ghfast.top` 不支持）：

```bash
python3 -I scripts/gh_mirror.py api repos/PearNoDec/pear-skills
```

## 4. 直接拼（不用脚本时）

规则只有一条：**原始 URL 原封不动放在前缀后面**。

```
https://github.com/<o>/<r>/releases/download/<tag>/<file>
→ https://v4.gh-proxy.org/https://github.com/<o>/<r>/releases/download/<tag>/<file>
```

路径、查询串、`.git` 后缀全部保持原样，不做任何编码改写。

## 5. 硬规矩

1. **拼前缀，不改路径**。这类代理是前缀式，把原始 URL 整体接在后面；把域名换成代理域名是错的。
2. **API 与 raw 也要拼**。`api.github.com`、`raw.githubusercontent.com`、`codeload.github.com` 都适用。
3. **`ghfast.top` 不支持 API**。需要调 API 时排除它。
4. **git push 不走前缀**。前缀是只读下载通道，推送用 SSH 或直连。
5. **大文件用 Range 续传**。Release 资源返回 206，`curl -C -` 可断点续传。

## 6. 故障对照

| 现象 | 判定 | 动作 |
|---|---|---|
| 000 / 超时 | 该前缀节点故障 | 按顺序切下一个 |
| 403 | 端点不支持该路径（如 ghfast 的 API） | 换支持 API 的前缀 |
| 200 但内容异常 | 前缀劫持或错误页 | 换下一个前缀并校验哈希 |
| 下载速度 < 1 MB/s | 节点拥塞 | `prefix --fastest` 后切站 |
| git clone 卡住 | 前缀不转发 git 协议 | 换前缀，或改用 archive 包下载 |

细节、协议行为、各站差异见 [references/proxies.md](references/proxies.md)。
