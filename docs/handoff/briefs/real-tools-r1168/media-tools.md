# The media tools: stand-ins compared with the real programs (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. A transcription stops without a word at the first damaged or joined spot of a recording

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/transcribe.py:207 asks the speech library (decode_audio) for the whole sound. Line 210 takes the length of what came back as the length of the recording; line 266 reports it as durationSec. packages/library/src/transcript-store.ts:40-66 neither keeps nor compares that number.
- **What the real one does:** [R] faster_whisper/audio.py:79-88 (1.2.1) means to skip damaged pieces. But PyAV 18.1.0's decode (av/container/input.py:241-255) is a generator: after its first error it is finished. The reading ends there and is taken for the end of the recording. [V] Recordings of 120 s, of which ffmpeg 9.0.2 reads 119.5 to 120.1 s: one damaged packet of 427 bytes at 48 s gives 48.0 s (M4A) or 47.95 s (MP3). 3 KB missing: 48.0 s (AAC), 47.95 s (MP3). 4 KB of zeros: 48.4 s and 47.95 s. Two MP3 files joined into one: 60.0 s. [V] Our own job on the damaged M4A says 'done', last text at 47.4 s, durationSec 48.0, no warning. On the undamaged one the text goes to 120 s.
- **What the stand-in does:** services/media-worker/tests/test_transcribe.py:13-34 uses one clean sentence of 3.4 s. tests/test_transcribe_decode.py:16-49 uses a raw WAV of 90 s and a made-up speech model. A raw WAV has no packets that can be damaged, so this cannot show there.
- **What a person gets:** The transcript ends early and looks finished. 'Re-transcribe' ends at the same spot every time. That is the picture of the owner's open report on Build 30 (docs/review/test-build-30.md, check A: text to about 48 s, the speech goes on, two new tries still short). It fits; it is not proved to be the cause.
- **Repair:** A reading loop of our own in place of decode_audio: packet by packet, go on after a damaged one, put silence where time is missing, by the sound's own time stamps. [V] Tried in memory ((session folder)/realtools/media-tools/scripts/decode_fixed.py): every damaged or joined file is read to its end, and 28 healthy files give exactly the same sound as today. No word on a screen changes. Add a test with a damaged M4A. For the owner, optional: a sentence when much less was read than the file says it holds.

## 2. In a recording with two languages whole passages are missing, with the app's own default speech model

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/transcribe.py:219-227 asks with language 'auto' and multilingual on; lines 154-173 and 245-246 label the lines per 30 s. docs/handoff/SPEC.md:277 asks for the language 'per segment, handling code-switching'.
- **What the real one does:** [R] faster_whisper/transcribe.py:1192-1198 picks ONE language for each stretch of about 30 s, with no threshold, and writes in that one. [V] Default model (medium), a talk of English and German turns of 9 to 11 s: of 59 s of speech 29 s have no text at all, and these are all the English turns. With the German speaker first and pauses between the turns: 20 s of 64 s have no text. Only German is reported as detected, 91 to 100 % sure. With 'small' the words are there, but every English line is labelled German. With 'tiny' the German is garbled and labelled English.
- **What the stand-in does:** services/media-worker/tests/test_transcribe.py:13-34: one English sentence with the smallest model; the test asks that every line is 'en'. No recording with two languages anywhere.
- **What a person gets:** An interview with an interpreter, or one that switches language, loses one speaker's words, and nothing says so. In the same runs one rightly written sentence was marked as possibly invented. (I put the talk together from a public test recording that is read aloud. A natural interview was not at hand.)
- **Repair:** [V] Tried in memory with the default model (scripts/gaps.py in my folder): find speech that the voice filter heard and that got no text (2 s or more), and read each such piece once more on its own, with its own language. All missing passages came back, rightly written and rightly labelled (0.95 to 0.98 sure). A natural lecture in one language had one such piece of 3 s, so it costs little there. The label per 30 s must then follow the piece. No word on a screen changes.

## 3. Raw photos of iPhones, Canon, Nikon and others never get a viewing copy

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:59-63 opens the raw file with Pillow for its details and closes it. Lines 102 and 107 ask for the inner parts of these details only afterwards.
- **What the real one does:** [R] Pillow 13.0.0 reads those inner parts only when asked (PIL/Image.py:4118, self.fp.seek). By then the file is closed: 'ValueError: seek of closed file', and the job ends as INTERNAL. [V] Real public camera files: Canon CR2 5 of 5 fail, Nikon NEF 8 of 8, DNG 8 of 10 (iPhone XS, iPhone 12 Pro, two DJI drones, two Leica, Pentax, Ricoh). Sony ARW, Canon CR3, Olympus ORF and Fuji RAF work, only because Pillow cannot open them at all.
- **What the stand-in does:** The one real raw photo in the tests and in the packaged check is canon-eos-5d-mark-iii-14bit.dng (scripts/fetch-fixtures.mjs:24, services/media-worker/tests/test_image_proxy.py:63-66, packaging/smoke_test.py:99 and 1231). Pillow cannot open just this one, so the faulty line is never reached. The library's tests use a stub that copies the file (packages/library/src/import/proxy-testing.ts).
- **What a person gets:** After an import from 'Camera or phone folder': 'The viewing copy of … could not be made: the media helper could not finish it (3 attempts).' The photo cannot be seen in the app, because the window shows no raw files (packages/ui/src/api/verification.ts:49). If it holds a place and the project hides places (the default), every export leaves it out. The feature guide (docs/review/feature-guide-2026-12-21.md:189) and the worker's README promise these formats.
- **Repair:** One line: ask for the two inner parts inside the 'with' block (image_proxy.py:60-61). [V] Tried in memory (scripts/pics_fixed.py): all 21 files work, the library's own location check accepts their copies, date and camera are kept. (One, the Leica T, then meets the finding about the empty place block.) No word changes. Add a real CR2 or NEF, or a phone's DNG, to the fixtures.

## 4. A film from an iPhone gets the date of the copy, not the date of filming

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/extract/exif.ts:80-97 takes the first time it finds: CreateDate (line 84) comes before CreationDate (line 85). packages/library/src/import/device.ts:286-294 makes the source's title and date from it.
- **What the real one does:** [V] ExifTool gives both times for every iPhone film. CreationDate is the time of filming, with its time zone. CreateDate is when this file was written; [I] a conversion for copying, or an export, writes it anew. Four of four real iPhone films from a public set differ: by 17 s, 48 s, 2 h 19 min and about 19 months. [V] The library's real import of the last one (iPhone X, filmed 6 April 2018, 17:26) stores the title '2019-11-03 iPhone X - …' and the date 2019-11-03.
- **What the stand-in does:** packages/library/src/extract/extract.test.ts:283-300 gives made-up tags with CreationDate only. packages/library/src/import/device.test.ts:166-180 makes the film with ffmpeg and without a creation time, so CreateDate is empty. No real film is like that.
- **What a person gets:** A film from the field carries the day it was copied or converted, in its title and under 'Publication date'. Nothing warns, and the right time is in the file. [I] Films of Android phones hold only world time, so an evening film in America gets the next day's date.
- **Repair:** Put CreationDate before SubSecCreateDate and CreateDate. [V] Tried (scripts/datefix.cjs): all four show the time of filming, the other films stay as they are. No word changes. Sources imported before keep the wrong date until someone corrects them.

## 5. A photo with an empty place block gets no viewing copy under the default rule

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:77-94: for 'coarsen' it turns the place into numbers (lines 82-86, errors caught) and then rounds them (line 87, not caught). 'coarsen' is the default of a new project (packages/core/src/governance/schema.ts:250).
- **What the real one does:** [V] Real cameras write a place block that is there but holds nothing: a Samsung Galaxy S10+ (HEIC), a Leica T (DNG) and a Canon EOS-1D Mark IV (JPEG), all from public sets. Pillow gives 'not a number' for it, and line 87 fails: 'cannot convert float NaN to integer', INTERNAL. With 'keep' and 'strip' the same files work. The other photos I tried in this setting, more than 110, pass.
- **What the stand-in does:** The tests make their own photos, with a good place or with none (services/media-worker/tests/test_image_proxy.py; the packaged check makes its HEIC itself, packaging/smoke_test.py:1035-1043).
- **What a person gets:** From a phone or camera folder: 'The viewing copy of … could not be made … (3 attempts).' Such a HEIC or raw photo cannot be seen in the app at all. For the Canon file the library also takes the empty block for a place, so exports leave the photo out.
- **Repair:** Treat 'not a number' as unreadable and drop the place, as lines 85-86 already do for other unreadable values. One line. No word changes.

## 6. The times of a transcript shift when the sound of a film starts late or has a gap

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/transcribe.py:207-240 counts all times from the first piece of sound. The window plays the recording from these times.
- **What the real one does:** [R] faster_whisper/audio.py:95 throws the time stamps away ('frame.pts = None  # Ignore timestamp check.'). [V] A film of 70 s whose sound starts 9.9 s late: our job says 60.1 s and puts the first line at 0:00, really at about 0:10. A film of 120 s with a gap of 20 s in the sound: our job says 100.0 s, and every line after the gap is 20 s too early.
- **What the stand-in does:** WAV files, which have no time stamps (the two test files named in the first finding).
- **What a person gets:** A click on a line plays the wrong place, and a quotation gets the wrong time. [I] Likely with screen or meeting recordings where the microphone joins later, and with clips joined on a phone. Ordinary phone films are right: I read 15 real ones.
- **Repair:** The same loop as in the first finding: it fills lost time with silence. [V] With it the two films give 70.0 s and 120.0 s. No word changes.

## 7. Rightly written sentences are marked 'Possibly invented text over silence'

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/hallucination.py marks a line when noSpeechProb is above 0.6 and the text is not empty. The words shown are in packages/ui/src/screens/transcriptModel.ts:14.
- **What the real one does:** [R] The real program needs two signs together: the no-speech number above 0.6 AND an unsure text; then it drops the line itself (faster_whisper/transcribe.py:1215-1235). So every line that reaches us with this number is one the program was sure of. [V] Default model: 7 of 47 lines of a natural lecture of 203 s, and 10 of 71 lines in four runs. All ten were really said and rightly written. The voice filter heard voice in 72 to 100 % of their time.
- **What the stand-in does:** services/media-worker/tests/test_hallucination.py:24 and 56 use made-up numbers (0.7, 0.8). The smallest model, the only real one in the tests, gave no such mark on the same lecture.
- **What a person gets:** About one line in seven of a clean lecture carries a warning that is wrong. A person learns to pass over the warning, or distrusts a right quotation.
- **Repair:** Do what the design asks (docs/handoff/SPEC.md:461: 'no-speech probability vs. voice-activity detection'): mark a line only when the voice filter also hears little or no voice there. The number is already at hand. No word changes.

## 8. On a Mac, a text recognition program installed with Homebrew is not found when the app is opened from the Finder

Harm: feature-broken. How it was found: read it in the documentation. Listed before: partly FR-287, FR-288, FR-324

- **What the product asks:** services/media-worker/ao_worker/tools.py:121-129 and 376 look in the app's own folder, then on PATH. apps/desktop/src-tauri/src/helper_env.rs hands on the PATH it was started with. Nothing in the code adds /opt/homebrew/bin or /usr/local/bin.
- **What the real one does:** [R] docs.brew.sh/FAQ: 'GUI apps on macOS don't have Homebrew's prefix in their PATH by default'. The README of Tauri's fix-path-env-rs says the same of apps opened from the Finder or the Dock. [I] So tesseract is not found there. I had no Mac to run it.
- **What the stand-in does:** GitHub's Mac run installs it with Homebrew (.github/workflows/desktop-macos.yml:262), finds it through the run's own shell and links it into the app's tools folder (services/media-worker/packaging/smoke_test.py:1286-1307). The app itself never puts one there.
- **What a person gets:** docs/first-run.md:109, docs/owner-checklist.md:151 and the tool's own text say that a program already on the Mac is used. The card says 'Not available on this computer', and scans wait for ever. The hand check for scans in test builds 25 to 28 could not succeed on such a Mac.
- **Repair:** Add /opt/homebrew/bin and /usr/local/bin at the end of the helper's PATH, or look there in which(). No word changes: the words on the screens then become true.

## 9. A scan with a typed cover sheet is never read; a scan before typed pages gives page 1 only

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/extract/pdf.ts:186 decides by the first page alone (fewer than 50 characters means 'needs text recognition'). packages/library/src/import/bulk/run.ts:2312 and 2392 queue only those. services/media-worker/ao_worker/ocr.py:82-87 stores the program's text as it is.
- **What the real one does:** [V] The library's own rule: cover sheet then scan gives 'not needed'; scan then typed pages gives 'needed'. [V] The real program would read pages 2 to 4 of the first file rightly. For the second it reads page 1 and adds the words '[OCR skipped on page(s) 2-5]' to the text ([R] ocrmypdf/_pipeline.py:1603-1624). [R] A PDF's own text is not in the search (packages/library/src/index/load.ts:76-83).
- **What the stand-in does:** packages/library/src/extract/extract.test.ts:68-72 is a PDF of pictures only. services/media-worker/tests/test_ocr.py:8-18 has one page.
- **What a person gets:** Archive and library scans often have a typed cover sheet. Their text is never found by the search, and nothing says why. Nothing can be asked by hand either: the route /ocr (apps/library-service/src/routes/sources.ts:513) has no button, and a single dropped PDF is never queued. In the second case a remark of the program stands in the stored text.
- **Repair:** Look at all pages, not only the first (the program passes over typed pages by itself), and take the '[OCR skipped …]' and '[skipped page]' remarks out before storing. No word changes. A button would be a word for the owner.

## 10. Every scan is read as English

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/ocr.py:20 and 65 ask for 'eng'. packages/library/src/import/ocr.ts:313 makes the queue without languages.
- **What the real one does:** [V] Real tesseract 5.3.4 with the pinned English data. German: 'die StraBe Uber den Flu& zu Offnen'. Russian: '[opogckon apxusB Obi OTKPbIT ANA YuTaTenen'. French loses its accents. A page lying on its side gives nonsense. Each time the job says 'done', without a warning.
- **What the stand-in does:** English words only: tests/test_ocr.py:8-18; packaging/smoke_test.py:1050 (ARCHIVE, LEDGER, FOLIO).
- **What a person gets:** Nonsense is stored as the text of the document. A search for 'Straße' finds nothing. Only the tool's card says 'with English language data'; the import's option just says 'OCR scanned PDFs'.
- **Repair:** A choice of languages with their data files, as docs/adr/0014-macos-tools.md:46-47 plans. Until then a few words beside 'OCR scanned PDFs' that only English is read. Both are words for the owner.

## 11. Older Chinese, Japanese and Korean PDFs are read as empty

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/extract/pdf.ts:89-109 opens the PDF without cMapUrl and cMapPacked. apps/library-service/scripts/build.mjs:92 does not pack the character maps with the app's service.
- **What the real one does:** [V] Five PDFs of about 100 characters each, written the way older programs do (the font only named; the letters in GBK, Big5, Shift-JIS, Korean or UCS-2 maps): the library reads 0 characters. Control with the same pdf.js and the maps given: all characters. [V] They then count as scans. The real text recognition sees that they have text and returns only '[OCR skipped on page(s) 1]'.
- **What the stand-in does:** No test of this in the library. The reading window does give the maps (packages/ui/src/reader/pdfjs.ts:61-62), so there the text shows.
- **What a person gets:** No title, no DOI and no text are taken from such an article. After a Bulk Import the document's only searchable text is a remark of the program. Newer PDFs, which carry their fonts and a letter table, are not touched by this [I].
- **Repair:** Pack the 'cmaps' folder with the service and give its place in the two settings. No word changes. (Found on the way; it touches the part on documents.)

## 12. A strong accent can turn a stretch into another language, and a person cannot name the language

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/ui/src/screens/TranscriptViewer.tsx:707 sends only the model. The route takes a language (apps/library-service/src/routes/transcription.ts:57), but no screen offers it.
- **What the real one does:** [V] A real English lecture by a Dutch speaker with the model 'small': the first 30 s come out in Dutch ('Nu wil ik terug naar de conservatie van mechanische energie.'), 8 of 40 lines, labelled Dutch, not marked. The program was only 55 % sure of Dutch against 45 % for English; it has no threshold. 'tiny' and the default 'medium' were right here (medium 98 % sure).
- **What the stand-in does:** One English sentence with the smallest model (tests/test_transcribe.py:13-34).
- **What a person gets:** A transcript in a language nobody spoke, without a warning. 'Transcribe again' offers only another model.
- **Repair:** A choice 'Language' beside 'Speech model' (words for the owner; the route is ready). Without words: when the program is unsure of a stretch, take the language of the rest of the recording [I, not tried].

## 13. Digitally signed PDFs are refused as 'not a readable PDF'

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/ocr.py:62-69 (the command) and 24 (exit 2 means 'the input is not a readable PDF').
- **What the real one does:** [R] ocrmypdf/_pipeline.py:345-349: 'Input PDF has a digital signature. OCR would alter the document, invalidating the signature.', exit 2. [V] A signed scan ends that way. [V] With --invalidate-digital-signatures: exit 0 and the right text.
- **What the stand-in does:** tests/fixtures/bin/fake-ocrmypdf only copies the file and sleeps; it has no exit code. No test looks at any exit code.
- **What a person gets:** 'Text recognition of … did not finish: the media helper could not finish it (3 attempts).' Signed scans from offices and courts never become searchable.
- **Repair:** Add that switch to the command. We keep only the text and throw the new PDF away, so the stored original keeps its signature. No word changes.

## 14. Long recordings need about 3.3 GB of memory per hour, before the model is counted

Harm: hang. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/transcribe.py:207-227 gives the whole recording to the speech library in one piece.
- **What the real one does:** [V] Measured with the real library: 30 min need 1.70 GB, 1 hour 3.29 GB. [R] It computes the sound picture of the whole recording at once (faster_whisper/transcribe.py). [I] An interview of 2 to 3 hours then needs 7 to 10 GB, more than a Mac with 8 GB has.
- **What the stand-in does:** Tests of 3.4 s and 90 s. The long clip in packaging/smoke_test.py:799 is only used to be stopped.
- **What a person gets:** On a small Mac the computer becomes very slow, or the system stops the helper and the transcription fails [I].
- **Repair:** Work in pieces of, say, 20 to 30 minutes, cut at silences. No word changes.

## 15. Very large pictures get no viewing copy

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:69-73 catches three kinds of error when it opens a picture.
- **What the real one does:** [V] Pillow refuses pictures above 178,956,970 points with an error of its own (DecompressionBombError), which is not caught: INTERNAL. A photo of 16320 x 12240 (a phone's 200-megapixel setting) and an A1 page at 600 dpi (14043 x 19866) fail; 12000 x 9000 passes. [V] A HEIC that was cut off ends the same way (EOFError, also not caught).
- **What the stand-in does:** Small pictures made by the tests.
- **What a person gets:** 'The viewing copy of … could not be made: the media helper could not finish it (3 attempts).' If the file holds a place, exports leave it out.
- **Repair:** A higher fixed limit, and catch both errors as 'not a supported image'. No word changes. (Text recognition of an A1 page inside a PDF works: 21 s, right text.)

## 16. A film with an impossible date is not imported at all

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/import/device.ts:255-268 turns the time into world time and stores it. packages/core/src/model/text.ts:8 accepts only an ordinary date.
- **What the real one does:** [V] A real public film ('Issue 269 (dotnet).mp4') says it was made in the year 40096. ExifTool hands that on. The library's own import then fails for this film: 'The item could not be imported: an unexpected error (ZodError).'
- **What the stand-in does:** Only good or missing times (packages/library/src/import/device.test.ts:166-191).
- **What a person gets:** The film is missing from the project, and the reason in the report means nothing to a person. Rare [I].
- **Repair:** Leave the time out when its year is not between 1900 and, say, next year. No word changes.

## 17. A sentence around a long pause becomes one line over the whole pause and is marked 'Outside detected speech'

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/transcribe.py:231-240 takes start and end of a line as given. hallucination.py marks a line of which less than 20 % is speech.
- **What the real one does:** [V] A pause of 40 to 45 s inside a sentence: 'tiny' and 'small' give one line from 0.0 to 55.5 s, or from 12.4 to 55.5 s. The times of the single words, in the same result, show the break exactly (5.2 s, then 50.5 s).
- **What the stand-in does:** Made-up lines (tests/test_hallucination.py:6-10).
- **What a person gets:** A right sentence is marked as doubtful, and the line plays 45 s of silence.
- **Repair:** Split a line where two of its words lie more than about 3 s apart. No word changes. [I] Not tried.

## 18. The window does not say why text recognition or a viewing copy failed, and one reason is wrong underneath

Harm: wrong-sentence. How it was found: ran it. Listed before: FR-286 in part

- **What the product asks:** packages/ui/src/screens/SourceDetail.tsx:287-302 has no words for UNSUPPORTED_INPUT, ENCRYPTED_PDF, MISSING_DEPENDENCY, OCR_FAILED and INTERNAL. packages/library/src/import/ocr.ts:22-23 tries all of these three times. services/media-worker/ao_worker/ocr.py:25 and 31 explain exit codes 3 and 9.
- **What the real one does:** [V] A PDF with a password for opening gives exit 8, and the worker says ENCRYPTED_PDF rightly. [V] Missing English data gives exit 3, not 9 as ocr.py:31 assumes, so our text says 'tesseract was not found' although it is there. [R] A tesseract that is too old also gives 3.
- **What the stand-in does:** No test of any exit code.
- **What a person gets:** For a locked PDF, a broken file and a missing data file alike: 'the media helper could not finish it (3 attempts)'. The person cannot know that a password is in the way.
- **Repair:** Do not try such failures three times: no word. New reasons, for example for a password: words for the owner.

## 19. Panasonic and Pentax raw photos have no reader in the worker

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:16 names seven raw endings, without .rw2 and .pef. packages/library/src/repo/io.ts:340 knows .rw2 as a photo.
- **What the real one does:** [V] Five Panasonic files and two Pentax files: 'the input is not a supported image'. [V] rawpy itself reads the Panasonic file I tried. [R] iPhone raw photos stored as JPEG XL need a part of Adobe's kit (LibRaw 0.22 change log); [V] rawpy's own list of features does not show it.
- **What the stand-in does:** none
- **What a person gets:** No viewing copy for such a photo. Import from a camera folder does not take .rw2 and .pef at all (packages/library/src/import/device.ts:47).
- **Repair:** Add the two endings to the worker's list. No word changes.

## 20. 16-bit grey scans become white pictures

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:132-133 turns every other picture form into colour directly.
- **What the real one does:** [V] Pillow cuts 16-bit values off at 255 instead of scaling them. The copy's mean brightness is 254 instead of about 118. The job says 'done'. A scan with floating-point values comes out black.
- **What the stand-in does:** No 16-bit picture in the tests.
- **What a person gets:** The viewing copy of some scanner or microscope pictures is blank white. The original is untouched.
- **Repair:** Scale to 8 bits first. No word changes. Also seen: of a TIFF with several pages only the first is shown.

## 21. Viewing copies of Sony raw photos carry no date and no camera

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/image_proxy.py:58-63. The worker's README says that the details work 'for DNG, CR2, NEF and ARW'.
- **What the real one does:** [V] Pillow cannot open nine real ARW files, so the copy gets no details. Those of CR2, NEF and most DNG come only with the repair above.
- **What the stand-in does:** No ARW in the tests.
- **What a person gets:** Only the copy lacks them. The library reads date and camera from the original, rightly.
- **Repair:** Correct the README, or copy the details with ExifTool. No word on a screen.

## 22. A guessed time zone is stored as if the file had stated it

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/extract/exif.ts:20-25 says that no time zone is inferred from the place (geolocation: false).
- **What the real one does:** [R] exiftool-vendored 39.0.1 still guesses: from the place (dist/ReadTask.js:308) and from a second Sony time (dist/Timezones.js:1195-1230). [V] An iPhone 8 photo without a zone is stored as 2018-02-05T07:11:44Z, by a zone guessed from its place (a plausible one). A Sony A5000 photo without a zone is stored as world time.
- **What the stand-in does:** The tests' photo states its zone (packages/library/src/extract/extract.test.ts:249-263).
- **What a person gets:** Not shown on any screen; it is in the stored record and in exports. A guess from the place is usually right, the Sony one may not be [I].
- **Repair:** Store the time in world time only when the reader says that the zone is the file's own, or correct the remark in the code. No word changes.

## 23. The list of known invented phrases is short and nearly only English

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/known_phrases.txt, read by hallucination.py; exact matches only.
- **What the real one does:** [V] Against a published list of 8,153 invented phrases (sachaarbonel/whisper-hallucinations) it covers 124, that is 1.5 %. For German, Turkish, Arabic, Polish, Ukrainian, Dutch and Chinese it covers none.
- **What the stand-in does:** tests/test_hallucination.py:56 uses 'Please subscribe.', which is on our list.
- **What a person gets:** Little: the phrase mark needs one of two other marks first, so such a line is marked anyway. Only the clearer reason is missing. If the no-speech mark is repaired as proposed above, this list counts for more.
- **Repair:** Take in the most frequent phrases of the languages the app meets, after a look at the licence. No word changes.

## 24. The pinned ffmpeg is never run on GitHub

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** services/media-worker/ao_worker/toolpins.py:178-191 pins Martin Riedl's build 9.0.2.
- **What the real one does:** [R] GitHub's Linux runs use Ubuntu's 6.1.1 (.github/workflows/ci.yml:50, 211, 326), the Mac run uses Homebrew's (.github/workflows/desktop-macos.yml:262). [V] I ran the pinned Linux build myself on everything the worker asks; it behaves the same.
- **What the stand-in does:** tests/test_tools.py:136-150 are small scripts that print 'ffmpeg version 9.0.2 fake'.
- **What a person gets:** Nothing today. A later change of the pin would reach a person untested.
- **Repair:** Let the packaged check fetch and use the pinned build once. No word on a screen.

## Equal

- [V] ffmpeg and ffprobe, the files: the four pinned zips (Linux and Mac arm64) have the pinned checksums. The builder keeps old releases.
- [V] ffmpeg 9.0.2 for Linux holds everything the worker asks for: libx264, aac, the filters scale and format, mp4/mov output, aac_adtstoasc, use_metadata_tags, and decoders for HEVC, H.264, VP9, AV1, Opus, ProRes and Apple's spatial sound. The Mac arm64 file names the same parts [R, read and not run].
- [V] Video step: 18 real films (iPhone 6, 8, X, 14 Pro; Nokia 6.1; Sony A7 III; FLIR; others) in the three location settings with the pinned 9.0.2: 54 of 54 copies done, turned upright, and the library's own location check accepts all 54. Films I made myself (10-bit HDR, rotated, Apple and Android place tags): 12 of 12 with 9.0.2 and with 6.1.1; colour marks, dates and zones kept; the progress lines are read rightly.
- [V] Joining downloads: a VP9 or AV1 picture with Opus sound into MP4, and taking the sound out as M4A, work with the pinned build. The joined files can be played on into a viewing copy and read for transcription.
- [V] HEIC: 19 real HEIC, HEIF and HIF files (iPhone 8, 8 Plus, XR, 11 Pro, 11 Pro Max, 13 Pro, 13 Pro Max; Samsung S10+ and S24 FE; Nokia 8.3; Sony 7S III and 7 IV) come out rightly turned, with date, zone and device. Only the empty place block fails.
- [V] About 98 real JPEG and TIFF photos in three settings: all done but the one with the empty place block. No place is left after 'strip'. JPEG 2000, WebP, AVIF, BMP, CMYK, palette and fax TIFF are fine too.
- [V] Raw photos: 9 Sony ARW, 6 Canon CR3, 19 Olympus ORF and 4 Fuji RAF are developed.
- [V] ExifTool through the library's own reading: 50 real photos and 18 films. Dates, zones, devices, lenses and places are the same as in ExifTool's own output, but for the iPhone films' date and the guessed zones reported above. An iPhone film's world time is turned into the film's own zone rightly.
- [V] Speech models: the files of 'tiny' equal the pins, and so do the big files of 'small' and 'medium' in name and place. The library finds them offline. Language names such as jw, yue and haw are shown rightly.
- [V] A natural lecture of 203 s is transcribed to its end with tiny, small and medium. Times are right within a second. A recording of 30 s English and then 30 s German is right.
- [V] The speech program's own decoder knows AMR, WMA, DSS, Opus, FLAC, ALAC, Speex, GSM and Apple's spatial sound, so voice notes and recorders are covered.
- [V] FR-877 holds in a watched run: 24 play lists and scripts disguised as recordings made no request to a local listener. Only the name of a file in the same folder is followed.
- [V] ocrmypdf 17.14.1 with real tesseract: an English scan is read rightly without ghostscript. A PDF with only an owner's password is read, one with a password for opening is recognised (exit 8), a file that is no PDF gives exit 2. [R] The list of exit codes equals the program's own (ocrmypdf/exceptions.py:12-28).
- [V] The stand-in fake-ocrmypdf is right in the one thing it shows: the real program keeps its copy of the file in TMPDIR while it runs.
- WHAT IS REAL IN GITHUB'S RUNS. ffmpeg: real, but Ubuntu's 6.1.1 or Homebrew's, never the pinned one, and only on films made by the tests. Speech: real only with the smallest model on one English sentence of 3.4 s; longer sound only with a made-up model, or to be stopped. ocrmypdf and tesseract: real for a few English words; the stand-in only for the cancel test; no exit code tested.
- WHAT IS REAL IN GITHUB'S RUNS, continued. ExifTool: real, on files made by the tests plus one real DNG and one real CR3. pillow-heif: real, but on a HEIC it wrote itself. rawpy: real, on one DNG that is not typical. The library's tests of viewing copies use a stub that copies the file; I found no test that sends a real copy through the library's location check. I did that by hand: equal.

## Not compared

Not run, only read: everything on a Mac (the pinned Mac builds, Homebrew's programs, the PATH of an app opened from the Finder, ExifTool on a Mac without Perl). Not tried: the speech model large-v3; a natural interview in two languages; the owner's own recording; a spatial-sound film of a new iPhone; a raw photo stored as JPEG XL; a page that takes the text recognition longer than its limit of 180 s ([R] it is then left out, with the remark '[skipped page]' and without an error); real recordings of 2 hours or more (memory was measured up to 1 hour). The two-language talk, the damaged recordings, the scans and the Asian PDFs are made by me; the photos, films, the lecture and the speech samples are real public files.

Checked against the fault list and the open items of 25 December 2026: apart from the two marked entries I found none of these points there. As asked, FR-1006, FR-1007 and FR-840 are left out.

Seen on the way: services/media-worker/README.md names large-v3 as the default speech model; the code says medium (packages/shared/src/api/tools.ts:32).

If only a few repairs are made first, I would take these: the reading loop (findings 1 and 6), the second reading of speech without text (2), the one line for raw photos (3), the order of the film's two times (4) and the empty place block (5). None of them changes a word on a screen. For 1, 2, 3, 4 and 6 I tried the repair in memory with the real tools.

For the owner's Build 30 report: after the reading loop is in, one new transcription of the same recording shows whether finding 1 was the cause. If it still ends at about 48 s, ask whether the language changes there (finding 2).

Every probe can be run again from (session folder)/realtools/media-tools/scripts (off.sh starts a program without a network). No folder of the repository was changed, and none of my programs is still running.
