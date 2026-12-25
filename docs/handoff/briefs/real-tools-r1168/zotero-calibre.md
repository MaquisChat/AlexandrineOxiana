# Zotero and Calibre: the tests' stand-ins beside the real programs and services (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. Zotero online: one added or changed item with a Word file, a picture, a recording, a text file or only a link stops every later sync

Harm: feature-broken. How it was found: read it in the real source. Listed before: no

- **What the product asks:** For each changed item the product asks /items/<key>/children, and then the same for each of its attachments, whatever their kind (packages/library/src/import/zotero-web.ts:823-829; line 825 also when the attachment is itself the top item). A refusal other than 401, 403, 404, 412, 429 or 5xx ends the whole run as 'unavailable' (zotero-web.ts:455-463).
- **What the real one does:** [R] The real server answers 400 '/children can only be called on PDF, EPUB, and snapshot attachments' (zotero/dataserver at 2d4ed78, controllers/ItemsController.php:439-444). An attachment passes only if it is not a link (linked_url) and its type is exactly application/pdf, application/epub+zip or text/html (model/Item.inc.php:837-874). PDF has been allowed since June 2022 (commit f2d65a6), EPUB and web pages since January 2025 (0ca285a). So the refusal is not new. Each 400 also counts in the user's budget of bad requests (ApiController.php:903-914, 1778-1789).
- **What the stand-in does:** packages/library/tests/zotero/fake-zotero.ts:761-764 answers every item with a list, an empty one if it has no highlights. It never answers 400.
- **What a person gets:** [V] I ran whole syncs with the stand-in answering as the server does. First sync: fine. Then a book was added that holds only a link. Zotero's own saver for Google Books adds such a link to every book (Google Books.js:191) [R]. Second sync: 'Could not sync with Zotero at ...: Zotero could not be reached; check the internet connection. Nothing here was changed.' Third sync, after the title of another item was corrected: the same. The remembered version never moves, so it does not heal by itself. The connection is fine, and nothing else comes in any more. [V] Word files, pictures and recordings do the same. PDFs, kept web pages and PDFs linked in place are fine. A second import (not a sync) says 'Zotero's online service could not be reached or answered with an error, so nothing was imported. Try again later.' Only a full read helps (ao import with --web --full, or linking the library anew), until the next such item. With the stand-in as it is, the same three syncs all succeed [V].
- **Repair:** Ask for an attachment's children only when it is not linked_url and is application/pdf, application/epub+zip or text/html. Use the same test when the attachment is itself the top item. The stand-in must answer 400 as the server does. No word on a screen changes. A second, separate repair: a plain error answer should give the approved sentence 'Zotero's online service answered with an error. Try again later.' (packages/shared/src/api/zotero-sync.ts:213) and not the one about the internet connection (packages/library/src/import/zotero-sync.ts:231-232).

## 2. Zotero online: the attached files are refused, because the server very likely sends the app to a host name it does not know

Harm: feature-broken. How it was found: read it in the documentation. Listed before: no (open in rulings R79 and R206 (3), without an FR number)

- **What the product asks:** A file request is answered with a redirect. The product follows it only to zoterofilestorage.s3.amazonaws.com, files.zotero.net or s3.amazonaws.com/zoterofilestorage/ (zotero-web.ts:116-130). Its own comment says that the host could not be proven (:108-115).
- **What the real one does:** [R] Public posts show the host zoterofilestorage.s3.us-east-1.amazonaws.com: a whole signed file address that is valid for 60 seconds, as in the server's code (3 October 2023, groups.google.com/g/zotero-dev/c/ZS7o5ymitFw); error messages that name it (January 2024 and March 2025, forums.zotero.org/discussion/122928 and /80358); a test address given by Zotero's team (August 2026, forums.zotero.org/discussion/comment/516466). Zotero's own program knows both forms (xpcom/zotero.js:2449 in 10.0.10). [V] The storage library that the server uses, run here without a network, gives the old name by default and the regional name with one setting. The live service was not asked. So: very likely, not certain.
- **What the stand-in does:** fake-zotero.ts:63 and :273 redirect to the old name, the one that the product knows.
- **What a person gets:** [V] Whole sync with the regional host: the items come in without their PDFs. The screen says 'Synced with Zotero at ..., with problems: Some attached files were not fetched, because Zotero sent them from a server this app does not use (zoterofilestorage.s3.us-east-1.amazonaws.com).' The next sync says 'Checked Zotero at ...: nothing has changed since the last sync.' So the files never come. With the old name the same run brings the file. By the records the owner has so far imported only the local folder (LEDGER, 17 November 2026), and no page of checks by hand has a step for Zotero online, so nobody has seen this.
- **Repair:** Add zoterofilestorage.s3.us-east-1.amazonaws.com to the allowed hosts (https only, as now). Accepting both names is safe: it is the same store. No new word. Files already missed need one full read afterwards. One real download by the owner would settle the question.

## 3. Zotero online: a library with more than about 50,000 entries cannot be read at all

Harm: feature-broken. How it was found: read it in the real source. Listed before: no

- **What the product asks:** The first import and every full read ask /items with limit=100 and a growing 'start' until the end (zotero-web.ts:696-723, 760-773). The product promises up to 500,000 entries (:189).
- **What the real one does:** [R] Since 27 November 2026 the server's code answers 400 "'start' cannot be greater than 50000. To retrieve all data in a library, use version-based syncing" (commit 56b69d3; controllers/ApiController.php:31, 980-1008; its own test is tests/remote/tests/3/limits.test.js). Only the site of the web library is exempt. Whether the live service already runs this code was not asked.
- **What the stand-in does:** fake-zotero.ts:860-905 has no upper limit for 'start'. The scale test has 12,000 entries (packages/library/src/import/zotero-web-files.scale.test.ts:62).
- **What a person gets:** Entries are items, attachments, notes, highlights and the bin together, so a large working library can pass 50,000. [V] Scaled down (limit 200, 350 entries): nothing is imported. The one line is 'Zotero's online service could not be reached or answered with an error, so nothing was imported. Try again later.' It is the same at every try.
- **Repair:** Read the whole list of keys first (format=versions has no limit; the product already asks for it at zotero-web.ts:1335), then fetch the items by itemKey, 50 at a time. This is the way that Zotero's page on syncing advises. The stand-in must refuse a deep 'start'. No word changes.

## 4. Calibre: publication dates come in as the wrong day, and 1 January as the year before, for everyone east of Greenwich

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/import/calibre.ts:131-132 takes the first 10 characters of 'pubdate'.
- **What the real one does:** [V] The real Calibre 9.21.0 stores local midnight as UTC. In Lagos and Berlin, 1 January 2019 (set as its window sets it, or read from an EPUB 2 file) is stored as '2018-12-31 23:00:00+00:00'. A file that has only the year 2019 gets the month of adding and the 15th: '2019-12-14 23:00...'. '2019-03' becomes 14 March 2019. In New York the day is right. [R] Calibre's own note says that month and year are right in all time zones and the day is at most one day wrong (src/calibre/utils/date.py:141-145), if the date is read in local time. Its window shows only month and year (resources/default_tweaks.py:202).
- **What the stand-in does:** packages/library/tests/fixtures/refman/calibre.mjs:35, :65 and :78-87 hold midnight UTC ('2024-03-01T00:00:00+00:00'), and with a 'T' that the real file does not have.
- **What a person gets:** [V] A book of 1 January 2019 comes in as 31 December 2018, so the citation says 2018. A book with only the year 2019 comes in as 14 December 2019: day and month are invented. A date typed at Calibre's command line as 2019-01-01 came in as 2019-01-02.
- **Repair:** Read pubdate in the computer's own time zone, as Calibre does, and keep only year and month. (A month that Calibre invented cannot be told from a real one.) No word changes. The fixture needs dates as Calibre writes them.

## 5. Zotero on this computer: an old Better BibTeX file wins over the citation keys that Zotero shows

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/import/zotero-local.ts:566 takes the key from better-bibtex.sqlite first, and Zotero's own field citationKey only after it.
- **What the real one does:** [R] Since version 8 Zotero holds the key itself. Better BibTeX 8 and 9 move the keys there and rename their file only after success. If the person closes the question (this means 'postpone'), if the move fails, or if the add-on was removed, the old file stays (Better BibTeX 9.0.81, content/key-manager/migrate.ts:100-194).
- **What the stand-in does:** packages/library/tests/fixtures/zotero/build-fixture.mjs:250-259 has the file and no key of Zotero's own.
- **What a person gets:** [V] The app takes 'oldKeyFrom2021' where Zotero shows 'okafor2024'. Manuscripts that use the shown keys do not find their sources.
- **Repair:** Take Zotero's own key first, then the file, then Extra. No word changes.

## 6. Calibre: authors written with a comma get a wrong name with a bar in it

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** calibre.ts:129 reads the author's name as it stands in the table 'authors'.
- **What the real one does:** [V] The real Calibre stores a comma as a bar (src/calibre/db/write.py:333; the reader puts it back). 'Okafor, Ngozi' is stored as 'Okafor| Ngozi'. Identifiers have the same rule (write.py:151-154), so a web address with a comma is stored with a bar.
- **What the stand-in does:** calibre.mjs:59-61 has only names of the form 'Given Family'.
- **What a person gets:** [V] The author comes in with the first name 'Okafor|' and the family name 'Ngozi'. 'Martin Luther King, Jr.' comes in with the family name 'Jr'. 'Ministry of Health, Labour' keeps its bar. Web addresses with a comma are broken.
- **Repair:** Put the bar back to a comma before the name is read ([V] this gives family name Okafor, first name Ngozi), and the same for identifiers. No word changes. The fixture needs one such author.

## 7. Zotero, local and online: tags on highlights (codes) are left out, and nothing says so

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The tags of an item are read, but not those of a highlight (zotero-local.ts:364-384; zotero-web.ts:911-933). The record for a highlight has no place for them (packages/library/src/import/bulk/scan.ts:66-89; packages/core/src/model/annotation.ts:6-43).
- **What the real one does:** [R] Zotero's reader lets a person put tags on each highlight. They are held in itemTags like those of an item, and the server sends them as data.tags (xpcom/annotations.js, toJSONSync).
- **What the stand-in does:** Neither the fixture (build-fixture.mjs:241) nor the stand-in server has a highlight with a tag.
- **What a person gets:** [V] A highlight with the tags 'code: trust' and 'theme/economy' comes in without them, and no line mentions it. Who coded passages in Zotero loses the codes without a word.
- **Repair:** Smallest: count them in the existing line 'Not imported from Zotero: ...' (one new word group, so the owner decides). Better: bring them in, which needs a place in the record.

## 8. Zotero group libraries: highlights and comments by colleagues come in without a name

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** Only the field annotationAuthorName is read (zotero-local.ts:382; zotero-common.ts:171; zotero-web.ts:911-933). The part 'meta' of an answer is dropped (zotero-web.ts, asItem).
- **What the real one does:** [R] In a group Zotero shows the name of the person who made the highlight. It takes it from the tables groupItems and users (xpcom/annotations.js:140-152). The server sends it as meta.createdByUser (model/Item.inc.php:4411-4417). The field annotationAuthorName is empty then.
- **What the stand-in does:** fake-zotero.ts:960-972 sends no meta.createdByUser. The fixture has no such rows.
- **What a person gets:** [V] A colleague's highlight and comment come in with no author, local and online. It reads as if it were the researcher's own thought.
- **Repair:** When annotationAuthorName is empty, read the name from groupItems and users, or from meta.createdByUser. No word changes.

## 9. Zotero: the dates of court cases, laws and patents are lost

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/import/zotero-common.ts:203 reads only the field 'date'.
- **What the real one does:** [R] These item types name the date otherwise: dateDecided (case), dateEnacted (statute), issueDate (patent). See Zotero's schema, version 44. The server sends the same names (model/Item.inc.php:4775-4818).
- **What the stand-in does:** build-fixture.mjs:75-80 has none of these types or fields.
- **What a person gets:** [V] A case, a law and a patent come in without any date, from the local folder (tables built from Zotero 10.0.10's own files) and online. The citation says that there is no date.
- **Repair:** Read the three names after 'date'. No word changes.

## 10. Zotero: videos and radio programmes saved with the newer versions lose their author

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The list of roles has no 'creator'; an unknown role becomes 'contributor' (zotero-common.ts:33-37, 253).
- **What the real one does:** [R] Since December 2025 the main maker of a video recording and a radio broadcast is called 'creator' (zotero-schema commit 55a1312). The saver for YouTube says 'author' (YouTube.js:315-352), and Zotero changes a role that does not fit into the main one (data/item.js:1411-1422). For citations Zotero itself treats 'creator' as the author (schema.json:3498).
- **What the stand-in does:** The fixture knows only author, editor, contributor and bookAuthor (build-fixture.mjs:80).
- **What a person gets:** [V] 'A Channel' and 'Mishal Husain' come in as contributors. The citation of a video has no author.
- **Repair:** Add one line to the list of roles: creator becomes author. No word changes.

## 11. Zotero online: typed dates are cut to the year, or dropped

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The product reads data.date, the text as the person typed it, with its own rules (zotero-common.ts:203; packages/library/src/extract/names.ts:69-85).
- **What the real one does:** [R] The server also sends meta.parsedDate, the date as it understood it (model/Item.inc.php:4446-4452). [V] I ran the server's own date code: 15/06/2021, 06/15/2021, 15.06.2021 and '2021 June 15' give 2021-06-15; '2019 Mar 4' gives 2019-03-04; '5th May 2020' gives 2020-05-05; 'c. 1350' gives 1350. With French or German month names it too gives only the year.
- **What the stand-in does:** fake-zotero.ts sends no meta.parsedDate.
- **What a person gets:** [V] All of these dates come in online as the year only, and 'c. 1350' as no date. 'June 2021', 'Jan 5 2020' and '2021-06-15' are right. The same library read from the local folder has the full date, so the two ways disagree.
- **Repair:** Use meta.parsedDate when it is there. No word changes. The stand-in should send it.

## 12. Zotero: comments on highlights lose their line breaks, and Zotero's formatting marks show as text

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** Comment and quote go through a function that makes one line of them (zotero-common.ts:162-187).
- **What the real one does:** [R] Comments in Zotero's reader have several lines and may hold the marks i, b, sub and sup (zotero/reader, src/common/components/common/editor.js:4-5). Titles may hold them too.
- **What the stand-in does:** The fixture has comments of one plain line.
- **What a person gets:** [V] A comment of two lines comes in as 'First line Second line <b>bold</b> and <i>Iliad</i>'. A title comes in as 'Reading <i>Midnight's Children</i> in H<sub>2</sub>O', and so into the citation.
- **Repair:** Keep the line breaks of comments. Take the marks away, or turn them into the app's own form as is done for notes. No word changes.

## 13. Zotero: a highlight that runs over two pages keeps only its first part, and one on a kept web page has no place

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** zotero-common.ts:111-140 reads pageIndex and rects for a PDF and the place in an EPUB. It does not read nextPageRects or a place in a web page.
- **What the real one does:** [R] Zotero stores the second page's part as nextPageRects (zotero/reader, src/common/types.ts:78; src/pdf/page.js:107-153). Highlights in kept web pages have a CSS selector.
- **What the stand-in does:** No fixture has such a highlight.
- **What a person gets:** [V] On the second page nothing is marked, though the quote is whole. A highlight on a kept web page comes in as text without a place.
- **Repair:** Add a second place for the next page. No word changes.

## 14. Zotero: many bibliographic fields are not read, and nothing says so

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** The product reads about 25 field names (zotero-common.ts:39-43, 203-245). As the number of a source it reads only reportNumber (:224).
- **What the real one does:** [R] Zotero's schema (version 44) has many more. For the number: billNumber, docketNumber, publicLawNumber, patentNumber, episodeNumber, documentNumber, number. For courts and parliaments: court, reporter, reporterVolume, firstPage, code, legislativeBody, session, committee. Others: accessDate, language, abstractNote, shortTitle, conference name and place, archive, archiveLocation, callNumber, PMID.
- **What the stand-in does:** The fixture has 19 fields, almost all of them read by the product (build-fixture.mjs:76-79).
- **What a person gets:** [V] A case, a bill, a patent, a standard and an archive letter come in without their numbers, court or archive place. The date of access of a web page is lost, although the app has a place for it (packages/core/src/model/source.ts:159). The run ends with no line about it.
- **Repair:** First step without a new word: read the other number fields into 'number' and accessDate into 'accessed'. The rest needs new places, or one sentence for the owner to approve.

## 15. Calibre: a book without an author gets the author 'Unknown'

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** calibre.ts:129 takes every author's name.
- **What the real one does:** [V] The real Calibre never leaves the author empty. It writes 'Unknown', in the language of its window (src/calibre/db/write.py:212).
- **What the stand-in does:** calibre.mjs:78-88 has books with no author at all. The real file never looks like that.
- **What a person gets:** [V] The source comes in with the author 'Unknown', and so into the citation.
- **Repair:** Leave the name out when it is the only author and is 'Unknown'. Other languages need Calibre's list of that word. No word changes.

## 16. Calibre: series, language, description, rating, own columns and the highlights of its viewer are left out, and nothing says so

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** calibre.ts reads books, authors, tags, publishers, identifiers and data (formats) only.
- **What the real one does:** [V] A library made with the real Calibre 9.21.0 has the tables books_series_link, books_languages_link, comments, ratings, custom_columns and annotations, filled.
- **What the stand-in does:** The fixture does not have these tables (calibre.mjs:22-33), so no test can notice.
- **What a person gets:** [V] The import ends without a line about what stayed behind. Highlights made in Calibre's viewer are lost without a word.
- **Repair:** Read the series and its number at once: the app has the places collectionTitle and collectionNumber. For the rest one sentence is needed, which the owner must approve.

## 17. Zotero on this computer: the items of group libraries are left out, and nothing says so

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** The local import reads library 1, the person's own (zotero-local.ts:213, 639-648). The import page names group libraries only for the web way (packages/ui/src/screens/import/StepSource.tsx:29-30).
- **What the real one does:** [R] The one file zotero.sqlite holds the person's own library and every group library (table 'libraries').
- **What the stand-in does:** The fixture has one group item (build-fixture.mjs:29-30). The tests check that it stays out, not that the person is told.
- **What a person gets:** [V] Items of a group are not brought in, and the notes of the run are empty. A researcher who works mostly in a shared library sees a small import and no reason.
- **Repair:** Count them and say it in the existing line 'Not imported from Zotero: ...'. New words, so the owner decides.

## 18. Zotero online: text files are called 'web page snapshots'

Harm: wrong-sentence. How it was found: ran it. Listed before: no

- **What the product asks:** zotero-web.ts:1155-1159 treats every attachment of a type 'text/...' as a kept web page.
- **What the real one does:** [R] Zotero has text/plain and text/csv attachments. A kept web page is text/html.
- **What the stand-in does:** No attachment of another text type is in the tests.
- **What a person gets:** [V] The files interview7.txt and table.csv lead to 'Not imported from Zotero: 2 web page snapshots.' The app takes no text files in either way, but here it gives the wrong reason. The local import says it rightly.
- **Repair:** Treat only text/html and application/xhtml+xml as a kept page. The existing words for a type that is not supported then apply. No new word.

## 19. Zotero online: after several wrong keys the app blames the internet connection

Harm: wrong-sentence. How it was found: read it in the real source. Listed before: no

- **What the product asks:** The key check asks /keys/current. An answer 429 that stays becomes 'offline' (packages/library/src/import/zotero-web-account.ts:195-204).
- **What the real one does:** [R] After more than five refused keys within five minutes the server answers 429 'Too many authentication failures' to every key from that address, without a waiting time (controllers/ApiController.php:270-292).
- **What the stand-in does:** The stand-in answers 403 to every wrong key, however many there are (fake-zotero.ts:657).
- **What a person gets:** Who mistypes the key several times reads 'Zotero could not be reached; check the internet connection.', even when the last key is right, for up to five minutes. [V] With this answer the check ends as 'offline'.
- **Repair:** Give a 429 the reason 'zotero-error' with its approved sentence ('answered with an error. Try again later.'). No new word.

## 20. Zotero online: a waiting time that is not a whole number is not kept

Harm: small. How it was found: inferred. Listed before: no

- **What the product asks:** packages/library/src/lookup/http.ts:1023-1029 reads Retry-After as whole seconds or as a date.
- **What the real one does:** [R] The server writes the result of a division (controllers/ApiController.php:779). [V] That line of code gives '12.5' or '33.333333333333' when the numbers do not divide evenly. Which numbers the live service uses is not public.
- **What the stand-in does:** fake-zotero.ts:591-597 sends whole seconds only.
- **What a person gets:** [V] '12.5' is read as 0 seconds, and '33.333333333333' as nothing. The app then asks again too early and may end the run as 'could not be reached'.
- **Repair:** Accept a fraction and round it up. No word changes.

## 21. Zotero online: with a key that may not read files, the app still asks for every file

Harm: small. How it was found: read it in the real source. Listed before: no

- **What the product asks:** For each attachment the product asks for the file, gets 403, and then checks the library again (zotero-web.ts:555-573).
- **What the real one does:** [R] Since April 2026 the server counts the answers 400, 401 and 403 of a user, and may then answer 429 'Too many invalid requests' to all requests of this user (controllers/ApiController.php:719-738, 903-914, 1778-1789). The live numbers are not public. The published sample only writes a log line.
- **What the stand-in does:** The stand-in has no such budget.
- **What a person gets:** [V] 25 files made 25 refused requests and 25 more checks. A large library makes thousands. If the live limit is on, Zotero refuses this person's other requests for a time [I].
- **Repair:** Remember the first refusal of that kind for the rest of the run and give the other files the same existing note. No word changes.

## 22. Calibre: the kept original of a converted book comes in as a second file

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** calibre.ts takes every row of the table 'data' as a file of the book.
- **What the real one does:** [V] When a book is converted to its own format, Calibre keeps the old file as ORIGINAL_EPUB (src/calibre/db/cache.py:1900-1912).
- **What the stand-in does:** The fixture has no such row.
- **What a person gets:** [V] The source has two nearly equal files.
- **Repair:** Leave out formats that begin with ORIGINAL_ when the format itself is there. No word changes.

## 23. Zotero: highlights that another program wrote inside the PDF come in as if made in Zotero, and highlights in EPUB books and web pages lose their order

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** The column isExternal is not read (zotero-local.ts:382). A sort number is kept only for a PDF (zotero-common.ts:174-175).
- **What the real one does:** [R] Zotero marks such highlights as external and read-only (xpcom/annotations.js, toJSONSync). It gives EPUB and web page highlights sort numbers of another form (zotero/reader, src/dom/epub/epub-view.ts:544-582; src/dom/snapshot/snapshot-view.ts).
- **What the stand-in does:** The fixture has only isExternal 0 and PDF highlights.
- **What a person gets:** [V] An external highlight comes in like any other. It is also still inside the PDF file, so it may show twice at the same place [I]. [R] Highlights of an EPUB book are not sorted by their place.
- **Repair:** Read isExternal and decide whether to leave these out. Keep the other sort numbers. No word changes.

## 24. Zotero online: one page of 100 entries that is larger than 10 MB ends the whole import

Harm: small. How it was found: inferred. Listed before: no

- **What the product asks:** zotero-web.ts:187 sets 10 MB for one answer. A larger one ends the run as too large.
- **What the real one does:** [R] Notes in Zotero may be very long, and the server sends up to 100 entries in one answer.
- **What the stand-in does:** The stand-in has short notes.
- **What a person gets:** [I] A run of very long notes next to each other would stop the import of the whole library. This is rare.
- **Repair:** Ask for such a page again in smaller steps (limit=25). No word changes.

## 25. Answer to the question about the version: the fixture copies the database of Zotero 7, which is also that of Zotero 8, not today's

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** zotero-local.ts:119 and the queries after it name the tables and columns that are read.
- **What the real one does:** [R] The number at the top of Zotero's userdata.sql: 7.0.0 to 8.0.5 = 123, 9 = 125, 10.0.0 = 129, 10.0.10 (the current release) = 131, the test version of 11 = 133. The tables for items, attachments and annotations are the same in 7.0.32 and 8.0.5, and differ in 10. Every table and column that the product reads is still there under the same name [V: a database made from the SQL files of 10.0.10 is read rightly].
- **What the stand-in does:** packages/library/tests/fixtures/zotero/build-fixture.mjs:2-12 says 'Zotero 7'. It has 7 item types, 19 fields and 4 kinds of creator. The newer names (citationKey, creator, dateDecided and others) are not in it.
- **What a person gets:** Nothing breaks because of the version itself. But the poor fixture hid the lost dates, authors, numbers and keys above.
- **Repair:** Build the fixture from Zotero 10's own SQL files and its schema.json, with one item of each kind, a tagged highlight, a highlight by a colleague and one over two pages. Nothing on a screen changes.

## Equal

- [V] Local Zotero: a database made from the SQL files of Zotero 10.0.10, opened as Zotero 10 opens it (exclusive, with a write-ahead log and no -shm file), is read rightly while it is open and after it is closed.
- [R] Local Zotero: all tables and columns that the product reads have the same names in the database versions 123, 125, 129, 131 and 133. system.sql is 32 throughout. Zotero 7 to 9 use a rollback journal, 10 a write-ahead log; the tests cover both.
- [R] Local Zotero: annotation types 1 to 6, link modes 0 to 4, the person's own library = 1, items and collections in the bin, the native field citationKey, and all item types have a match in the product's lists. The coordinates of a highlight use the same page points in both programs.
- [V] Notes as Zotero writes them become readable Markdown. [R] The table of Better BibTeX 7.0.77 is as in the fixture.
- [R] Finding Zotero's folder: the usual place and the settings dataDir and useDataDir are read as Zotero itself does (apps/library-service/src/routes/zotero.ts:105-135; dataDirectory.js:40-46, 83).
- [R] Online, reading lists: Last-Modified-Version on every list; Total-Results; limit cut to 100 for whole items and unlimited for keys and versions; itemKey with up to 100 keys (the product asks 50); includeTrashed with since; 'deleted: 1' for the bin; the lists of /deleted; children of binned items; creators, tags, collections, relations and dateAdded.
- [R] Online, changes during a read: the server ignores If-Unmodified-Since-Version on reads. The product's second check (the version on each answer) covers that. An answer 304 for the whole library is handled.
- [R] Online, keys and groups: /keys/current leaves out what is not granted; a key without notes hides notes; the list of groups; a deleted group answers 404; unset tag colours answer 404. These answer most points of the plan's list 'What only a real Zotero account can prove'.
- [R] Online, files: 403 and 404 (also for files kept on a WebDAV server) are recognised. A 404 with a key does not count in the server's budget of bad requests. The headers Zotero-File-MD5, -Size, -Modification-Time and -Compressed are read as they are sent. The signed address is valid for 60 seconds.
- [R] Online, zipped files: Zotero zips only text files and attachments of several files, sends the checksum of the file itself, and uses plain names. Old coded names fall back to the first entry in the ZIP.
- [R] Online, waiting: Backoff and Retry-After in whole seconds and as a date are kept; 429 and 503 are tried again.
- [V] Calibre: a library made with the real Calibre 9.21.0 (user_version 28, rollback journal) has all tables and columns that the product reads. File paths and names are right, also for names with a comma. Tags, publisher, ISBN, DOI, ISSN and web address are read. A book without a date (0101-01-01) gets no date. A book without a file comes in as a record.

## Not compared

The live services were never asked. So these points rest on public source code and public posts: whether the live server already refuses a 'start' above 50,000, which host it redirects files to today, and its real limits. One sync and one file download by the owner with a real key would settle the first two differences.

Not looked at: file locks on the Mac and on Windows; databases of Zotero 5 and 6; saved searches, feeds and My Publications; the file format Zotero RDF; the test version of Zotero 11 beyond its tables; Calibre's notes and extra data files; other languages' word for 'Unknown'; the desktop window of Calibre itself (I used its command line and its own library code).

How to read 'how': where the real server's rule was only read, I chose 'read it in the real source' or 'read it in the documentation', although the product's own behaviour was run in each of the first three cases. The marks [V], [R] and [I] in the texts say which part is which.

One remark for all repairs of data already brought in: the next import passes by items that did not change in Zotero. So wrong dates, names and missing tags stay as they are until a separate step reads them again.

Left out because they are already listed: FR-132 (2) linked files with a base folder, FR-800 (2), FR-457, FR-506, FR-694, FR-697, FR-978. I searched both lists of known faults again for each finding above: none is there.

Nothing was changed in any repository. The small programs and their results are under (session folder)/realtools/zotero-calibre/mine/ (sync1.mts shows the first two differences as whole syncs; web1 to web5, local10, local11, calread, cal1 to cal3 and dates2.php show the others). The checksum of the downloaded Calibre program could not be compared with the published one, because that page was refused here.
