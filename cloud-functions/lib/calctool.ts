/**
 * The marketplace's `tools-calc` plugin, run here: exact arithmetic, unit
 * conversion and calendar date math as tools an agent calls through this
 * deployment's MCP server.
 *
 * The plugin is an OpenCode plugin, so what it contributes is its three tools.
 * They are reimplemented rather than executed: an expression is parsed by hand
 * (never `eval`ed), and the units are a table of the ones a coding agent
 * actually asks for.
 */

/** The three tools this plugin contributes, as the MCP server lists them. */
export const CALC_TOOLS = [
  { name: "calculate", description: "Work out exact arithmetic, e.g. (1+2)*3 or 2^10 or sqrt(2)" },
  { name: "convert_units", description: "Convert a value between units of length, mass, data, time or temperature" },
  { name: "date_math", description: "Whole days between two YYYY-MM-DD dates, or a date moved by days" },
] as const;

/** A unit as a multiple of its family's base unit, offset for the affine ones (temperatures). */
interface Unit {
  family: string;
  factor: number;
  offset?: number;
}

const UNITS: Record<string, Unit> = {
  // length, in metres
  m: { family: "length", factor: 1 },
  km: { family: "length", factor: 1000 },
  cm: { family: "length", factor: 0.01 },
  mm: { family: "length", factor: 0.001 },
  mi: { family: "length", factor: 1609.344 },
  yd: { family: "length", factor: 0.9144 },
  ft: { family: "length", factor: 0.3048 },
  in: { family: "length", factor: 0.0254 },
  nmi: { family: "length", factor: 1852 },
  // mass, in kilograms
  kg: { family: "mass", factor: 1 },
  g: { family: "mass", factor: 0.001 },
  mg: { family: "mass", factor: 1e-6 },
  lb: { family: "mass", factor: 0.45359237 },
  oz: { family: "mass", factor: 0.028349523125 },
  t: { family: "mass", factor: 1000 },
  // data, in bytes
  b: { family: "data", factor: 1 },
  kb: { family: "data", factor: 1024 },
  mb: { family: "data", factor: 1024 ** 2 },
  gb: { family: "data", factor: 1024 ** 3 },
  tb: { family: "data", factor: 1024 ** 4 },
  // time, in seconds
  s: { family: "time", factor: 1 },
  min: { family: "time", factor: 60 },
  h: { family: "time", factor: 3600 },
  d: { family: "time", factor: 86400 },
  wk: { family: "time", factor: 604800 },
  // temperature, in kelvin (affine)
  k: { family: "temperature", factor: 1, offset: 0 },
  c: { family: "temperature", factor: 1, offset: 273.15 },
  f: { family: "temperature", factor: 5 / 9, offset: 273.15 - (32 * 5) / 9 },
};

/** A number as a person writes it: no trailing zeros, no exponent for ordinary sizes. */
function tidy(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toPrecision(15));
  const text = Math.abs(rounded) >= 1e21 || (Math.abs(rounded) < 1e-6 && rounded !== 0) ? String(rounded) : String(rounded);
  return text;
}

/**
 * An arithmetic expression, worked out exactly as written: `+ - * / % ^`,
 * parentheses, and the constants `pi` and `e`. A recursive-descent parser, so
 * nothing in the string is ever run as code.
 */
export function evaluate(expression: string): number {
  const text = expression.replace(/\s+/g, "").replace(/,/g, "");
  if (!text) throw new Error("an expression is needed");
  let at = 0;

  const peek = (): string => text[at] ?? "";

  const number = (): number => {
    const match = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(text.slice(at));
    if (!match) throw new Error(`expected a number at ${at}`);
    at += match[0].length;
    return Number(match[0]);
  };

  const atom = (): number => {
    if (peek() === "(") {
      at += 1;
      const inner = sum();
      if (peek() !== ")") throw new Error("unbalanced (");
      at += 1;
      return inner;
    }
    if (peek() === "-") {
      at += 1;
      return -power();
    }
    if (peek() === "+") {
      at += 1;
      return power();
    }
    if (text.startsWith("pi", at)) {
      at += 2;
      return Math.PI;
    }
    if (text.startsWith("e", at) && !/[a-z]/i.test(text.slice(at + 1, at + 2))) {
      at += 1;
      return Math.E;
    }
    // a function of one argument
    const fn = /^(sqrt|abs|round|floor|ceil|ln|log10|exp|sin|cos|tan)\(/.exec(text.slice(at));
    if (fn) {
      at += fn![0].length;
      const inside = sum();
      if (peek() !== ")") throw new Error(`unbalanced ( after ${fn[1]}`);
      at += 1;
      const table: Record<string, (x: number) => number> = {
        sqrt: Math.sqrt,
        abs: Math.abs,
        round: Math.round,
        floor: Math.floor,
        ceil: Math.ceil,
        ln: Math.log,
        log10: Math.log10,
        exp: Math.exp,
        sin: Math.sin,
        cos: Math.cos,
        tan: Math.tan,
      };
      return table[fn[1]!]!(inside);
    }
    return number();
  };

  const power = (): number => {
    const base = atom();
    if (peek() !== "^") return base;
    at += 1;
    return base ** power();
  };

  const product = (): number => {
    let value = power();
    while (peek() !== "" && "*/%".includes(peek())) {
      const op = peek();
      at += 1;
      const right = power();
      value = op === "*" ? value * right : op === "/" ? value / right : value % right;
    }
    return value;
  };

  const sum = (): number => {
    let value = product();
    while (peek() !== "" && "+-".includes(peek())) {
      const op = peek();
      at += 1;
      const right = product();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  };

  const value = sum();
  if (at !== text.length) throw new Error(`unexpected ${text.slice(at)}`);
  return value;
}

export function calculate(expression: string): string {
  const value = evaluate(expression);
  if (!Number.isFinite(value)) throw new Error(`${expression} is not a finite number`);
  return `${expression.replace(/\s+/g, " ").trim()} = ${tidy(value)}`;
}

/** A value in one unit as another: a length as a length, a temperature as a temperature. */
export function convert(value: number, from: string, to: string): string {
  const a = UNITS[from.toLowerCase()];
  const b = UNITS[to.toLowerCase()];
  if (!a) throw new Error(`unknown unit ${from}`);
  if (!b) throw new Error(`unknown unit ${to}`);
  if (a.family !== b.family) throw new Error(`${from} is a ${a.family}, ${to} is a ${b.family}: they do not convert`);
  const base = a.offset !== undefined ? value * a.factor + a.offset : value * a.factor;
  const out = b.offset !== undefined ? (base - b.offset) / b.factor : base / b.factor;
  return `${tidy(value)} ${from} = ${tidy(out)} ${to}`;
}

/** The whole days between two calendar dates, `YYYY-MM-DD` (a negative answer when `to` is earlier). */
export function daysBetween(from: string, to: string): string {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start)) throw new Error(`${from} is not a date as YYYY-MM-DD`);
  if (Number.isNaN(end)) throw new Error(`${to} is not a date as YYYY-MM-DD`);
  const days = Math.round((end - start) / 86_400_000);
  return `${from} to ${to} is ${days} day${Math.abs(days) === 1 ? "" : "s"}`;
}

/** A date moved by whole days, `YYYY-MM-DD` both ways. */
export function addDays(date: string, days: number): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) throw new Error(`${date} is not a date as YYYY-MM-DD`);
  const moved = new Date(at + Math.trunc(days) * 86_400_000);
  return `${date} ${days >= 0 ? "+" : "-"} ${Math.abs(Math.trunc(days))} day${Math.abs(days) === 1 ? "" : "s"} is ${moved.toISOString().slice(0, 10)}`;
}
