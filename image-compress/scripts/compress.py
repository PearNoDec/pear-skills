#!/usr/bin/env python3
"""PearAPI 图片压缩：默认原地覆盖原图。

接口：POST https://api.pearapi.ai/api/image_compress
表单：file（单张 ≤ 24 MiB）
返回：image/png | image/jpeg | image/gif 二进制；失败为 HTTP 200 + JSON。
"""
from __future__ import annotations

import argparse
import io
import json
import mimetypes
import os
import stat
import sys
import tempfile
from pathlib import Path

API_URL = "https://api.pearapi.ai/api/image_compress"
MAX_BYTES = 24 * 1024 * 1024
SUPPORTED_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff"}
MIME_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif"}
FMT_BY_MIME = {"image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF"}


class CompressError(Exception):
    pass


def human(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{n} B"
        n /= 1024.0
    return f"{n:.1f} GB"


def upload(path: Path) -> tuple[bytes, str]:
    try:
        from curl_cffi import CurlMime
        from curl_cffi import requests as creq
    except ImportError as exc:
        raise CompressError("缺少 curl_cffi，请先 pip3 install curl_cffi") from exc

    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    part = CurlMime()
    part.addpart(name="file", filename=path.name, content_type=mime, local_path=str(path))

    resp = creq.post(API_URL, multipart=part, impersonate="chrome", timeout=180)
    ctype = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()

    if resp.status_code == 403:
        detail = resp.text[:300]
        try:
            payload = resp.json()
            err = payload.get("error") or {}
            detail = f"{err.get('code', '')} {err.get('message', '')}".strip() or detail
        except Exception:
            pass
        raise CompressError(f"边缘 WAF 拦截（HTTP 403）：{detail}")

    if resp.status_code != 200:
        raise CompressError(f"HTTP {resp.status_code}：{resp.text[:300]}")

    if ctype == "application/json" or ctype.startswith("text/"):
        try:
            payload = resp.json()
        except Exception as exc:
            raise CompressError(f"返回无法解析：{resp.text[:300]}") from exc
        code = payload.get("code")
        msg = payload.get("msg")
        if code is None and isinstance(payload.get("error"), dict):
            code = payload["error"].get("code")
            msg = payload["error"].get("message")
        raise CompressError(f"API {code}：{msg}")

    if ctype not in MIME_EXT:
        raise CompressError(f"未知返回类型：{ctype or '空'}")

    return resp.content, ctype


def verify_output(data: bytes, src: Path, ctype: str) -> dict:
    try:
        from PIL import Image, UnidentifiedImageError
    except ImportError as exc:
        raise CompressError("缺少 Pillow，请先 pip3 install pillow") from exc

    try:
        probe = Image.open(io.BytesIO(data))
        probe.verify()
        out = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError) as exc:
        raise CompressError("返回内容不是合法图片，已中止，原图未改动") from exc

    expect_fmt = FMT_BY_MIME[ctype]
    if out.format != expect_fmt:
        raise CompressError(f"返回格式异常：期望 {expect_fmt}，实际 {out.format}")

    with Image.open(src) as orig:
        orig_size = orig.size
        orig_frames = getattr(orig, "n_frames", 1)

    if out.size != orig_size:
        raise CompressError(f"尺寸不一致：原 {orig_size[0]}x{orig_size[1]}，返回 {out.size[0]}x{out.size[1]}")

    frames = getattr(out, "n_frames", 1)
    if expect_fmt == "GIF" and frames != orig_frames:
        raise CompressError(f"动画帧数不一致：原 {orig_frames}，返回 {frames}")

    return {"format": expect_fmt, "size": out.size, "frames": frames}


def write_atomic(target: Path, data: bytes, mode_from: Path | None) -> None:
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        if mode_from is not None:
            os.chmod(tmp, stat.S_IMODE(mode_from.stat().st_mode))
        os.replace(tmp, target)
    except BaseException:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def pick_target(src: Path, out_ext: str, args: argparse.Namespace, batch: bool) -> Path:
    if args.output is not None:
        out = Path(args.output).expanduser()
        if batch or out.is_dir() or str(args.output).endswith(os.sep):
            out.mkdir(parents=True, exist_ok=True)
            keep = src.suffix if src.suffix.lower() == out_ext else out_ext
            return out / f"{src.stem}{keep}"
        return out

    if src.suffix.lower() == out_ext:
        return src

    target = src.with_suffix(out_ext)
    if target.exists() and target.resolve() != src.resolve():
        raise CompressError(f"目标 {target.name} 已存在，未覆盖；请用 --output 指定落点")
    return target


def compress_one(src: Path, args: argparse.Namespace, batch: bool) -> dict:
    if not src.is_file():
        raise CompressError("不是文件")
    size = src.stat().st_size
    if size == 0:
        raise CompressError("空文件")
    if size > MAX_BYTES:
        raise CompressError(f"超过 API 上限 24 MiB（实际 {human(size)}）")

    data, ctype = upload(src)
    info = verify_output(data, src, ctype)

    out_ext = MIME_EXT[ctype]
    target = pick_target(src, out_ext, args, batch)
    if target.exists() and target.resolve() != src.resolve() and args.output is None:
        raise CompressError(f"目标 {target.name} 已存在，未覆盖")

    write_atomic(target, data, mode_from=src)

    replaced = target.resolve() == src.resolve()
    if not replaced and args.output is None and not args.keep_original:
        src.unlink()

    new_size = target.stat().st_size
    ratio = (1 - new_size / size) * 100 if size else 0.0
    return {
        "input": str(src),
        "output": str(target),
        "in_place": replaced,
        "original_removed": (not replaced and args.output is None and not args.keep_original),
        "format": info["format"],
        "dimensions": f"{info['size'][0]}x{info['size'][1]}",
        "frames": info["frames"],
        "before": size,
        "after": new_size,
        "ratio": round(ratio, 1),
    }


def expand_inputs(paths: list[str], recursive: bool) -> tuple[list[Path], list[str]]:
    files: list[Path] = []
    errors: list[str] = []
    seen: set[Path] = set()
    for raw in paths:
        path = Path(raw).expanduser()
        if path.is_dir():
            walker = path.rglob("*") if recursive else path.iterdir()
            for item in sorted(walker):
                if item.is_file() and item.suffix.lower() in SUPPORTED_EXTS:
                    resolved = item.resolve()
                    if resolved not in seen:
                        seen.add(resolved)
                        files.append(item)
        elif path.is_file():
            resolved = path.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(path)
        else:
            errors.append(f"{raw}：路径不存在")
    return files, errors


def main() -> int:
    parser = argparse.ArgumentParser(description="PearAPI 图片压缩（默认原地覆盖原图）")
    parser.add_argument("paths", nargs="+", help="图片文件或目录")
    parser.add_argument("--output", "-o", help="另存到目录或文件（只有用户明确要求另存时才用）")
    parser.add_argument("--recursive", "-r", action="store_true", help="目录递归")
    parser.add_argument("--keep-original", action="store_true", help="格式变化时保留原文件")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()

    files, errors = expand_inputs(args.paths, args.recursive)
    results: list[dict] = []
    failures: list[dict] = [{"input": e.split("：")[0], "error": e} for e in errors]
    batch = len(files) > 1 or any(Path(p).expanduser().is_dir() for p in args.paths)

    for src in files:
        try:
            results.append(compress_one(src, args, batch))
        except CompressError as exc:
            failures.append({"input": str(src), "error": str(exc)})
        except Exception as exc:  # noqa: BLE001 - 汇总给用户，逐条暴露
            failures.append({"input": str(src), "error": f"{type(exc).__name__}: {exc}"})

    if args.json:
        print(json.dumps({"ok": results, "failed": failures}, ensure_ascii=False, indent=2))
    else:
        for item in results:
            where = "原地覆盖" if item["in_place"] else f"写入 {item['output']}"
            if item["original_removed"]:
                where += "，原文件已移除"
            print(
                f"OK  {item['input']}\n"
                f"    {human(item['before'])} → {human(item['after'])}  -{item['ratio']}%  "
                f"[{item['format']} {item['dimensions']}] {where}"
            )
        for item in failures:
            print(f"ERR {item['input']}\n    {item['error']}")

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
