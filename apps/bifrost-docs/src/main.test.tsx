// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ render: vi.fn(), unmount: vi.fn(), createRoot: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot: mocks.createRoot }));
vi.mock("bifrost", () => ({ BifrostProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("./App", () => ({ default: () => null }));

beforeEach(() => {
  vi.resetModules();
  mocks.render.mockReset();
  mocks.createRoot.mockReset().mockReturnValue({ render: mocks.render, unmount: mocks.unmount });
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubEnv("DEV", true);
  vi.stubEnv("VITE_BIFROST_API_URL", "https://bifrost.example.invalid");
  vi.stubEnv("VITE_BIFROST_TOKEN", "synthetic-preview-token");
  vi.stubEnv("VITE_BIFROST_SOLUTION_ID", "solution-test");
});
afterEach(() => { vi.unstubAllEnvs(); document.body.innerHTML = ""; });

describe("connected Docs preview bootstrap", () => {
  it.each(["VITE_BIFROST_API_URL", "VITE_BIFROST_TOKEN"])("refuses an unbound preview missing %s", async (field) => {
    vi.stubEnv(field, "");
    await expect(import("./main")).rejects.toThrow("Start this Solution with `bifrost solution start`");
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("preserves the explicitly bound Solution in a connected preview", async () => {
    await import("./main");
    expect(mocks.render).toHaveBeenCalledTimes(1);
    const tree = mocks.render.mock.calls[0][0];
    expect(tree.props.children.props.solutionId).toBe("solution-test");
    expect(tree.props.children.props.baseUrl).toBe("https://bifrost.example.invalid");
    expect(tree.props.children.props.token).toBe("synthetic-preview-token");
  });
});
