/**
 * Decision 38 (b), FR-825 (3): what a person is told about the unencrypted working copy that a job of an encrypted
 * project keeps in a private folder of this computer. One sentence for the screens and the command line, shown only
 * where the copies really lie there: `privateCopies` of a project in GET /projects, `TranscriptionJob.privateCopy`.
 */
export const WORKING_COPY_NOTICE =
  "While this job runs, the app keeps a temporary, unencrypted copy in a private folder on this computer. It removes the copy when the job ends or you lock the project.";
