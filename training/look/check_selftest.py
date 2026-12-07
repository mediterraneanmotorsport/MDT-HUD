"""Compares the app's GPU output (lm-overlay.exe --realism-selftest) with PyTorch's reference
written by export_runtime.py --ref. Passes when they differ by at most 1-2 / 255 (rounding).

Usage (repo root), after exporting with --ref ... --ref-out D:/MDT-cache/realism_ref_light:
  $env:MDT_REALISM_MODEL = "1"
  src-tauri\\target\\release\\lm-overlay.exe --realism-selftest D:\\MDT-cache\\realism_ref_light\\input.png D:\\MDT-cache\\realism_ref_light\\gpu
  training\\.venv\\Scripts\\python.exe training\\look\\check_selftest.py D:\\MDT-cache\\realism_ref_light
"""
import sys
from pathlib import Path

import numpy as np


def main() -> int:
    ref = Path(sys.argv[1] if len(sys.argv) > 1 else "D:/MDT-cache/realism_ref_light")
    r = np.fromfile(ref / "y_rgb8.raw", np.uint8).astype(int)
    g = np.fromfile(ref / "gpu" / "y_gpu_rgb8.raw", np.uint8).astype(int)
    if r.size != g.size:
        print(f"Tamaños distintos ({r.size} vs {g.size}): ¿la imagen de entrada es la de input.png?")
        return 1
    d = np.abs(r - g)
    ok = d.max() <= 2
    print(f"GPU vs PyTorch: diferencia media {d.mean():.3f}, máxima {d.max()} (sobre 255) -> {'OK' if ok else 'NO COINCIDE'}")
    return 0 if ok else 2


if __name__ == "__main__":
    sys.exit(main())
