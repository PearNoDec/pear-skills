---
name: huggingface-mirror
description: >-
  HuggingFace 模型/数据集下载的镜像选站与加速。用户提示词出现 huggingface、hugging face、hf.co、
  抱脸、HF_ENDPOINT、hf download、huggingface-cli、下载模型、下载数据集、safetensors、GGUF 时加载。
  默认按镜像顺序从 aifasthub.com（AI快站）走，aifasthub → hf-mirror.com → hf-mirror.net → 代理直连原站；
  用户说「直连」时走 huggingface.co。下载失败或速率跌破阈值自动按序切站续传。
  工具：scripts/hf_mirror.py endpoint|env|download|speedtest|resolve。
version: "1"
---

# Skill: huggingface-mirror

> HuggingFace 下载不走原站。默认 aifasthub，出问题按序切，选站靠实测不靠印象。

## 1. 触发与默认行为

提示词命中 `huggingface` / `hugging face` / `hf.co` / `抱脸` / `HF_ENDPOINT` / `hf download` /
`huggingface-cli` / `下载模型` / `下载数据集` / `.safetensors` / `GGUF` 任一 → 走本技能。

- **默认**：按顺序探活，第一个通的就用。`aifasthub.com` → `hf-mirror.com` → `hf-mirror.net`。
- **用户说「直连」「走原站」「用官方源」**：`--direct`，走 `https://huggingface.co`（挂 7890）。
- **用户点名某个镜像**：`--mirror <name>`，跳过顺序直接用它。
- **下载失败或变慢**：自动按序切到下一个端点续传，不重头下。
- **要"最快"而不是"默认"**：`--fastest`，先竞速再下载。

## 2. 镜像顺序（2026-12-13 本机实测）

| 顺位 | 端点 | 直连/代理 | 说明 |
|---|---|---|---|
| 1 | `https://aifasthub.com` | **必须直连** | AI快站，默认首选。挂代理时全站 307 跳回原站 |
| 2 | `https://hf-mirror.com` | 直连 | 主镜像，文件接口完整，实际最稳 |
| 3 | `https://hf-mirror.net` | 直连 | 与 .com 同源，只反代文件接口，不代理网页登录 |
| 4 | `https://huggingface.co` | 走 `127.0.0.1:7890` | 原站，镜像全挂时兜底 |
| 5 | ModelScope / GitCode `hf_mirrors` | 直连 | 非 HF 协议，按仓库名另搜，见 `references/mirrors.md` |

顺位就是默认优先级，探活通过就用，不预先测速。竞速只在"确实要最快"或"已经慢了"时跑。

## 3. 三段式流程

**① 选站** — 按顺序探活，第一个通的就用：

```bash
python3 -I scripts/hf_mirror.py endpoint             # 当前默认端点
python3 -I scripts/hf_mirror.py env --shell          # 环境变量形式
python3 -I scripts/hf_mirror.py resolve <repo> <file>  # 镜像直链
```

**② 下载** — 交给 `hf download`，断点续传由 CLI 承担：

```bash
python3 -I scripts/hf_mirror.py download Qwen/Qwen3-8B --local-dir ./Qwen3-8B
python3 -I scripts/hf_mirror.py download squad --repo-type dataset --local-dir ./squad
python3 -I scripts/hf_mirror.py download Qwen/Qwen3-8B --include "*.safetensors" --local-dir ./q3
```

**③ 慢了 / 失败了就切站** — 自动，无需手动干预：

```bash
# 大仓库（>200 MB）落盘速率跌破 --min-mbps 就跑竞速换到最快端点
python3 -I scripts/hf_mirror.py download <repo> --local-dir <dir> --min-mbps 2
# 小仓库只按进程退出码切站（小文件不足以测速率, 强行测会误判）
python3 -I scripts/hf_mirror.py speedtest --force   # 手动看排名
```

切换规则：失败 → 按声明顺序切下一个；慢 → 竞速后取最快的未试过的那个。每个端点只试一次，
全试完仍未完成就保留进度退出，重跑可续传。

## 4. 只想要环境变量

```bash
eval "$(python3 -I scripts/hf_mirror.py env --shell)"
```

输出：

```bash
export HF_ENDPOINT=https://aifasthub.com
export HF_XET_HIGH_PERFORMANCE=1
export HF_HUB_DISABLE_TELEMETRY=1
```

## 5. 硬规矩

1. **aifasthub 不挂代理**。国内 IP 走加速节点，海外或代理出口 307 回原站。
2. **aifasthub 的 HEAD 元数据有 bug**。部分文本文件返回伪造的 `content-length`（观测到 100 MiB
   恒定值），`hf download` 会报 `Consistency check failed`。这是端点问题，脚本按真实失败切站；
   不要在下载前拿 HEAD 做准入校验，该值间歇性缺失与伪造，会造成随机拒绝。
3. **镜像只加速文件接口**。网页浏览、登录、Token 交互走原站，别在镜像页登录。
4. **gated 仓库要 Token**。镜像不豁免鉴权，401/403 是凭据问题，换站无用。
5. **仓库未同步时不要死等**。404 说明该镜像没搬这个 repo，换下一站或去 ModelScope 找同名版。

## 6. 故障对照

| 现象 | 判定 | 动作 |
|---|---|---|
| `Consistency check failed` | 端点 content-length 伪造 | 脚本自动切站；不要用 `--mirror` 钉死该站 |
| 307 跳 `huggingface.co` | 走了代理或出口在海外 | 摘掉代理重试该镜像 |
| 404 on `/resolve/` | 镜像没同步该仓库 | 换站，或 ModelScope 搜同名 |
| 401 / 403 | gated / Token 缺失 | 传 `HF_TOKEN`，换站无效 |
| 连接超时 | 镜像节点故障 | 自动换站 |
| 速率持续 < 1 MB/s | 节点拥塞 | `--min-mbps` 触发竞速切站 |

细节、非常规仓库、各站实测记录见 [references/mirrors.md](references/mirrors.md)。
