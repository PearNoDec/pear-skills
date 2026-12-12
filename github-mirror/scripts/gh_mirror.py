#!/usr/bin/env python3
"""github-mirror 前缀选站与下载器。

机制:
  prefix  — 按 PREFIXES 声明顺序探活, 第一个通的就是默认前缀; --fastest 竞速取最快。
  fetch   — 原始 URL 前拼前缀下载, 失败按序换前缀, 沿用 curl Range 断点续传。
  clone   — git clone 前缀拼接 URL, 失败按序换前缀。
  api     — api.github.com 请求前拼前缀。

前缀是拼接式: 原始 URL 原封不动接在 prefix 后面, 不重写 host/path。
探测走 curl_cffi: 自带 CA bundle, TLS 指纹与 Chrome 一致。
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

STATE_DIR = Path.home() / ".cache" / "github-mirror"
RANK_FILE = STATE_DIR / "rank.json"
RANK_TTL_S = 600
PROBE_URL = "https://raw.githubusercontent.com/octocat/Hello-World/master/README"
PROXY = "http://127.0.0.1:7890"

# host, note, supports_api
PREFIXES = [
    ("https://v4.gh-proxy.org/", "主前缀, 实测最快 5-6 MB/s", True),
    ("https://gh-proxy.org/", "同簇主域", True),
    ("https://v6.gh-proxy.org/", "同簇", True),
    ("https://cdn.gh-proxy.org/", "同簇", True),
    ("https://axisnow.gh-proxy.org/", "同簇, 首字节偏慢", True),
    ("https://gh-proxy.com/", "独立站, 可用", True),
    ("https://ghfast.top/", "不支持 api.github.com", False),
]


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def make_prefix(host, note, supports_api):
    return {"prefix": host, "note": note, "supports_api": supports_api}


def probe_prefix(host, timeout=15):
    """探活: 拼一段 raw URL 请求, 200 即可用。"""
    try:
        resp = creq.get(
            f"{host}{PROBE_URL}",
            impersonate="chrome",
            timeout=timeout,
            allow_redirects=True,
        )
        return resp.status_code == 200, f"HTTP {resp.status_code}"
    except Exception as exc:  # 前缀故障是预期输入, 记原因继续下一个
        return False, f"{type(exc).__name__}: {exc}"[:100]


def first_alive(need_api=False):
    """按声明顺序返回第一个可达前缀。"""
    for host, note, supports_api in PREFIXES:
        if need_api and not supports_api:
            continue
        log(f"探活 {host} ...")
        ok, detail = probe_prefix(host)
        if ok:
            log(f"  ✓ {detail}")
            return make_prefix(host, note, supports_api)
        log(f"  ✗ {detail}")
    log("所有 prefix 不可达; 检查网络或 7890 代理后重试")
    sys.exit(1)


def probe_speed(host, timeout=40):
    """打一段 Release 资源量吞吐, 返回字节/秒; 失败返回 None。"""
    url = (
        f"{host}https://github.com/git-for-windows/git/releases/download/"
        "v2.47.1.windows.1/Git-2.47.1-64-bit.exe"
    )
    started = time.time()
    try:
        resp = creq.get(
            url,
            headers={"Range": "bytes=0-2097151"},
            impersonate="chrome",
            stream=True,
            timeout=timeout,
            allow_redirects=True,
        )
        if resp.status_code not in (200, 206):
            return None
        received = 0
        for chunk in resp.iter_content(chunk_size=65536):
            received += len(chunk)
            if received >= 2097152:
                break
    except Exception:  # 竞速中某前缀超时属于预期结果, 记 None 继续
        return None
    elapsed = time.time() - started
    if received == 0 or elapsed <= 0:
        return None
    return received / elapsed


def ranked_prefixes(force=False, need_api=False):
    if not force and RANK_FILE.exists():
        try:
            cached = json.loads(RANK_FILE.read_text())
            if time.time() - cached["probed_at"] < RANK_TTL_S:
                log(f"复用 {int(time.time() - cached['probed_at'])}s 前竞速结果")
                ranked = cached["ranked"]
                if need_api:
                    ranked = [p for p in ranked if p["supports_api"]]
                if ranked:
                    return ranked
        except (json.JSONDecodeError, KeyError, OSError):
            pass  # 缓存损坏按无缓存处理, 重新竞速

    ranked = []
    for host, note, supports_api in PREFIXES:
        if need_api and not supports_api:
            continue
        log(f"竞速 {host} ...")
        rate = probe_speed(host)
        if rate is None:
            log("  ✗ 不可用")
            continue
        mbps = round(rate / 1024 / 1024, 3)
        log(f"  ✓ {mbps:.2f} MB/s")
        ranked.append({**make_prefix(host, note, supports_api), "mbps": mbps})

    if not ranked:
        log("竞速没有产生可用前缀")
        sys.exit(1)

    ranked.sort(key=lambda p: p["mbps"], reverse=True)
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    RANK_FILE.write_text(
        json.dumps({"probed_at": time.time(), "ranked": ranked}, ensure_ascii=False, indent=2)
    )
    return ranked


def pick_by_host(host):
    normalized = host if host.endswith("/") else host + "/"
    for prefix_host, note, supports_api in PREFIXES:
        if prefix_host.rstrip("/") == normalized.rstrip("/"):
            return make_prefix(prefix_host, note, supports_api)
    log(f"未知前缀 {host}; 可用: {[p[0] for p in PREFIXES]}")
    sys.exit(1)


def is_direct(url):
    return url.startswith("http://") or url.startswith("https://")


def proxied(prefix, url):
    """拼接: 原始 URL 原样接在前缀后面。"""
    return f"{prefix}{url}"


def curl_download(url, out_path=None, resume=True):
    """用系统 curl 下载; Range 续传由 -C - 承担。返回退出码。"""
    curl_bin = shutil.which("curl")
    if not curl_bin:
        log("找不到 curl")
        sys.exit(1)
    cmd = [curl_bin, "-L", "--fail", "--retry", "2"]
    if resume and out_path:
        cmd += ["-C", "-"]
    if out_path:
        cmd += ["-o", out_path]
    cmd.append(url)
    log(f"下载 {url}")
    return subprocess.call(cmd)


def build_candidates(explicit_prefix=None, direct=False, fastest=False, force=False, need_api=False):
    """返回本次要依次尝试的前缀列表。"""
    if explicit_prefix:
        return [pick_by_host(explicit_prefix)]
    if direct:
        return [{"prefix": "", "note": "直连原站", "supports_api": True}]
    if fastest:
        return ranked_prefixes(force=force, need_api=need_api)
    start = first_alive(need_api=need_api)
    return [start] + [
        make_prefix(host, note, supports_api)
        for host, note, supports_api in PREFIXES
        if host != start["prefix"] and (supports_api or not need_api)
    ]


def curl_download(url, out_path=None, resume=True):
    """用系统 curl 下载; Range 续传由 -C - 承担。返回退出码。"""
    curl_bin = shutil.which("curl")
    if not curl_bin:
        log("找不到 curl")
        sys.exit(1)
    cmd = [curl_bin, "-L", "--fail", "--retry", "2"]
    if resume and out_path:
        cmd += ["-C", "-"]
    if out_path:
        cmd += ["-o", out_path]
    cmd.append(url)
    log(f"下载 {url}")
    return subprocess.call(cmd)


def cmd_prefix(args):
    if args.fastest:
        ranked = ranked_prefixes(force=args.force, need_api=args.api)
        if args.rank:
            for idx, entry in enumerate(ranked, 1):
                print(f"{idx:<3}{entry['prefix']:<34}{entry['mbps']:>8.2f} MB/s  {entry['note']}")
            return 0
        print(ranked[0]["prefix"])
        return 0
    entry = pick_by_host(args.prefix) if args.prefix else first_alive(need_api=args.api)
    print(entry["prefix"])
    return 0


def cmd_fetch(args):
    candidates = build_candidates(
        explicit_prefix=args.prefix,
        direct=args.direct,
        fastest=args.fastest,
        force=args.force,
    )
    last_rc = 1
    for entry in candidates:
        final_url = args.url if args.direct else proxied(entry["prefix"], args.url)
        last_rc = curl_download(final_url, args.output, resume=not args.no_resume)
        if last_rc == 0:
            log(f"完成: {args.output or '(stdout)'}")
            return 0
        log(f"前缀 {entry['prefix'] or '直连'} 失败 (rc={last_rc}), 换下一个")
    return last_rc


def cmd_clone(args):
    candidates = build_candidates(explicit_prefix=args.prefix, direct=args.direct)
    git = shutil.which("git")
    if not git:
        log("找不到 git")
        sys.exit(1)

    last_rc = 1
    for entry in candidates:
        final_url = args.url if args.direct else proxied(entry["prefix"], args.url)
        cmd = [git, "clone"]
        if args.depth:
            cmd += ["--depth", str(args.depth)]
        cmd += [final_url, args.dest] if args.dest else [final_url]
        log(f"克隆 {final_url}")
        last_rc = subprocess.call(cmd)
        if last_rc == 0:
            log("克隆完成")
            return 0
        log(f"前缀 {entry['prefix'] or '直连'} 失败 (rc={last_rc}), 换下一个")
        if args.dest and Path(args.dest).exists():
            shutil.rmtree(args.dest)
    return last_rc


def cmd_api(args):
    entry = pick_by_host(args.prefix) if args.prefix else first_alive(need_api=True)
    path = args.path.lstrip("/")
    if path.startswith("http"):
        url = path
    else:
        url = f"https://api.github.com/{path}"
    resp = creq.get(
        proxied(entry["prefix"], url),
        impersonate="chrome",
        timeout=30,
        allow_redirects=True,
    )
    print(resp.text)
    return 0 if resp.status_code == 200 else 1


def main():
    parser = argparse.ArgumentParser(description="GitHub 下载加速前缀选站器")
    sub = parser.add_subparsers(dest="cmd", required=True)

    pp = sub.add_parser("prefix", help="打印可用前缀")
    pp.add_argument("--prefix", help="指定前缀 host")
    pp.add_argument("--fastest", action="store_true", help="竞速后取最快")
    pp.add_argument("--force", action="store_true", help="忽略缓存")
    pp.add_argument("--api", action="store_true", help="只考虑支持 api.github.com 的前缀")
    pp.add_argument("--rank", action="store_true", help="打印完整排名")
    pp.set_defaults(func=cmd_prefix)

    fe = sub.add_parser("fetch", help="拼前缀下载")
    fe.add_argument("url")
    fe.add_argument("-o", "--output", help="输出路径")
    fe.add_argument("--prefix", help="指定前缀 host")
    fe.add_argument("--fastest", action="store_true", help="竞速后取最快")
    fe.add_argument("--force", action="store_true", help="忽略缓存")
    fe.add_argument("--direct", action="store_true", help="不走前缀, 直连原站")
    fe.add_argument("--no-resume", action="store_true", help="禁用断点续传")
    fe.set_defaults(func=cmd_fetch)

    cl = sub.add_parser("clone", help="拼前缀克隆")
    cl.add_argument("url")
    cl.add_argument("dest", nargs="?")
    cl.add_argument("--prefix", help="指定前缀 host")
    cl.add_argument("--direct", action="store_true", help="不走前缀")
    cl.add_argument("--depth", type=int, help="浅克隆深度")
    cl.set_defaults(func=cmd_clone)

    ap = sub.add_parser("api", help="拼前缀调 api.github.com")
    ap.add_argument("path", help="如 repos/<owner>/<repo>")
    ap.add_argument("--prefix", help="指定前缀 host")
    ap.set_defaults(func=cmd_api)

    args = parser.parse_args()
    rc = args.func(args)
    sys.exit(rc or 0)


if __name__ == "__main__":
    main()
