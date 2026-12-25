# refute-real:find-services

> Written 25 December 2026 UTC by a second reader who tried to refute the report `find-services.md` in this folder (R1169). Where the two differ, this one counts. Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone.

## verdicts

### 1. OpenAlex's short 'wait one second' is taken for 'today's free allowance is used up'
- **stands:** True
- **why:** I ran the app's own code against refusals built as OpenAlex's public front-server source builds them. With one reference every 1.5 seconds and a new account's key, the service refused at reference 200, with 80 per cent of the day still left. The app then left OpenAlex alone for 14 hours. With one reference every 3.5 seconds or slower it never happened in 500. My programs are in (session folder)/realtools/find-services-check/run (this one: c01-pace.ts; run any of them from the folder above with 'unshare -n sh go.sh <name>').
- **corrected:** It needs more than one search every three seconds on average and a key from an account made since 3 November 2026, or a keyless address that many people share (10 requests a second). For the rest of the day a reference that Crossref does not settle asks 'Choose', and what Crossref lacks waits. The service has more such reasons than the two named, for example a search with many ORs. Repair: the answer's `reason` decides. Without a reason, a wait of more than a minute means used up; a short wait is an ordinary one.
- **test:** packages/library/src/find/search.test.ts:639 ('only a 429 that positively shows the daily allowance spent pauses'): add the real first-dollar refusal and the real per-second refusal, body and headers. Expected: no pause, and the search is asked again. Line 650 (daily words with a wait of one second) pins today's fault and changes. The stand-in becomes true when packages/library/tests/fixtures/find/openalex-budget-429.json holds the real daily refusal with its headers, and two new files hold the other two. runner.test.ts:206 and people.test.ts:199 and 526 use the same invented body.

### 2. Find and acquire says 'Record complete', but the record has no volume, issue, pages or ISSN
- **stands:** True
- **why:** I ran Find on an answer that holds only the fields the app asks for. The record had no volume, issue, pages or ISSN, and the state was 'Record complete'. I then read Crossref's own public source (gitlab.com/crossref/rest_api, src/cayenne/api/v1/query.clj, 'select-fields'). Volume, issue, page, article-number, ISSN, translator, publisher-location, published-print, approved and degree may all be asked for.
- **corrected:** Right. One warning for the repair: `edition-number`, `language` and `institution` are not on the real list. One unknown field gets the whole search refused (validate.clj, 'validate-selects'), so every Crossref search would fail. The edition can only come from asking for the DOI itself, and there `select` does not work.
- **test:** packages/library/src/find/search.test.ts:27 pins the short list. New test in runner.test.ts: after a sure article the record holds volume, issue, pages and ISSN. The stand-in becomes true when the Crossref double gives back only the fields named in `select`, and refuses the request when a name is not on the real list.

### 3. Titles with italics or small capitals come with tags; the app keeps the tags and then distrusts the right DOI
- **stands:** True
- **why:** I ran five such titles. The import's confidence falls from 0.97 to 0.6, and the DOI and the journal are left out. In Find four of the five ask 'Choose'. Crossref's public source stores the publisher's marked-up text as it is (src/cayenne/formats/unixref.clj:1088-1092). The repository's own recorded real answers hold 'Social &amp;amp; Behavioral Sciences' as a book title.
- **corrected:** Right. In a printed reference the italics tag shows as italics, but the coded '&' and the small-capital tag are printed raw. The tags in use are b, i, u, ovl, sup, sub, scp and tt. Crossref also glues words around a tag ('The Chinese<i>Hukou</i>System'), so a comparison should try both readings: the tag as nothing, and the tag as a space. There is no plain title to ask for instead.
- **test:** packages/library/src/lookup/lookup.test.ts (mapCrossref) and an import test with the real title 'The Chinese<i>Hukou</i>System at 50' and a file whose own title is 'The Chinese Hukou System at 50'. Expected: a clean title, the DOI kept, confidence 0.97. The stand-in becomes true when the Crossref fixtures hold a title with a tag and one with a coded '&'.

### 4. The website that hosts a book is stored as the book or journal it appeared in
- **stands:** True
- **why:** I ran it: 'In Princeton University Press eBooks. Princeton University Press.' Every source of OpenAlex carries its kind; for a whole book it is 'ebook platform' (data_sources.md). The app does not read the kind.
- **corrected:** Wider than told. It is not only what OpenAlex alone knows. Every whole book that both services give in an ordinary Find gets the website, because the merge fills Crossref's empty field from OpenAlex. And a whole book in a series comes from Crossref with the series as its container (public source: convert.clj, 'item-container-titles'). The app then cites it 'In Semitic Languages and Cultures.' The record has a field for the series, and Open Library, RIS, BibTeX and Zotero already fill it.
- **test:** packages/library/src/find/search.test.ts: a monograph from both services has no container; a whole book with a container title gets it in the series field. The stand-in becomes true when the OpenAlex fixtures carry the source's `type`, as every real answer does. packages/ui/src/components/ChooseWorksDialog.test.tsx:31-32 and 347 show the wrong form.

### 5. Wrong dates: an invented 1 January, and the online year in place of the printed year
- **stands:** True
- **why:** I ran both. An issue printed in February 2021 got 28 November 2020. A work with only a year got 1 January 2020. Crossref's public source says that `issued` is the earliest of the posted, printed, online and other dates (convert.clj:106). OpenAlex says in `publication_date_precision` when the day or the month is only a filler (data_works_attributes.md:55-60).
- **corrected:** Right. Add: some university presses' books carry 31 December for a date that is only a year (a recorded real answer has 31 December 1979). For the repair `published-print` first, then `issued` is enough; the real service also puts a date without a medium into `published-print`, and it may be asked for in a search.
- **test:** packages/library/src/lookup/lookup.test.ts:509 pins '1999-01-01'. With the precision 'year' the right answer is '1999'. New Crossref case: online 2020-11-28, printed 2021-02, expected 2021-02. The stand-ins become true when the OpenAlex fixtures carry the precision and the Crossref fixtures carry both dates.

### 6. A Bulk Import crawls, as if it hung, once OpenAlex's free day is used up
- **stands:** True
- **why:** I ran it with a clock of my own. Each search waited 180 seconds and made 4 requests. A file can need two searches, and files go one after another.
- **corrected:** Only Bulk Import does this. Attaching by hand and the watched folder do not wait. It meets only projects that are declared to hold no identifiable data. Without a key the day is used up after 100 searches for the whole network address, for example a university, so it comes soon. The same waits come during OpenAlex's own pauses for maintenance.
- **test:** packages/library/src/import/bulk/bulk-asked-to-wait.test.ts: five files without a DOI, and the real daily refusal on every title search. Expected: at most one wait, and the later files are not asked about. The stand-in becomes true when the import tests hold that refusal with its real headers; today they give a right work or nothing.

### 7. OpenAlex's search of works does not look at authors' names, and every word must match
- **stands:** True
- **why:** I ran OpenAlex's own query builder without a network: its public source, with the public search library it needs in a folder of its own. For 'Willis, Learning to Labour' it reads the title, other titles, the abstract and the full text. Every word must match in them. No field with a name is read (c07_fields.py).
- **corrected:** Worse for Find than told. Find sends the whole typed line. For a full reference the journal, the volume and the page numbers must then all stand in the work's own text. So OpenAlex gives almost nothing for a reference in a usual style, and only Crossref answers. A name can match by chance through the full text. A work that only OpenAlex knows ends as 'Not found'; the title alone would have found it and asked 'Choose'.
- **test:** packages/library/src/find/search.test.ts and lookup.test.ts: 'Willis, Learning to Labour' must still find the work. The stand-in becomes true when it answers a search only if every word, small words left out, stands in the work's title or abstract. Today it answers any text.

### 8. A library whose link names it after the question mark loses its name: 17 per cent of the public list
- **stands:** True
- **why:** I counted the public list again with the app's own code. Of 432 secure addresses, 68 lose the part that names the library, and 7 more are read as a sign-in address that does not exist. That is 75, or 17 per cent.
- **corrected:** Right. Of all 518 addresses 13 per cent lose the name; 86 ordinary http ones are refused with a sentence. What the library's page then shows is inferred. Keep `profile` too, beside institution, vid, custid, groupid and authtype. Keep nothing that looks like a session.
- **test:** packages/library/src/find/where.test.ts:35, 71-76 and 184 pin the loss. New cases from the public list: one address with `vid`, one with `institution`, one with `custid` and `groupid`. Expected: the name is in every link that the app opens. No stand-in is at fault; the examples in the test are too few.

### 9. A library's resolver is told only the DOI or the ISBN, which many ignore
- **stands:** True
- **why:** Read in public help pages: one supplier writes that Primo does not resolve by DOI by default, another that Alma does not recognise a DOI by default. Zotero sends the kind, title, journal, volume, issue, pages, year and author.
- **corrected:** The empty answer at a given library is inferred. The short form was fixed in the plan (line 294). So it is a decision as well: the library is then told the title too, and the owner should know that.
- **test:** packages/library/src/find/where.test.ts:238-248 pins the exact short address. Expected afterwards: kind, title, journal, year, volume, first page and the first author's family name are in it when they are known. No stand-in is at fault.

### 10. The Directory of Open Access Books never finds a book that has a subtitle
- **stands:** True
- **why:** I ran it. With 'Title' alone a copy is offered; with 'Title: Subtitle' nothing is, even when the right book is in the answer.
- **corrected:** True, but it is the smaller half. With the real form of the answer no book is found at all, with or without a subtitle, because the app looks for the file in a place where the real answer does not have it (see the first extra). Repairing the subtitle alone would help nobody. The Internet Archive has the same subtitle rule.
- **test:** packages/library/src/find/free-copy.test.ts:670-690 pins that a subtitle on one side only is another book. New case: the record 'Title: Subtitle', the answer with the title and the subtitle in two fields. Expected: offered. The stand-in must first take the real form (first extra).

### 11. The Internet Archive now often sends downloads to hosts that the app refuses
- **stands:** True
- **why:** Three public records show it, the newest of 4 December 2026. One is an EPUB of Project Gutenberg sent to dn721905.ca.archive.org, one is about PDFs. So books are met too, not only sound.
- **corrected:** Stronger than told. Repair: allow the dn-number hosts under ca.archive.org, or every host that ends in .archive.org.
- **test:** packages/library/src/find/fetch-file.test.ts:177 knows only ia800000.us.archive.org. Add a redirect to dn720303.ca.archive.org; expected: the file is stored. free-copy.test.ts:227 pins the list of hosts.

### 12. Library of Congress: people a book is about are stored as its authors
- **stands:** True
- **why:** I ran the app on a record in the form of the Library's own converter. The person the book is about became an author.
- **corrected:** Right, but rarely met. Open Library is asked first, and the Library of Congress only when Open Library does not know the ISBN, and never in an encrypted project, which is the default. Two more faults in the same place: a report by an organisation gets no author, and the publisher keeps its last comma.
- **test:** packages/library/src/lookup/lookup.test.ts:445-485. Add a record whose subject holds a name (expected: not an author) and one whose author is an organisation (expected: its whole name). The stand-in becomes true when it is a record made by the Library's own converter.

### 13. A DOI or an ISBN typed into Find and acquire always ends as 'Not found'
- **stands:** True
- **why:** I ran a bare DOI, a bare ISBN and an arXiv number. The right work scores 0.10 and is refused. With the title and the author typed too, the app asks 'Choose'.
- **corrected:** For a DOI the real Crossref does not even look. Its search text holds years, volume, issue, pages, ISSN, ISBN, titles and names, but no DOI (public source: convert.clj, 'item-base-content' and 'item-bibliographic-content'). So the right work never comes back. For an ISBN without hyphens it can come back, and then the app refuses it. The design promised a title and an author only, so this is a wish rather than a broken promise.
- **test:** packages/library/src/find/search.test.ts: a typed DOI is looked up as a DOI, and the work is sure. The stand-in becomes true when its Crossref search gives nothing for a DOI, as the real one does.

### 14. The subtitle is written twice when the title already has it
- **stands:** True
- **why:** I ran it: 'Class and Taste: A Study of Reading Groups in Madrid: A Study of Reading Groups in Madrid'. The import then distrusts the right DOI: 0.6, no DOI, no journal.
- **corrected:** Right. The case 'Deep Play:' with its subtitle in the second field is handled correctly today and must stay so. Zotero avoids the doubling.
- **test:** packages/library/src/lookup/lookup.test.ts (mapCrossref) and an import test. The Crossref answer has the full title and the same subtitle again. Expected: the subtitle once, and the DOI kept. The stand-in becomes true with such an answer; today every subtitle in the fixtures is missing from the title.

### 15. Open Library: a book added by hand comes without an author
- **stands:** True
- **why:** Read in Open Library's public source (addbook.py, '_make_edition', lines 535-555). A book added through the short form gets its author on the work, not on the edition. The app reads only the edition.
- **corrected:** Most books there come from library records, and those name the author on the edition. So it is met for books that a person typed in by hand.
- **test:** packages/library/src/lookup/lookup.test.ts:410-429. Add an edition without authors that points to a work with authors. Expected: the authors are there. The stand-in becomes true with this second kind of edition; today all name the author.

### 16. Elicit: 'your plan has no access' is shown as 'did not accept the key', and a spent allowance as 'could not be reached'
- **stands:** True
- **why:** Read in Elicit's public documentation and in the app. 401 is for the key only. 403 says that the plan has no access and names Pro or above. 402 says that the allowance or the spending limit is used up, and when it comes back. The app takes 401 and 403 as one, and 402 as a failure (packages/library/src/find/elicit.ts:186-198).
- **corrected:** Right. The sentence for the plan exists already ('Needs your Elicit API key (Pro plan or higher)'). The spent allowance needs a new sentence from the owner.
- **test:** packages/library/src/find/elicit.test.ts with the documented 403 and 402 bodies. Expected: 403 means the plan, 402 means used up, 401 alone means the key. The stand-in becomes true with these three bodies.

### 17. OpenAlex's free allowance no longer comes back at midnight UTC
- **stands:** True
- **why:** Read in the service's documentation and in its public source (dailyReset.ts). Since 16 December 2026 each key's day begins at its own hour. The header `x-ratelimit-reset` says when.
- **corrected:** Right. The app's rule 'never later than midnight' makes the waiting entries ask again at midnight, be refused and wait again. The sentence 'until tomorrow' can be wrong in both directions, so a word on a screen changes.
- **test:** packages/library/src/find/search.test.ts:618-634 pins midnight. Expected afterwards: a reset in 20 hours pauses 20 hours. Line 608 (no reset named) may keep midnight. The stand-in becomes true with the real header on every daily refusal.

### 18. An author's list of works fails when many of the works have a hundred authors
- **stands:** True
- **why:** I worked it out from two recorded real works. A work is about 20 kB without its authors, and each author adds 700 to 1,130 bytes. The app stops at 5 MB. A list shows at most 100 authors for a work.
- **corrected:** The limit is passed when about 31 to 45 of the 100 works on a page have a hundred authors. That is rare in social science and usual in global health or genetics. Asking for 50 works a page would also repair it.
- **test:** packages/library/src/find/people.test.ts: a page of 100 works, 45 of them with 100 authors each, built from the recorded real work. Expected: the list appears. The stand-in becomes true when it obeys `select` and has works of real size.

### 19. OpenAlex's newer kinds of work become 'other'
- **stands:** True
- **why:** I ran nineteen of the kinds through the app. Book review, conference paper, conference abstract, data paper, software paper, reference entry, standard, study registration, retraction and erratum all become 'other'.
- **corrected:** Right, and the printed reference is wrong as well: a review from a journal is cited 'In Contemporary Sociology (Vol. 50, Issue 2, pp. 164-166). SAGE Publishing.' There are about 19 million conference papers and 4.6 million book reviews. When the kinds are mapped, keep the mark 'book review' for the choice in Find (see the second extra).
- **test:** packages/library/src/lookup/lookup.test.ts: a table over the 25 kinds of the documentation, each with the kind the app should store. The stand-in becomes true when the fixtures use the present names.

### 20. Europe PMC's PDF address fails for days at a time, and one 404 is final
- **stands:** True
- **why:** Read in the archive's public group. The address was down from about 11 March to 9 April 2026. On 15 July 2026 people again reported 404 'for the last few days'.
- **corrected:** Right. The sentence for a passing failure exists, so no new word is needed.
- **test:** packages/library/src/find/fetch-file.test.ts and runner.test.ts: europepmc.org answers 404 for a copy that the search has just named. Expected: it is tried again later and does not end as 'No open copy'. The stand-in becomes true with a 404 first and the file later.

### 21. PubMed Central gives a program a web page in place of the PDF, and its rules forbid such downloads
- **stands:** True
- **why:** Read on the archive's page for programs. It names four services as the only ones for automated retrieval, and the ordinary file address is not among them. Zotero's public source names a check page there that a browser must solve.
- **corrected:** It does little harm today. The app refuses the web page safely, and the person reads that the copy could not be downloaded. Repair: show PubMed Central as a link and take the file from Europe PMC.
- **test:** packages/library/src/find/free-copy.test.ts:227 pins the two hosts on the download list. Expected afterwards: such an address is offered as a link only. The stand-in becomes true when that host answers with a web page, not with a PDF.

### 22. Crossref allows only one search a second without an e-mail address
- **stands:** True
- **why:** Read on Crossref's page on access. Since 1 December 2025: without an address one search a second and five DOIs a second, one request at a time; with an address three searches and ten DOIs, three at a time.
- **corrected:** Mostly not seen. The app sends one request at a time, so it goes over the limit only when answers come in less than a second. Then it waits and asks again.
- **test:** packages/library/src/lookup/http-pacing.test.ts: two searches in a row without an address start at least a second apart; two DOIs keep today's pace. The stand-in becomes true when it refuses the second search inside one second.

### 23. The Library of Congress now has a secure address on the ordinary port
- **stands:** True
- **why:** Read in the Library's own public notes (lcserver.txt): https://lx2.loc.gov/sru/lcdb. The app still uses port 210 without encryption (packages/library/src/lookup/loc.ts:12).
- **corrected:** More than a missed chance. I ran the case of a network that silently blocks port 210. One ISBN then took 45.6 seconds: four tries of ten seconds and the waits between them. That happens for every book that Open Library does not know, so a large import becomes very slow. Letting encrypted projects use the new address changes docs/adr/0011-metadata-sources.md:83-95. Nobody has asked the new address yet; it belongs on the list of checks by hand.
- **test:** packages/library/src/lookup/lookup.test.ts:445-485: the request goes to the secure address. A second test: when the address never answers, later books in the same run are not held up again. The stand-in becomes true at the new address with the same record.

### 24. Unpaywall refuses some e-mail addresses, and 'Test' calls that 'Could not be reached'
- **stands:** True
- **why:** Read in Unpaywall's public source (views.py:195-268). It answers 422 when no address is given, for addresses at example.com, for YOUR_EMAIL and for some more placeholders.
- **corrected:** Small, but wider than told. It also refuses many invented-looking gmail addresses that come from one place. During a run every entry then says 'Some services could not be reached, so a free copy may still exist', which sends the person to the network.
- **test:** packages/library/src/find/settings.test.ts with the real 422 answer. Expected: a result of its own that points to the address (needs a word). The stand-in becomes true when it refuses the same placeholder addresses.

### 25. Crossref glues the place to the publisher: 'Oxford University PressNew York'
- **stands:** True
- **why:** It stands in a recorded real answer in the repository (crossref-find-vaisey-motivation.json), and I ran it into a printed reference. The service passes on what the publisher sent (unixref.clj:499-504); the place has a field of its own, which is empty here.
- **corrected:** Right.
- **test:** packages/library/src/lookup/lookup.test.ts with that recorded chapter. Expected: publisher 'Oxford University Press', place 'New York'. The stand-in is already true; only the test is missing.

### 26. Two other sign-in forms of libraries are read wrongly
- **stands:** True
- **why:** I ran both addresses. Each gives a sign-in link that does not exist. The right form of the OpenAthens one stands in its public help: https://proxy.openathens.net/login?qurl=.
- **corrected:** Small. What page the person then gets is inferred. FR-589 is near.
- **test:** packages/library/src/find/where.test.ts: www-jstor-org.eu1.proxy.openathens.net and 0-www-jstor-org.library.example.edu. Expected: not accepted, so the sentence for an unknown link is shown. No stand-in is at fault.

### 27. A reference written in a usual style always asks 'Choose', even with one right answer
- **stands:** False
- **why:** The behaviour is real; I ran it. But no stand-in and no belief about a real service is at fault. It is the decided rule (the plan, line 450; the design, 'Not in this version'). 'Always' is also too strong: a reference with one initial is still sure, and so is one with full names and no journal or pages.
- **corrected:** It is a decision for the owner, not a fault. Before the rule is made looser, note the second extra: the present rule already takes a review for the book, so it is too loose there. What I compared and found equal: a DOI asked at OpenAlex is answered without a redirect; a merged work is followed inside the service; the form of Elicit's answer; Open Library's dates written in many ways, its redirect and its 'not found'; pasted punctuation in a search; the length limit of a search; the true daily refusals of OpenAlex; library links of the EZproxy kind and the ordinary OpenAthens link.
- **test:** None as a fault. If the owner wants the looser rule: search.test.ts with real references in three usual styles, together with the reviews of the second extra.

## extra

### 1. Directory of Open Access Books: the app looks for the file where the real answer does not have it, so no free book is ever found there
- **ask:** packages/library/src/find/free-copy.ts:401-427 asks /rest/search?query=dc.title:"..."&expand=metadata,bitstreams and takes a file only from `oapen.identifier.downloadUrl` or from a PDF or EPUB among the bitstreams.
- **real:** The address of the file stands in `dc.identifier`, for example https://library.oapen.org/bitstream/20.500.12657/62321/1/external_content.pdf. Calibre's public plugin takes it from there (doab_plugin.py:28-67), and JabRef reads the same field. A public check of 3 November 2026 found only a thumbnail and export files among the bitstreams. No public page names the field `downloadUrl`. The live service was not asked.
- **standIn:** packages/library/src/find/free-copy.test.ts:405-431 has both invented places, written from memory.
- **person:** 'No open copy' for every book that the directory has, with or without a subtitle. I ran the real form of the answer through the app: nothing is offered. With the invented form a copy is offered.
- **harm:** feature-broken
- **how:** ran it
- **repair:** Read `dc.identifier` values that end in .pdf or .epub, turn http into https for library.oapen.org, and show other addresses as links. Then repair the subtitle. No word on a screen changes. One look at a real answer in a browser would settle the form for good.
- **listed:** FR-1040 (3) in part; FR-480 (the look at a real answer is still open)

### 2. Find takes a review of a book for the book itself, without asking
- **ask:** packages/library/src/find/search.ts:74 and 76 (five results each), 832-863 (when the app is sure). It wants the title, a typed name that fits ANY author, and a year only if one was typed. It never looks at the kind of work or at the order of the names. The import: packages/library/src/import/resolve.ts:592-624.
- **real:** Journals register a review under the book's own title, and often name the book's author as a second author. The repository's own recorded real answer shows it (tests/fixtures/lookup/crossref-find-lamont-boundaries.json): 10.2307/3089465 is a review in Contemporary Sociology, 2002, by Fantasia, with Lamont as second author. OpenAlex holds about 4.6 million works of the kind 'book-review' (data_work-types.md).
- **standIn:** The hand-made OpenAlex answers hold the book itself. No test types the title of a reviewed book.
- **person:** She types 'Lamont, The Dignity of Working Men: Morality and the Boundaries of Race, Class, and Immigration'. The app is sure and stores the review. Printed: 'Fantasia, R., & Lamont, M. (2002). ... Contemporary Sociology.' The same with '2001' typed, because one year of difference is allowed. With '2000' it asks, but the review stands first in the list. Importing the book's own file fills the record with the review's details, and it waits for a check with 0.8.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Never be sure when OpenAlex calls the work a book review, or when the typed name fits only a later author of a journal article. Put a book before an article in the list. In an import keep such a work only as a suggestion. No word changes; 'Choose' exists.
- **listed:** no

### 3. A chapter or a conference paper from a series gets the series' name as its book, and the book's own title is lost
- **ask:** packages/library/src/lookup/crossref.ts:92 and packages/library/src/find/search.ts:189 and 211 take the first of the container titles. The table of kinds (crossref.ts:36-52) does not know 'other'.
- **real:** Crossref's public source puts the outermost container first: the series, then the book (gitlab.com/crossref/rest_api: unixref.clj:1291-1339 and 1216-1238, item_tree.clj 'path-to' and 'centre-on', convert.clj:177-188). The Zotero forum shows it for a real chapter (thread 127144, October 2025). One real answer of April 2024 has the other order (10.1007/978-3-030-27322-4_2). A part of a book can also have the kind 'other'. OpenAlex names the series as well (data_sources.md:36-43); the book's title stands in `parent_works`.
- **standIn:** Every Crossref fixture, recorded or made by hand, has one container title only.
- **person:** 'Lopez, A. (2021). Class and Taste in Madrid. In A Series of Handbooks (pp. 11-29).' The Handbook of Cultural Sociology is named nowhere. Find is sure and says nothing. Chapters from publishers that work in series are very common in social science. A part of the kind 'other' is stored as 'other'.
- **harm:** wrong-result
- **how:** ran it
- **repair:** With two container titles take the last as the book and put the first into the series field, which exists. Where OpenAlex's answer is at hand, its source of the kind 'book series' tells which is which. Take 'other' with an ISBN and a container as a chapter. For OpenAlex read `parent_works`. No word changes.
- **listed:** no (FR-1038 (3) is near)

### 4. An import takes any work with the same title, whoever wrote it, and drops the author that the file names
- **ask:** packages/library/src/import/resolve.ts:435-445, 604-612 and 618-624: only the titles are compared.
- **real:** OpenAlex's search does not look at authors (shown with its own query builder). So the first hit with the same title can be another person's work.
- **standIn:** packages/library/tests/fixtures/lookup/openalex-search.json holds the right work with the right authors. packages/library/src/import/resolve-titles.test.ts:179-184 answers without any authors.
- **person:** A PDF by Ana Lopez, 2019, becomes John Smith, 1987, in the 'Journal of Other Things'. The file's own author is not shown. The item waits for a check, with a general sentence that does not say why. If the person has lowered the limit for the batch, it is accepted. Only projects without identifiable data search by title.
- **harm:** wrong-result
- **how:** ran it
- **repair:** When the file's own author or year is known and does not fit, keep the file's details and offer the answer as a suggestion. No word changes.
- **listed:** no

### 5. A thesis from Crossref comes without its year
- **ask:** packages/library/src/lookup/crossref.ts:91 reads `issued`, then `published`. The search does not ask for `approved` (packages/library/src/find/search.ts:68).
- **real:** A thesis is registered with an approval date; Crossref's guide for theses names no other. The public source gives that date only as `approved`; it is not one of the dates behind `issued`, which stays empty (convert.clj:106-128, 1350 and 1378). Zotero reads `approved` for a thesis.
- **standIn:** none: no test has a thesis from Crossref.
- **person:** 'Lopez, A. (n.d.). Reading Groups in Madrid.' Find asks 'Choose' for 'Lopez, Reading Groups in Madrid 2009' although there is one right answer, and the stored record has no year.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Take `approved` when the other two are empty, and add it to the fields that the search asks for; it is on the real list. No word changes.
- **listed:** no

### 6. An organisation as author is stored as a person: 'Center, P. R.' for the Pew Research Center
- **ask:** packages/library/src/lookup/openalex.ts:39-42 and packages/library/src/lookup/openlibrary.ts:31-41 send every name through packages/library/src/extract/names.ts:15-36, which takes the last word as the family name.
- **real:** OpenAlex marks an author as human, organization or software, or leaves the mark empty (data_authors.md:38). Open Library marks an organisation with `entity_type: org` (catalog/marc/parse.py:570-584).
- **standIn:** The fixtures hold persons only.
- **person:** 'Center, P. R.', 'Organization, W. H.', and for a census book 'Census, U. States. B. of the.' It is met with reports, data sets and official books. Names from Crossref are read rightly.
- **harm:** wrong-result
- **how:** ran it
- **repair:** Read the two marks and store the whole name as one. Where OpenAlex leaves the mark empty, nothing can be told. No word changes.
- **listed:** no

### 7. A refused OpenAlex key switches OpenAlex off everywhere, and the screen blames the connection
- **ask:** packages/library/src/lookup/http.ts:600-626 and 855 send the key with every OpenAlex request. A 401 becomes 'failed' (packages/library/src/find/search.ts:299-304), then 'unreachable' (runner.ts:1771).
- **real:** An unknown key is refused with 401 on every address, also for what is free without a key (OpenAlex's public front-server source, src/index.ts:433-475; api_errors.md:12).
- **standIn:** Only the 'Test' button has a 401 in the tests.
- **person:** Someone pastes a key with a missing letter, or deletes the key at OpenAlex. Without a key the app is sure of the work; with the bad key it finds nothing: 'The search services could not be reached. Try again later.' A DOI that only OpenAlex knows gives nothing, and its free copies are missing. Only 'Test' says 'Did not accept the key'.
- **harm:** wrong-sentence
- **how:** ran it
- **repair:** After a 401 with a key ask once more without it, and show the existing words 'Did not accept the key' beside OpenAlex in the settings. Existing words in a new place, so the owner should see it.
- **listed:** no

### 8. An article that has a number in place of pages loses the number
- **ask:** packages/library/src/lookup/crossref.ts:98-102 reads only `page`.
- **real:** `article-number` is a field of its own (api_format.md:42; convert.clj:588-593) and may be asked for in a search. Zotero falls back to it.
- **standIn:** No fixture has an article number.
- **person:** 'Socius: Sociological Research for a Dynamic World, 8.' with no number after it. Journals that appear only online are usual here. Some publishers fill both fields, and then the reference is right.
- **harm:** small
- **how:** ran it
- **repair:** Take `page`, else `article-number`, in the lookup and in the search. No word changes.
- **listed:** no (FR-1038 (1) is near)

### 9. A title in capitals with NOT or OR is read by OpenAlex as a command
- **ask:** packages/library/src/lookup/openalex.ts:70-79 and packages/library/src/find/search.ts:76 send the title as it is printed.
- **real:** AND, OR and NOT in capitals are commands (api_searching.md:71-83; core/search.py:1064 in the public source). I ran the service's own query builder: 'WHY THE POOR DO NOT VOTE' becomes a command that leaves out every work with the word 'vote'. The service's exception for titles in capitals covers only the signs * and ?.
- **standIn:** The doubles answer any text.
- **person:** A scanned article whose stored title is in capitals is not found, although OpenAlex has it. In Find the same line ends as 'Not found' when Crossref lacks the work. The empty answer is kept for 30 days and also serves the title in ordinary letters, because the cache ignores capitals (read, not run).
- **harm:** small
- **how:** ran it
- **repair:** Write these three words in small letters before asking OpenAlex. No word changes. Crossref does not need it; it drops the three words.
- **listed:** no

### 10. 'Jr.' and 'III' are dropped from authors' names
- **ask:** packages/library/src/lookup/crossref.ts reads given name, family name and name only.
- **real:** Crossref gives `suffix` as a field of its own (public source: convert.clj:997).
- **standIn:** No fixture has a suffix.
- **person:** 'King, M. L. (1962).' in place of 'King, M. L., Jr. (1962).' A father and a son with the same name look like one person.
- **harm:** small
- **how:** ran it
- **repair:** Keep the suffix. The record has no place for it today, so a field is needed or it goes behind the given name. No word on a screen changes.
- **listed:** no
