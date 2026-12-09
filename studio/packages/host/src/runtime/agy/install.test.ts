import { describe, expect, it } from "vitest";
import { agyEnv } from "./install.js";

describe("agyEnv", () => {
  it("turns agy's own updater off with \"true\" (R5-15: agy 1.5.27 does not take \"1\") and leaves Google's variables out", () => {
    const env = agyEnv({ PATH: "C:\\bin", GEMINI_API_KEY: "k", Google_Cloud_Project: "p", AGY_CLI_DISABLE_AUTO_UPDATE: "1" });
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    expect(env).toEqual({ PATH: "C:\\bin", AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  });
});
