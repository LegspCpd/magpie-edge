/**
 * What a model costs, for the Usage page's heatmap and the price editor.
 *
 * The Go app keeps a served price list and lets the user override it; a
 * deployment starts from the vendors' published rates for the models this
 * build knows, and the operator's own `prices.json` wins.
 */
import type { Provider } from "./types.js";

export interface Price {
  input: number;
  output: number;
  cacheRead?: number;
}

/** A model with a provider id and a model id, as the price table needs them. */
export interface Priced {
  provider: Provider;
  model: string;
}

/** USD per million tokens, by model family. Anything unlisted costs nothing until it is. */
const TABLE: readonly { match: RegExp; price: Price }[] = [
  { match: /^claude-opus/i, price: { input: 15, output: 75, cacheRead: 1.5 } },
  { match: /^claude-sonnet/i, price: { input: 3, output: 15, cacheRead: 0.3 } },
  { match: /^claude-haiku/i, price: { input: 0.8, output: 4, cacheRead: 0.08 } },
  { match: /^gpt-5(\.[0-9]+)?$/i, price: { input: 1.25, output: 10, cacheRead: 0.125 } },
  { match: /^gpt-5.*mini/i, price: { input: 0.25, output: 2, cacheRead: 0.025 } },
  { match: /^o4-mini/i, price: { input: 1.1, output: 4.4, cacheRead: 0.275 } },
  { match: /^gemini-3-pro/i, price: { input: 2, output: 12, cacheRead: 0.2 } },
  { match: /^gemini-3-flash/i, price: { input: 0.3, output: 2.5, cacheRead: 0.03 } },
  { match: /^gemini-2\.5-pro/i, price: { input: 1.25, output: 10, cacheRead: 0.125 } },
  { match: /^deepseek-v4-pro/i, price: { input: 0.55, output: 2.19, cacheRead: 0.14 } },
  { match: /^deepseek/i, price: { input: 0.27, output: 1.1, cacheRead: 0.07 } },
  { match: /^kimi/i, price: { input: 0.6, output: 2.5 } },
  { match: /^glm-5/i, price: { input: 0.6, output: 2.2 } },
  { match: /^glm/i, price: { input: 0.3, output: 1.2 } },
  { match: /^qwen3\.5-max/i, price: { input: 1.2, output: 6 } },
  { match: /^qwen/i, price: { input: 0.4, output: 1.2 } },
  { match: /^doubao/i, price: { input: 0.11, output: 0.28 } },
  { match: /^grok/i, price: { input: 3, output: 15 } },
  { match: /^minimax/i, price: { input: 0.3, output: 1.2 } },
];

export function priceOf(target: Priced): Price {
  const pinned = target.provider?.models?.find((model) => model.id === target.model)?.price;
  if (pinned) return { input: pinned.input, output: pinned.output, cacheRead: pinned.cacheRead };
  for (const entry of TABLE) {
    if (entry.match.test(target.model)) return entry.price;
  }
  return { input: 0, output: 0 };
}

/** The dearest rate this table knows: what a call would have cost on the priciest model anywhere. */
export function priciestKnown(): Price {
  let best: Price = { input: 0, output: 0 };
  for (const entry of TABLE) if (entry.price.input + entry.price.output > best.input + best.output) best = entry.price;
  return best;
}

/** What a call cost, in USD, from what the vendor counted. */
export function costOf(price: Price, usage: { input?: number; output?: number; cacheRead?: number }): number {
  const million = 1_000_000;
  const input = Math.max((usage.input ?? 0) - (usage.cacheRead ?? 0), 0) * price.input;
  const cached = (usage.cacheRead ?? 0) * (price.cacheRead ?? price.input);
  const output = (usage.output ?? 0) * price.output;
  return (input + cached + output) / million;
}
