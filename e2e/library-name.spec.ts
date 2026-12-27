/**
 * FR-1198: Fieldwork and the Audit log name their library on every request (the header `x-ao-library`). The page is
 * of another origin than the service, so the browser first asks the service whether that header may be sent: here the
 * real browser, the real preflight and the real service. Then the service is given another library to hold open, and
 * a request of the page that has not heard of it is refused before anything of the other library is read.
 * Synthetic data only.
 */
import { join } from "node:path";
import { APP_ORIGIN, expect, gotoWhenQuiet, libraryWithProject, test } from "./fixtures.js";

test("Fieldwork and the Audit log name their library through the real preflight; after the service opened another library a named request is refused and the page follows", async ({ page, app }) => {
  const { projectId } = await libraryWithProject(app, page, { library: "Quay library", project: "Quay interviews" });
  const libraryId = (await app.api<{ current?: { libraryId?: string } }>("GET", "/libraries")).body.current?.libraryId;
  expect(libraryId, "the open library's id").toBeTruthy();

  /** The page's requests of the open library, with the library each named and the status of its answer. */
  const sent: Array<{ method: string; path: string; library: string | undefined; status: number }> = [];
  page.on("response", (res) => {
    const req = res.request();
    const at = new URL(req.url());
    if (at.origin !== app.baseUrl || req.method() === "OPTIONS") return;
    sent.push({ method: req.method(), path: at.pathname, library: req.headers()["x-ao-library"], status: res.status() });
  });
  const of = (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path);

  // Fieldwork: its reads and a change name the library, and are answered.
  await gotoWhenQuiet(page, `${APP_ORIGIN}/fieldwork?project=${encodeURIComponent(projectId)}`);
  await expect(page.getByRole("heading", { level: 1, name: "Fieldwork" })).toBeVisible();
  await page.getByRole("button", { name: "Add participant" }).click();
  await expect(page.getByText("P-001").first()).toBeVisible();
  await expect.poll(() => of("POST", `/projects/${projectId}/participants`)).toEqual([{ method: "POST", path: `/projects/${projectId}/participants`, library: libraryId, status: 200 }]);
  await expect.poll(() => of("GET", `/projects/${projectId}/participants`).at(-1)).toMatchObject({ library: libraryId, status: 200 });
  expect((await app.api<{ participants: unknown[] }>("GET", `/projects/${projectId}/participants`)).body.participants).toHaveLength(1);

  // The Audit log (it follows no event stream), reached by the page's own link: its reads name the library too. (A page
  // loaded afresh at that address makes its first reads before the list of projects has answered, so unnamed.)
  await page.getByRole("navigation", { name: "Governance and library" }).getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("table", { name: "Audit events" })).toBeVisible();
  await page.getByRole("button", { name: "Verify the library's audit log" }).click();
  await expect.poll(() => of("GET", "/libraries/audit/verify")).toEqual([{ method: "GET", path: "/libraries/audit/verify", library: libraryId, status: 200 }]);
  await expect.poll(() => of("GET", `/projects/${projectId}/audit`).at(-1)).toMatchObject({ library: libraryId, status: 200 });
  await expect(page.getByRole("alert")).toHaveCount(0);

  // Another library is opened in the service; this page hears nothing of it.
  const other = await app.api<{ libraryId: string }>("POST", "/libraries", { path: join(app.librariesDir, "Other quay library"), name: "Other quay library" });
  expect(other.status, JSON.stringify(other.body)).toBe(200);
  expect(other.body.libraryId).not.toBe(libraryId);
  await page.getByRole("button", { name: "Verify integrity" }).click();
  // The check was made for the first library and is refused; the page reads the list again, from the library open now,
  // which does not hold this project.
  await expect.poll(() => of("GET", `/projects/${projectId}/audit/verify`)).toEqual([{ method: "GET", path: `/projects/${projectId}/audit/verify`, library: libraryId, status: 409 }]);
  await expect(page.getByText("The project named in the address is not in this library. Choose a project from the list.")).toBeVisible();
  await expect(page.getByRole("table", { name: "Audit events" })).toHaveCount(0);
});
