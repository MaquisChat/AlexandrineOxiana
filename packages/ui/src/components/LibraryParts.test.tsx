import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { COLLECTIONS, PROJECTS, SOURCES, TAGS } from "../test/service";
import { CollectionTree } from "./CollectionTree";
import { JobsIndicator } from "./JobsIndicator";
import { ProjectNav } from "./ProjectNav";
import { SourceTable } from "./SourceTable";
import { TagList } from "./TagList";

describe("ProjectNav", () => {
  it("marks the current project and selects another", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<ProjectNav projects={PROJECTS.projects} profiles={{ p1: ["irb"] }} selectedId="p1" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: /Dissertation/ }).getAttribute("aria-current")).toBe("true");
    await user.click(screen.getByRole("button", { name: /Clinic interviews/ }));
    expect(onSelect).toHaveBeenCalledWith("p2");
  });
});

describe("CollectionTree", () => {
  it("arrow keys move between items and Enter selects", async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<CollectionTree collections={COLLECTIONS.collections} selectedId={undefined} onSelect={onSelect} />);
    const all = screen.getByRole("treeitem", { name: "All sources" });
    all.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Chapter 1" }));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("c2");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Chapter 2" }));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(all);
  });
});

describe("CollectionTree expand, collapse, rename, delete", () => {
  it("an open rename closes when another collection is selected, so it never renames the wrong one (41b1 M2)", async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<CollectionTree collections={COLLECTIONS.collections} selectedId="c1" onSelect={vi.fn()} onRename={onRename} />);
    await user.click(screen.getByRole("button", { name: "Rename collection Chapter 1" }));
    expect(screen.getByLabelText("New name for Chapter 1")).toBeTruthy();
    rerender(<CollectionTree collections={COLLECTIONS.collections} selectedId="c4" onSelect={vi.fn()} onRename={onRename} />);
    expect(screen.queryByLabelText(/New name for/)).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("parents carry aria-expanded; Left collapses (hiding children) and Right expands", async () => {
    const user = userEvent.setup();
    render(<CollectionTree collections={COLLECTIONS.collections} selectedId={undefined} onSelect={vi.fn()} />);
    const ch1 = screen.getByRole("treeitem", { name: "Chapter 1" });
    expect(ch1.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "Chapter 2" }).hasAttribute("aria-expanded")).toBe(false);
    ch1.focus();
    await user.keyboard("{ArrowLeft}");
    expect(ch1.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "Interviews" })).toBeNull();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Chapter 2" }));
    await user.keyboard("{ArrowUp}{ArrowRight}");
    expect(ch1.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Interviews" }));
    // Interviews has a child: the first Left collapses it, the second moves to its parent
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("treeitem", { name: "Interviews" }).getAttribute("aria-expanded")).toBe("false");
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(ch1);
  });

  it("a mouse click on a parent's twisty collapses and expands it without selecting it (FR-162)", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<CollectionTree collections={COLLECTIONS.collections} selectedId={undefined} onSelect={onSelect} />);
    const ch1 = screen.getByRole("treeitem", { name: "Chapter 1" });
    const twisty = ch1.querySelector(".ao-tree__twisty") as HTMLElement;
    await user.click(twisty);
    expect(ch1.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "Interviews" })).toBeNull();
    await user.click(twisty);
    expect(ch1.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "Interviews" })).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  // R468 (M7): WCAG 2.2's 24 by 24 CSS pixel target. jsdom does no layout, so the stylesheet is read:
  // the twisty keeps its 1em box (the row does not move) and an absolutely placed ::before, centred
  // on it, gives the clickable area its size (a click on it is a click on the twisty).
  it("the twisty's clickable area is at least 24 by 24 CSS pixels, and its own box is unchanged (FR-162, R468)", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "library.css"), "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      expect(at).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    const own = rule(".ao-tree__twisty");
    expect(own).toMatch(/width: 1em;/);
    expect(own).toMatch(/position: relative;/);
    const area = rule(".ao-tree__twisty::before");
    expect(area).toMatch(/position: absolute;/);
    expect(area).toMatch(/content: "";/);
    expect(area).toMatch(/inline-size: 24px;/);
    expect(area).toMatch(/block-size: 24px;/);
  });

  it("the selected collection can be renamed and deleted (with a confirmation); read-only turns both off", async () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<CollectionTree collections={COLLECTIONS.collections} selectedId="c4" onSelect={vi.fn()} onRename={onRename} onDelete={onDelete} />);
    await user.click(screen.getByRole("button", { name: "Rename collection Chapter 2" }));
    const field = screen.getByLabelText("New name for Chapter 2");
    await user.clear(field);
    await user.type(field, "Chapter Two{Enter}");
    expect(onRename).toHaveBeenCalledWith("c4", "Chapter Two");
    await user.click(screen.getByRole("button", { name: "Delete collection Chapter 2" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledWith("c4");
    rerender(<CollectionTree collections={COLLECTIONS.collections} selectedId="c4" onSelect={vi.fn()} onRename={onRename} onDelete={onDelete} readOnly />);
    expect((screen.getByRole("button", { name: "Rename collection Chapter 2" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Delete collection Chapter 2" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("TagList", () => {
  it("a tag's own colour is shown as a swatch only when it is a valid #rrggbb", () => {
    render(
      <TagList
        tags={[
          { id: "a", scope: "p1", name: "red tag", color: "#aa0000" },
          { id: "b", scope: "p1", name: "bad colour", color: "red; background: url(x)" },
        ]}
        workspaceTags={[]}
        onSelect={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onRenameWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreate={vi.fn()}
      />,
    );
    const swatches = screen.getAllByTestId("code-swatch");
    expect(swatches).toHaveLength(1);
    expect(swatches[0]!.textContent).toContain("red tag");
  });

  it("project tags can be renamed and deleted", async () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();
    render(<TagList tags={TAGS.tags} workspaceTags={TAGS.workspaceTags} onSelect={vi.fn()} onRename={onRename} onDelete={onDelete} onRenameWorkspace={vi.fn()} onDeleteWorkspace={vi.fn()} onCreate={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Rename tag to read" }));
    const field = screen.getByLabelText("New name for to read");
    await user.clear(field);
    await user.type(field, "reading{Enter}");
    expect(onRename).toHaveBeenCalledWith("t1", "reading");
    await user.click(screen.getByRole("button", { name: "Delete tag to read" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledWith("t1");
  });

  it("workspace tags can be renamed and deleted too (R118), with a confirmation that names every project", async () => {
    const onRenameWorkspace = vi.fn();
    const onDeleteWorkspace = vi.fn();
    const user = userEvent.setup();
    render(
      <TagList tags={TAGS.tags} workspaceTags={TAGS.workspaceTags} onSelect={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onRenameWorkspace={onRenameWorkspace} onDeleteWorkspace={onDeleteWorkspace} onCreate={vi.fn()} />,
    );
    expect(screen.queryByText(/not available yet/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Rename workspace tag methods" }));
    const field = screen.getByLabelText("New name for methods");
    await user.clear(field);
    await user.type(field, "method{Enter}");
    // A workspace tag's rename reaches every project, so it is confirmed first (FR-165), in a dialog (R468).
    expect(onRenameWorkspace).not.toHaveBeenCalled();
    const ask = screen.getByRole("dialog", { name: "Rename the workspace tag methods to method?" });
    expect(ask.textContent).toMatch(/every project/);
    // The explanation is tied to the dialog, so a screen reader reads why the question is asked (FR-165, N1).
    const describedBy = ask.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe("A workspace tag is shared by every project, so it is renamed in every project.");
    await user.click(within(ask).getByRole("button", { name: "Rename" }));
    expect(onRenameWorkspace).toHaveBeenCalledWith("w1", "method");
    await user.click(screen.getByRole("button", { name: "Delete workspace tag methods" }));
    const confirm = screen.getByRole("group", { name: "Delete workspace tag methods?" });
    expect(confirm.textContent).toMatch(/every project/);
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    expect(onDeleteWorkspace).toHaveBeenCalledWith("w1");
  });

  it("cancelling a workspace tag's rename confirmation renames nothing (FR-165)", async () => {
    const onRenameWorkspace = vi.fn();
    const user = userEvent.setup();
    render(<TagList tags={TAGS.tags} workspaceTags={TAGS.workspaceTags} onSelect={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onRenameWorkspace={onRenameWorkspace} onDeleteWorkspace={vi.fn()} onCreate={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Rename workspace tag methods" }));
    const field = screen.getByLabelText("New name for methods");
    await user.clear(field);
    await user.type(field, "method{Enter}");
    await user.click(within(screen.getByRole("dialog", { name: "Rename the workspace tag methods to method?" })).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onRenameWorkspace).not.toHaveBeenCalled();
  });

  // R468 (I1): the rename's confirmation is one of the app's dialogs — focus goes in (to its heading,
  // so the Enter that opened it, held or pressed again, confirms nothing: R376 c), Escape and Cancel
  // close it, and afterwards focus is on the tag's Rename button (the name field is closed by then).
  describe("the workspace tag rename confirmation's focus (FR-165, R468)", () => {
    const open = async () => {
      const onRenameWorkspace = vi.fn();
      const user = userEvent.setup();
      render(<TagList tags={TAGS.tags} workspaceTags={TAGS.workspaceTags} onSelect={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onRenameWorkspace={onRenameWorkspace} onDeleteWorkspace={vi.fn()} onCreate={vi.fn()} />);
      await user.click(screen.getByRole("button", { name: "Rename workspace tag methods" }));
      const field = screen.getByLabelText("New name for methods");
      await user.clear(field);
      await user.type(field, "method{Enter}");
      const dialog = screen.getByRole("dialog", { name: "Rename the workspace tag methods to method?" });
      return { user, onRenameWorkspace, dialog };
    };
    const renameButton = () => screen.getByRole("button", { name: "Rename workspace tag methods" });

    it("focus goes to the dialog's heading, and the Enter that opened it, pressed again, confirms nothing", async () => {
      const { user, onRenameWorkspace, dialog } = await open();
      expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Rename the workspace tag methods to method?" }));
      await user.keyboard("{Enter}{Enter}");
      expect(onRenameWorkspace).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBe(dialog);
    });

    it("Tab then Enter confirms once, and focus is back on the tag's Rename button", async () => {
      const { user, onRenameWorkspace, dialog } = await open();
      await user.tab();
      expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Rename" }));
      await user.keyboard("{Enter}");
      expect(onRenameWorkspace).toHaveBeenCalledTimes(1);
      expect(onRenameWorkspace).toHaveBeenCalledWith("w1", "method");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(renameButton());
    });

    it("Escape closes it as Cancel does, and focus is back on the tag's Rename button", async () => {
      const { user, onRenameWorkspace } = await open();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(onRenameWorkspace).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(renameButton());
    });

    it("Cancel closes it, and focus is back on the tag's Rename button", async () => {
      const { user, onRenameWorkspace, dialog } = await open();
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(onRenameWorkspace).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(renameButton());
    });
  });

  it("workspace tag buttons are off while read-only", () => {
    render(<TagList tags={[]} workspaceTags={TAGS.workspaceTags} readOnly onSelect={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onRenameWorkspace={vi.fn()} onDeleteWorkspace={vi.fn()} onCreate={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Rename workspace tag methods" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Delete workspace tag methods" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// Task 69 (M2): the date is shown in the researcher's own time zone, so the expected day comes from
// the machine's zone (getDate, not the formatter under test). Mid-November keeps month and year the
// same in every zone, so the test checks the local day and the wording wherever it runs.
const NOTICED_AT = "2026-11-15T12:00:00.000Z";
const NOTICED_TEXT = `No longer available at its source, noticed on Nov ${new Date(NOTICED_AT).getDate()}, 2026`;

describe("SourceTable", () => {
  it("shows title, creators and year; the title opens the source", async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(<SourceTable items={SOURCES.items} total={2} onOpen={onOpen} />);
    const table = screen.getByRole("table", { name: "Sources" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(rows[1]!.textContent).toContain("Smith, Jane");
    expect(rows[1]!.textContent).toContain("2019");
    await user.click(within(table).getByRole("button", { name: "Ethnography at Work" }));
    expect(onOpen).toHaveBeenCalledWith("s1");
  });

  it("locked sources read as locked, with no title", () => {
    render(<SourceTable items={[{ id: "x", projectId: "p2", type: "book", title: "", creatorsText: "", folder: "f", needsReview: false, locked: true }]} total={1} onOpen={vi.fn()} />);
    expect(screen.getByText("Locked source")).toBeTruthy();
  });

  it("says in words when a source was found through its annotations (Task 58)", () => {
    const base = { projectId: "p1", type: "book", creatorsText: "", folder: "f", needsReview: false, locked: false };
    render(
      <SourceTable
        items={[
          { ...base, id: "a", title: "Found by annotation", matchedIn: "annotation" },
          { ...base, id: "b", title: "Found by title" },
        ]}
        total={2}
        onOpen={vi.fn()}
      />,
    );
    const rows = within(screen.getByRole("table", { name: "Sources" })).getAllByRole("row");
    expect(rows[1]!.textContent).toContain("Found in an annotation");
    expect(rows[2]!.textContent).not.toContain("annotation");
  });

  it("marks in words a source no longer available at its source, with the date it was noticed; nothing for an available, incomplete or unknown status (Task 69, D17)", () => {
    const base = { projectId: "p1", type: "social-post", creatorsText: "", folder: "f", needsReview: false, locked: false };
    render(
      <SourceTable
        items={[
          { ...base, id: "a", title: "Gone post", availability: { status: "unavailable-on-platform", firstNoticedAt: NOTICED_AT } },
          { ...base, id: "b", title: "Gone, date unknown", availability: { status: "unavailable-on-platform" } },
          { ...base, id: "c", title: "Present post", availability: { status: "available" } },
          { ...base, id: "d", title: "Part saved", availability: { status: "incomplete", firstNoticedAt: NOTICED_AT } },
          { ...base, id: "e", title: "Future", availability: { status: "some-future-status" } },
          { ...base, id: "f", title: "No field" },
        ]}
        total={6}
        onOpen={vi.fn()}
      />,
    );
    const rows = within(screen.getByRole("table", { name: "Sources" })).getAllByRole("row");
    const marks = screen.getAllByRole("note");
    expect(marks.map((m) => m.getAttribute("aria-label"))).toEqual([NOTICED_TEXT, "No longer available at its source"]);
    expect(within(rows[1]!).getByRole("note", { name: NOTICED_TEXT }).textContent).toBe(NOTICED_TEXT);
    expect(within(rows[2]!).getByRole("note").textContent).toBe("No longer available at its source");
    for (const r of rows.slice(3)) expect(r.textContent).not.toMatch(/available|noticed/i);
    // Words, not colour alone: a badge from the theme's classes.
    expect(marks[0]!.className).toContain("ao-badge");
  });

  it("the mark's words are set apart from \"Needs review\" in the row's text (Task 69 M4)", () => {
    const base = { projectId: "p1", type: "social-post", creatorsText: "", folder: "f", locked: false };
    render(<SourceTable items={[{ ...base, id: "a", title: "Gone post", needsReview: true, availability: { status: "unavailable-on-platform" } }]} total={1} onOpen={vi.fn()} reviewHref={(id) => `#/review/${id}`} />);
    const row = within(screen.getByRole("table", { name: "Sources" })).getAllByRole("row")[1]!;
    expect(row.textContent).toContain("Needs review No longer available at its source");
    expect(screen.getByRole("link", { name: "Needs review: Gone post" })).toBeTruthy();
  });

  it("describes only unlocked comment hits and marks partial comments independently of the hit", () => {
    const base = { projectId: "p1", type: "post", creatorsText: "", folder: "f", needsReview: false, locked: false };
    render(
      <SourceTable items={[
        { ...base, id: "a", title: "First", matchedIn: "comment" },
        { ...base, id: "b", title: "Second", commentsPartial: true },
        { ...base, id: "c", title: "", matchedIn: "comment", commentsPartial: true, locked: true },
      ]} total={3} onOpen={vi.fn()} onShowInReader={vi.fn()} />,
    );
    expect.soft(screen.queryByRole("button", { name: "First", description: "Found in a saved comment" })).toBeTruthy();
    expect.soft(screen.queryByRole("button", { name: "Second", description: "(Only part of its saved comments is searchable)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show in the reader/ })).toBeNull();
    expect(screen.getByText("Locked source").closest("tr")!.textContent).not.toContain("comment");
  });

  it("says when only part of a source's annotations is searchable, when the index is incomplete, and when search covers titles only (R161)", () => {
    const base = { projectId: "p1", type: "book", creatorsText: "", folder: "f", needsReview: false, locked: false };
    const { rerender } = render(
      <SourceTable items={[{ ...base, id: "a", title: "Long one", matchedIn: "annotation", annotationsPartial: true }, { ...base, id: "b", title: "Short one" }]} total={2} onOpen={vi.fn()} />,
    );
    const rows = within(screen.getByRole("table", { name: "Sources" })).getAllByRole("row");
    expect(rows[1]!.textContent).toContain("Only part of its annotations is searchable");
    expect(rows[2]!.textContent).not.toContain("part of its annotations");
    expect(screen.queryByRole("note")).toBeNull();
    rerender(<SourceTable items={[]} total={0} onOpen={vi.fn()} incomplete />);
    // N3: a state and its remedy, not a rebuild that is not running.
    const note = screen.getByRole("note").textContent;
    expect.soft(note).toBe("Annotations and saved comments are not searchable yet: this library's search index needs rebuilding. To rebuild it now, close the library here and run the command-line tool's rebuild-index command on it; other searches work meanwhile.");
    expect(note).toMatch(/rebuild-index/);
    expect(note).not.toMatch(/being/);
    rerender(<SourceTable items={[]} total={0} onOpen={vi.fn()} incomplete rebuilding />);
    expect.soft(screen.getByRole("note").textContent).toBe("The search index is being rebuilt: annotations and saved comments become searchable when it finishes.");
    rerender(<SourceTable items={[]} total={0} onOpen={vi.fn()} limited />);
    expect(screen.getByRole("note").textContent).toBe("This library is open read-only, so only titles are searched: not the full text, not annotations and not saved comments.");
  });
});

describe("JobsIndicator", () => {
  it("lists running background jobs with progress", () => {
    render(<JobsIndicator jobs={[{ key: "recheck:j1", label: "Rechecking sources", done: 2, total: 5 }]} />);
    const s = screen.getByRole("status", { name: "Background jobs" });
    expect(s.textContent).toContain("Rechecking sources 2/5");
    const bar = within(s).getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuemax")).toBe("5");
  });

  it("is empty and silent with no jobs", () => {
    render(<JobsIndicator jobs={[]} />);
    expect(screen.getByRole("status", { name: "Background jobs" }).textContent).toBe("");
  });
});

describe("the library screen's rows (FR-852 point 6)", () => {
  // jsdom lays nothing out: the style sheets themselves are read (e2e/header-review.spec.ts measures the screen).
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(here, "library.css"), "utf8");
  const zotero = readFileSync(join(here, "../screens/LibraryZotero.css"), "utf8");
  const narrowFrom = css.indexOf("@media (max-width: 48rem) {");
  const wide = css.slice(0, narrowFrom);
  const narrow = css.slice(narrowFrom, css.indexOf("\n}\n", narrowFrom));
  const rule = (sheet: string, selector: string) => {
    const at = sheet.search(new RegExp(`^\\s*${selector.replace(/\./g, "\\.")} \\{`, "m"));
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return sheet.slice(at, sheet.indexOf("}", at));
  };

  it("wide: each strip has a row of its own that is as tall as its content, and only the last, the side's and the main part's, takes what is left", () => {
    expect(rule(wide, ".ao-library")).toMatch(/grid-template-rows: repeat\(4, auto\) 1fr;/);
    expect(rule(wide, ".ao-library__header")).toMatch(/grid-row: 1;/);
    expect(rule(zotero, ".ao-library__zotero")).toMatch(/grid-row: 2;/);
    expect(rule(wide, ".ao-library__banners")).toMatch(/grid-row: 3;/);
    expect(rule(wide, ".ao-first-use-live")).toMatch(/grid-row: 4;/);
    expect(rule(wide, ".ao-library__side")).toMatch(/grid-row: 5;/);
    expect(rule(wide, ".ao-library__main")).toMatch(/grid-row: 5;/);
  });

  it("narrow: the main part stands under the side, and takes what is left", () => {
    expect(rule(narrow, ".ao-library")).toMatch(/grid-template-rows: repeat\(5, auto\) 1fr;/);
    expect(rule(narrow, ".ao-library__main")).toMatch(/grid-row: 6;/);
    expect(rule(narrow, ".ao-library__side")).not.toMatch(/grid-row/);
  });

  it("the empty first-use area is never hidden: its live region must be there before its sentence", () => {
    expect(rule(wide, ".ao-first-use-live")).not.toMatch(/display|visibility/);
    expect(css).not.toMatch(/\.ao-first-use-live:/);
    expect(narrow).not.toMatch(/ao-first-use-live/);
  });
});
