// Is this car a hybrid? LMU says electricMotorState > 0 ("there is a motor") for some cars that have
// none: the Aston Martin Valkyrie reports a motor with the battery stuck at 100 %, and the HUD kept
// flashing «battery full» the whole session. A car counts as hybrid only once it has been seen
// using the motor (deploying or regenerating), regenerating power, or its battery has moved.

import type { Player } from "./types";

/** Cars seen working as hybrids, by name. */
const confirmed = new Set<string>();
/** The first battery level seen per car, to notice it moving. */
const firstBattery = new Map<string, number>();

const carOf = (p: Player) => p.vehicleName || p.vehicleModel || "";

/**
 * Hypercars without any hybrid system (no energy deployment): never hybrid, whatever the game
 * says. The Valkyrie is the one seen flashing; Glickenhaus and Vanwall have none either.
 */
const NOT_HYBRID = /valkyrie|glickenhaus|scuderia cameron|vanwall|vandervell/i;

/** True once the player's car has shown it really is a hybrid. */
export function isHybrid(p: Player | null | undefined): boolean {
  if (!p || !(p.electricMotorState > 0)) return false;
  if (NOT_HYBRID.test(`${p.vehicleName} ${p.vehicleModel} ${p.vehFile}`)) return false;
  const car = carOf(p);
  if (confirmed.has(car)) return true;
  const first = firstBattery.get(car);
  if (first == null) firstBattery.set(car, p.battery);
  const moved = first != null && Math.abs(p.battery - first) > 0.01;
  if (p.electricMotorState >= 2 || Math.abs(p.regenKw ?? 0) > 0.5 || moved) {
    confirmed.add(car);
    return true;
  }
  return false;
}

/** For tests. */
export function forgetHybrids() {
  confirmed.clear();
  firstBattery.clear();
}
