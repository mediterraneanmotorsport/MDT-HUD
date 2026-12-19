import test from "node:test";
import assert from "node:assert/strict";

const { activeScopeOf, levelIn, radioSessionOf, topicOfSpotterCall, topicOnIn } = await import("../src/lib/radioRules.ts");

test("a session's own ticks apply in that session and the general ones elsewhere", () => {
  const cfg = {
    level: "normal",
    topics: { coach: false },
    bySession: {
      practice: { level: "full", topics: { traffic: true, flags: false } },
      qualifying: { level: "essential", topics: { traffic: true, trafficInfo: false } },
    },
  };
  // Practice: its own level (full) and ticks.
  const pr = activeScopeOf(cfg, radioSessionOf("practice"));
  assert.equal(pr, "practice");
  assert.equal(topicOnIn(cfg, "traffic", pr), true);
  assert.equal(topicOnIn(cfg, "flags", pr), false); // unticked by hand
  assert.equal(topicOnIn(cfg, "encouragement", pr), true); // from the level "full"
  // Test day and warm-up use the practice settings.
  assert.equal(activeScopeOf(cfg, radioSessionOf("testDay")), "practice");
  // Qualifying: essential, slow traffic unticked.
  const q = activeScopeOf(cfg, radioSessionOf("qualifying"));
  assert.equal(topicOnIn(cfg, "trafficInfo", q), false);
  assert.equal(topicOnIn(cfg, "flags", q), true);
  assert.equal(topicOnIn(cfg, "strategy", q), false); // "normal" topic, level essential
  // Race has no own settings: the general ones.
  const r = activeScopeOf(cfg, radioSessionOf("race"));
  assert.equal(r, "all");
  assert.equal(levelIn(cfg, r), "normal");
  assert.equal(topicOnIn(cfg, "coach", r), false);
  assert.equal(topicOnIn(cfg, "strategy", r), true);
});

test("silence leaves only the cars alongside", () => {
  const cfg = { level: "silent" };
  for (const f of ["Coche Izquierda", "Coche Derecha", "Tres en Paralelo", "Libre"]) {
    assert.equal(topicOnIn(cfg, topicOfSpotterCall(f, "traffic"), "all"), true, f);
  }
  for (const f of ["Trafico Lento Delante", "Trafico Rapido Detras", "Presion Detras", "Coche Delante Cerca"]) {
    assert.equal(topicOfSpotterCall(f, "traffic"), "trafficInfo");
    assert.equal(topicOnIn(cfg, "trafficInfo", "all"), false, f);
  }
  assert.equal(topicOfSpotterCall("Bandera Amarilla", "flags"), "flags");
});

test("nothing saved: normal level for every session", () => {
  assert.equal(activeScopeOf(undefined, "practice"), "all");
  assert.equal(topicOnIn(undefined, "traffic", "all"), true);
  assert.equal(topicOnIn(undefined, "trafficInfo", "all"), true);
  assert.equal(topicOnIn(undefined, "brief", "all"), false);
});
