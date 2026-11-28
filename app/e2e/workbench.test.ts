import { expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { cp, mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { rpc } from "./helpers/rpc.ts";

async function harness(page: Page, historyBody?: string, legacyTemplate = false) {
  const root = await mkdtemp(join(tmpdir(), "artificer-workbench-"));
  await cp(resolve("../fixtures/neutral-project"), root, { recursive: true });
  if (historyBody !== undefined || legacyTemplate) {
    const path = join(root, "project.artificer.json");
    const project = JSON.parse(await readFile(path, "utf8"));
    if (legacyTemplate) {
      delete project.templates[0].titleRegion;
      delete project.templates[0].titleFontPx;
      delete project.templates[0].titleLineHeightPx;
    }
    if (historyBody !== undefined)
      project.history = [
        {
          cards: [{ ...project.cards[0], body: historyBody }],
          commandId: "synthetic-history",
        },
      ];
    // Prepare offline, before either editor or agent opens this disposable fixture.
    await writeFile(path, JSON.stringify(project));
  }
  const binary = resolve("src-tauri/target/debug/app");
  const children: ChildProcessWithoutNullStreams[] = [];
  const start = (mode: string) => {
    const child = spawn(binary, [mode, "--project", root]);
    children.push(child);
    return child;
  };
  const agent = start("--mcp"),
    call = rpc(agent);
  await call({
    jsonrpc: "2.0",
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "workbench-test", version: "1" },
    },
  });
  agent.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const attach = async (target: Page) => {
    const editorCall = rpc(start("--test-bridge"));
    await target.exposeFunction("rustInvoke", (method: string, args: object) =>
      editorCall({ method, args }),
    );
    await target.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (method: string, args: object) => (window as any).rustInvoke(method, args),
      };
    });
    await target.goto("/");
  };
  await attach(page);
  return {
    root,
    attach,
    tool: (name: string, args: object = {}) =>
      call({ jsonrpc: "2.0", method: "tools/call", params: { name, arguments: args } }),
    saved: async () => JSON.parse(await readFile(join(root, "project.artificer.json"), "utf8")),
    cleanup: async () => {
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((done) => {
              if (child.exitCode !== null || child.signalCode !== null) done();
              else {
                child.once("exit", () => done());
                child.kill();
              }
            }),
        ),
      );
      await rm(root, { recursive: true, force: true });
    },
  };
}
async function open(page: Page, root: string) {
  await page.getByLabel("Project folder", { exact: true }).fill(root);
  await page.getByRole("button", { name: "Open project", exact: true }).click();
  await expect(page.getByTestId("revision")).toHaveText("Revision 1");
}
async function audit(page: Page) {
  // Optional external audit script, installed outside the project: no runtime dependency.
  if (!process.env.ARTIFICER_AXE_PATH) return;
  await page.addScriptTag({ content: await readFile(process.env.ARTIFICER_AXE_PATH, "utf8") });
  const results = await page.evaluate(async () =>
    (window as any).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    }),
  );
  expect(
    results.violations.map((v: any) => ({ id: v.id, targets: v.nodes.map((n: any) => n.target) })),
  ).toEqual([]);
}
async function evidence(page: Page, name: string) {
  if (!process.env.ARTIFICER_EVIDENCE_DIR) return;
  await mkdir(process.env.ARTIFICER_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({
    path: join(process.env.ARTIFICER_EVIDENCE_DIR, `${name}.png`),
    fullPage: true,
  });
}

const cardFontRequest = /crimson-text-[^/]*-(400|700)-normal[^/]*\.woff2?(?:\?.*)?$/;
async function removeCardFontDeclarations(page: Page, weights: number[]) {
  return page.evaluate((weights) => {
    let removed = 0;
    for (const sheet of Array.from(document.styleSheets)) {
      for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
        const rule = sheet.cssRules[index];
        if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
        const style = (rule as CSSFontFaceRule).style;
        if (
          style.fontFamily.replace(/["']/g, "").toLowerCase() === "crimson text" &&
          weights.includes(Number(style.fontWeight))
        ) {
          sheet.deleteRule(index);
          removed++;
        }
      }
    }
    return removed;
  }, weights);
}
async function expectFontFailure(
  page: Page,
  app: Awaited<ReturnType<typeof harness>>,
  original: any,
  regions: string[] = [],
) {
  await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
  await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
  const id = await page.getByTestId("review-proposal-id").innerText();
  const result = await app.tool("get_proposal", { id });
  expect(result.structuredContent.validation.status).toBe("fail");
  expect(result.structuredContent.validation.lineCount).toBe(0);
  expect(result.structuredContent.validation.finalLineWords).toBe(0);
  await expect(
    page.getByRole("main").getByText("Layout not measured", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("main").getByText(/rendered lines|final-line words/)).toHaveCount(0);
  expect(result.structuredContent.validation.diagnostics).toContainEqual(
    expect.objectContaining({ code: "font-unavailable" }),
  );
  for (const regionId of regions)
    expect(result.structuredContent.validation.diagnostics).toContainEqual(
      expect.objectContaining({ code: "font-unavailable", regionId }),
    );
  expect(await app.saved()).toEqual(original);
  expect((await app.saved()).acceptedCommands).toEqual(original.acceptedCommands);
}
for (const weights of [[400], [700], [400, 700]]) {
  test(`font readiness rejects blocked normal ${weights.join("+")} WOFF2 and WOFF`, async ({
    page,
  }) => {
    const seen: { weight: number; format: string }[] = [];
    await page.route(cardFontRequest, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const weight = Number(path.match(/-(400|700)-normal/)![1]);
      if (weights.includes(weight)) {
        seen.push({ weight, format: path.endsWith(".woff2") ? "woff2" : "woff" });
        await route.abort();
      } else await route.continue();
    });
    const app = await harness(page);
    try {
      await open(page, app.root);
      const original = await app.saved();
      await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
      await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
      for (const weight of weights)
        for (const format of ["woff2", "woff"]) {
          await expect
            .poll(() => seen.some((item) => item.weight === weight && item.format === format))
            .toBe(true);
        }
      await expectFontFailure(
        page,
        app,
        original,
        weights.map((weight) => (weight === 400 ? "body" : "title")),
      );
      if (weights.length === 2) {
        await page.unroute(cardFontRequest);
        await page.reload();
        await open(page, app.root);
        await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
        await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
        await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
        const loaded = await page.evaluate(() =>
          Array.from(document.fonts)
            .filter(
              (face) =>
                face.family.replace(/["']/g, "").toLowerCase() === "crimson text" &&
                face.style === "normal" &&
                face.status === "loaded",
            )
            .map((face) => Number(face.weight)),
        );
        expect(loaded).toEqual(expect.arrayContaining([400, 700]));
        expect(await app.saved()).toEqual(original);
        await page.getByRole("button", { name: "Accept preview", exact: true }).click();
        await expect(page.getByTestId("revision")).toHaveText("Revision 2");
      }
    } finally {
      await app.cleanup();
    }
  });
  test(`font readiness rejects missing normal ${weights.join("+")} declarations`, async ({
    page,
  }) => {
    const app = await harness(page);
    try {
      expect(await removeCardFontDeclarations(page, weights)).toBeGreaterThan(0);
      await open(page, app.root);
      const original = await app.saved();
      if (weights.length === 2) {
        const fallback = await page.evaluate(async () => ({
          checked: document.fonts.check('normal 400 18px "Crimson Text"', "Aa"),
          count: (await document.fonts.load('normal 400 18px "Crimson Text"', "Aa")).length,
        }));
        expect(fallback).toEqual({ checked: true, count: 0 });
      }
      await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
      await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
      await expectFontFailure(
        page,
        app,
        original,
        weights.map((weight) => (weight === 400 ? "body" : "title")),
      );
    } finally {
      await app.cleanup();
    }
  });
}
test("font readiness rejects a loaded face with the wrong style", async ({ page }) => {
  const app = await harness(page);
  try {
    const loaded = await page.evaluate(async () => {
      let changed = 0;
      for (const sheet of Array.from(document.styleSheets))
        for (const rule of Array.from(sheet.cssRules)) {
          if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
          const style = (rule as CSSFontFaceRule).style;
          if (
            style.fontFamily.replace(/["']/g, "").toLowerCase() === "crimson text" &&
            style.fontWeight === "700"
          ) {
            style.setProperty("font-style", "italic");
            changed++;
          }
        }
      const faces = await document.fonts.load('italic 700 25px "Crimson Text"', "Aa");
      return {
        changed,
        signatures: faces.map((face) => ({
          style: face.style,
          weight: face.weight,
          status: face.status,
        })),
      };
    });
    expect(loaded.changed).toBeGreaterThan(0);
    expect(loaded.signatures.length).toBeGreaterThan(0);
    expect(
      loaded.signatures.every(
        (face) => face.style === "italic" && face.weight === "700" && face.status === "loaded",
      ),
    ).toBe(true);
    await open(page, app.root);
    const original = await app.saved();
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expectFontFailure(page, app, original, ["title"]);
  } finally {
    await app.cleanup();
  }
});

test("font readiness requires normal700 even for an empty title", async ({ page }) => {
  const app = await harness(page);
  try {
    expect(await removeCardFontDeclarations(page, [700])).toBeGreaterThan(0);
    await open(page, app.root);
    const original = await app.saved();
    await page.getByLabel("Card title", { exact: true }).fill("");
    await page.getByLabel("Rules text", { exact: true }).fill("");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expectFontFailure(page, app, original, ["title"]);
  } finally {
    await app.cleanup();
  }
});
test("font readiness applies to legacy templates", async ({ page }) => {
  const app = await harness(page, undefined, true);
  try {
    expect(await removeCardFontDeclarations(page, [700])).toBeGreaterThan(0);
    await open(page, app.root);
    const original = await app.saved();
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expectFontFailure(page, app, original, ["title"]);
  } finally {
    await app.cleanup();
  }
});
test("font readiness failure clears a prior pass and preserves accepted receipts", async ({
  page,
}) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    const original = await app.saved();
    expect(Object.keys(original.acceptedCommands).length).toBe(1);
    await page.getByLabel("Card title", { exact: true }).fill("Pending Focus");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const id = await page.getByTestId("review-proposal-id").innerText();
    await page
      .getByRole("complementary", { name: "Card inspector" })
      .getByRole("button", { name: "Return to current card", exact: true })
      .click();
    expect(await removeCardFontDeclarations(page, [400, 700])).toBeGreaterThan(0);
    await page
      .getByRole("button", { name: `Preview ${id} Card change · revision 2`, exact: true })
      .click();
    await expectFontFailure(page, app, original, ["body", "title"]);
    // A disabled button alone cannot prove the older renderer-owned pass was revoked.
    await expect(
      page.evaluate(
        (id) => (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", { id, revision: 2 }),
        id,
      ),
    ).rejects.toThrow("Editor must validate and accept the rendered preview");
    expect(await app.saved()).toEqual(original);
  } finally {
    await app.cleanup();
  }
});

for (const failsLayout of [false, true]) {
  test(`failed validation write revokes prior pass for ${failsLayout ? "failing" : "passing"} repreview`, async ({
    page,
  }) => {
    const app = await harness(page);
    try {
      await open(page, app.root);
      await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
      await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      await page.getByRole("button", { name: "Accept preview", exact: true }).click();
      await expect(page.getByTestId("revision")).toHaveText("Revision 2");
      const savedPath = join(app.root, "project.artificer.json");
      const original = await readFile(savedPath, "utf8");
      expect(Object.keys(JSON.parse(original).acceptedCommands)).toHaveLength(1);
      await page.getByLabel("Card title", { exact: true }).fill("Pending Focus");
      await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      const id = await page.getByTestId("review-proposal-id").innerText();
      const requestPath = join(app.root, `.artificer/requests/${id}.json`);
      const pending = await readFile(requestPath, "utf8");
      const validationPath = join(app.root, `.artificer/requests/${id}.validation`);
      await page
        .getByRole("complementary", { name: "Card inspector" })
        .getByRole("button", { name: "Return to current card", exact: true })
        .click();
      await rm(validationPath);
      await mkdir(validationPath);
      if (failsLayout)
        expect(await removeCardFontDeclarations(page, [400, 700])).toBeGreaterThan(0);
      await page
        .getByRole("button", { name: `Preview ${id} Card change · revision 2`, exact: true })
        .click();
      await expect(page.getByRole("alert")).toContainText("Action needs attention");
      await expect(page.locator(".workspace")).toHaveAttribute("aria-busy", "false");
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "not-run");
      await expect(
        page.getByRole("button", { name: "Accept preview", exact: true }),
      ).toBeDisabled();
      await expect(
        page.evaluate(
          (id) =>
            (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", { id, revision: 2 }),
          id,
        ),
      ).rejects.toThrow("Editor must validate and accept the rendered preview");
      expect(await readFile(savedPath, "utf8")).toBe(original);
      expect(await readFile(requestPath, "utf8")).toBe(pending);
      await rm(validationPath, { recursive: true });
      // Removing the I/O fault alone cannot restore the old proof.
      await expect(
        page.evaluate(
          (id) =>
            (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", { id, revision: 2 }),
          id,
        ),
      ).rejects.toThrow("Editor must validate and accept the rendered preview");
      await page.reload();
      await page.getByLabel("Project folder", { exact: true }).fill(app.root);
      await page.getByRole("button", { name: "Open project", exact: true }).click();
      await expect(page.getByTestId("revision")).toHaveText("Revision 2");
      await page
        .getByRole("button", { name: `Preview ${id} Card change · revision 2`, exact: true })
        .click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      expect(await readFile(savedPath, "utf8")).toBe(original);
      await page.getByRole("button", { name: "Accept preview", exact: true }).click();
      await expect(page.getByTestId("revision")).toHaveText("Revision 3");
      const saved = await app.saved();
      expect(saved.cards[0].title).toBe("Pending Focus");
      expect(saved.history).toHaveLength(2);
      expect(Object.keys(saved.acceptedCommands)).toHaveLength(2);
    } finally {
      await app.cleanup();
    }
  });
}

test("owned asset changed after rendered pass refuses acceptance", async ({ page }) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    await page.getByLabel("Rules text", { exact: true }).fill("Gain three focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const id = await page.getByTestId("review-proposal-id").innerText();
    const savedPath = join(app.root, "project.artificer.json");
    const original = await readFile(savedPath, "utf8");
    const requestPath = join(app.root, `.artificer/requests/${id}.json`);
    const pending = await readFile(requestPath, "utf8");
    const assetPath = join(app.root, "assets/grid.svg");
    const asset = await readFile(assetPath);
    await writeFile(assetPath, Buffer.concat([asset, Buffer.from("\n")]));
    await expect(
      page.evaluate(
        (id) => (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", { id, revision: 2 }),
        id,
      ),
    ).rejects.toThrow("Asset hash mismatch");
    expect(await readFile(savedPath, "utf8")).toBe(original);
    expect(await readFile(requestPath, "utf8")).toBe(pending);
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    await writeFile(assetPath, asset);
    await page
      .getByRole("complementary", { name: "Card inspector" })
      .getByRole("button", { name: "Return to current card", exact: true })
      .click();
    await page
      .getByRole("button", { name: `Preview ${id} Card change · revision 2`, exact: true })
      .click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    expect(await readFile(savedPath, "utf8")).toBe(original);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 3");
    const saved = await app.saved();
    expect(saved.history).toHaveLength(2);
    expect(Object.keys(saved.acceptedCommands)).toHaveLength(2);
  } finally {
    await page.close();
    await app.cleanup();
  }
});

for (const [property, value] of [
  ["left", "32px"],
  ["top", "193px"],
  ["width", "324px"],
  ["height", "222px"],
  ["transform", "translateX(8px)"],
  ["padding-left", "8px"],
  ["border-left", "4px solid black"],
] as const) {
  test(`body geometry rejects rendered ${property} drift`, async ({ page }) => {
    const app = await harness(page);
    try {
      await open(page, app.root);
      const savedPath = join(app.root, "project.artificer.json");
      const original = await readFile(savedPath, "utf8");
      await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
      await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      const id = await page.getByTestId("review-proposal-id").innerText();
      const requestPath = join(app.root, `.artificer/requests/${id}.json`);
      const pending = await readFile(requestPath, "utf8");
      await page
        .getByRole("complementary", { name: "Card inspector" })
        .getByRole("button", { name: "Return to current card", exact: true })
        .click();
      const css = await page.addStyleTag({
        content: `[data-testid="card-body"] { ${property}: ${value} !important; }`,
      });
      const geometry = () =>
        page.getByTestId("card-body").evaluate((el) => {
          const body = el.getBoundingClientRect(),
            frame = el.closest("article")!.getBoundingClientRect();
          const article = el.closest("article")!;
          const style = getComputedStyle(el);
          const left = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
          const top = parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
          const right = parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
          const bottom = parseFloat(style.borderBottomWidth) + parseFloat(style.paddingBottom);
          return {
            left: body.left - frame.left - article.clientLeft + left,
            top: body.top - frame.top - article.clientTop + top,
            width: body.width - left - right,
            height: body.height - top - bottom,
          };
        });
      const declared = JSON.parse(original).templates[0].body;
      const expected = {
        left: declared.x,
        top: declared.y,
        width: declared.width,
        height: declared.height,
      };
      const assertDrift = async () => {
        const actual = await geometry();
        expect(Object.values(actual).every(Number.isFinite)).toBe(true);
        expect(
          Math.max(
            ...Object.entries(expected).map(([key, value]) =>
              Math.abs(actual[key as keyof typeof actual] - value),
            ),
          ),
        ).toBeGreaterThan(0.5);
      };
      await assertDrift();
      await page
        .getByRole("button", { name: `Preview ${id} Card change · revision 1`, exact: true })
        .click();
      await assertDrift();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
      const report = (await app.tool("get_proposal", { id })).structuredContent.validation;
      expect(report.diagnostics).toContainEqual(
        expect.objectContaining({ code: "body-region", regionId: "body" }),
      );
      expect(report.diagnostics.map((d: any) => d.code)).not.toContain("font-unavailable");
      await expect(
        page.getByRole("button", { name: "Accept preview", exact: true }),
      ).toBeDisabled();
      await expect(
        page.evaluate(
          (id) =>
            (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", { id, revision: 1 }),
          id,
        ),
      ).rejects.toThrow("Editor must validate");
      expect(await readFile(savedPath, "utf8")).toBe(original);
      expect(await readFile(requestPath, "utf8")).toBe(pending);
      await css.evaluate((el) => {
        el.parentNode?.removeChild(el);
      });
      await page
        .getByRole("complementary", { name: "Card inspector" })
        .getByRole("button", { name: "Return to current card", exact: true })
        .click();
      await page
        .getByRole("button", { name: `Preview ${id} Card change · revision 1`, exact: true })
        .click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      expect(await readFile(savedPath, "utf8")).toBe(original);
      await page.getByRole("button", { name: "Accept preview", exact: true }).click();
      await expect(page.getByTestId("revision")).toHaveText("Revision 2");
      expect((await app.saved()).cards[0].body).toBe("Gain two focus.");
    } finally {
      await page.close();
      await app.cleanup();
    }
  });
}

test("body content overflow cannot hide in compensated padding", async ({ page }) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    const original = await readFile(join(app.root, "project.artificer.json"), "utf8");
    await page.addStyleTag({
      content:
        '[data-testid="card-body"] { height:250px !important; padding-bottom:40px !important; box-sizing:border-box !important; }',
    });
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const text = Array(9).fill("Gain two focus.").join("\n");
    expect(
      (
        await app.tool("propose_change", {
          id: "padding-overflow",
          expectedRevision: 1,
          cardId: "fixture-card",
          body: text,
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview padding-overflow/ }).click();
    await expect(page.getByTestId("review-proposal-id")).toHaveText("padding-overflow");
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", /pass|fail/);
    const measured = await page.getByTestId("card-body").evaluate((el) => {
      const box = el.getBoundingClientRect(),
        article = el.closest("article")!,
        frame = article.getBoundingClientRect();
      const style = getComputedStyle(el);
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        x: box.left - frame.left - article.clientLeft,
        y: box.top - frame.top - article.clientTop,
        width: box.width,
        contentHeight: box.height - parseFloat(style.paddingBottom),
        font: parseFloat(style.fontSize),
        textBottom: Math.max(...Array.from(range.getClientRects()).map((r) => r.bottom)) - box.top,
        borderHeight: box.height,
      };
    });
    expect(measured.x).toBeCloseTo(24);
    expect(measured.y).toBeCloseTo(185);
    expect(measured.width).toBeCloseTo(312);
    expect(measured.contentHeight).toBeCloseTo(210);
    expect(measured.font).toBe(18);
    expect(measured.textBottom).toBeGreaterThan(measured.contentHeight + 0.5);
    expect(measured.textBottom).toBeLessThan(measured.borderHeight - 0.5);
    const report = (await app.tool("get_proposal", { id: "padding-overflow" })).structuredContent
      .validation;
    expect(report.diagnostics.map((d: any) => d.code)).not.toContain("body-region");
    expect(report.diagnostics.map((d: any) => d.code)).not.toContain("widow");
    expect(report.status).toBe("fail");
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({ code: "overflow", regionId: "body" }),
    );
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    await expect(
      page.evaluate(() =>
        (window as any).__TAURI_INTERNALS__.invoke("accept_proposal", {
          id: "padding-overflow",
          revision: 1,
        }),
      ),
    ).rejects.toThrow("Editor must validate");
    expect(await readFile(join(app.root, "project.artificer.json"), "utf8")).toBe(original);
  } finally {
    await page.close();
    await app.cleanup();
  }
});

test("font readiness waits for delayed faces and refuses a replaced proposal", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  const seen = new Set<number>();
  await page.route(cardFontRequest, async (route) => {
    seen.add(
      Number(
        route
          .request()
          .url()
          .match(/-(400|700)-normal/)![1],
      ),
    );
    await gate;
    await route.continue();
  });
  const app = await harness(page);
  try {
    await open(page, app.root);
    const original = await app.saved();
    await expect.poll(() => [...seen].sort()).toEqual([400, 700]);
    expect(
      (
        await app.tool("propose_change", {
          id: "delayed-fonts",
          expectedRevision: 1,
          cardId: "fixture-card",
          title: "Slow Focus",
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview delayed-fonts/ }).click();
    await expect(page.getByTestId("review-proposal-id")).toHaveText("delayed-fonts");
    await expect(page.locator(".workspace")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "not-run");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(await app.saved()).toEqual(original);
    const path = join(app.root, ".artificer/requests/delayed-fonts.json");
    const pending = JSON.parse(await readFile(path, "utf8"));
    pending.title = "Replaced Focus";
    await writeFile(path, JSON.stringify(pending));
    release();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "stale");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(
      (await app.tool("get_proposal", { id: "delayed-fonts" })).structuredContent.validation.status,
    ).toBe("not-run");
    expect(await app.saved()).toEqual(original);
    expect(
      (
        await app.tool("propose_change", {
          id: "ready-fonts",
          expectedRevision: 1,
          cardId: "fixture-card",
          title: "Ready Focus",
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview ready-fonts/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0].title).toBe("Ready Focus");
  } finally {
    release();
    await app.cleanup();
  }
});

test("title authoring shares measured UI/MCP review, stale refusal and undo", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const app = await harness(page);
  try {
    await open(page, app.root);
    const original = await app.saved();
    const title = page.getByLabel("Card title", { exact: true });
    await title.fill("A deliberately oversized card title ".repeat(30));
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
    await expect(page.getByRole("main")).toContainText("Title extends outside its declared region");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    const failedId = await page.getByTestId("review-proposal-id").innerText();
    const failed = await app.tool("get_proposal", { id: failedId });
    expect(failed.structuredContent.validation.diagnostics).toContainEqual(
      expect.objectContaining({ code: "title-overflow", regionId: "title" }),
    );
    expect(await app.saved()).toEqual(original);
    expect(failed.structuredContent.validation.diagnostics).toContainEqual(
      expect.objectContaining({ code: "title-boundary", regionId: "title" }),
    );
    expect((await app.tool("get_constraints")).structuredContent.templates[0].titleRegion).toEqual(
      original.templates[0].titleRegion,
    );
    const longTitle = page.getByRole("region", { name: "After title", exact: true });
    await longTitle.focus();
    await expect(longTitle).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => longTitle.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const canvasBox = await page.getByRole("region", { name: "Card preview canvas" }).boundingBox();
    expect(canvasBox!.height).toBeGreaterThan(400);
    expect((await page.locator(".canvas-toolbar").boundingBox())!.height).toBeLessThan(120);
    await expect(page.getByTestId("validation-status")).toBeInViewport();
    await evidence(page, "title-overflow");
    expect(
      (
        await app.tool("propose_change", {
          id: "agent-title-overflow",
          expectedRevision: 1,
          cardId: "fixture-card",
          title: "X".repeat(100),
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview agent-title-overflow/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(await app.saved()).toEqual(original);

    await page
      .getByRole("complementary", { name: "Card inspector" })
      .getByRole("button", { name: "Return to current card", exact: true })
      .click();
    await title.fill("Measured Focus");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await expect(page.getByTestId("before-title")).toHaveText(original.cards[0].title);
    await expect(page.getByTestId("after-title")).toHaveText("Measured Focus");
    await page.getByRole("button", { name: "Compare cards", exact: true }).click();
    expect(
      await page
        .getByTestId("active-proof")
        .getByTestId("card-title")
        .evaluate((el) => getComputedStyle(el).fontSize),
    ).toBe("25px");
    await audit(page);
    await evidence(page, "title-comparison");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0]).toEqual({ ...original.cards[0], title: "Measured Focus" });
    await page.getByRole("button", { name: "Preview undo", exact: true }).click();
    await expect(page.getByTestId("after-title")).toHaveText(original.cards[0].title);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 3");
    expect((await app.saved()).cards).toEqual(original.cards);
    const other = await page.context().newPage();
    await app.attach(other);
    await other.getByLabel("Project folder", { exact: true }).fill(app.root);
    await other.getByRole("button", { name: "Open project", exact: true }).click();
    await expect(other.getByTestId("revision")).toHaveText("Revision 3");
    await expect(other.getByLabel("Card title", { exact: true })).toHaveValue(
      original.cards[0].title,
    );
    await other.close();
    expect(
      (
        await app.tool("propose_change", {
          id: "agent-title-stale",
          expectedRevision: 3,
          cardId: "fixture-card",
          title: "Agent Focus",
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview agent-title-stale/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const pendingPath = join(app.root, ".artificer/requests/agent-title-stale.json");
    const pending = JSON.parse(await readFile(pendingPath, "utf8"));
    pending.title = "Replacement Focus";
    await writeFile(pendingPath, JSON.stringify(pending));
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "stale");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(
      (await app.tool("get_proposal", { id: "agent-title-stale" })).structuredContent.validation
        .status,
    ).toBe("not-run");
    expect((await app.saved()).revision).toBe(3);
    await page
      .getByRole("complementary", { name: "Card inspector" })
      .getByRole("button", { name: "Return to current card", exact: true })
      .click();
    await title.fill("Human Focus");
    expect(
      (
        await app.tool("propose_change", {
          id: "agent-title",
          expectedRevision: 3,
          cardId: "fixture-card",
          title: "Agent Focus",
        })
      ).isError,
    ).toBe(false);
    await page.getByRole("button", { name: /Preview agent-title Card change/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    expect(
      (await app.tool("commit_proposal", { id: "agent-title" })).structuredContent.committed,
    ).toBe(false);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 4");
    await expect(title).toHaveValue("Human Focus");
    const saved = await app.saved();
    expect(saved.cards[0]).toEqual({ ...original.cards[0], title: "Agent Focus" });
    expect(saved.templates).toEqual(original.templates);
    expect(saved.symbols).toEqual(original.symbols);
    expect(saved.printProfile).toBeNull();
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("after-title")).toHaveText("Human Focus");
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
  } finally {
    await app.cleanup();
  }
});

test("empty titles remain empty with accessible workbench labels", async ({ page }) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    await page.getByLabel("Card title", { exact: true }).fill("");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await expect(page.getByTestId("active-proof").getByTestId("card-title")).toHaveText("");
    await audit(page);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0].title).toBe("");
    await expect(page.locator(".canvas-toolbar h2")).toHaveText("Untitled card");
    await audit(page);
  } finally {
    await app.cleanup();
  }
});

test("legacy templates retain body workflows without implicit title migration", async ({
  page,
}) => {
  const app = await harness(page, undefined, true);
  try {
    await open(page, app.root);
    await expect(page.getByLabel("Card title", { exact: true })).not.toBeEditable();
    const original = await app.saved();
    expect(
      (
        await app.tool("propose_change", {
          id: "forbidden-title",
          expectedRevision: 1,
          cardId: "fixture-card",
          title: "New title",
        })
      ).isError,
    ).toBe(true);
    const result = await app.tool("propose_change", {
      id: "legacy-body",
      expectedRevision: 1,
      cardId: "fixture-card",
      body: "Gain two focus.",
    });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).not.toHaveProperty("title");
    await page.getByRole("button", { name: /Preview legacy-body/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    const saved = await app.saved();
    expect(saved.templates).toEqual(original.templates);
    expect(saved.cards[0].title).toBe(original.cards[0].title);
    expect(
      (await app.tool("get_proposal", { id: "legacy-body" })).structuredContent.proposal
        .acceptedRevision,
    ).toBe(2);
  } finally {
    await app.cleanup();
  }
});

for (const [name, body] of [
  ["whitespace", " ".repeat(20_001)],
  ["UTF-8", "é".repeat(10_001)],
]) {
  test(`oversized ${name} undo history is rejected without saving`, async ({ page }) => {
    const app = await harness(page);
    const invalidRoot = await mkdtemp(join(tmpdir(), "artificer-invalid-history-"));
    try {
      await open(page, app.root);
      const current = await app.saved();
      await cp(resolve("../fixtures/neutral-project"), invalidRoot, { recursive: true });
      const path = join(invalidRoot, "project.artificer.json");
      const project = JSON.parse(await readFile(path, "utf8"));
      project.history = [{ cards: [{ ...project.cards[0], body }], commandId: "invalid-history" }];
      const original = JSON.stringify(project);
      await writeFile(path, original);
      const child = spawn(resolve("src-tauri/target/debug/app"), [
        "--mcp",
        "--project",
        invalidRoot,
      ]);
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (data) => (stdout += data));
      child.stderr.on("data", (data) => (stderr += data));
      const code = await new Promise<number | null>((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr.trim()).toBe("Invalid single-card undo history");
      await page.getByRole("button", { name: "Change project", exact: true }).click();
      await page.getByLabel("Project folder", { exact: true }).fill(invalidRoot);
      await page.getByRole("button", { name: "Open project", exact: true }).click();
      await expect(page.getByRole("alert")).toContainText("Invalid single-card undo history");
      await expect(page.getByTestId("revision")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toHaveCount(
        0,
      );
      expect(await readFile(path, "utf8")).toBe(original);
      expect(await app.saved()).toEqual(current);
    } finally {
      await app.cleanup();
      await rm(invalidRoot, { recursive: true, force: true });
    }
  });
}

test("undo of a body at the byte limit remains renderable and reopenable", async ({ page }) => {
  const body = " ".repeat(20_000);
  const app = await harness(page, body);
  try {
    await open(page, app.root);
    const result = await app.tool("propose_undo", { id: "boundary-undo", expectedRevision: 1 });
    expect(result.isError).toBe(false);
    await page.getByRole("button", { name: /Preview boundary-undo/ }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const report = await app.tool("get_proposal", { id: "boundary-undo" });
    expect(report.structuredContent.validation.lineCount).toBe(0);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0].body).toBe(body);
    // Start fresh Rust sessions: in-memory acceptance alone cannot prove reopenability.
    const other = await page.context().newPage();
    await app.attach(other);
    await other.getByLabel("Project folder", { exact: true }).fill(app.root);
    await other.getByRole("button", { name: "Open project", exact: true }).click();
    await expect(other.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0].body).toBe(body);
    await other.close();
  } finally {
    await app.cleanup();
  }
});

test("keyboard regions preserve boundaries, editing and acceptance focus", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 1000 });
  const app = await harness(page);
  try {
    await open(page, app.root);
    const original = await app.saved();
    await page.getByLabel("Rules text", { exact: true }).fill("Dense review text ".repeat(100));
    await page.getByRole("button", { name: "Preview editor change", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Review change", exact: true })).toBeFocused();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
    const rules = page.getByRole("region", { name: "After rules text" });
    await rules.focus();
    const top = () => rules.evaluate((el) => el.scrollTop);
    const bottom = () => rules.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(await bottom()).toBeGreaterThan(0);
    await page.keyboard.press("ArrowDown");
    await expect.poll(top).toBeGreaterThan(0);
    await page.keyboard.press("ArrowUp");
    await expect.poll(top).toBe(0);
    await page.keyboard.press("PageDown");
    await expect.poll(top).toBeGreaterThan(40);
    await page.keyboard.press("PageUp");
    await expect.poll(top).toBe(0);
    await page.keyboard.press("End");
    await expect.poll(top).toBe(await bottom());
    await page.keyboard.press("Home");
    await expect.poll(top).toBe(0);
    await expect(rules).toBeFocused();

    // Observe cancellation after the app handler; emitted keys alone are insufficient.
    await page.evaluate(() => {
      (window as any).regionKeys = [];
      window.addEventListener("keydown", (event) => {
        (window as any).regionKeys.push({ key: event.key, prevented: event.defaultPrevented });
      });
    });
    await page.keyboard.press("ArrowUp");
    expect(await page.evaluate(() => (window as any).regionKeys.at(-1))).toEqual({
      key: "ArrowUp",
      prevented: false,
    });
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowDown");
    expect(await page.evaluate(() => (window as any).regionKeys.at(-1))).toEqual({
      key: "ArrowDown",
      prevented: false,
    });
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    expect(await page.evaluate(() => (window as any).regionKeys.at(-1))).toEqual({
      key: "ArrowDown",
      prevented: true,
    });

    // Synthetic events isolate modifier handling from browser shortcuts/default scrolling.
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      const result = await rules.evaluate((el, modifier) => {
        const before = el.scrollTop;
        const event = new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
          [modifier]: true,
        });
        el.dispatchEvent(event);
        return { before, after: el.scrollTop, prevented: event.defaultPrevented };
      }, modifier);
      expect(result.after).toBe(result.before);
      expect(result.prevented).toBe(false);
    }

    await page.getByRole("button", { name: "Compare cards", exact: true }).click();
    const canvas = page.getByRole("region", { name: "Card preview canvas" });
    await canvas.focus();
    const left = () => canvas.evaluate((el) => el.scrollLeft);
    const right = () => canvas.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(await right()).toBeGreaterThan(0);
    expect(await canvas.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await page.keyboard.press("ArrowRight");
    await expect.poll(left).toBeGreaterThan(0);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(left).toBe(0);
    await page.keyboard.press("End");
    await expect.poll(left).toBe(await right());
    await page.keyboard.press("Home");
    await expect.poll(left).toBe(0);
    await expect(canvas).toBeFocused();

    // A controlled descendant fixture guards bubbling without adding an editable card UI.
    await page.keyboard.press("ArrowRight");
    await expect.poll(left).toBeGreaterThan(0);
    expect(await left()).toBeLessThan(await right());
    await canvas.evaluate((el) => {
      const input = document.createElement("textarea");
      input.id = "keyboard-descendant-fixture";
      input.value = "editable child";
      el.append(input);
      input.focus();
      input.setSelectionRange(5, 5);
    });
    const child = page.locator("#keyboard-descendant-fixture");
    const beforeChild = await left();
    expect(beforeChild).toBeGreaterThan(0);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => child.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(4);
    expect(await left()).toBe(beforeChild);
    expect(await page.evaluate(() => (window as any).regionKeys.at(-1).prevented)).toBe(false);
    await child.evaluate((el) => el.remove());
    expect(await app.saved()).toEqual(original);

    await page.getByRole("button", { name: "Return to current card", exact: true }).click();
    const body = page.getByLabel("Rules text", { exact: true });
    await body.fill("Gain two focus.");
    await body.focus();
    await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => body.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(4);
    await page.getByRole("button", { name: "Preview editor change", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Review change", exact: true })).toBeFocused();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    await expect(page.locator(".canvas-toolbar h2")).toBeFocused();
    expect((await app.saved()).cards[0].body).toBe("Gain two focus.");
    await page.keyboard.press("Tab");
    await expect(canvas).toBeFocused();
  } finally {
    await app.cleanup();
  }
});

test("workbench supports measured editor review, keyboard comparison, explicit acceptance and undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1120, height: 820 });
  const app = await harness(page);
  try {
    await audit(page);
    await evidence(page, "empty-workbench");
    await open(page, app.root);
    const context = await page
      .getByRole("complementary", { name: "Project and proposals" })
      .boundingBox();
    const main = await page.getByRole("main").boundingBox();
    const inspector = await page
      .getByRole("complementary", { name: "Card inspector" })
      .boundingBox();
    expect(context!.x).toBeLessThan(main!.x);
    expect(main!.x).toBeLessThan(inspector!.x);
    await audit(page);
    await evidence(page, "card-workbench");
    const original = await app.saved();
    await page.getByLabel("Rules text", { exact: true }).fill("Dense review text ".repeat(100));
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(await app.saved()).toEqual(original);
    const longRules = page.getByRole("region", { name: "After rules text" });
    await longRules.focus();
    await expect(longRules).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => longRules.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await audit(page);
    await evidence(page, "layout-failure");
    await page.getByRole("button", { name: "Return to current card", exact: true }).click();
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByLabel("Art variant", { exact: true }).selectOption("alternate");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await expect(page.getByRole("heading", { name: "Review change", exact: true })).toBeFocused();
    await expect(page.getByTestId("before-rules")).toHaveText(original.cards[0].body);
    await expect(page.getByTestId("after-rules")).toHaveText("Gain two focus.");
    const selectedId = await page.getByTestId("review-proposal-id").innerText();
    await expect(
      page
        .getByRole("complementary", { name: "Project and proposals" })
        .getByRole("button", { pressed: true }),
    ).toContainText(selectedId);
    await expect(page.getByTestId("change-diff")).toContainText(/standard\s*→\s*alternate/);
    expect(await app.saved()).toEqual(original);
    await page.getByRole("button", { name: "Compare cards", exact: true }).click();
    await expect(page.getByTestId("current-proof")).toBeVisible();
    const canvas = page.getByRole("region", { name: "Card preview canvas" });
    await canvas.focus();
    await expect(canvas).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => canvas.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await canvas.evaluate((el) => {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    });
    await audit(page);
    await evidence(page, "proposal-comparison");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    const accepted = await app.saved();
    expect(accepted.cards[0].body).toBe("Gain two focus.");
    expect(accepted.cards[0].variantId).toBe("alternate");
    expect(accepted.symbols).toEqual(original.symbols);
    expect(accepted.printProfile).toBeNull();
    await page.getByRole("button", { name: "Preview undo", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Review undo", exact: true })).toBeVisible();
    await expect(page.getByTestId("before-rules")).toHaveText("Gain two focus.");
    await expect(page.getByTestId("after-rules")).toHaveText(original.cards[0].body);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 3");
    expect((await app.saved()).cards).toEqual(original.cards);
    await page.setViewportSize({ width: 760, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await audit(page);
    await evidence(page, "narrow-workbench");
  } finally {
    await app.cleanup();
  }
});

test("another editor's accepted change invalidates a pass and preserves the local draft", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const app = await harness(page);
  const other = await context.newPage();
  try {
    await open(page, app.root);
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await app.attach(other);
    await open(other, app.root);
    await other.getByLabel("Rules text", { exact: true }).fill("Keep three focus.");
    await other.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(other.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await other.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(other.getByTestId("revision")).toHaveText("Revision 2");
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "stale");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("Preview is stale");
    expect((await app.saved()).cards[0].body).toBe("Keep three focus.");
    await audit(page);
    await evidence(page, "stale-proposal");
    await page.getByRole("button", { name: "Edit card", exact: true }).click();
    await expect(page.getByLabel("Rules text", { exact: true })).toHaveValue("Gain two focus.");
    await page.getByRole("button", { name: "Return to current card", exact: true }).click();
    await expect(page.getByTestId("active-proof").getByTestId("card-body")).toHaveText(
      "Keep three focus.",
    );
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("before-rules")).toHaveText("Keep three focus.");
    await expect(page.getByTestId("after-rules")).toHaveText("Gain two focus.");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 3");
    expect((await app.saved()).cards[0].body).toBe("Gain two focus.");
  } finally {
    await other.close();
    await app.cleanup();
  }
});

test("replaced MCP proposal loses visible validation and failed open clears the workspace", async ({
  page,
}) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    const original = await app.saved();
    await app.tool("propose_change", {
      id: "agent-focus",
      expectedRevision: 1,
      cardId: "fixture-card",
      body: "Gain two focus.",
    });
    await page.getByRole("button", { name: "Preview agent-focus" }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    const request = join(app.root, ".artificer/requests/agent-focus.json");
    const changed = JSON.parse(await readFile(request, "utf8"));
    changed.body = "Changed after measurement.";
    await writeFile(request, JSON.stringify(changed));
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "stale");
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    expect(await app.saved()).toEqual(original);
    await page.getByRole("button", { name: "Change project", exact: true }).click();
    await page.getByLabel("Project folder", { exact: true }).fill(join(app.root, "missing-folder"));
    await page.getByRole("button", { name: "Open project", exact: true }).click();
    await expect(page.getByTestId("active-proof")).toHaveCount(0);
    await expect(page.getByTestId("revision")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("Action needs attention");
    expect(await app.saved()).toEqual(original);
    await audit(page);
  } finally {
    await app.cleanup();
  }
});

test("accepting an independent agent change retains a dirty human body and art draft", async ({
  page,
}) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    await page.getByLabel("Rules text", { exact: true }).fill("Keep four focus.");
    await page.getByLabel("Art variant", { exact: true }).selectOption("alternate");
    await app.tool("propose_change", {
      id: "agent-review",
      expectedRevision: 1,
      cardId: "fixture-card",
      body: "Gain two focus.",
    });
    await page.getByRole("button", { name: "Preview agent-review" }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 2");
    expect((await app.saved()).cards[0].body).toBe("Gain two focus.");
    expect((await app.saved()).cards[0].variantId).toBe("standard");
    await expect(page.getByLabel("Rules text", { exact: true })).toHaveValue("Keep four focus.");
    await expect(page.getByLabel("Art variant", { exact: true })).toHaveValue("alternate");
    await expect(page.getByRole("status")).toContainText("unsubmitted draft is retained");
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("before-rules")).toHaveText("Gain two focus.");
    await expect(page.getByTestId("after-rules")).toHaveText("Keep four focus.");
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("revision")).toHaveText("Revision 3");
    expect((await app.saved()).cards[0].body).toBe("Keep four focus.");
    expect((await app.saved()).cards[0].variantId).toBe("alternate");
  } finally {
    await app.cleanup();
  }
});

test("refinement keeps a narrow text-spaced workbench contained", async ({ page }) => {
  const app = await harness(page);
  try {
    await page.setViewportSize({ width: 320, height: 1000 });
    await open(page, app.root);
    const body = page.getByTestId("card-body");
    const geometry = () =>
      body.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const card = el.closest("article")!.getBoundingClientRect();
        return {
          x: box.x - card.x,
          y: box.y - card.y,
          width: box.width,
          height: box.height,
          font: getComputedStyle(el).fontSize,
        };
      });
    const before = await geometry();
    await page.addStyleTag({
      content: `
      :is(.app-header, .context, .canvas-toolbar, .diagnostics, .inspector),
      :is(.app-header, .context, .canvas-toolbar, .diagnostics, .inspector) * {
        line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important;
      }
      p { margin-bottom: 2em !important; }
    `,
    });
    const layout = await page.evaluate(() => {
      const header = document.querySelector(".app-header")!.getBoundingClientRect();
      const boxes = [".brand", ".header-state"].map((selector) =>
        document.querySelector(selector)!.getBoundingClientRect(),
      );
      return {
        width: document.documentElement.scrollWidth,
        viewport: innerWidth,
        contained: boxes.every(
          (box) =>
            box.left >= header.left &&
            box.right <= header.right &&
            box.top >= header.top &&
            box.bottom <= header.bottom,
        ),
        separate: boxes[0].right <= boxes[1].left || boxes[0].bottom <= boxes[1].top,
      };
    });
    expect(layout.width).toBeLessThanOrEqual(layout.viewport);
    expect(layout.contained).toBe(true);
    expect(layout.separate).toBe(true);
    expect(await geometry()).toEqual(before);
    await expect(
      page.getByRole("heading", { name: "Recent acceptance", exact: true }),
    ).toBeVisible();
    await evidence(page, "refinement-narrow-text-spacing");
  } finally {
    await app.cleanup();
  }
});

test("refinement distinguishes unsubmitted drafts from saved cards and accepted history", async ({
  page,
}) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    await expect(page.getByTestId("draft-state")).toHaveText("Matches saved card");
    const original = await app.saved();
    await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
    await expect(page.getByTestId("draft-state")).toHaveText("Unsubmitted draft");
    expect(await app.saved()).toEqual(original);
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
    expect(await app.saved()).toEqual(original);
    await page.getByRole("button", { name: "Accept preview", exact: true }).click();
    await expect(page.getByTestId("draft-state")).toHaveText("Matches saved card");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("heading", { name: "Recent acceptance", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".history-item")).toHaveCount(1);
    await evidence(page, "refinement-accepted-narrow");
  } finally {
    await app.cleanup();
  }
});

test("refinement makes overflowing layout diagnostics keyboard accessible", async ({ page }) => {
  const app = await harness(page);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, app.root);
    await page
      .getByLabel("Card title", { exact: true })
      .fill("An intentionally overflowing title ".repeat(30));
    await page.getByLabel("Rules text", { exact: true }).fill("Gain one focus. ".repeat(300));
    await page.getByRole("button", { name: "Preview editor change", exact: true }).click();
    await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "fail");
    const diagnostics = page.getByRole("region", { name: "Layout checks", exact: true });
    await diagnostics.focus();
    await expect(diagnostics).toBeFocused();
    expect(await diagnostics.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await diagnostics.press("End");
    await expect.poll(() => diagnostics.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "Accept preview", exact: true })).toBeDisabled();
    await audit(page);
  } finally {
    await app.cleanup();
  }
});

test("refinement gives enabled form controls visible boundaries", async ({ page }) => {
  const app = await harness(page);
  try {
    await open(page, app.root);
    const ratios = await page.getByLabel("Rules text", { exact: true }).evaluate((el) => {
      const style = getComputedStyle(el);
      const luminance = (color: string) => {
        const channels = color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
          .map((c) => c / 255)
          .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const contrast = (a: string, b: string) => {
        const x = luminance(a),
          y = luminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      };
      return {
        boundary: contrast(style.borderTopColor, style.backgroundColor),
        text: contrast(style.color, style.backgroundColor),
      };
    });
    expect(ratios.boundary).toBeGreaterThanOrEqual(3);
    expect(ratios.text).toBeGreaterThanOrEqual(4.5);
  } finally {
    await app.cleanup();
  }
});

test("refinement explains desktop project capability before a browser bridge error", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByText("Project editing is available in the desktop app.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Open project", exact: true })).toBeDisabled();
  const inspectorLink = page.getByRole("link", {
    name: "Explore the read-only inspector",
    exact: true,
  });
  await expect(inspectorLink).toHaveAttribute("href", "/inspector");
  await expect(inspectorLink).toHaveCSS("text-decoration-line", "underline");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test.describe("coarse pointer refinement", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test("refinement keeps primary actions and editor fields comfortable on touch", async ({
    page,
  }) => {
    const app = await harness(page);
    try {
      await open(page, app.root);
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
      const action = page.getByRole("button", { name: "Preview editor change", exact: true });
      expect(
        await action.evaluate((el) => el.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44);
      for (const label of ["Card title", "Rules text", "Art variant"]) {
        const size = await page.getByLabel(label, { exact: true }).evaluate((el) => ({
          font: parseFloat(getComputedStyle(el).fontSize),
          height: el.getBoundingClientRect().height,
        }));
        expect(size.font, `${label} text size`).toBeGreaterThanOrEqual(16);
        expect(size.height, `${label} target height`).toBeGreaterThanOrEqual(44);
      }
      await page.getByLabel("Rules text", { exact: true }).fill("Gain two focus.");
      await action.click();
      await expect(page.getByTestId("validation-status")).toHaveAttribute("data-status", "pass");
      const accept = page.getByRole("button", { name: "Accept preview", exact: true });
      expect(
        await accept.evaluate((el) => el.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44);
      await evidence(page, "refinement-coarse-pointer");
    } finally {
      await app.cleanup();
    }
  });
});
