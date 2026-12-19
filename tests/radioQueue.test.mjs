import test from "node:test";
import assert from "node:assert/strict";

const { RadioQueue, radioPriorityOfCall } = await import("../src/lib/radioQueue.ts");

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function queue() {
  const cut = [];
  const q = new RadioQueue({ gapMs: 0, interrupt: (t) => cut.push(t.id) });
  return { q, cut };
}

test("a free radio speaks at once", async () => {
  const { q } = queue();
  const t = await q.acquire(2, "energy");
  assert.ok(t);
  assert.equal(q.current?.id, t.id);
});

test("a secondary message never interrupts the one on air: it waits for the end", async () => {
  const { q, cut } = queue();
  const a = await q.acquire(2, "energy");
  let b = null;
  const pb = q.acquire(3, "coach").then((t) => (b = t));
  await tick();
  assert.equal(b, null);
  assert.deepEqual(cut, []);
  q.release(a);
  await pb;
  assert.ok(b);
  assert.equal(q.current?.id, b.id);
});

test("an urgent call interrupts at once and the cut message does not come back", async () => {
  const { q, cut } = queue();
  const a = await q.acquire(2, "energy");
  const u = await q.acquire(1, "Coche Izquierda");
  assert.deepEqual(cut, [a.id]);
  assert.equal(q.current?.id, u.id);
  // The cut message ends late: it must not free the radio of the urgent call.
  q.release(a);
  assert.equal(q.current?.id, u.id);
});

test("a newer urgent call replaces an older one (the situation changed)", async () => {
  const { q, cut } = queue();
  const a = await q.acquire(1, "Coche Izquierda");
  const b = await q.acquire(1, "Libre");
  assert.deepEqual(cut, [a.id]);
  assert.equal(q.current?.id, b.id);
});

test("the driver's answer is not cut by an urgent call, and waits for one already on air", async () => {
  const { q, cut } = queue();
  const ans = await q.acquire(0);
  let u = null;
  const pu = q.acquire(1, "Coche Derecha").then((t) => (u = t));
  await tick();
  assert.equal(u, null);
  assert.deepEqual(cut, []);
  q.release(ans);
  await pu;
  assert.ok(u);

  let ans2 = null;
  const pa = q.acquire(0).then((t) => (ans2 = t));
  await tick();
  assert.equal(ans2, null, "an answer waits for the urgent call to finish");
  q.release(u);
  await pa;
  assert.ok(ans2);
});

test("the driver's answer interrupts a normal message", async () => {
  const { q, cut } = queue();
  const a = await q.acquire(3, "brief");
  const ans = await q.acquire(0);
  assert.deepEqual(cut, [a.id]);
  assert.equal(q.current?.id, ans.id);
});

test("a message on the same subject replaces the older one waiting (only the latest is true)", async () => {
  const { q } = queue();
  const a = await q.acquire(2, "energy");
  const first = q.acquire(2, "gap");
  const second = q.acquire(2, "gap");
  assert.equal(await first, null);
  q.release(a);
  assert.ok(await second);
});

test("a message that waited too long is dropped", async () => {
  const { q } = queue();
  const a = await q.acquire(2, "energy");
  const late = q.acquire(3, "coach", 20);
  await tick(40);
  assert.equal(await late, null);
  q.release(a);
  assert.equal(q.current, null);
});

test("the most important waiting message goes first", async () => {
  const { q } = queue();
  const a = await q.acquire(2, "energy");
  const order = [];
  const p3 = q.acquire(3, "coach").then((t) => (order.push("coach"), t));
  const p2 = q.acquire(2, "penalty").then((t) => (order.push("penalty"), t));
  q.release(a);
  const t2 = await p2;
  q.release(t2);
  await p3;
  assert.deepEqual(order, ["penalty", "coach"]);
});

test("a long message yields at the end of a sentence when something more important waits", async () => {
  const { q } = queue();
  const report = await q.acquire(3, "brief");
  assert.equal(q.shouldYield(report), false);
  void q.acquire(2, "penalty");
  assert.equal(q.shouldYield(report), true);
  // Something less important waiting does not make it stop.
  const { q: q2 } = queue();
  const imp = await q2.acquire(2, "energy");
  void q2.acquire(3, "coach");
  assert.equal(q2.shouldYield(imp), false);
});

test("clearing (talk button) drops everything waiting", async () => {
  const { q } = queue();
  const a = await q.acquire(2, "energy");
  const w1 = q.acquire(3, "coach");
  const w2 = q.acquire(2, "penalty");
  q.clearWaiting();
  assert.equal(await w1, null);
  assert.equal(await w2, null);
  q.release(a);
  assert.equal(q.current, null);
});

test("never more than a few messages waiting: the least important go", async () => {
  const { q } = queue();
  await q.acquire(2, "energy");
  const results = [3, 3, 2, 2, 2].map((p, i) => q.acquire(p, `k${i}`));
  const first = await results[0];
  assert.equal(first, null);
  assert.equal(q.pending, 4);
});

test("track calls: traffic and flags are urgent, the rest important or secondary", () => {
  assert.equal(radioPriorityOfCall(1), 1);
  assert.equal(radioPriorityOfCall(2), 1);
  assert.equal(radioPriorityOfCall(3), 2);
  assert.equal(radioPriorityOfCall(4), 3);
  assert.equal(radioPriorityOfCall(5), 3);
});

test("messages waiting at once go out together, and drops are reported", async () => {
  const { RadioQueue, joinRadioTexts } = await import("../src/lib/radioQueue.ts");
  const dropped = [];
  const q = new RadioQueue({ gapMs: 0, onDrop: (m, r) => dropped.push([m.text, r]) });
  const first = await q.acquire(2, "a", 7000, { text: "Energía al 20 por ciento.", joinable: true });
  const p1 = q.acquire(2, "b", 7000, { text: "Pérez a tres décimas detrás.", joinable: true });
  const p2 = q.acquire(3, "c", 7000, { text: "Coche izquierda.", joinable: false });
  const p3 = q.acquire(3, "b", 7000, { text: "Pérez a dos décimas detrás.", joinable: true }); // replaces p1
  assert.equal(await p1, null);
  const taken = q.takeJoinable(first, "Energía al 20 por ciento.");
  assert.deepEqual(taken.map((m) => m.text), ["Pérez a dos décimas detrás."]);
  assert.equal(await p3, null);
  assert.deepEqual(dropped.map((d) => d[1]), ["replaced", "joined"]);
  q.release(first);
  const t2 = await p2; // the one that could not be joined still speaks
  assert.ok(t2);
  q.release(t2);
  assert.equal(
    joinRadioTexts("Bandera azul", ["Pérez a tres décimas detrás.", "Energía baja."], () => 1),
    "Bandera azul. Además, Pérez a tres décimas detrás. Además, energía baja.",
  );
});

test("an answer to the driver never takes other messages with it", async () => {
  const { RadioQueue } = await import("../src/lib/radioQueue.ts");
  const q = new RadioQueue({ gapMs: 0 });
  const ans = await q.acquire(0, null, 15000, { text: "Llevas medios." });
  const w = q.acquire(2, "x", 7000, { text: "Energía baja.", joinable: true });
  assert.deepEqual(q.takeJoinable(ans, "Llevas medios."), []);
  q.release(ans);
  const t = await w;
  assert.ok(t);
  q.release(t);
});
