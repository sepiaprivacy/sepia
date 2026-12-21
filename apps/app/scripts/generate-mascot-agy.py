#!/usr/bin/env python3
"""Generate Sepia's poses with Antigravity (agy) and its built-in Nano Banana image tool, no fal.ai key needed.

    python3 scripts/generate-mascot-agy.py              every pose in docs/SEPIA.md
    python3 scripts/generate-mascot-agy.py sepia-writing sepia-sad

Each pose is one headless agy run that is shown assets/mascot/reference.jpg and the prompt built from the character
bible. agy saves the image in its conversation folder; this script copies it here and turns the white background
transparent, writing assets/mascot/<pose>.png.
"""

import json
import re
import subprocess
import sys
from collections import deque
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'assets' / 'mascot'
REF = OUT / 'reference.jpg'
BIBLE = (ROOT / 'docs' / 'SEPIA.md').read_text()
BRAIN = Path.home() / '.gemini' / 'antigravity-cli' / 'brain'


def block(heading: str) -> str:
    at = BIBLE.index(heading)
    return ' '.join(re.search(r'```\n([\s\S]*?)```', BIBLE[at:]).group(1).split())


def poses() -> list[tuple[str, str]]:
    section = BIBLE[BIBLE.index('## Poses'):BIBLE.index('Also generated')]
    rows = [[c.strip() for c in line.split('|')] for line in section.splitlines() if line.startswith('| `')]
    return [(r[1].strip('`'), r[3]) for r in rows]


STYLE = block('### Style keywords')
BASE = block('## Base prompt').replace(', transparent background', ', plain pure white background')


def transparent(src: Path, dst: Path) -> None:
    """Flood-fill the white background from the edges, so white highlights inside the outline stay white."""
    img = Image.open(src).convert('RGBA')
    w, h = img.size
    px = img.load()
    near_white = lambda p: p[0] > 235 and p[1] > 235 and p[2] > 235
    seen = bytearray(w * h)
    queue = deque((x, y) for x in range(w) for y in (0, h - 1))
    queue.extend((x, y) for y in range(h) for x in (0, w - 1))
    while queue:
        x, y = queue.popleft()
        i = y * w + x
        if seen[i] or not near_white(px[x, y]):
            continue
        seen[i] = 1
        px[x, y] = (255, 255, 255, 0)
        if x > 0: queue.append((x - 1, y))
        if x < w - 1: queue.append((x + 1, y))
        if y > 0: queue.append((x, y - 1))
        if y < h - 1: queue.append((x, y + 1))
    img = img.crop(img.getbbox())
    side = int(max(img.size) * 1.08)
    canvas = Image.new('RGBA', (side, side), (255, 255, 255, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2), img)
    canvas.resize((768, 768), Image.LANCZOS).save(dst, optimize=True)


def generate(name: str, modifier: str) -> Path:
    prompt = (
        f'Use your image generation tool once. Reference image: {REF} — keep exactly the same character design, '
        'proportions, colors, outline weight and style as that reference. '
        + BASE.replace('[POSE]', modifier).replace('[STYLE KEYWORDS]', STYLE)
        + ' Do not run shell commands or write files; just generate the image and reply "done".'
    )
    run = subprocess.run(
        ['agy', '-p', prompt, '--add-dir', str(ROOT), '--mode', 'accept-edits', '--output-format', 'stream-json'],
        capture_output=True, text=True, timeout=900,
    )
    conversation = None
    for line in run.stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        conversation = conversation or event.get('conversation_id') or (event.get('result') or {}).get('conversation_id')
        if event.get('event') == 'init':
            conversation = event.get('conversation_id')
    if not conversation:
        raise RuntimeError(f'{name}: agy gave no conversation id\n{run.stdout[-800:]}{run.stderr[-800:]}')
    images = sorted((p for p in (BRAIN / conversation).glob('*') if p.suffix.lower() in ('.jpg', '.jpeg', '.png', '.webp')), key=lambda p: p.stat().st_mtime)
    if not images:
        raise RuntimeError(f'{name}: agy made no image (conversation {conversation})')
    raw = OUT / 'raw' / f'{name}{images[-1].suffix}'
    raw.parent.mkdir(parents=True, exist_ok=True)
    raw.write_bytes(images[-1].read_bytes())
    transparent(raw, OUT / f'{name}.png')
    return OUT / f'{name}.png'


if __name__ == '__main__':
    wanted = set(sys.argv[1:])
    for name, modifier in poses():
        if wanted and name not in wanted:
            continue
        try:
            print('ok  ', generate(name, modifier).relative_to(ROOT), flush=True)
        except Exception as e:  # keep going; rerun the failed ones by name
            print('FAIL', name, str(e).splitlines()[0], flush=True)
