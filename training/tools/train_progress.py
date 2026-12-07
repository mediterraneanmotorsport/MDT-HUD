"""Live progress bar for a running look/light training.

Reads the newest D:/MDT-cache/look_train_*.log (or the one given) and redraws every few seconds:
    [██████████░░░░░░░░░░]  52.3 %  10460/20000  quedan 47 min (fin ~04:12)  0.30 s/paso

Usage (PowerShell, from the project folder):
    training\\.venv\\Scripts\\python.exe training\\tools\\train_progress.py
    training\\.venv\\Scripts\\python.exe training\\tools\\train_progress.py D:\\MDT-cache\\look_train_light_20k.log
Ctrl+C to exit (the training keeps running).
"""
import glob
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

BAR = 32


def newest_log() -> Path | None:
    logs = glob.glob("D:/MDT-cache/look_train_*.log")
    return Path(max(logs, key=os.path.getmtime)) if logs else None


def total_steps(log: Path) -> int | None:
    """--steps of the run that writes this log (args.json of the newest run started after it)."""
    runs = sorted(Path(__file__).resolve().parents[1].glob("runs/look_*/args.json"), key=os.path.getmtime)
    for a in reversed(runs):
        if a.stat().st_mtime >= log.stat().st_ctime - 120:
            try:
                return int(json.loads(a.read_text())["steps"])
            except Exception:
                pass
    m = re.search(r"(\d+)k", log.stem)
    return int(m.group(1)) * 1000 if m else None


def main() -> int:
    log = Path(sys.argv[1]) if len(sys.argv) > 1 else newest_log()
    if not log or not log.exists():
        print("No encuentro ningún registro de entrenamiento (D:/MDT-cache/look_train_*.log).")
        return 1
    total = total_steps(log) or 20000
    print(f"Entrenamiento: {log.name}  ({total} pasos)\n")
    try:
        while True:
            text = log.read_text(encoding="utf-8", errors="replace")
            steps = re.findall(r"step=(\d+) .*?s_per_step=([\d.]+)", text)
            done = "OK:" in text
            failed = "Traceback" in text or "NaN/inf" in text
            if steps:
                step, sps = int(steps[-1][0]), float(steps[-1][1])
                # average speed over the last few reports (first one includes start-up)
                recent = [float(s) for _, s in steps[-6:] if float(s) < 5]
                sps = sum(recent) / len(recent) if recent else sps
                frac = 1.0 if done else min(1.0, step / total)
                left = 0 if done else max(0, total - step) * sps
                fill = int(round(frac * BAR))
                eta = (datetime.now() + timedelta(seconds=left)).strftime("%H:%M")
                status = "TERMINADO" if done else ("ERROR (mira el registro)" if failed else f"quedan {int(left // 60)} min (fin ~{eta})")
                line = f"\r[{'█' * fill}{'░' * (BAR - fill)}] {frac * 100:5.1f} %  {step}/{total}  {status}  {sps:.2f} s/paso   "
            else:
                line = "\rPreparando datos (caché de imágenes y profundidad)...   "
            sys.stdout.write(line)
            sys.stdout.flush()
            if done or failed:
                print()
                return 0 if done else 2
            time.sleep(5)
    except KeyboardInterrupt:
        print("\n(salgo del monitor; el entrenamiento sigue)")
        return 0


if __name__ == "__main__":
    sys.exit(main())
