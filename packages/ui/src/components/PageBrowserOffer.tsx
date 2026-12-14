import { PAGE_TRIAL_ERRORS, TOOL_ACTIONS, type ToolInfo, type ToolJob } from "@ao/shared";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiClientError, SERVICE_NO_ANSWER, SERVICE_UNREACHABLE, type ApiClient } from "../api/client";
import { FIRST_READ_TIMEOUT_MS, isNoAnswerInTime, isUnreachable, readWithin } from "../api/firstRead";
import { formatSize, toolsApi } from "../api/tools";
import { ToolsLink } from "./MissingToolNotice";
import { TryAgain } from "./TryAgain";
import { UserText } from "./UserText";

interface Props {
  client: ApiClient;
  children: ReactNode;
  firstReadMs?: number;
  pollMs?: number;
}

const restart = "The app could not confirm whether the browser change finished. Quit and reopen the app, then check Optional tools.";
const waiting = "This tool is being changed already. Wait until that has finished.";
const unreadable = "The list of optional tools could not be read.";
const helperUnavailable = "The media helper is not running. Restart the app, then try again.";
const download = "Downloading the browser…";

type View =
  | { kind: "reading" }
  | { kind: "error"; message: string; check?: () => void }
  | { kind: "running"; job?: ToolJob }
  | { kind: "catalogue"; browser?: ToolInfo; install?: () => void };

function matches(job: ToolJob, expected?: Pick<ToolJob, "action" | "jobId">): boolean {
  return job?.toolId === "page-browser" && typeof job.jobId === "string" && !!job.jobId.trim()
    && TOOL_ACTIONS.includes(job.action) && ["running", "done", "cancelled", "failed"].includes(job.status)
    && (!expected || (job.jobId === expected.jobId && job.action === expected.action));
}

function failure(job: ToolJob): string {
  switch (job.error?.code) {
    case "BROWSER_QUARANTINED": return PAGE_TRIAL_ERRORS.quarantined;
    case "BROWSER_KILLED": return PAGE_TRIAL_ERRORS.killed;
    case "BROWSER_WRONG_ARCH": return PAGE_TRIAL_ERRORS["wrong-arch"];
    case "BROWSER_NOT_EXECUTABLE": return PAGE_TRIAL_ERRORS["not-executable"];
    case "TOOL_DOWNLOAD_FAILED": return "The download did not finish. Check the internet connection, then try again.";
    case "TOOL_DOWNLOAD_UNTRUSTED":
      return "The download was stopped because the secure connection to the publisher could not be verified, so nothing was installed. A VPN, a security program or a network that inspects secure connections can cause this: try again without it, or on another network.";
    case "TOOL_CHECKSUM_MISMATCH": return "The downloaded file did not match its published checksum, so it was not installed. Try again later.";
    default: return job.action === "install" ? "Installing did not finish." : job.action === "update" ? "Updating did not finish." : "Removing did not finish.";
  }
}

function availability(browser?: ToolInfo) {
  if (!browser) return PAGE_TRIAL_ERRORS["not-installed"];
  if (browser.updateAvailable && browser.downloadSize > 0) return PAGE_TRIAL_ERRORS.outdated.replace("{size}", formatSize(browser.downloadSize));
  if (browser.installed && browser.managed && !browser.usable) return "Remove it and install it again.";
  if (!browser.installed && !browser.available) return "Not available on this computer";
  return undefined;
}

/** One connection, one outstanding request. Only the offer button can submit an install.
 * A finished job prompts a fresh catalogue read, never a page request. */
export function PageBrowserOffer({ client, children, firstReadMs = FIRST_READ_TIMEOUT_MS, pollMs = 1000 }: Props) {
  const [view, setView] = useState<View>({ kind: "reading" });
  const panel = useRef<HTMLDivElement>(null);
  // A stable ref cleans up before the link disappears, even on the way to a fresh catalogue.
  const toolsLink = useCallback((element: HTMLParagraphElement | null) => {
    if (!element) return;
    return () => {
      if (element.contains(document.activeElement)) panel.current?.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const api = toolsApi(client);
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;

    function failed(err: unknown, operation: "catalogue" | "install" | "poll" = "catalogue") {
      if (signal.aborted) return;
      if (err instanceof ApiClientError && err.status === 409 && err.code === "CONFLICT") {
        if (err.reason === "browser-restart-required") setView({ kind: "error", message: restart });
        else setView({ kind: "error", message: waiting, check });
        return;
      }
      let message = operation === "catalogue" ? unreadable : "That could not be done. Try again.";
      if (isNoAnswerInTime(err)) message = SERVICE_NO_ANSWER;
      else if (isUnreachable(err)) message = SERVICE_UNREACHABLE;
      else if (operation !== "catalogue" && err instanceof ApiClientError && err.code === "WORKER_UNAVAILABLE") {
        message = operation === "install" ? `Installing Browser for saving web pages could not be started. ${helperUnavailable}` : helperUnavailable;
      }
      setView({ kind: "error", message, check });
    }

    function follow(job: ToolJob) {
      if (job.status !== "running") {
        if (job.error?.restartRequired === true) setView({ kind: "error", message: restart });
        else void check();
        return;
      }
      setView({ kind: "running", job });
      timer = setTimeout(async () => {
        try {
          const next = await readWithin((s) => api.job(job.jobId, s), firstReadMs, signal);
          if (signal.aborted) return;
          if (!matches(next, job)) return failed(undefined, "poll");
          follow(next);
        } catch (err) {
          failed(err, "poll");
        }
      }, pollMs);
    }

    async function install() {
      if (signal.aborted || pending) return;
      pending = true;
      panel.current?.focus();
      setView({ kind: "running" });
      try {
        const job = await readWithin((s) => api.start("page-browser", "install", s), firstReadMs, signal);
        if (signal.aborted) return;
        if (!matches(job) || job.action !== "install") return failed(undefined, "install");
        follow(job);
      } catch (err) {
        failed(err, "install");
      }
    }

    async function check() {
      if (signal.aborted) return;
      setView({ kind: "reading" });
      try {
        const { tools, jobs } = await readWithin((s) => api.catalogue(s), firstReadMs, signal);
        if (signal.aborted) return;
        const entries = tools.filter((t) => t.id === "page-browser");
        if (entries.length > 1) return failed(undefined);
        const browser = entries[0];
        const job = browser?.job ?? jobs.filter((j) => j.toolId === "page-browser").at(-1);
        if (job) {
          if (!matches(job)) return failed(undefined);
          if (job.status === "running" || job.error?.restartRequired === true) return follow(job);
        }
        pending = false;
        const available = browser?.installed === false && browser.managed === false && browser.updateAvailable === false
          && browser.available === true && Number.isSafeInteger(browser.downloadSize) && browser.downloadSize > 0;
        setView({ kind: "catalogue", browser, install: available ? install : undefined });
      } catch (err) {
        failed(err);
      }
    }

    void check();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, firstReadMs, pollMs]);

  const browser = view.kind === "catalogue" ? view.browser : undefined;
  const ready = browser?.installed === true && browser.managed === true && browser.usable === true && browser.updateAvailable === false;
  const progress = view.kind === "running" ? view.job : undefined;
  const stopping = progress?.cancelRequested;
  const other = progress && progress.action !== "install";
  const percent = progress && Number.isFinite(progress.progress) ? Math.round(100 * Math.max(0, Math.min(1, progress.progress))) : 0;
  const message = view.kind === "error" ? view.message : browser?.job?.status === "failed" ? failure(browser.job) : undefined;
  const hint = view.kind === "catalogue" && !ready && !view.install ? availability(browser) : undefined;
  return (
    <div tabIndex={-1} ref={panel}>
      <div role="status">
        {view.kind === "reading" ? "Reading the list of tools…" : null}
        {view.kind === "running" && (stopping ? "Stopping…" : other ? waiting :
          <span className="ao-visually-hidden">{percent >= 50 ? "Installing Browser for saving web pages: half way." : "Installing Browser for saving web pages started."}</span>)}
        {browser?.job?.status === "cancelled" ? "Stopped." : null}
        {ready && browser.job?.status === "done" && browser.job.action === "install" ? "Browser for saving web pages is installed." : null}
      </div>
      {message && (
        <div role="alert" className="ao-warning">
          <UserText as="p">{message}</UserText>
          {view.kind === "error" && view.check && <TryAgain focusTo={panel} onPress={view.check} />}
        </div>
      )}
      {hint && <UserText as="p">{hint}</UserText>}
      {view.kind === "running" && !stopping && !other && (
        <label>
          <span>{download} {percent}%</span>
          <progress max={100} value={percent} />
        </label>
      )}
      {view.kind === "catalogue" && view.install && browser && (
        <>
          <p>Saving a pasted address needs the browser for saving web pages, a download of about {formatSize(browser.downloadSize)} used only for this. It is downloaded once from Google&apos;s Chrome for Testing site and checked before every use.</p>
          <button type="button" onClick={(e) => e.detail < 2 && view.install?.()}>Download the browser</button>
        </>
      )}
      {(view.kind === "running" || (view.kind === "catalogue" && !ready && !view.install)) &&
        <p ref={toolsLink}><ToolsLink tool="page-browser">Open the Optional tools screen</ToolsLink></p>}
      {ready && children}
    </div>
  );
}
