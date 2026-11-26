import { describe, expect, it } from "vitest";
import {
  buildArtifactUrl,
  buildStandaloneArtifactUrl,
  buildWorkspaceUrl,
  isStandaloneView,
  matchArtifactRoute,
} from "./router.js";

describe("router helpers", () => {
  it("matches /a/:id artifact paths with or without trailing slash", () => {
    expect(matchArtifactRoute("/a/L8WKfC3kcHWC")).toBe("L8WKfC3kcHWC");
    expect(matchArtifactRoute("/a/L8WKfC3kcHWC/")).toBe("L8WKfC3kcHWC");
    expect(matchArtifactRoute("/a/abc_123-XYZ")).toBe("abc_123-XYZ");
    expect(matchArtifactRoute("/")).toBeNull();
    expect(matchArtifactRoute("/a/")).toBeNull();
    expect(matchArtifactRoute("/a/foo/bar")).toBeNull();
    expect(matchArtifactRoute("/cli-auth")).toBeNull();
  });

  it("detects standalone viewer query flag", () => {
    expect(isStandaloneView("?view=standalone")).toBe(true);
    expect(isStandaloneView("?foo=1&view=standalone")).toBe(true);
    expect(isStandaloneView("")).toBe(false);
    expect(isStandaloneView("?view=preview")).toBe(false);
  });

  it("builds clean slash-based URLs for browsing mode and standalone viewer", () => {
    expect(buildArtifactUrl("L8WKfC3kcHWC")).toBe("/a/L8WKfC3kcHWC");
    expect(buildStandaloneArtifactUrl("L8WKfC3kcHWC")).toBe(
      "/a/L8WKfC3kcHWC?view=standalone"
    );
    expect(
      buildWorkspaceUrl({
        docId: "L8WKfC3kcHWC",
        folderPath: "project/specs",
      })
    ).toBe("/a/L8WKfC3kcHWC");
    expect(
      buildWorkspaceUrl({
        docId: null,
        folderPath: "project/specs",
      })
    ).toBe("/?folder=project%2Fspecs");
    expect(buildWorkspaceUrl({})).toBe("/");
  });
});
