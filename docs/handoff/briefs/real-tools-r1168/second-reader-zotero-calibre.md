# refute-real:zotero-calibre

> Written 25 December 2026 UTC by a second reader who tried to refute the report `zotero-calibre.md` in this folder (R1169). Where the two differ, this one counts. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone.

## verdicts

### 1. Zotero online: one added or changed item with a Word file, a picture, a recording, a text file or only a link stops every later sync
- **stands:** True
- **why:** [V] I ran whole syncs with the stand-in answering as the real server does. The first sync is fine. Then I added a book with only a link, a report with a Word file, or a picture that stands alone. The second and the third sync end with 'Zotero could not be reached; check the internet connection. Nothing here was changed.' The remembered version never moves on, so every later sync ends the same way. [R] The server answers 400 for the children of an attachment that is not a PDF, an EPUB or a web page (zotero/dataserver, controllers/ItemsController.php:439-444, model/Item.inc.php:837-874). A public forum post of July 2021 shows the live service giving this answer. The app turns a 400 into 'not reachable' (zotero-web.ts:455-463). No other line catches it. [R] It is common: Zotero's own program for Google Books adds such a link.
- **corrected:** Wider than told. [V] A note that stands alone and holds a picture does the same (see the extra points). [R] So does every attachment whose type is not exactly application/pdf, application/epub+zip or text/html, an empty type included. Not affected: an article with a PDF, a plain note, an article whose note holds a picture. A second import on the import page ends the same way.
- **test:** The stand-in (fake-zotero.ts:761-764) answers 400 for /children, unless the item is no attachment, or its link mode is not linked_url and its type is one of the three. Test: first sync. Then add one item of each kind (only a link, Word file, picture, recording, text file). The second sync must end as finished, each item must be there, the remembered version must have moved, and no question for children may have gone out for those attachments. Second test: a plain 400 must give the reason zotero-error, never offline.

### 2. Zotero online: the attached files are refused, because the server very likely sends the app to a host name it does not know
- **stands:** True
- **why:** [V] I asked Amazon's own program library, in the version the server fixes, for the address with the server's settings. Its default gives zoterofilestorage.s3.amazonaws.com. One private setting changes that to zoterofilestorage.s3.us-east-1.amazonaws.com. [R] The server sets the region us-east-1 and no address of its own (include/header.inc.php:226-233, model/Storage.inc.php:74-138). Public posts of October 2023, March 2025 and August 2026 all show the regional name. Zotero's own program knows both names and files.zotero.net (xpcom/zotero.js:2449). The app allows only the old name, s3.amazonaws.com and files.zotero.net (zotero-web.ts:116-130).
- **corrected:** Very likely, not certain: only the server's private setting tells. The host for people in China (files.zotero.net) is already allowed. A check by hand does exist: docs/review/final-review-for-the-owner.md:257-262, 'Sync your real Zotero library once', not ticked. Files that were refused do not come at the next sync. They need one full read. The question is open since R79 and R206 (3).
- **test:** The stand-in's usual host for files (fake-zotero.ts:63, 273) becomes the regional name. Test: that name, with https only, is accepted, and the file comes in. Keep the tests for the old name and for files.zotero.net. One more test: after a sync whose host was refused, a later sync with the host allowed brings the missing files.

### 3. Zotero online: a library with more than about 50,000 entries cannot be read at all
- **stands:** True
- **why:** [R] The server refuses a list that starts beyond 50,000 (controllers/ApiController.php:31 and 980-1008, since 27 November 2026, with its own test limits.test.js). Only Zotero's own web page is let through. [V] I ran it with the limit set to 200: 250 and 300 entries come in whole, 301 and 350 bring nothing.
- **corrected:** The last allowed start is 50,000 and a page holds 100. So up to 50,100 entries come in. Files, notes, highlights and the bin count as entries. The person reads that Zotero could not be reached and should check the internet connection. A sync with more changes than that fails too. That the live service already runs this code is likely, not proven. The documentation names no limit.
- **test:** The stand-in gets a limit for 'start' that a test can set, and answers 400 with the server's sentence above it. Test: 301 entries with the limit 200 must come in whole. The repair: read the keys first (format=versions has no limit), then the entries by key, 50 at a time.

### 4. Calibre: publication dates come in as the wrong day, and 1 January as the year before, for everyone east of Greenwich
- **stands:** True
- **why:** [V] The real Calibre 9.21 with the time zone of Lagos: a book file dated 2019-01-01, and a date set as its window does, are both stored as '2018-12-31 23:00:00+00:00'. The app gives 2018-12-31. With only the year 2019, Calibre stores 14 December 2019, 23:00, and the app gives 2019-12-14. In New York and with world time the first case gives 2019-01-01. [R] Calibre reads a date in local time and stores world time (utils/date.py:141-145). Its window shows month and year only (default_tweaks.py:202).
- **corrected:** The year is wrong for a 1 January that was read from an EPUB 2 file or set in the window. From an EPUB 3 file, and from Calibre's command line, it stores 2019-01-02: year and month are right, the day is one too late [V]. Britain is touched in summer time only. West of Greenwich an invented day comes in too: 'only the year' gives 2019-12-15. So the day must never be kept. Read in local time, keep year and month.
- **test:** Set the time zone Africa/Lagos in the test. Fixture rows '2018-12-31 23:00:00+00:00' and '2019-01-02 00:00:00+00:00' (with a blank, not a T) must both give 2019-01. The dates in calibre.mjs:35, 65 and 78-87 take the form that Calibre writes.

### 5. Zotero on this computer: an old Better BibTeX file wins over the citation keys that Zotero shows
- **stands:** True
- **why:** [V] With both present the app took 'oldKeyFrom2021', where Zotero holds 'okafor2024' (zotero-local.ts:564-566). [R] Better BibTeX 9.0.81 renames its old file only after a successful move (migrate.ts:100-194). If the person closes its question, or the move fails, the file stays.
- **corrected:** It is met only when the old file stayed: the question was closed, the move failed, or the add-on was removed or is too old. After a normal move the app reads Zotero's own key rightly. With Zotero 7 and Better BibTeX 7 the file is the right source and Zotero's own field is empty. The order 'own field, then the file, then Extra' is right in every version: Better BibTeX 7 itself takes the own field first (key-manager.ts:612-614). The present order was fixed by ruling R75 (LEDGER:194), so the repair must change that ruling.
- **test:** The fixture gets the field citationKey. Test: an item with both keys gives Zotero's own one. An item with only the file's key gives that one. An item with only a line in Extra gives that one.

### 6. Calibre: authors written with a comma get a wrong name with a bar in it
- **stands:** True
- **why:** [V] The real Calibre stores 'Okafor, Ngozi' as 'Okafor| Ngozi'. The app makes the given name 'Okafor|' and the family name 'Ngozi'. 'Martin Luther King, Jr.' gets the family name 'Jr'. [R] Calibre replaces the comma when it writes names and identifiers, and puts it back when it reads (db/write.py:153 and 333, db/tables.py). The app does not put it back (calibre.ts:129).
- **corrected:** As told, and the same bar stands in web addresses with a comma. 'Ministry of Health, Labour and Welfare' becomes two authors in Calibre itself, because it divides names at 'and'. With the comma back, 'Okafor, Ngozi' is right. 'Ministry of Health, Labour' would still be read as family name and given name. That is better, not perfect.
- **test:** The fixture gets the author 'Okafor| Ngozi' and a web address with a bar. Expect family name Okafor, given name Ngozi, and a comma in the address.

### 7. Zotero, local and online: tags on highlights (codes) are left out, and nothing says so
- **stands:** True
- **why:** [V] I ran both ways with a tagged highlight. The highlight comes in without its tags, and the run has no line about it. [R] Zotero stores tags of highlights like tags of articles (itemTags), and the server sends them in data.tags.
- **corrected:** As told. It is listed now as FR-1023 (1).
- **test:** The fixture gets a row in itemTags for a highlight, and the stand-in sends a highlight with tags. Expect the tags to be kept, or, as a first step, to be counted in the line 'Not imported from Zotero'.

### 8. Zotero group libraries: highlights and comments by colleagues come in without a name
- **stands:** True
- **why:** [V] Online, with the answer the server gives for a group (meta.createdByUser), the highlight has no author. The app drops 'meta' when it reads an entry (asItem, zotero-web.ts:691). [R] The server sends the name there for group libraries (model/Item.inc.php:4411-4417).
- **corrected:** Mainly online. In the local import a person cannot choose a group library: the page has no place for it and the command line has no option. There it is met only once that is built.
- **test:** The stand-in sends meta.createdByUser with a name and a user name for the items of a group. Expect the author to be the name, or else the user name.

### 9. Zotero: the dates of court cases, laws and patents are lost
- **stands:** True
- **why:** [V] Both ways: a case, a law and a patent come in without a date (zotero-common.ts:203 reads only the field 'date'). [R] Zotero's list of fields, versions 44 and 48, calls them dateDecided, dateEnacted and issueDate. These three are the only other names of the date.
- **corrected:** As told. Bills and hearings use 'date' and are right.
- **test:** Fixture and stand-in get one item of each of the three kinds. Expect 1954-05-17, 1964-07-02 and 1801.

### 10. Zotero: videos and radio programmes saved with the newer versions lose their author
- **stands:** True
- **why:** [V] Both ways: the kind 'creator' becomes 'contributor' (zotero-common.ts:33-37 and 252-261). [R] Since 19 December 2025 'creator' is the main person of a video recording and of a radio broadcast, and citations treat it as the author. Zotero's program for YouTube ends there too.
- **corrected:** The name stays. Only its role is wrong, so a citation has no author. Older videos with a director, films, television and podcasts are right.
- **test:** Fixture and stand-in get a video with a 'creator'. Expect the role author.

### 11. Zotero online: typed dates are cut to the year, or dropped
- **stands:** True
- **why:** [V] Online, 15/06/2021, 06/15/2021 and 15.06.2021 become 2021. '2019 Mar 4' becomes 2019, '5th May 2020' becomes 2020. '06/2021' and '2019 Mar' lose the month. 'c. 1350' gives nothing. Right are 2019-03-04, 2019/03/04, 2021/06, 'Mar 4, 2019', '4 March 2019', '4 mars 2019' and 'June 2021'. [R] The server sends the date it understood in meta.parsedDate (model/Item.inc.php:4446-4452). The app drops it.
- **corrected:** As told. The year is right except for 'c. 1350'. '2019 Mar 4' is the form of PubMed files, so it is frequent [I]. The local import gives the full dates.
- **test:** The stand-in sends meta.parsedDate as the server does. Expect 2021-06-15 for 15/06/2021 and 2019-03-04 for '2019 Mar 4'. The reader of an entry must keep 'meta'.

### 12. Zotero: comments on highlights lose their line breaks, and Zotero's formatting marks show as text
- **stands:** True
- **why:** [V] Both ways: a comment of two lines with bold text comes in as 'line one line <b>two</b>'. [R] Zotero's reader allows several lines and the marks i, b, sub and sup in a comment (zotero/reader, editor.js:4-5).
- **corrected:** As told.
- **test:** Fixture and stand-in get a comment with two lines and the marks <b>, <i>, <sub>. Expect two lines and no marks.

### 13. Zotero: a highlight that runs over two pages keeps only its first part, and one on a kept web page has no place
- **stands:** True
- **why:** [V] Both ways: only the first page's part comes in. [R] Zotero stores the second part as nextPageRects (zotero/reader, types.ts:78, page.js:107-113). The app reads only pageIndex and rects (zotero-common.ts:111-140).
- **corrected:** The part about kept web pages is met only in the local import. Online, kept web pages do not come in at all, and the app says so.
- **test:** Fixture and stand-in get a position with nextPageRects. Expect places on two pages. The record must be able to hold more than one place for this.

### 14. Zotero: many bibliographic fields are not read, and nothing says so
- **stands:** True
- **why:** [V] The numbers of a case, a bill and a patent, the court, the date of access and the language are missing, and the run has no line about it. The number of a report is kept. [R] Zotero's list, version 44, has 121 fields.
- **corrected:** The app knows about 50 names, not 25. Not read, and needed for a citation: the numbers of case, bill, law, patent, hearing, episode, standard and manuscript; court, reporter, its volume and first page, code, session, legislative body, the organization of a standard; name and place of a conference; date of access, language, abstract, short title, archive and the place in it; and 'format'.
- **test:** Build the fixture with one item of every kind from Zotero's schema.json. Expect the number and the date of access. For the rest expect one line, once the owner has approved its words.

### 15. Calibre: a book without an author gets the author 'Unknown'
- **stands:** True
- **why:** [V] A book added to the real Calibre without an author has the author row 'Unknown'. The app takes it as a name (calibre.ts:129). [R] The word comes in the language of Calibre's window (db/write.py:212).
- **corrected:** As told.
- **test:** The fixture gets a book whose only author is 'Unknown', as Calibre writes it. Expect no author. Today's books without any author row do not exist in a real library.

### 16. Calibre: series, language, description, rating, own columns and the highlights of its viewer are left out, and nothing says so
- **stands:** True
- **why:** [V] I made a library with the real Calibre 9.21 that has a series, languages, a description, a rating and a highlight from its viewer. The record holds only title, author, date, DOI and web address. The run has no note. The import page says only 'The Calibre library folder (the one with metadata.db).'
- **corrected:** As told. An arXiv number is left out too (see the extra points).
- **test:** The fixture gets these tables, filled. Expect the series and its number in the places the app has for them, and one line for the rest, once its words are approved.

### 17. Zotero on this computer: the items of group libraries are left out, and nothing says so
- **stands:** True
- **why:** [V] With a database of Zotero 10.0.10 that holds a group library, only the person's own items come in and the notes of the run are empty. The app reads library 1 (zotero-local.ts:639-654). The import page says only 'Your Zotero data folder. Zotero may stay open; it is never changed.'
- **corrected:** As told. The page gives no way to choose a group library for this kind of import.
- **test:** The fixture's group item (build-fixture.mjs:29-30) must be counted in the line 'Not imported from Zotero'.

### 18. Zotero online: text files are called 'web page snapshots'
- **stands:** True
- **why:** [V] interview7.txt and table.csv lead to 'Not imported from Zotero: 2 web page snapshots.' The app takes every type that begins with 'text/' for a kept web page (zotero-web.ts, about 1155-1159).
- **corrected:** As told. The local import gives the right reason.
- **test:** The stand-in gets attachments of the types text/plain and text/csv. Expect the existing words for a type that is not supported.

### 19. Zotero online: after several wrong keys the app blames the internet connection
- **stands:** True
- **why:** [V] Six wrong keys give 'Zotero refused the key'. The seventh try, with the right key, gives 'Zotero could not be reached; check the internet connection.' [R] After more than five refused keys in five minutes the server answers 429 to every key from that address (controllers/ApiController.php:270-292, since 2 March 2026). The app calls a lasting 429 'offline' (zotero-web-account.ts, about 204).
- **corrected:** The server counts per internet address and looks at the count before the key. So the right key is refused too, other people behind the same address (a university network) as well, and also a sync that runs. It ends after five minutes at most.
- **test:** The stand-in counts wrong keys and answers 429 after the sixth. Expect the reason zotero-error ('answered with an error. Try again later.').

### 20. Zotero online: a waiting time that is not a whole number is not kept
- **stands:** True
- **why:** [V] '12.5' is read as a date in the past, so as no wait. '33.333333333333' is read as nothing (lookup/http.ts:1023-1029). [R] The server writes the result of a division (controllers/ApiController.php:779).
- **corrected:** Small. The numbers of the live service are not public. The published sample gives whole seconds, and the newer limit on search time always sends whole seconds. So nobody has seen a fraction yet.
- **test:** retryAfterMs('12.5') must give 13,000 milliseconds, and '33.333333333333' 34,000.

### 21. Zotero online: with a key that may not read files, the app still asks for every file
- **stands:** False
- **why:** [R] The real service has no such key. It does not store a right for files: whoever may read the library may read its files (model/Key.inc.php:153 and 684-692). The server's own tests expect 'files: true' beside 'library: true' (keys.test.js). A question for a file never gets a 403 when the item itself may be read (ItemsController.php:758-760, Permissions.inc.php:114-124). Also, the account sync asks for no file at all when the first answer says files: false (zotero-sync.ts:516).
- **corrected:** The stand-in invents this state (fake-zotero.ts:264, 581, 904). So does the app's sentence 'the Zotero key may not read files'. The questions need no repair, and FR-1021 (5) can be struck. The real case nearby is another one: files of a public closed group answer 404 to people who are not members (see the extra points).
- **test:** None. The stand-in should give files: true whenever library is true, and never answer 403 for a file.

### 22. Calibre: the kept original of a converted book comes in as a second file
- **stands:** True
- **why:** [V] A book with EPUB and ORIGINAL_EPUB comes in with two files, both of the type application/epub+zip. [R] Calibre keeps the original by default when it converts a file to its own format, and also when it polishes one (default_tweaks.py:485-486, db/cache.py:1899-1909).
- **corrected:** As told. Small.
- **test:** The fixture gets a row ORIGINAL_EPUB with its file beside EPUB. Expect one file.

### 23. Zotero: highlights that another program wrote inside the PDF come in as if made in Zotero, and highlights in EPUB books and web pages lose their order
- **stands:** True
- **why:** [V] A row with isExternal = 1 comes in like any other in the local import. [R] Zotero's sort number for an EPUB has another form, '00001|00000123' (zotero/reader, epub-view.ts:555-570). The app accepts only the form for PDFs (zotero-common.ts:143-175).
- **corrected:** The first half concerns the local import only: the server knows no such mark. Small.
- **test:** The fixture gets a highlight with isExternal = 1 and an EPUB highlight with its sort number. Expect the first to be left out or marked, as decided, and the second to keep its order.

### 24. Zotero online: one page of 100 entries that is larger than 10 MB ends the whole import
- **stands:** True
- **why:** [R] One note may hold 500,000 characters (model/Notes.inc.php:29), and the server sends up to 100 entries in one answer. The app stops at 10 MB (zotero-web.ts:187) and ends the run as too large.
- **corrected:** Rare: it takes about 21 of the longest notes on one page, fewer in scripts whose letters need two or three bytes.
- **test:** The stand-in holds 25 notes of 450,000 characters. Expect the import to come in whole, by asking for that page in smaller steps.

### 25. Answer to the question about the version: the fixture copies the database of Zotero 7, which is also that of Zotero 8, not today's
- **stands:** True
- **why:** [V] The number at the top of Zotero's own SQL file: 7.0.0 to 8.0.5 = 123, 9 = 125, 10.0.0 = 129, 10.0.10 = 131, the test version of 11 = 133. The app read databases that I built from 7.0.32, 10.0.10 and 11, also while another program held them open.
- **corrected:** As told. Version 11 adds only two columns, which the app does not read. The newer field names came with list 33 and later. 10.0.10 ships list 44, today's is 48.
- **test:** Build the fixture from the SQL files of 10.0.10 and its schema.json, with one item of every kind, a tagged highlight, a colleague's highlight and one that runs over two pages. The tests named above then fail by themselves until the repairs are in.

## extra

### 1. Zotero RDF file: no attached file comes in, and nothing says so
- **ask:** The import page offers 'BibTeX, RIS, CSL-JSON or Zotero RDF, with the files it links to.' (packages/ui/src/screens/import/StepSource.tsx:31). The reader takes the place of a file from rdf:resource only (packages/library/src/import/zotero-rdf.ts:324-327). When there is none, it adds neither a file nor a line (:381).
- **real:** [V] I ran Zotero's own export program for RDF, in today's version, offline. It writes <z:path rdf:resource="files/13/okafor.pdf"/>. [R] It does so since 6 March 2026 (zotero/translators, commit 9906b24, 'Zotero RDF.js':349-354). Zotero fetches new versions of these programs by itself (automaticScraperUpdates is on, defaults/preferences/zotero.js:22). Zotero's own reader accepts both names (RDF.js:487).
- **standIn:** The fixture has the old form, written by hand: packages/library/tests/fixtures/refman/sample.rdf:49, 77, 114.
- **person:** [V] The references come in with 0 files, without a line beside the article and without a note for the run. With the export program of 2021 the same library brings its PDF. The app's reader was built in November 2026, eight months after the change. The colleague's paper says that this format was not looked at.
- **harm:** feature-broken
- **how:** ran it
- **repair:** Read z:path first, then rdf:resource. Make the fixture with Zotero's own program. No word on a screen changes.
- **listed:** no

### 2. Zotero on this computer: a PDF that Zotero had not downloaded at the first import never comes in later
- **ask:** The app passes over an item whose mark is the same as last time (packages/library/src/import/bulk/run.ts:1472). The mark of the local import holds Zotero's version and the times of the item, its attachments, highlights and notes (zotero-local.ts:537-567, 600). It does not hold that a file was missing. The online import does (zotero-web.ts:1166, 1175).
- **real:** [R] Zotero often lacks files for a while: with the setting 'as needed', on a new Mac while files are still coming, or when the online storage was full. When a file arrives, Zotero changes three columns of the attachment and leaves the item's time and version alone (xpcom/storage/storageLocal.js:676-679, data/dataObject.js:1022-1028).
- **standIn:** The fixture writes every file before the import (packages/library/tests/fixtures/zotero/build-fixture.mjs:97-101). No test lets a file arrive later.
- **person:** [V] With a database of Zotero 10.0.10: the first import brings the article without its PDF, and the highlight has no place. Then the PDF arrives as Zotero writes it. The second import counts the article as unchanged: still no PDF, still no place. Only after the article itself was changed in Zotero do both come in. The import page has no choice 'read everything again' for this way. [V] A PDF that was changed in its place is passed over in the same way.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Put 'file missing' for each missing file into the mark, as the online import does. A later import then sees a change. No word on a screen changes.
- **listed:** no

### 3. Zotero online: a note that stands alone and holds a picture stops every later sync
- **ask:** For each changed item at the top, a note too, the app asks for the children, and then for the children of each attachment among them (packages/library/src/import/zotero-web.ts:823-833).
- **real:** [R] Zotero keeps a picture in a note as an attachment of that note (link mode embedded_image, type image/png). The server answers 400 for the children of such an attachment (zotero/dataserver, controllers/ItemsController.php:439-444).
- **standIn:** The stand-in answers for the children of any item (packages/library/tests/zotero/fake-zotero.ts:761-764).
- **person:** [V] The same as in the first point: this sync and every later one say that Zotero could not be reached and that the internet connection should be checked. Nothing comes in any more.
- **harm:** feature-broken
- **how:** ran it
- **repair:** The repair of FR-1018 must cover this road too: never ask for the children of a picture. FR-1018 does not name it. No word changes.
- **listed:** no

### 4. Zotero RDF file: notes, volume, issue, pages, place, edition, series, numbers and many names are left out, and nothing says so
- **ask:** The reader knows six kinds of people (packages/library/src/import/zotero-rdf.ts:204-211), passes over notes (:333-334), and reads only title, people, date, publisher, identifiers, tags and the work it appeared in. For that work it takes the first part that has a title (:352-354).
- **real:** [V] Zotero's own program writes notes as bib:Memo, pages as bib:pages, volume and issue as prism:volume and prism:number, and also edition, place, series and abstract. Other people get names of their own, such as z:directors, z:presenters, z:podcasters and z:inventors. The section of a newspaper stands between the article and the newspaper.
- **standIn:** packages/library/tests/fixtures/refman/sample.rdf has none of these.
- **person:** [V] An article comes in without volume, issue, pages and its note. A film has no director, a talk no speaker, a podcast and a patent no people. A newspaper article appeared 'in' its section, 'Opinion', not in The Daily Times. The run has no note. The same library as a BibTeX file keeps most of this.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Read the fields for which the app has places already. Use the table of people of the other Zotero ways. Skip the section when looking for the newspaper. Notes: read them, or say that they stayed behind. That line would be new for this way, so the owner decides.
- **listed:** no

### 5. Zotero online: files of a public closed group, read by somebody who is not a member, get the wrong reason
- **ask:** The app takes a 404 for a file as 'attached file is not in Zotero's online storage (it may be kept on a WebDAV server)' (packages/library/src/import/zotero-web.ts:222, 562).
- **real:** [R] In a public closed group everybody may read the items, but the files only as a member. Others get 404 (zotero/dataserver, ItemsController.php, about 801-812, since October 2022, with its own test file.test.js). [R] Zotero's guide says: 'Group libraries cannot use WebDAV.' (zotero.org/support/sync). So the app's sentence is never true for a group.
- **standIn:** The stand-in always gives the files of a group (fake-zotero.ts:899-916).
- **person:** [V] Who imports such a group by its number gets all items, and beside every file the words about a WebDAV server.
- **harm:** wrong-sentence
- **how:** ran it
- **repair:** For a group library use the existing words 'attached file could not be downloaded'. No new word.
- **listed:** no

### 6. Zotero online: an item deleted for good just before the app asks for its children pauses the sync
- **ask:** The app sends the version it started with and expects 412 when the library has changed (packages/library/src/import/zotero-web.ts:823-833). A 404 counts as 'this library is gone' (:462), and the sync is paused (zotero-sync.ts:221-240, 614-615).
- **real:** [R] The server looks at that version only for writing, never for reading (controllers/ApiController.php:1307-1330 is called for writing only). For a deleted item it answers 404 'Item not found'.
- **standIn:** The stand-in answers 412 first (fake-zotero.ts:254, 736-739). The open question in the plan 2026-11-13-zotero-account-sync.md:284 is answered by this: reading does not honour it.
- **person:** [V] 'This key can no longer read this library.' The sync stays paused until the person starts it again. Very rare: it must be the very next item the app asks for. In all other cases the changed version starts the reading again.
- **harm:** wrong-sentence
- **how:** ran it
- **repair:** A 404 for the children of one item starts the reading again. The stand-in's setting honourIfUnmodifiedSince becomes false by default. No word changes.
- **listed:** no

### 7. RIS file made by Zotero: month and day are lost, and a book's series and number of pages go to the wrong places
- **ask:** packages/library/src/import/refman.ts:1030 takes PY before DA. Line 1036 takes T2 as the work it appeared in, for every type. Line 1042 takes SP as the pages.
- **real:** [V] Zotero's own program for RIS writes both 'DA  - 2024/03/05/' and 'PY  - 2024'. For a book T2 is the series and SP the number of pages.
- **standIn:** packages/library/tests/fixtures/refman/sample.ris:7, 19, 30 has only PY. Its book has no T2 and no SP.
- **person:** [V] 2024 in place of 2024-03-05, also for newspaper articles. A book appeared 'in' African Studies on page 310. The attached file does come in.
- **harm:** small
- **how:** ran it
- **repair:** Take DA when it begins with the year in PY. For a book T2 is the series. No word changes.
- **listed:** no

### 8. Calibre: an arXiv number is not read
- **ask:** packages/library/src/import/calibre.ts:135-141 reads the identifiers isbn, doi, issn and url only.
- **real:** [V] The real Calibre keeps identifiers of any kind. I stored arxiv:2101.00001 and it did not come in.
- **standIn:** packages/library/tests/fixtures/refman/calibre.mjs has no such identifier.
- **person:** A preprint loses its arXiv number, although the app has a place for it (refman.ts:206, 235).
- **harm:** small
- **how:** ran it
- **repair:** One line that reads arxiv too. No word changes.
- **listed:** no

### 9. Zotero online: a key without any right is called a failed connection
- **ask:** packages/library/src/import/zotero-web-account.ts:241-242 answers 'offline' when the part 'access' is missing or is not an object.
- **real:** [R] The server leaves 'access' out, or empty, when a key has no right at all (zotero/dataserver, model/Key.inc.php:515-593). Whether Zotero's web page lets a person make such a key was not seen [I].
- **standIn:** The stand-in always sends a part 'user' (fake-zotero.ts:677-685).
- **person:** 'Zotero could not be reached; check the internet connection.' although the key was accepted.
- **harm:** small
- **how:** read it in the real source
- **repair:** Take a missing 'access' as 'no rights' and use the existing sentences for that. No new word.
- **listed:** no

### 10. No fault: compared and found equal, and what was not looked at
- **ask:** Lists and pages, the key check, the deleted list, waiting times, files, the local database, Calibre's tables.
- **real:** [V]/[R] Equal online: the total on every list, empty answers, a fixed order over the pages, the cut at 100, the list of keys without a limit, 304 for an unchanged library, 403 for the first six wrong keys and for a wrong key on a public library, 404 for a missing or WebDAV file and for a deleted group, the forms of the key answer (files: true beside library; notes left out), 50 keys in one question, deleted entries, names in one field, link modes 0 to 4, highlight kinds 1 to 6, the key sent in the header, the newest field list for a client that names none. A file that is uploaded later raises the item's version, so the sync sees it. One reader never reaches the limit on search time. Equal on this computer: open databases of Zotero 7, 10 and 11, the search for the data folder, notes, linked addresses and pictures in notes are counted and said. Equal in Calibre: 'no date', publisher, tags, ISBN, DOI, web address, places of files. Equal in Zotero's own BibTeX and RIS files: the PDF comes in, also with ':' in its title and ';' in its name.
- **standIn:** The guesses written in the stand-in (fake-zotero.ts:17, 39-42, 411-414, 541, 655, 681, 736, 792, 799, 856, 874, 903, 907, 913, 961) can all be answered from the server's source now. Wrong are: the version header for reading, the right for files, the host for files, the missing 400 answers, the missing part 'meta', and the files of a closed group.
- **person:** Not looked at: the live service, databases of Zotero 5 and 6, Zotero's file for CSL-JSON (not run), files of Mendeley and EndNote, Calibre's window in other languages.
- **harm:** small
- **how:** read it in the real source
- **repair:** None. The stand-in's notes 'unconfirmed' can be replaced by the places in the server's source.
- **listed:** no
