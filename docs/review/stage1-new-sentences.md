# Scheduled profile checks: the new sentences

3 December 2026. These are all the words the first stage of "Capture more, and on a schedule" would add to the app: 42 sentences, labels and buttons (S42 was added later on 3 December). Nothing with these words is built before you have seen them. Tell me the numbers you want changed (for example "S8: shorter"), or say that they are fine.

Where they appear: S1 to S6 in the "Capture profile" form on the Capture screen; S7 to S28 in the new "Scheduled checks" list below it (S28 in the capture queue); S29 to S33 in "Add a profile"; S34 to S37 when something goes wrong (S36 is the notice shown on every screen); S38 to S41 are the pieces of the "what changed" line, for example "3 new videos, 1 removed, bio changed".

In the list, {p} is the project's name, {date} a day such as "7 Dec", {n} a number, and {reason} the app's own reason in its existing words (for example "Protocol expired on 1 December 2026").

Every sentence, label and button this stage adds. `{p}` project name; `{date}` as Task 4 formats it; `{n}` a number; `{reason}` the engine's or `plainReason`'s own text (shown through `UserText`).

**Capture profile form**
- S1 label: "Check again"
- S2 choices: "Never" · "Every day" · "Every week"
- S3 hint: "With every day or every week, the app captures this profile again by itself while it is open, and saves what is new as this capture does. A check always reads the whole profile: a “Posts until” date and a maximum number of items are not kept for it."
- S4 note (a "Posts from" date with a check chosen): "Checks keep the “Posts from” date, so posts removed from the platform are not noticed for this profile."
- S5 after the start, schedule set: "The capture has started. This profile is checked again every week; the next check is on {date}." (and "every day")
- S6 after the start, schedule not set: "The capture has started, but its scheduled check could not be set: {reason} Set it under “Scheduled checks” below."

**Scheduled checks list**
- S7 heading: "Scheduled checks"
- S8 intro: "These profiles are captured again by themselves while the app is open. A check that was due while the app was closed runs once, a few minutes after the library is opened."
- S9 empty: "No profile is checked by itself yet. Choose “Check again” when you capture a profile, or add one you captured earlier."
- S10 columns: "Profile" · "How often" · "Last check" · "Next check"; values "Every day" · "Every week"
- S11 after Remove: "The scheduled check of this profile is removed. Nothing it captured is removed."
- S12 buttons: "Check now" · "Pause" · "Resume" · "Remove" · "Add a profile" · "Add" · "Cancel"
- S13 after Check now: "The check has started. Its progress is shown in the capture queue."
- S14 after Add or a change: "This profile is checked again every week; the next check is on {date}." (and "every day")
- S15 last check, none: "Not checked yet"
- S16 refused: "{date} — could not run: {reason}"
- S17 failed: "{date} — failed: {reason}"
- S18 completed: "{date} — {change line}"
- S19 failed, sign-in: "{date} — failed: the browser's sign-in could not be read, because the computer asked for permission and nobody answered within 15 minutes." — NOT built in stage 1 (Ruling R834; FR-822).
- S20 attempt without outcome, or paused run: "{date} — did not finish. Press “Resume downloads” to go on, or stop that download."
- S21 stopped: "{date} — stopped by you"
- S22 checking: "Checking now"
- S23 paused: "Paused" (next check "—")
- S24 next check held, run waiting: "Waiting: a download of this project did not finish. Press “Resume downloads”, or stop it, and checks go on."
- S25 next check held, busy: "Waiting for another download of this project to finish."
- S26 next check held, read-only: "Waiting: the library cannot be changed right now."
- S42 (added 3 December) next check held, the project's rules cannot be read: "Waiting: this project's rules cannot be read. Repair them on the Governance screen, and checks go on."
- S27 next check due: "Due now"
- S28 queue line: "Started by a scheduled check."

**Add a profile**
- S29 label: "Profile"; option "{Platform} · {title}"
- S30 label: "How often"
- S31 hint: "The check repeats the options of this profile's last capture, with the legal basis you confirm here."
- S32 legal basis hint (rules need one): "This project's rules need a legal basis for social-media data that can identify people. Confirm it here; each check records it with what it saves."
- S33 no candidates: "There is no profile captured earlier in this project to add. Capture a profile above and choose “Check again”."

**Errors**
- S34 newer: "The scheduled checks of this project were saved by a newer version of the app, so they do not run here. Update the app to change them."
- S35 unreadable: "The scheduled checks of this project could not be read, so none of them runs. Nothing else in the project is affected."
- S36 the notice: "The last scheduled check of a profile in {p} could not run or failed. The reason is under “Scheduled checks” on the Capture screen; the check is tried again at its next time."
- S37 a change not saved: "This could not be saved."

**Change line pieces** (joined with ", "; "post" on Instagram and TikTok, "video" on YouTube)
- S38 "{n} new post" / "{n} new posts" · "{n} new video" / "{n} new videos"
- S39 "{n} removed" · "{n} back on the platform" · "{n} caption edited" / "{n} captions edited" · "{n} not saved"
- S40 "name changed" · "bio changed" · "links changed"
- S41 nothing: "nothing new"
