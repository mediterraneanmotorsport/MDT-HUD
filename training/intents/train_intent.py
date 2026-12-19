"""Fine-tunes Qwen3-0.6B (Apache-2.0) to turn a radio question into intent ids (catalog.py).

    python -I train_intent.py --base D:/MDT-cache/llm/Qwen3-0.6B --data data --out ../runs/intent_<stamp>

Prompt / target (the runtime sends exactly the same prompt to llama.cpp):
    <|im_start|>user\n{question}<|im_end|>\n<|im_start|>assistant\n   ->   {label}<|im_end|>
Loss on the label only. Full fine-tune, fp32 weights with bf16 autocast (fits 16 GB).
Each epoch: exact-match accuracy on val and on the held-out test (holdout.py), errors listed.
"""

import argparse
import os
import json
import math
import random
import time
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

PROMPT = "<|im_start|>user\n{q}<|im_end|>\n<|im_start|>assistant\n"
END = "<|im_end|>"


def load(path: Path) -> list[dict]:
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def same(pred: str, gold: str) -> bool:
    """Intents must match; a rival's name only has to share a word with the label's."""
    p, g = sorted(pred.split("+")), sorted(gold.split("+"))
    if len(p) != len(g):
        return False
    for a, b in zip(p, g):
        ia, _, sa = a.partition("|")
        ib, _, sb = b.partition("|")
        if ia != ib:
            return False
        if ib == "rival" and not (set(sa.split()) & set(sb.split()) - {"el", "coche", "numero", "del"}):
            return False
    return True


@torch.no_grad()
def predict(model, tok, questions: list[str], device, bs: int = 64) -> list[str]:
    model.eval()
    out: list[str] = []
    tok.padding_side = "left"
    for i in range(0, len(questions), bs):
        batch = [PROMPT.format(q=q) for q in questions[i : i + bs]]
        enc = tok(batch, return_tensors="pt", padding=True).to(device)
        with torch.no_grad():
            gen = model.generate(**enc, max_new_tokens=24, do_sample=False, pad_token_id=tok.pad_token_id,
                                 eos_token_id=tok.convert_tokens_to_ids(END))
        for row in gen[:, enc["input_ids"].shape[1] :]:
            out.append(tok.decode(row, skip_special_tokens=True).strip())
    model.train()
    return out


def evaluate(model, tok, rows: list[dict], device, label: str, show_errors: int = 0) -> float:
    preds = predict(model, tok, [r["q"] for r in rows], device)
    ok = [same(p, r["y"]) for p, r in zip(preds, rows)]
    acc = sum(ok) / max(1, len(ok))
    print(f"  {label}: {acc * 100:.1f}% ({sum(ok)}/{len(ok)})", flush=True)
    shown = 0
    for good, p, r in zip(ok, preds, rows):
        if not good and shown < show_errors:
            print(f"    x «{r['q']}» -> {p}  (esperado {r['y']})")
            shown += 1
    return acc


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", type=Path, required=True)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--bs", type=int, default=64)
    ap.add_argument("--lr", type=float, default=4e-5)
    ap.add_argument("--val-n", type=int, default=1500)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--amp", choices=["bf16", "fp16", "none"], default="none",
                    help="autocast; ROCm on the RX 9070 XT failed in a Linear with bf16 + checkpointing")
    ap.add_argument("--ckpt", action="store_true", help="activation checkpointing (less memory)")
    ap.add_argument("--attn", default="eager", help="eager: ROCm SDPA failed with padded batches on the RX 9070 XT")
    ap.add_argument("--max-steps", type=int, default=0, help="stop early (smoke test)")
    ap.add_argument("--device", default="cuda", help="cpu when the GPU driver is unstable")
    ap.add_argument("--pad-to", type=int, default=16, help="batch length rounded up to this (fewer shapes for ROCm)")
    ap.add_argument("--save-every", type=int, default=0,
                    help="save a resumable checkpoint every N steps (ROCm on Windows can abort mid-run)")
    args = ap.parse_args()
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = torch.device(args.device)
    torch.set_num_threads(os.cpu_count() or 8)

    tok = AutoTokenizer.from_pretrained(args.base)
    if tok.pad_token is None:
        tok.pad_token = END
    # use_kernels=False: transformers 5 would otherwise fetch and run kernels from the Hub.
    model = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.float32, use_kernels=False, attn_implementation=args.attn).to(device)
    if args.ckpt:
        model.gradient_checkpointing_enable()
    model.config.use_cache = False
    amp = {"bf16": torch.bfloat16, "fp16": torch.float16}.get(args.amp)

    train = load(args.data / "train.jsonl")
    val = load(args.data / "val.jsonl")[: args.val_n]
    test = load(args.data / "test.jsonl")
    print(f"train {len(train)}  val {len(val)}  test {len(test)}", flush=True)

    def encode(r: dict) -> tuple[list[int], list[int]]:
        p = tok(PROMPT.format(q=r["q"]), add_special_tokens=False)["input_ids"]
        t = tok(r["y"] + END, add_special_tokens=False)["input_ids"]
        return p + t, [-100] * len(p) + t

    enc = [encode(r) for r in train]
    steps = args.epochs * math.ceil(len(enc) / args.bs)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01, betas=(0.9, 0.98))
    warm = max(20, steps // 30)
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1.0, (s + 1) / warm) * (0.1 + 0.9 * 0.5 * (1 + math.cos(math.pi * min(1.0, s / steps)))))
    args.out.mkdir(parents=True, exist_ok=True)
    best = -1.0
    step = 0
    start_epoch, start_i = 0, 0
    ck = args.out / "resume.pt"
    if args.save_every and ck.exists():
        state = torch.load(ck, map_location="cpu", weights_only=False)
        model.load_state_dict(state["model"])
        opt.load_state_dict(state["opt"])
        sched.load_state_dict(state["sched"])
        step, best, start_epoch, start_i = state["step"], state["best"], state["epoch"], state["i"]
        print(f"reanudado en el paso {step} (epoch {start_epoch + 1})", flush=True)
    t0 = time.time()
    model.train()
    base_order = list(enc)
    for epoch in range(start_epoch, args.epochs):
        # Same order for an epoch on every run, so a resumed run continues where it stopped.
        enc = list(base_order)
        random.Random(args.seed * 1000 + epoch).shuffle(enc)
        for i in range(start_i if epoch == start_epoch else 0, len(enc), args.bs):
            batch = enc[i : i + args.bs]
            # Rounded up to 16: few different shapes, so ROCm does not compile kernels for each new
            # length (round 6 phrases carry the conversation card and vary much more in length).
            n = -(-max(len(x) for x, _ in batch) // args.pad_to) * args.pad_to
            ids = torch.full((len(batch), n), tok.pad_token_id, dtype=torch.long)
            lab = torch.full((len(batch), n), -100, dtype=torch.long)
            att = torch.zeros((len(batch), n), dtype=torch.long)
            for j, (x, y) in enumerate(batch):
                ids[j, : len(x)] = torch.tensor(x)
                lab[j, : len(y)] = torch.tensor(y)
                att[j, : len(x)] = 1
            with torch.autocast(device.type, dtype=amp or torch.float32, enabled=amp is not None):
                loss = model(input_ids=ids.to(device), attention_mask=att.to(device), labels=lab.to(device)).loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            opt.zero_grad(set_to_none=True)
            step += 1
            if args.save_every and step % args.save_every == 0:
                tmp = args.out / "resume.tmp"
                torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "sched": sched.state_dict(),
                            "step": step, "best": best, "epoch": epoch, "i": i + args.bs}, tmp)
                tmp.replace(ck)
            if args.max_steps and step >= args.max_steps:
                print(f"smoke test: {step} steps ok, loss {loss.item():.4f}", flush=True)
                return
            if step % 50 == 0 or (args.max_steps and step <= 3) or os.environ.get("MDT_EVERY_STEP"):
                print(f"epoch {epoch + 1} step {step}/{steps} loss {loss.item():.4f} lr {sched.get_last_lr()[0]:.2e} "
                      f"{(time.time() - t0) / 60:.1f} min", flush=True)
        print(f"== epoch {epoch + 1}", flush=True)
        evaluate(model, tok, val, device, "val")
        acc = evaluate(model, tok, test, device, "test (frases nunca vistas)", show_errors=40)
        if acc >= best:
            best = acc
            model.save_pretrained(args.out / "model", safe_serialization=True)
            tok.save_pretrained(args.out / "model")
            print(f"  guardado (test {acc * 100:.1f}%)", flush=True)
        if args.save_every:
            # The epoch is done (and evaluated): a crash after this resumes at the next one.
            tmp = args.out / "resume.tmp"
            torch.save({"model": model.state_dict(), "opt": opt.state_dict(), "sched": sched.state_dict(),
                        "step": step, "best": best, "epoch": epoch + 1, "i": 0}, tmp)
            tmp.replace(ck)
    (args.out / "result.json").write_text(json.dumps({"best_test": best, "steps": steps}, indent=2))
    if ck.exists():
        ck.unlink()
    print(f"fin: mejor test {best * 100:.1f}%  {(time.time() - t0) / 60:.1f} min")


if __name__ == "__main__":
    main()
