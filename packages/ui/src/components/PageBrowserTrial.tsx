import { PAGE_TRIAL_ERRORS, PROBLEMS_TEXT, type ToolInfo, type ToolJob, type TrialResult } from "@ao/shared";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SERVICE_NO_ANSWER, SERVICE_UNREACHABLE } from "../api/client";
import { readWithin } from "../api/firstRead";
import { formatSize, toolsErrorText, type ToolsApi } from "../api/tools";
import { UserText } from "./UserText";

export interface TrialControls {
  busy: boolean;
  clear(): void;
}

interface Props {
  api: ToolsApi;
  tool: ToolInfo;
  connectionVersion: number;
  pollMs: number;
  busy: boolean;
  install(): Promise<ToolJob | undefined>;
  card(controls: TrialControls): ReactNode;
}

function TrialDetails({ result }: { result: TrialResult }) {
  const [feedback, setFeedback] = useState("");
  const lines = [
    `Browser: ${result.version}`,
    `Signature: ${result.signature}`,
    `The download was marked as quarantined: ${result.quarantined ? "yes" : "no"}`,
  ];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setFeedback("Copied.");
    } catch {
      setFeedback(PROBLEMS_TEXT.copyFailed);
    }
  };
  return (
    <>
      <img className="ao-tools__picture" alt="https://example.com/" src={`data:image/png;base64,${result.pictureBase64}`} />
      <details>
        <summary>Details for the developers</summary>
        {lines.map((line) => <UserText as="p" key={line}>{line}</UserText>)}
        <button type="button" onClick={() => void copy()}>Copy the details</button>
        <p role="status">{feedback}</p>
      </details>
    </>
  );
}

function success(r: TrialResult) {
  return `The browser works on this computer. It made a PDF of ${r.pdfPages} ${r.pdfPages === 1 ? "page" : "pages"} (${formatSize(r.pdfBytes)}) and a picture of ${r.pictureWidth} × ${r.pictureHeight} pixels in ${r.seconds} seconds.`;
}

/** No trial is resumed from the catalogue. Only this mount's button can give an install a continuation. */
export function PageBrowserTrial({ api, tool, connectionVersion, pollMs, busy, install, card }: Props) {
  const id = useId();
  const intent = useRef<AbortController | null>(null);
  const [download, setDownload] = useState<{ jobId: string; connectionVersion: number }>();
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TrialResult>();
  const [error, setError] = useState("");
  const clear = useCallback(() => {
    intent.current?.abort();
    intent.current = null;
    setDownload(undefined);
    setRunning(false);
    setResult(undefined);
    setError("");
  }, []);
  // Clear the previous connection's permission before the first click can grant a new one.
  useLayoutEffect(() => {
    clear();
    return () => {
      intent.current?.abort();
      intent.current = null;
    };
  }, [api, clear]);

  const launch = useCallback(async (ac: AbortController) => {
    setDownload(undefined);
    setRunning(true);
    try {
      const status = await readWithin(async (signal) => {
        const { trialId } = await api.startTrial(signal);
        if (!trialId) return;
        while (!signal.aborted) {
          const current = await api.trialStatus(signal);
          if (signal.aborted || current.trialId !== trialId) return;
          if (!current.running) return current;
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
      }, 150_000, ac.signal);
      if (ac.signal.aborted) return;
      if (status?.error) setError(status.error.message);
      else if (status?.result) setResult(status.result);
      else setError(SERVICE_NO_ANSWER);
    } catch (err) {
      if (!ac.signal.aborted) setError(toolsErrorText(err, SERVICE_UNREACHABLE));
    } finally {
      if (intent.current === ac) {
        intent.current = null;
        setRunning(false);
      }
    }
  }, [api, pollMs]);

  const begin = async () => {
    if (intent.current || busy || tool.job?.status === "running") return;
    clear();
    const ac = new AbortController();
    intent.current = ac;
    if (tool.installed) return launch(ac);
    const job = await install();
    if (ac.signal.aborted) return;
    if (job?.toolId === tool.id && job.action === "install") setDownload({ jobId: job.jobId, connectionVersion });
    else clear();
  };

  useEffect(() => {
    const ac = intent.current;
    if (!ac || ac.signal.aborted || !download) return;
    const job = tool.job;
    if (download.connectionVersion !== connectionVersion || job?.jobId !== download.jobId || job.action !== "install" || job.cancelRequested) return clear();
    if (job.status === "running" || busy) return;
    if (job.status !== "done" || !tool.usable || !tool.installed || tool.updateAvailable) return clear();
    void launch(ac);
  }, [tool, download, connectionVersion, busy, clear, launch]);

  const outdated = tool.installed && tool.updateAvailable;
  const available = tool.installed ? tool.usable && !outdated : tool.available;
  return (
    <section className="ao-tools__group" aria-labelledby={id}>
      <h2 id={id}>Trial: the browser for saving web pages (temporary)</h2>
      <p>This trial downloads the browser the app will use to save web pages (about 105 MB) and uses it once to make a PDF and a picture of one public test page, https://example.com/. Nothing is added to a library. It is here only to check that the browser works on this Mac, and it goes in a later build.</p>
      <p>If macOS showed a message or asked for a permission during the trial, write down what it said: that is part of what this trial checks.</p>
      {card({ busy: running || !!download, clear })}
      {outdated && <UserText as="p">{PAGE_TRIAL_ERRORS.outdated.replace("{size}", formatSize(tool.downloadSize))}</UserText>}
      {available && (
        <button type="button" disabled={busy || running || !!download || tool.job?.status === "running"} onClick={(e) => e.detail < 2 && void begin()}>
          {tool.installed ? "Try it again" : "Download the browser and try it"}
        </button>
      )}
      <div role="status">
        {download ? "Downloading the browser…" : running ? "Starting the browser and opening the test page…" : result ? <UserText as="p">{success(result)}</UserText> : null}
      </div>
      {error && <div role="alert" className="ao-warning"><UserText as="p">{error}</UserText></div>}
      {result && <TrialDetails result={result} />}
    </section>
  );
}
