#!/usr/bin/env python3
"""huggingface-mirror 选站器与下载器。

机制:
  select    — 按 EDGES 声明顺序探活, 第一个可达端点即默认目标 (aifasthub → hf-mirror → hf-mirror.net)。
  download  — 设 HF_ENDPOINT 交给 hf CLI 真实下载; 进程失败或落盘速率跌破阈值时, 按顺序切下一站,
              续传由 hf CLI 自带的断点续传承担。
  speedtest — 对全部端点打同一段 Range 请求量吞吐, 供需要"最快"而非"默认顺序"的场景使用。
  env       — 打印选中端点的环境变量。
  resolve   — 打印某仓库某文件的镜像直链。

探测走 curl_cffi: 自带 CA bundle, TLS 指纹与 Chrome 一致, 避开系统 Python 的证书问题。
元数据预检只做探活, 不做 content-length 比对: aifasthub 的 CDN 对文本文件会间歇性返回伪造的
content-length (曾观测到 100 MiB 恒定值), 用它做准入会造成随机拒绝。真实下载结果才是判据。
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from curl_cffi import requests as creq

STATE_DIR = Path.home() / ".cache" / "huggingface-mirror"
RANK_FILE = STATE_DIR / "rank.json"
RANK_TTL_S = 600
PROBE_REPO = "sentence-transformers/all-MiniLM-L6-v2"
PROBE_FILE = "model.safetensors"
PROBE_BYTES = 3 * 1024 * 1024
PROXY = "http://127.0.0.1:7890"
# 低于此总量不做速率监视: 小仓库在 20 秒窗口内的落盘增量不足以判断吞吐, 只会误判。
WATCH_MIN_BYTES = 200 * 1024 * 1024

# name, base_url, via_proxy, note
# 顺序即默认优先级: aifasthub 打头, 其余镜像递补, 原站垫底。
EDGES = [
    ("aifasthub.com", "https://aifasthub.com", False, "AI快站, 默认首选; 必须直连, 挂代理会 307"),
    ("hf-mirror.com", "https://hf-mirror.com", False, "主镜像, 文件接口完整"),
    ("hf-mirror.net", "https://hf-mirror.net", False, "与 .com 同源, 只反代文件接口"),
    ("huggingface.co", "https://huggingface.co", True, "原站, 走 7890"),
]


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def tree_url(base_url, repo, repo_type, revision):
    kind = "datasets" if repo_type == "dataset" else "models"
    return f"{base_url}/api/{kind}/{repo}/tree/{revision}"


def resolve_url(base_url, repo, repo_type, revision, filename):
    prefix = "datasets/" if repo_type == "dataset" else ""
    return f"{base_url}/{prefix}{repo}/resolve/{revision}/{filename}"


def probe_alive(base_url, via_proxy, timeout=12):
    """轻量探活: 64KB Range 请求, 200/206 即认为端点可用。"""
    url = f"{base_url}/{PROBE_REPO}/resolve/main/{PROBE_FILE}"
    proxy = PROXY if via_proxy else None
    try:
        resp = creq.get(
            url,
            headers={"Range": "bytes=0-65535"},
            impersonate="chrome",
            proxy=proxy,
            stream=True,
            timeout=timeout,
            allow_redirects=True,
        )
        return resp.status_code in (200, 206), f"HTTP {resp.status_code}"
    except Exception as exc:  # 探活失败按不可达处理, 继续下一站
        return False, f"{type(exc).__name__}: {exc}"[:100]


def ordered_edges(direct=False):
    """默认选站顺序: 镜像优先, 原站垫底。直接模式只给原站。"""
    if direct:
        return [e for e in EDGES if e[3].startswith("原站")]
    return [e for e in EDGES if not e[3].startswith("原站")]


def make_edge(name, base, via_proxy, note):
    return {"name": name, "url": base, "via_proxy": via_proxy, "note": note}


def first_alive(direct=False, skip=()):
    """按声明顺序返回第一个可达端点; 全不可达时报错退出。"""
    for name, base, via_proxy, note in ordered_edges(direct=direct):
        if name in skip:
            continue
        log(f"探活 {name} ...")
        ok, detail = probe_alive(base, via_proxy)
        if ok:
            log(f"  ✓ {name} ({detail})")
            return make_edge(name, base, via_proxy, note)
        log(f"  ✗ {name}: {detail}")
    log("所有端点不可达; 检查网络或 7890 代理后重试")
    sys.exit(1)


def probe_speed(base_url, via_proxy, timeout=30):
    """打一段 Range 请求量吞吐, 返回字节/秒; 失败返回 None。"""
    url = f"{base_url}/{PROBE_REPO}/resolve/main/{PROBE_FILE}"
    proxy = PROXY if via_proxy else None
    started = time.time()
    try:
        resp = creq.get(
            url,
            headers={"Range": f"bytes=0-{PROBE_BYTES - 1}"},
            impersonate="chrome",
            proxy=proxy,
            stream=True,
            timeout=timeout,
            allow_redirects=True,
        )
        if resp.status_code not in (200, 206):
            return None
        received = 0
        for chunk in resp.iter_content(chunk_size=65536):
            received += len(chunk)
            if received >= PROBE_BYTES:
                break
    except Exception:  # 竞速中某站超时属于预期结果, 记 None 继续
        return None
    elapsed = time.time() - started
    if received == 0 or elapsed <= 0:
        return None
    return received / elapsed


def ranked_edges(force=False, direct=False):
    """按吞吐排名, 结果缓存 10 分钟。"""
    if not force and RANK_FILE.exists():
        try:
            cached = json.loads(RANK_FILE.read_text())
            if time.time() - cached["probed_at"] < RANK_TTL_S:
                log(f"复用 {int(time.time() - cached['probed_at'])}s 前竞速结果 (--force 重测)")
                return cached["ranked"]
        except (json.JSONDecodeError, KeyError, OSError):
            pass  # 缓存损坏按无缓存处理, 重新竞速

    ranked = []
    for name, base, via_proxy, note in ordered_edges(direct=direct):
        log(f"竞速 {name} ...")
        rate = probe_speed(base, via_proxy)
        if rate is None:
            log(f"  ✗ 不可用")
            continue
        mbps = round(rate / 1024 / 1024, 3)
        log(f"  ✓ {mbps:.2f} MB/s")
        ranked.append({**make_edge(name, base, via_proxy, note), "mbps": mbps})

    if not ranked:
        log("竞速没有产生可用端点")
        sys.exit(1)

    ranked.sort(key=lambda e: e["mbps"], reverse=True)
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    RANK_FILE.write_text(
        json.dumps({"probed_at": time.time(), "ranked": ranked}, ensure_ascii=False, indent=2)
    )
    return ranked


def pick_by_name(name):
    for edge_name, base, via_proxy, note in EDGES:
        if edge_name == name:
            return make_edge(edge_name, base, via_proxy, note)
    log(f"未知端点 {name}; 可用: {[e[0] for e in EDGES]}")
    sys.exit(1)


def repo_total_bytes(edge, repo, repo_type, revision):
    """读 tree API 拿仓库总字节数; 失败返回 0 (调用方按小块仓库处理)。"""
    proxy = PROXY if edge["via_proxy"] else None
    try:
        resp = creq.get(
            tree_url(edge["url"], repo, repo_type, revision),
            impersonate="chrome",
            proxy=proxy,
            timeout=25,
        )
        if resp.status_code != 200:
            return 0
        entries = resp.json()
    except Exception:  # tree API 不可用就退回小块仓库路径, 不阻塞下载
        return 0
    return sum(e.get("size") or 0 for e in entries if e.get("type") == "file")


def dir_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def run_download_once(edge, argv):
    env = dict(os.environ)
    env["HF_ENDPOINT"] = edge["url"]
    env["HF_XET_HIGH_PERFORMANCE"] = "1"
    env["HF_HUB_DISABLE_TELEMETRY"] = "1"
    if edge["via_proxy"]:
        env["HTTPS_PROXY"] = PROXY
        env["HTTP_PROXY"] = PROXY
    else:
        for key in ("HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"):
            env.pop(key, None)
    hf_bin = shutil.which("hf") or shutil.which("huggingface-cli")
    if not hf_bin:
        log("找不到 hf / huggingface-cli; pip install -U huggingface_hub")
        sys.exit(1)
    log(f"端点 {edge['url']} 执行: {hf_bin} download {' '.join(argv)}")
    return subprocess.Popen([hf_bin, "download", *argv], env=env)


def download_with_switch(hf_argv, start_edge, local_dir, min_mbps, total_bytes,
                         direct=False, poll_s=2, window_s=20, warmup_s=30):
    """下载并在真实失败或速率跌破阈值时按顺序切站。

    小仓库不做速率监视, 只按进程退出码切换; 大仓库额外看落盘速率。
    每个端点只试一次, 全试完仍未完成则保留进度退出。
    """
    watch_rate = total_bytes >= WATCH_MIN_BYTES
    if not watch_rate:
        log(f"仓库总量 {total_bytes / 1024 / 1024:.1f} MB, 只按失败切换")
    tried = set()
    edge = start_edge
    while True:
        tried.add(edge["name"])
        proc = run_download_once(edge, hf_argv)
        started = time.time()
        samples = []
        reason = None
        while reason is None:
            rc = proc.poll()
            if rc is not None:
                if rc == 0:
                    log(f"完成: {local_dir}")
                    return 0
                log(f"端点 {edge['name']} 退出码 {rc}")
                reason = "failure"
                break
            time.sleep(poll_s)
            if not watch_rate:
                continue
            samples.append((time.time(), dir_size(local_dir)))
            cutoff = time.time() - window_s
            samples = [s for s in samples if s[0] >= cutoff]
            if len(samples) < 3 or time.time() - started < warmup_s:
                continue
            span = samples[-1][0] - samples[0][0]
            if span <= 0:
                continue
            rate = (samples[-1][1] - samples[0][1]) / span
            if rate < min_mbps * 1024 * 1024:
                log(f"速率 {rate / 1024 / 1024:.2f} MB/s < {min_mbps} MB/s, 切站")
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                reason = "slow"
                break

        if reason == "slow":
            ranked = ranked_edges(force=True, direct=direct)
            nxt = next((e for e in ranked if e["name"] not in tried), None)
        else:
            nxt = next(
                (
                    make_edge(name, base, via_proxy, note)
                    for name, base, via_proxy, note in ordered_edges(direct=direct)
                    if name not in tried
                ),
                None,
            )
        if nxt is None:
            log("已试过全部端点, 保留进度退出; 稍后重跑可续传")
            return 1
        edge = nxt
        log(f"切到 {edge['name']} 续传")


def build_hf_argv(args):
    argv = [args.repo]
    if args.repo_type:
        argv += ["--repo-type", args.repo_type]
    if args.revision:
        argv += ["--revision", args.revision]
    for pattern in args.include or []:
        argv += ["--include", pattern]
    if args.local_dir:
        argv += ["--local-dir", args.local_dir]
    if args.token:
        argv += ["--token", args.token]
    return argv


def cmd_speedtest(args):
    ranked = ranked_edges(force=args.force, direct=args.direct)
    print(f"{'排名':<4}{'端点':<20}{'吞吐':>12}  备注")
    for idx, edge in enumerate(ranked, 1):
        print(f"{idx:<6}{edge['name']:<20}{edge['mbps']:>9.2f} MB/s  {edge['note']}")


def cmd_endpoint(args):
    if args.fastest:
        edge = ranked_edges(force=args.force, direct=args.direct)[0]
    elif args.mirror:
        edge = pick_by_name(args.mirror)
    else:
        edge = first_alive(direct=args.direct)
    print(edge["url"])


def cmd_env(args):
    if args.fastest:
        edge = ranked_edges(force=args.force, direct=args.direct)[0]
    elif args.mirror:
        edge = pick_by_name(args.mirror)
    else:
        edge = first_alive(direct=args.direct)
    exports = {
        "HF_ENDPOINT": edge["url"],
        "HF_XET_HIGH_PERFORMANCE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
    }
    if edge["via_proxy"]:
        exports["HTTPS_PROXY"] = PROXY
        exports["HTTP_PROXY"] = PROXY
    for key, value in exports.items():
        print(f"export {key}={value}" if args.shell else f"{key}={value}")


def cmd_resolve(args):
    edge = ranked_edges(force=False)[0] if args.fastest else first_alive()
    print(resolve_url(edge["url"], args.repo, args.repo_type, args.revision, args.filename))


def cmd_download(args):
    repo_type = args.repo_type or "model"
    revision = args.revision or "main"
    if args.mirror:
        edge = pick_by_name(args.mirror)
    elif args.fastest:
        edge = ranked_edges(force=args.force, direct=args.direct)[0]
    else:
        edge = first_alive(direct=args.direct)
    total_bytes = repo_total_bytes(edge, args.repo, repo_type, revision)
    target = Path(args.local_dir or args.repo.split("/")[-1])
    target.mkdir(parents=True, exist_ok=True)
    return download_with_switch(
        build_hf_argv(args),
        edge,
        str(target),
        args.min_mbps,
        total_bytes,
        direct=args.direct,
    )


def main():
    parser = argparse.ArgumentParser(description="HuggingFace 镜像选站与下载")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("speedtest", help="竞速全部端点并排名")
    sp.add_argument("--force", action="store_true", help="忽略缓存重测")
    sp.add_argument("--direct", action="store_true", help="只测原站")
    sp.set_defaults(func=cmd_speedtest)

    ep = sub.add_parser("endpoint", help="打印默认端点 URL")
    ep.add_argument("--mirror", help="指定端点名")
    ep.add_argument("--fastest", action="store_true", help="取竞速第一, 而非按顺序")
    ep.add_argument("--direct", action="store_true", help="只走 huggingface.co 原站")
    ep.add_argument("--force", action="store_true")
    ep.set_defaults(func=cmd_endpoint)

    ev = sub.add_parser("env", help="打印环境变量")
    ev.add_argument("--shell", action="store_true", help="输出 export 形式")
    ev.add_argument("--mirror")
    ev.add_argument("--fastest", action="store_true")
    ev.add_argument("--direct", action="store_true")
    ev.add_argument("--force", action="store_true")
    ev.set_defaults(func=cmd_env)

    rv = sub.add_parser("resolve", help="打印仓库文件直链")
    rv.add_argument("repo")
    rv.add_argument("filename", nargs="?", default=PROBE_FILE)
    rv.add_argument("--repo-type", choices=["model", "dataset", "space"], default="model")
    rv.add_argument("--revision", default="main")
    rv.add_argument("--fastest", action="store_true")
    rv.set_defaults(func=cmd_resolve)

    dl = sub.add_parser("download", help="按默认顺序下载, 失败或慢速时切站续传")
    dl.add_argument("repo")
    dl.add_argument("--repo-type", choices=["model", "dataset", "space"])
    dl.add_argument("--revision")
    dl.add_argument("--include", action="append")
    dl.add_argument("--local-dir")
    dl.add_argument("--token")
    dl.add_argument("--mirror")
    dl.add_argument("--fastest", action="store_true", help="先竞速再下载")
    dl.add_argument("--direct", action="store_true", help="只走 huggingface.co 原站")
    dl.add_argument("--force", action="store_true", help="竞速前忽略缓存")
    dl.add_argument("--min-mbps", type=float, default=2.0, help="低于此速率切站 (默认 2)")
    dl.set_defaults(func=cmd_download)

    args = parser.parse_args()
    rc = args.func(args)
    sys.exit(rc or 0)


if __name__ == "__main__":
    main()
