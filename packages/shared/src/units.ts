import type Decimal from "decimal.js";
import { D } from "./money";

// Each unit reduced to a dimension and a factor, so Kg ⇄ MT converts but Kg ⇄ Mtr never does.
const UNITS: Record<string, [dimension: string, factor: string]> = {};
const add = (dimension: string, factor: string, names: string) => names.split(" ").forEach((n) => (UNITS[n] = [dimension, factor]));
add("weight", "1", "kg kgs kilogram kilograms kilo kilos");
add("weight", "1000", "mt mts ton tons tonne tonnes metricton metrictons");
add("weight", "100", "qtl quintal quintals");
add("weight", "0.001", "g gm gms gram grams");
add("length", "1", "m mtr mtrs meter meters metre metres rmt");
add("length", "0.001", "mm millimeter millimeters");
add("length", "0.3048", "ft feet foot rft");
add("count", "1", "no nos pc pcs piece pieces number numbers unit units ea each");
add("area", "1", "sqm sqmtr sqmtrs sqmt");
add("area", "0.09290304", "sqft sft");
add("volume", "1", "ltr ltrs litre litres liter liters");
add("set", "1", "set sets");
add("bundle", "1", "bdl bdls bundle bundles");
add("box", "1", "box boxes");
add("roll", "1", "roll rolls rol");

const key = (u: string) => u.toLowerCase().replace(/[^a-z]/g, "");

/** Multiplier turning a quantity in `from` into `to`; null when they can't be converted. */
export function unitFactor(from: string, to: string): Decimal | null {
  const a = key(from), b = key(to);
  if (!a || !b) return null;
  if (a === b) return new D(1);
  const ua = UNITS[a], ub = UNITS[b];
  if (!ua || !ub || ua[0] !== ub[0]) return null;
  return new D(ua[1]).div(ub[1]);
}
