import { fstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { defaultJobProcessLauncher } from "../../src/job-process.ts";

// The parent maps its harmless standard output onto these two descriptors.
for (const fd of [142, 145]) fstatSync(fd);
const command = ["/bin/sh", "-c", "test ! -e /dev/fd/3 && test ! -e /dev/fd/142 && test ! -e /dev/fd/145"];
const job = defaultJobProcessLauncher({ command }).start(
  { type: "audio.transcribe", input: "", output: "", params: {} },
  { tmpDir: tmpdir() },
);
console.log(JSON.stringify(await job.exited));
