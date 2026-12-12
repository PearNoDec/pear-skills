# GitHub 加速前缀实测记录

> 本文记录各前缀的协议行为、能力矩阵、实测数据。SKILL.md 只放结论，细节放这里。
> 实测时间 2026-12-13，机器 macOS arm64，国内直连出口。

## 1. 协议：前缀拼接

gh-proxy 一类服务是**前缀式反代**，不是域名替换：

```
原始:  https://github.com/<o>/<r>/releases/download/<tag>/<file>
代理:  https://<prefix>/https://github.com/<o>/<r>/releases/download/<tag>/<file>
```

路径、查询串、`.git` 后缀全部原样保留。这和 hf-mirror 那种 host-replace 不同——那边是把
`huggingface.co` 换成 `hf-mirror.com`，这边是整段 URL 后面接。

判断一个站点属于哪类：看它给出的说明里有没有「在链接前拼接」字样。前缀式站点直接访问其根域
通常只返回一个说明页，而非镜像内容。

## 2. 能力矩阵（2026-12-13 实测）

`api` = `api.github.com`，`raw` = `raw.githubusercontent.com`，`release` = Release 资源二进制。

| 前缀 | api | raw | release | archive | 结论 |
|---|---|---|---|---|---|
| `https://v4.gh-proxy.org/` | 200 | 200 | 200/206 | 200 | 全通，首选 |
| `https://gh-proxy.org/` | 200 | 200 | 200 | 200 | 全通 |
| `https://v6.gh-proxy.org/` | 200 | 200 | 200 | 200 | 全通 |
| `https://cdn.gh-proxy.org/` | 200 | 200 | 200 | 200 | 全通 |
| `https://axisnow.gh-proxy.org/` | 200 | 200 | 200 | 200 | 全通，首字节慢 |
| `https://gh-proxy.com/` | 200 | 200 | 200 | 200 | 全通，独立站 |
| `https://ghproxy.net/` | 200 | 200 | — | — | 可用，2.9s 偏慢 |
| `https://ghfast.top/` | **403** | 200 | 200 | 200 | 不支持 API |
| `https://gh.llkk.cc/` | 超时 | 超时 | 超时 | 超时 | 已失效 |
| `https://ghproxy.vip/` | 超时 | 超时 | 超时 | 超时 | 已失效 |
| `https://gh-proxy.net/` | 302 | — | — | — | 跳转，未验证 |

`gh-proxy.org` 及其子域（`v4` / `v6` / `cdn` / `axisnow`）是同一服务集群，实测都能用。

## 3. 速度实测

测试载荷：`Git-2.47.1-64-bit.exe`（69,109,976 B），`curl -L` 全量下载。

| 前缀 | 吞吐 | 备注 |
|---|---|---|
| v4 | 4.92 / 5.32 / 5.69 MB/s | 三次采样，稳定 |
| v4 (100MB Range) | 6.21 MB/s | Range 不降速 |
| axisnow | 首字节 1.44s | 首字节慢，持续吞吐未单测 |

对比：直连 `github.com` 在同一时段需要走 7890 且速度随出口带宽波动，Release 资源常掉到几百 KB/s。

## 4. 协议细节

### 4.1 Range 与断点续传

Release 资源返回 `206 Partial Content`，`Range: bytes=1000000-1999999` 精确返回 1,000,000 字节。
因此 `curl -C -` 可用，中断后重跑只补剩余部分。

实测：先取 5,000,000 字节，再用脚本 `fetch` 同一路径，最终文件 69,109,976 字节（完整），
未从 0 重下。

### 4.2 git clone

前缀对 git 协议有效：

```bash
git clone https://v4.gh-proxy.org/https://github.com/octocat/Hello-World.git repo
```

实测成功。注意：

- **push 不走前缀**。前缀是只读下载通道，`git push` 用 SSH 或直连。
- 浅克隆 `--depth 1` 同样有效。
- 大仓库（含 LFS）未覆盖：ghproxy 类前缀不转发 LFS media。

### 4.3 API

`api.github.com` 需要拼前缀，且限流按前缀出口 IP 计。未认证时每小时 60 次；`ghfast.top` 直接 403。

```bash
curl https://v4.gh-proxy.org/https://api.github.com/repos/<o>/<r>
```

## 5. LFS 缺口

GitHub LFS 的大文件走 `media.githubusercontent.com`，前缀代理**不转发**该主机：

- `gh-proxy.com` 对该主机返回 000
- `ghfast.top` 返回 403
- raw 镜像只覆盖指针文件，不覆盖 LFS 对象

含 LFS 的仓库需要用 `GIT_LFS_SKIP_SMUDGE=1` 克隆后单独走代理下载，或直接用归档包（archive
不含 LFS 实体）。

## 6. 与 hf-mirror 的分工

| 场景 | 工具 |
|---|---|
| GitHub Release / raw / archive / clone | 本技能，前缀拼接 |
| HuggingFace 模型 / 数据集 | `huggingface-mirror` 技能，host-replace |
| Docker 镜像 | 独立议题，前缀式对 registry 无效 |
| npm / PyPI | 各自的 registry 镜像，与此无关 |

## 7. 失效判断

前缀失效的典型表现是**连接层超时**（curl 返回 000，12 秒无响应），而非 HTTP 错误码。
`gh.llkk.cc`、`ghproxy.vip` 当前都是这种。脚本按顺序探活，跳过即可。
