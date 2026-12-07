import time, torch, torch.nn as nn

print("torch", torch.__version__, "| hip", torch.version.hip)
print("gpu available:", torch.cuda.is_available())
if not torch.cuda.is_available():
    raise SystemExit(1)
dev = torch.device("cuda")
print("device:", torch.cuda.get_device_name(0))

# Small conv net shaped like the upscaler's encoder (3x conv + pixel shuffle x2).
net = nn.Sequential(
    nn.Conv2d(9, 64, 3, padding=1), nn.ReLU(),
    nn.Conv2d(64, 64, 3, padding=1), nn.ReLU(),
    nn.Conv2d(64, 64, 3, padding=1), nn.ReLU(),
    nn.Conv2d(64, 3 * 4, 3, padding=1), nn.PixelShuffle(2),
).to(dev)
opt = torch.optim.AdamW(net.parameters(), lr=1e-3)
x = torch.randn(8, 9, 256, 256, device=dev)
y = torch.randn(8, 3, 512, 512, device=dev)

def run(steps, amp):
    losses = []
    for _ in range(steps):
        with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
            loss = nn.functional.l1_loss(net(x), y)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        losses.append(loss.item())
    return losses

for amp in (False, True):
    run(3, amp)  # warm-up / kernel compilation
    torch.cuda.synchronize()
    t = time.perf_counter()
    losses = run(20, amp)
    torch.cuda.synchronize()
    dt = (time.perf_counter() - t) / 20 * 1000
    print(f"{'fp16 autocast' if amp else 'fp32'}: {dt:.1f} ms/step, loss {losses[0]:.4f} -> {losses[-1]:.4f}, finite={all(map(lambda v: v == v, losses))}")
print("max mem MB:", torch.cuda.max_memory_allocated() // 2**20)
