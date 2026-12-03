import { afterEach, describe, expect, it, vi } from "vitest";
import { printBostanCliBanner } from "../utils/banner.js";

describe("Bostan CLI banner", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows Bostan identity without donor branding", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    printBostanCliBanner();

    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[0]).toContain("B O S T A N");
    expect(log.mock.calls[0]?.[0]).not.toMatch(/paperclip/i);
  });
});
