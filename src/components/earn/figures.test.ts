import { describe, expect, it } from "vitest";

import { checksPassed } from "@/components/earn/figures";
import type { CheckLine, CheckState } from "@/components/scanner/check-list";

const line = (key: CheckLine["key"], state: CheckState): CheckLine => ({ key, label: key, short: key, state, detail: "" });

describe("checksPassed", () => {
  it("counts every passed check out of all of them", () => {
    expect(checksPassed([line("lasting", "pass"), line("exit", "pass"), line("basis", "pass"), line("peg", "pass")])).toBe("4/4 passed");
  });

  it("doesn't count a warning or missing data as passed", () => {
    expect(checksPassed([line("lasting", "warn"), line("exit", "pass"), line("basis", "none")])).toBe("1/3 passed");
  });
});
