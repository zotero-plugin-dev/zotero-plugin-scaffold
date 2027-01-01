import { describe, expect, it } from "vitest";
import { TestHttpReporter } from "./http-reporter.js";

describe("test HTTP reporter", () => {
  it("tracks completion from start and end events", async () => {
    const reporter = new TestHttpReporter();

    expect(reporter.complete).toBe(false);

    await reporter.onData({
      type: "start",
      data: { indents: 0 },
    });
    expect(reporter.complete).toBe(false);

    await reporter.onData({
      type: "end",
      data: {
        title: "",
        indents: 0,
        passed: 2,
        failed: 0,
        aborted: 0,
      },
    });

    expect(reporter.complete).toBe(true);
    expect(reporter.passed).toBe(2);
    expect(reporter.failed).toBe(0);

    await reporter.onData({
      type: "start",
      data: { indents: 0 },
    });

    expect(reporter.complete).toBe(false);
  });
});
