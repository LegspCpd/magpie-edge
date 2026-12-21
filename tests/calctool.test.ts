/**
 * The marketplace's `tools-calc` plugin, run here: exact arithmetic, unit
 * conversion and date math, as the MCP server offers them.
 */
import { describe, expect, it } from "vitest";
import { addDays, calculate, convert, daysBetween, evaluate } from "../cloud-functions/lib/calctool.js";
import { handle } from "../cloud-functions/lib/app.js";
import { MemoryStore } from "../cloud-functions/lib/store.js";

const ADMIN = "admin-token";

describe("calculate", () => {
  it("works out an expression exactly as written", () => {
    expect(evaluate("(1+2)*3")).toBe(9);
    expect(evaluate("2^10")).toBe(1024);
    expect(evaluate("-4 + 10 % 3")).toBe(-3);
    expect(evaluate("sqrt(2) * sqrt(2)")).toBeCloseTo(2, 12);
    expect(calculate("  1 / 4 ")).toBe("1 / 4 = 0.25");
  });

  it("refuses what is not an expression", () => {
    expect(() => evaluate("1 +")).toThrow();
    expect(() => evaluate("(1")).toThrow();
    expect(() => evaluate("alert(1)")).toThrow();
    expect(() => evaluate("")).toThrow();
  });
});

describe("convert", () => {
  it("converts within a family", () => {
    expect(convert(2, "km", "m")).toBe("2 km = 2000 m");
    expect(convert(1, "GB", "MB")).toBe("1 GB = 1024 MB");
    expect(convert(100, "C", "F")).toBe("100 C = 212 F");
  });

  it("refuses a family that does not match", () => {
    expect(() => convert(1, "kg", "km")).toThrow(/do not convert/);
    expect(() => convert(1, "furlong", "m")).toThrow(/unknown unit/);
  });
});

describe("date math", () => {
  it("counts days and moves a date", () => {
    expect(daysBetween("2026-12-21", "2026-12-31")).toBe("2026-12-21 to 2026-12-31 is 10 days");
    expect(addDays("2026-12-21", 11)).toBe("2026-12-21 + 11 days is 2027-01-01");
    expect(() => daysBetween("yesterday", "2026-12-31")).toThrow(/YYYY-MM-DD/);
  });
});

describe("the MCP server", () => {
  it("offers the calculator's three tools and answers them", async () => {
    const rpc = (body: unknown) =>
      handle({
        now: () => Date.UTC(2026, 11, 21, 12),
        request: new Request("https://gw.example/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN}` },
          body: JSON.stringify(body),
        }),
        env: { MAGPIE_ADMIN_TOKEN: ADMIN, MAGPIE_PROVIDERS: "deepseek=sk-a" },
        store: new MemoryStore(),
      });

    const listed = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
    const names = listed.result.tools.map((tool) => tool.name);
    expect(names).toContain("calculate");
    expect(names).toContain("convert_units");
    expect(names).toContain("date_math");

    const called = (await (await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "calculate", arguments: { expression: "6*7" } },
    })).json()) as { result: { content: { text: string }[] } };
    expect(called.result.content[0]!.text).toBe("6*7 = 42");
  });
});
