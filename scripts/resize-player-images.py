#!/usr/bin/env python3
"""Riduce le immagini giocatore in WebP mantenendo gli originali come `_raw.webp`.

Per ogni `assets/players/<id>_<variant>.png` (variant = full/closeup/complete):
- scrive `<id>_<variant>_raw.webp` a risoluzione originale (lossless)
- scrive `<id>_<variant>.webp` ridimensionata per rientrare in 768x960 (Lanczos, no upscale)
- elimina il PNG originale solo dopo che entrambe le scritture sono riuscite

Idempotente: salta una variante se `_raw.webp` e `.webp` esistono e il PNG non c'e' piu'.
Non tocca placeholder, `_raw`, ne' le sottocartelle (normalized/denormalized/backup).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image

VARIANTS = ("full", "closeup", "complete")
MAX_WIDTH = 768
MAX_HEIGHT = 960
CANONICAL_QUALITY = 82
CANONICAL_METHOD = 6
RAW_METHOD = 6


def variant_of(path: Path) -> str | None:
    stem = path.stem
    for variant in VARIANTS:
        suffix = f"_{variant}"
        if stem.endswith(suffix) and not stem.endswith(f"{suffix}_raw"):
            return variant
    return None


def process(path: Path, *, dry_run: bool) -> tuple[int, int, bool]:
    variant = variant_of(path)
    if variant is None:
        return 0, 0, False

    canonical = path.with_name(f"{path.stem}.webp")
    raw = path.with_name(f"{path.stem}_raw.webp")
    if canonical.exists() and raw.exists() and not path.exists():
        return 0, 0, False

    with Image.open(path) as image:
        image.load()
        if image.mode not in ("RGB", "RGBA"):
            image = image.convert("RGBA")
        raw_size = image.size
        resized = image.copy()
        resized.thumbnail((MAX_WIDTH, MAX_HEIGHT), Image.LANCZOS)
        output_size = resized.size
        before = path.stat().st_size

        if not dry_run:
            image.save(raw, format="WEBP", lossless=True, method=RAW_METHOD)
            resized.save(
                canonical,
                format="WEBP",
                quality=CANONICAL_QUALITY,
                method=CANONICAL_METHOD,
                alpha_quality=90,
            )
            path.unlink()

    after = before if dry_run else canonical.stat().st_size + raw.stat().st_size
    print(
        f"{path.name}: {before} B -> {canonical.name} {output_size[0]}x{output_size[1]}, "
        f"{raw.name} {raw_size[0]}x{raw_size[1]} (totale {after} B)"
    )
    return before, after, True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Root del repo (default: due livelli sopra lo script)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Mostra il piano senza scrivere")
    args = parser.parse_args()

    players = args.root / "assets" / "players"
    if not players.is_dir():
        print(f"Cartella non trovata: {players}", file=sys.stderr)
        return 1

    sources = sorted(
        path
        for path in players.glob("*.png")
        if not path.name.startswith("placeholder_") and variant_of(path)
    )
    if not sources:
        print("Nessuna immagine da processare.")
        return 0

    total_before = 0
    total_after = 0
    processed = 0
    for path in sources:
        before, after, done = process(path, dry_run=args.dry_run)
        total_before += before
        total_after += after
        processed += int(done)

    delta = (total_after - total_before) / 1024 / 1024
    print(
        f"\n{processed}/{len(sources)} varianti processate; "
        f"{total_before / 1024 / 1024:.1f} MB -> {total_after / 1024 / 1024:.1f} MB "
        f"({delta:+.1f} MB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
