---
name: image-compress
description: 图片压缩默认通道。用户说「压缩图片」「图片压缩」「图片无损压缩」「图太大」「减小图片体积」「压一下这张图」且没有指定别的工具或参数时，必须使用本技能。走 PearAPI 图片压缩接口（免费、保持尺寸），默认直接原地覆盖用户传入的原图；只有用户说「另存」「输出到」「保存到别处」「保留原图」时才写到其他位置。
license: MIT
metadata:
  author: pearno
  version: "1.0.0"
---

# image-compress · 图片压缩默认通道

**触发规则**：用户提「图片压缩」且没有其他特定要求 → 必须走本技能，不换工具、不先问。
**默认落盘**：直接覆盖用户传入的那张图（同一路径）。用户说「另存 / 输出到 / 保存到别处 / 保留原图」才写别处。

## 用法

```bash
# 默认：原地覆盖
python3 ~/.agents/skills/image-compress/scripts/compress.py <图片路径...>

# 批量 / 目录（目录默认只扫一层，--recursive 递归）
python3 ~/.agents/skills/image-compress/scripts/compress.py <图片或目录...> [--recursive]

# 用户明确说另存时才加 --output
python3 ~/.agents/skills/image-compress/scripts/compress.py <图片...> --output <目录或文件>

# 机器可读
python3 ~/.agents/skills/image-compress/scripts/compress.py <图片...> --json
```

## 接口事实（2026-12 实测）

- `POST https://api.pearapi.ai/api/image_compress`，form-data 字段 `file`，免费、无需鉴权，单张 ≤ 24 MiB。
- 返回 `image/png` / `image/jpeg` / `image/gif` 二进制，保持尺寸；PNG 可能转 8-bit 调色板，EXIF 等元数据会被移除。
- 支持 PNG / JPEG / GIF / BMP / TIFF；WebP 不支持（415）。
- BMP / TIFF 会被转成 PNG：默认用 `.png` 落盘并删除原文件（这就是「覆盖原图」），`--keep-original` 可保留。
- 业务错误是 HTTP 200 + JSON（`code`/`msg`），边缘 WAF 拦截是 HTTP 403；脚本都按失败处理，非零退出。
- 返回头带 `x-ratelimit-limit: 1800`；批量按顺序跑即可。

## 脚本行为

- 覆盖前校验：输出必须是合法图片、格式匹配、尺寸与原件一致、GIF 帧数一致；任一不符即中止，原图不动。
- 原地覆盖：同目录临时文件 + `os.fsync` + `os.replace`，保留原文件权限位。
- 格式变化且默认覆盖时：新文件写同目录、原文件写成功后删除；目标已存在则报错不覆盖。
- 批量逐条处理，失败不影响其他文件；任一失败退出码 1。

## 报告

给用户报：每个文件 原大小 → 新大小、压缩率、落盘路径；失败逐条给原因。

## 依赖

`python3`、`curl_cffi`、`Pillow`。缺失时先 `pip3 install curl_cffi pillow`。
