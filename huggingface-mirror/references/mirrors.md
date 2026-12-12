# HuggingFace 镜像实测记录与选站细则

> 本文记录各家镜像的实测数据、协议差异、故障模式。SKILL.md 只放结论，细节放这里。

## 1. 协议差异：谁能当 `HF_ENDPOINT`

`HF_ENDPOINT` 要求目标站完整实现 HuggingFace Hub 的 HTTP 接口：
`/api/models`、`/api/datasets`、`/api/models/<repo>/tree/main`、`/<repo>/resolve/<rev>/<file>`。

| 站点 | `/api/models` | `/resolve/` | 可作 HF_ENDPOINT |
|---|---|---|---|
| hf-mirror.com | 200 | 200 | ✅ |
| hf-mirror.net | 200 | 200 | ✅ |
| aifasthub.com | 200（仅直连） | 200（仅直连） | ✅ 但要直连 |
| huggingface.co | 200 | 200 | ✅（需代理） |
| ModelScope | ❌ 自有 API | ❌ | ❌ 换 CLI |
| GitCode hf_mirrors | ❌ | ❌（git 协议） | ❌ 换 git clone |
| wget.la 类通用反代 | ✅ 前缀转发 | ✅ 小文件 | ⚠️ 大文件易超时 |

判断方法：`curl -s -o /dev/null -w "%{http_code}" <base>/api/models?limit=1`，200 才有资格进竞速。

## 2. 2026-12-13 本机实测

环境：macOS arm64，直连国内出口；代理 `127.0.0.1:7890`。
探测载荷：`sentence-transformers/all-MiniLM-L6-v2` 的 `model.safetensors`，Range 0-3MB。

| 端点 | 直连 | 走 7890 | 实测吞吐 |
|---|---|---|---|
| hf-mirror.com | 200 / 206 | 200 / 206 | 0.38–0.40 MB/s |
| hf-mirror.net | 200 / 206 | 200 / 206 | 0.69 MB/s（API 响应更快） |
| aifasthub.com | 200 / 206 → 302 CDN | **307 跳回原站** | 0.36–0.52 MB/s |
| huggingface.co | 超时 | 200 / 206 | 走代理由出口带宽决定 |

结论：三站吞吐同档，差异在**节点拥塞波动**而非硬上限。真正的加速来自 `hf download` 的多线程
与 Xet 传输，不来自选哪一家。选站的价值在于**避开当前拥塞的那个节点**。

## 3. aifasthub 的两个陷阱（重要）

### 3.1 307 出口分流

`aifasthub.com` 按**出口 IP 归属**分流：

```
国内 IP  → 200，走自家加速节点
海外/代理 IP → 307 Location: https://huggingface.co/<同路径>
```

挂 7890 访问时每个路径都是 307，看起来像「站点已停止维护」或「只是个跳转壳」，实际是分流策略。
判断真伪：`curl --noproxy '*' -o /dev/null -w "%{http_code}" https://aifasthub.com/api/models?limit=1`。

`us.aws.cdn.hf.co`、`cdn-lfs.hf.co` 等最终 CDN 域名是正常回源，不代表镜像失效。

### 3.2 HEAD content-length 伪造（会导致下载失败）

该站 CDN 对部分文本文件（`merges.txt`、`vocab.json`、`tokenizer.json`、`README.md` 等）
返回的 `content-length` 与实际大小不符，实测观测到**恒定 104857600（100 MiB）**的伪造值，
也有时直接缺失：

```
GET  /HuggingFaceTB/SmolLM-135M/resolve/main/tokenizer_config.json  → 200, 3685 B  (真实)
HEAD /HuggingFaceTB/SmolLM-135M/resolve/main/tokenizer_config.json  → content-length: 104857600
```

`hf` CLI 用 HEAD 的 `content-length` 作为落盘一致性校验的期望大小，于是必然报：

```
OSError: Consistency check failed: file should be of size 104857600 but has size 3685
```

二进制权重（`*.safetensors`、`*.bin`）的 HEAD 正常，所以现象是「模型主体下得动，卡在小型文本文件」。

处理原则：

1. **不要用 HEAD 做下载前准入校验**。该值间歇性缺失/伪造，抽样 15 次得到 15 次 `None`，
   另一次采样却是 104857600——按它拒绝端点会造成随机误杀。
2. **按真实下载结果切站**。`hf download` 退出码非 0 就是端点不合格的证据，切下一站续传即可。
3. 想要 aifasthub 的速度又要绕开该校验，可用 `aria2c` 多线程直连 `resolve` URL 下载单文件，
   再落到 `--local-dir`；但整库 `hf download` 仍会遇到同样的文本文件。

## 4. 各站的额外能力

### hf-mirror.com
- 官方自研工具 `hfd.sh`（git + aria2 多线程）：`wget https://hf-mirror.com/hfd/hfd.sh`
- 完整网页端，可浏览文件树、直接点下载

### hf-mirror.net
- 官方声明**只反代文件下载接口**，不代理网页渲染与登录，Token 零留存
- 网页端模型页会显示「检测到网页浏览请求」并引导回原站，属预期行为
- 适合纯 CLI/脚本场景，隐私面更小

### aifasthub.com（AI快站）
- 自研 `hf-fast.sh`（aria2 多线程，`-x 8` 八线程）
- 脚本地址 `https://dl01.aifasthub.com/shell/hf-fast.sh` 与 `fast360.xyz` 已失效，仓库
  `shijincai/aifasthub-public` 停在 2025-04；老站维护放缓，作为第三顺位而不是首选
- 支持 Ollama 前缀调用：`ollama run aifasthub.com/Qwen/Qwen2.5-3B-Instruct-GGUF:Q3_K_M`

## 5. 非 HF 协议的备选仓

镜像全挂或仓库没被搬时：

| 站点 | 定位 | 用法 |
|---|---|---|
| `modelscope.cn` | 阿里魔搭，大陆服务器 | `pip install modelscope` → `modelscope download --model <id> --local_dir <dir>` |
| `gitcode.com/hf_mirrors` | GitCode 搬运仓 | `git clone https://gitcode.com/hf_mirrors/<org>_<repo>` |
| `ai.gitee.com` | Gitee AI 模力方舟 | 网页/API 下载 |
| `wisemodel.cn` | 始智 AI（智源） | 站内搜索仓库 |
| `opendatalab.com` | 数据集方向 | `pip install opendatalab` → `odl get <dataset>` |

同名仓库**不代表字节一致**，用完校验 SHA256。

## 6. 速度诊断决策树

```
下载速率低
├── 单文件 < 100 MB
│   ├── 全站同速 → 本地带宽/出口瓶颈, 换站无用
│   └── 某站明显快 → speedtest --force 后切站
├── 单文件 > 1 GB
│   ├── hf CLI 单线程 → 开 HF_XET_HIGH_PERFORMANCE=1
│   ├── 仍是单线程瓶颈 → hf-fast.sh / hfd.sh 多线程
│   └── 镜像节点拥塞 → 换站续传 (watchdog 自动做)
└── 大文件 > 15 GB
    ├── 已知某站限速 → 见其 issue 区
    └── 分片下载 + 本地合并, 用 aria2 -x 16 -s 16
```

## 7. 常见错误码

| 码 | 含义 | 处置 |
|---|---|---|
| 307 | aifasthub 出口分流 | 摘代理 |
| 401 | 需要 Token | `--token` 或 `HF_TOKEN` |
| 403 | gated 仓库未授权 / 镜像拒绝转发 | 原站同意条款后带 Token |
| 404 | 镜像没同步该 repo | 换站 / ModelScope |
| 429 | 镜像限流 | 降速或换站 |
| 502/503 | 镜像节点故障 | 重测换站 |

## 8. 校验纪律

大文件落盘后必做：

```bash
# 原站 LFS 元数据含 sha256, 直接比
curl -s "https://huggingface.co/<repo>/raw/main/<file>" -I | grep -i x-linked-etag
```

或在 Python 侧 `huggingface_hub.file_download` 自带的校验路径上跑一次 `hf download` 同仓库，
CLI 会比对本地 blob 的哈希。
