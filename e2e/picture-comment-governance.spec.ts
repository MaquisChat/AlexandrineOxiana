import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { OPEN_RULES, expect, libraryWithProject, test } from "./fixtures.js";

const LABEL = "Comments on Instagram picture posts, fetched with your browser's sign-in";
const NOTICE = "Instaloader uses your signed-in account to request comments and replies. This can make many requests. Instagram may limit or suspend your account. Comments can include people's names and other personal information.";
const TITLE = "Turning on comments on Instagram picture posts for this project";
const REASON = "Study the replies to the estuary photographs";
const APPROVER = "Mira Vale";

test("picture comments need a separate approval that survives a stricter rule until switched off", async ({ page, app }) => {
  const { libraryPath, projectFolder, projectId } = await libraryWithProject(app, page, {
    library: "Estuary library",
    project: "Shoreline photographs",
    governanceYaml: OPEN_RULES,
  });
  const path = `/projects/${projectId}/governance`;
  const governance = page.getByRole("link", { name: "Governance and records" });
  const comments = page.getByRole("checkbox", { name: LABEL, exact: true });
  const protocol = page.getByRole("checkbox", { name: "A protocol record is required before capture", exact: true });
  const dialog = page.getByRole("dialog", { name: TITLE, exact: true });
  const save = page.getByRole("button", { name: "Save changes", exact: true });

  async function readRules(approved: boolean) {
    const { status, body } = await app.api<{ yaml: string; pictureCommentsApproved: boolean }>("GET", path);
    expect(status).toBe(200);
    expect(body.pictureCommentsApproved).toBe(approved);
    expect(body.yaml).toBe(await readFile(join(libraryPath, projectFolder, "governance.yaml"), "utf8"));
    expect(JSON.stringify(body)).not.toContain(REASON);
    expect(JSON.stringify(body)).not.toContain(APPROVER);
    expect(body).not.toHaveProperty("pictureComments");
    expect(body).not.toHaveProperty("reason");
    expect(body).not.toHaveProperty("by");
    if (approved) expect(body.yaml).toContain("instagramPictureComments: true");
    else expect(body.yaml).not.toContain("instagramPictureComments");
    return body.yaml;
  }

  async function saveAndReopen(approved: boolean) {
    await save.click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Back to library" }).click();
    await expect(page.getByRole("searchbox", { name: "Search sources" })).toBeVisible();
    await governance.click();
    await expect(comments).toBeChecked({ checked: approved });
    return readRules(approved);
  }

  await test.step("the switch starts off and cancelling leaves the rules untouched", async () => {
    await governance.click();
    await expect(comments).toBeVisible();
    await expect(comments).not.toBeChecked();
    await expect(page.getByText(NOTICE, { exact: true })).toBeVisible();
    await expect(comments).toHaveAccessibleDescription(NOTICE);
    await comments.click();
    await expect(dialog.getByRole("heading", { name: TITLE, exact: true })).toBeVisible();
    await expect(dialog.getByText(NOTICE, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(comments).not.toBeChecked();
    await expect(save).toBeDisabled();
    expect(await readRules(false)).toBe(OPEN_RULES);
  });

  await test.step("recording both fields prepares approval and only Save changes commits it", async () => {
    await comments.click();
    const record = dialog.getByRole("button", { name: "Record reason", exact: true });
    await expect(record).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Reason", exact: true }).fill(REASON);
    await expect(record).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Approved by", exact: true }).fill(APPROVER);
    await record.click();
    await expect(comments).toBeChecked();
    expect(await readRules(false)).toBe(OPEN_RULES);
    await saveAndReopen(true);
  });

  await test.step("an unrelated change carries the approval to the new rules", async () => {
    await protocol.check();
    expect(await saveAndReopen(true)).toContain("requireBeforeCapture: true");
    await expect(protocol).toBeChecked();
  });

  await test.step("switching off removes the setting and preserves the other rule", async () => {
    await comments.uncheck();
    expect(await saveAndReopen(false)).toContain("requireBeforeCapture: true");
    await expect(protocol).toBeChecked();
  });
});
