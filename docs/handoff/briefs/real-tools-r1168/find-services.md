# The lookup and Find services: the tests' stand-ins beside the real ones (25 December 2026)

> Written 25 December 2026 UTC by a reader who compared the tests' stand-ins with the real tool or service, offline (R1168). Paths are those of the repository at `bf87010e`. "(session folder)" was a folder on that session's machine and is gone; it held the unpacked tools and the small programs that ran them. Nothing of the tools was copied into the repository.

[V] ran it, [R] read in the real source or documentation, [I] inferred. Line numbers are those of bf87010e.

## 1. OpenAlex's short 'wait one second' is taken for 'today's free allowance is used up'

Harm: feature-broken. How it was found: ran it. Listed before: FR-470 (says only that the real form of the refusal was never checked)

- **What the product asks:** After a 429 the app decides from the answer's words and the header x-ratelimit-remaining whether the day's allowance is spent: packages/library/src/find/search.ts:119-137 and 371-378; packages/library/src/find/people.ts:281 and 392. The wait is set in packages/library/src/find/runner.ts:1755-1766. The sentence is packages/shared/src/api/find.ts:125.
- **What the real one does:** [R] OpenAlex has four kinds of 429 and names them in the field `reason`: requests_per_second ('Your daily budget is not affected … Retry after 1s'), first_dollar (new accounts: 'Your daily budget is unchanged: retry in 3 seconds'), broad_boolean_query, and daily_budget. Only the last means that the day is spent. OpenAlex asks programs to go by the status and `reason`. Places: its published code openalex-api-proxy, src/index.ts:1257-1311 and src/firstDollar.ts (state of 23 December 2026); help.openalex.org/api/errors; help.openalex.org/api/authentication.
- **What the stand-in does:** Only one made-up refusal, the daily one: packages/library/tests/fixtures/find/openalex-budget-429.json; packages/library/src/find/search.test.ts:577-700; packages/library/src/find/people.test.ts:199 and 526; packages/library/src/find/runner.test.ts:206.
- **What a person gets:** [V, the app's code against answers of the real form] All the short refusals are judged 'spent'. OpenAlex then stays off for the rest of the day, though it asked for 1 to 3 seconds. The screen says 'OpenAlex's free daily allowance is used up; searching Crossref only until tomorrow.' That is not true. [R] It meets every free account made after 3 November 2026: about 100 searches at once, then one every 3 seconds. So whoever follows the app's advice and adds a free key loses OpenAlex for the day after about 100 to 200 references, with about 90 per cent of the allowance left. [I] It also meets shared campus networks (10 requests a second for one address).
- **Repair:** Count the day as spent only when `reason` is daily_budget (for an answer without `reason`: remaining 0 and a long Retry-After). Treat the other kinds as an ordinary short wait. No word on a screen changes.

## 2. Find and acquire says 'Record complete', but the record has no volume, issue, pages or ISSN

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/find/search.ts:68 asks Crossref only for DOI, title, subtitle, author, editor, issued, type, container-title, publisher, ISBN. packages/library/src/find/candidates.ts:9-19 has no place for the rest, so OpenAlex's `biblio` is thrown away. packages/library/src/find/runner.ts:994 makes the record from that. 'Record complete' is packages/ui/src/components/FindEntryRow.tsx:246.
- **What the real one does:** [R] Crossref's answer has volume, issue, page, article-number and ISSN, and all of them may be named in `select` (list in python-crossrefapi 1.6.1, crossref/restful.py:403-461; fields in CrossRef/rest-api-doc, api_format.md). OpenAlex gives `biblio` with every work (help.openalex.org/data/works/attributes).
- **What the stand-in does:** The test pins the short list: packages/library/src/find/search.test.ts:27. The recorded answers were made with that list, so nobody saw that something is missing.
- **What a person gets:** [V] Same article, same full answer. Added by Find it is cited '… Annual Review of Sociology. https://doi.org/…'. Added as a file it is cited '… Annual Review of Sociology, 28(1), 167–195. https://doi.org/…'. So every journal article added by Find has an incomplete citation while the screen says that the record is complete. I found nothing in the app that fills it in later.
- **Repair:** Add volume, issue, page, article-number and ISSN to the `select`, keep them in the candidate, and write them into the record. No word changes.

## 3. Titles with italics or small capitals come with tags; the app keeps the tags and then distrusts the right DOI

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/crossref.ts:85-106 and packages/library/src/lookup/openalex.ts:32-58 take titles as they come. packages/library/src/import/resolve.ts:504-581 compares them with the file's own title; the comparison is packages/core/src/verify/evidence.ts:28-38, 70 and 133. The title search for a free copy: packages/library/src/find/free-copy.ts:182-216.
- **What the real one does:** [R] Crossref tells publishers to keep <i>, <b>, <u>, <ovl>, <sup>, <sub>, <scp>, <tt> and MathML in titles (crossref.org documentation, 'Face markup' and 'Titles'). There is no way to get the plain title (community.crossref.org/t/2725); `&amp;` stays too (t/3061). A real title in the recorded tests of Zotero's 'Crossref REST' translator: 'The Chinese<i>Hukou</i>System at 50' (10.2747/1539-7216.50.2.197), without spaces. OpenAlex keeps tags as well ('<i>Superman</i>, a regulator…').
- **What the stand-in does:** All titles in the fixtures are plain. One recorded real answer in the repository has `&amp;` in a book's name (packages/library/tests/fixtures/lookup/crossref-find-lamont-boundaries.json); no test looks at it.
- **What a person gets:** [V] A PDF of the Hukou article that carries its title and its own DOI: with a plain title the app fills in author, year, journal and DOI by itself. With the real title it leaves out all four, and the file waits in the review queue with only its own title. The right answer is offered there, with the tags in its title. 8 of 9 title pairs of this kind failed. A record made by Find is stored and cited with '<i>', and a book's name as 'Social &amp; Behavioral Sciences'. The search for a free copy asks for 'icapitali' and finds nothing.
- **Repair:** Clean titles, subtitles, names of journals and books, publishers and persons where the answer is read. [V] The app's own markupToText is not enough for the Hukou title (it gives 'ChineseHukouSystem'): a tag such as i, b or scp between two letters must become a space, sub and sup nothing. No fixed word on a screen changes.

## 4. The website that hosts a book is stored as the book or journal it appeared in

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/openalex.ts:51 takes the name of primary_location.source as the container, whatever kind of source it is; the same in the works list of packages/library/src/find/people.ts. A work ticked in an author's list is stored from this answer alone (packages/library/src/find/runner.ts:1858-1890). Crossref: packages/library/src/lookup/crossref.ts:92.
- **What the real one does:** [R] help.openalex.org/data/sources: the source of 'a chapter in a standalone book, or a whole monograph' is 'the publisher's ebook platform, e.g. Routledge eBooks' (type `ebook platform`); for a copy in a repository it is the repository. The chapter's book stands in `parent_works`. Crossref: for a book in a series, container-title is the series (Zotero's translator files it as series).
- **What the stand-in does:** The repository's own list of one sociologist's works holds such names, and tests take them as right: packages/library/tests/fixtures/lookup/openalex-find-stark-works-handbuilt.json; packages/ui/src/components/ChooseWorksDialog.test.tsx:31-32 and 347.
- **What a person gets:** [V, with the real works in that fixture and the app's own citations] A book is cited 'The Sense of Dissonance: … In Princeton University Press eBooks. Princeton University Press.' A chapter is cited 'How to Recognize Opportunities: … In Oxford University Press eBooks (pp. 84–101).' The name of the chapter's book is missing. A report or thesis in a repository becomes 'In Zenodo'. So books and chapters added from an author's list, or found by title at an import, get a wrong citation. From Crossref, a whole book in a series becomes 'In Semitic Languages and Cultures'.
- **Repair:** Take the source as container only when its type is journal or conference (a book series: into the series field). For a chapter take the book's name from Crossref by the DOI (one more request) or from parent_works. For Crossref's whole books write container-title into the series field that the app already has. No word changes.

## 5. Wrong dates: an invented 1 January, and the online year in place of the printed year

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/openalex.ts:36 takes publication_date as a full date and does not read publication_date_precision. packages/library/src/lookup/crossref.ts:91 takes `issued` and never `published-print`.
- **What the real one does:** [R] OpenAlex, help.openalex.org/data/works/attributes: where only the year is known the date is filled up to 1 January; 'about a third of works are dated 1 January'; publication_date_precision tells them apart. help.openalex.org/data/works/dates: 'The online date wins', and wrong years are among the most common reports it gets. Crossref (rest-api-doc, api_format.md): `issued` is the earliest of print and online. Zotero ('Prefer print to other dates') and JabRef take the printed date.
- **What the stand-in does:** A test even expects the invented day: packages/library/src/lookup/lookup.test.ts:510 (a book, '1999-01-01'). No fixture has a printed date beside an online one.
- **What a person gets:** [V] An article that was online in November 2020 and printed in February 2021, volume 50(1), is stored without a question as 2020-11-28 and cited (2020). Real case in the repository's recorded answers: Vaisey's article is cited everywhere as 2014, 2(1), 150–158; the app stores 2013-12-03. In the recorded list of one sociologist an article of volume 1, number 2 of 2000 is dated 2010. A preprint of which only the year is known is cited 'January 1, 2020'.
- **Repair:** OpenAlex: keep only the year, or year and month, as publication_date_precision says. Crossref: for an article with a volume take published-print when it is there (and add it to the `select` of Find). No word on a screen changes; stored dates do.

## 6. A Bulk Import crawls, as if it hung, once OpenAlex's free day is used up

Harm: hang. How it was found: ran it. Listed before: no (FR-748 is near: files added one by one and watched folders, not Bulk Import)

- **What the product asks:** The title search of the imports has no rule for a spent allowance and does not look at Find's pause: packages/library/src/lookup/openalex.ts:69-79. It waits and tries four times: packages/library/src/lookup/http.ts:827-916. It is called for each file: packages/library/src/import/bulk/run.ts:1991 and packages/library/src/import/resolve.ts:439, about 606 and 621.
- **What the real one does:** [R] help.openalex.org/api/authentication and /access/example-costs: without a key the allowance is $0.10 a day for the whole network address, about 100 searches, shared by everybody behind it; with a free key about 1,000. After that every search gets 429 with a long Retry-After until the allowance comes back.
- **What the stand-in does:** The import tests answer every title search: packages/library/src/import/attach.test.ts:920, 939, 994, 1564. None has a spent allowance.
- **What a person gets:** [V, the app's code with a clock of my own] Each of 5 files waited 180 seconds (3 times 60) and got nothing: 20 requests, 15 minutes. With two searches it is 3 to 6 minutes for each file. Nothing is shown. 300 scans without a DOI take more than 10 hours and look hung. It meets only projects that are declared to hold no identifiable data, because only they search by title.
- **Repair:** Use the same (repaired) rule for a spent allowance here and skip title searches while the pause runs. No word is needed; a line about it in the import's report would be a new word on a screen.

## 7. OpenAlex's search of works does not look at authors' names, and every word must match

Harm: wrong-result. How it was found: read it in the real source. Listed before: no

- **What the product asks:** packages/library/src/lookup/openalex.ts:69-79 sends title and creator together as `search=`. The imports use it in packages/library/src/import/resolve.ts:439 and packages/library/src/import/look-again.ts:193. Find sends the whole typed line: packages/library/src/find/search.ts:76.
- **What the real one does:** [R] help.openalex.org/api/searching: 'Don't put their name in `search`'; on works it looks in titles, abstracts and full text. The published code joins the words with 'and' (openalex-elastic-api, core/search.py). Authors' names are found only by the filter raw_author_name.search (works/fields.py:902).
- **What the stand-in does:** The hand-made answers always hold exactly the typed work: packages/library/tests/fixtures/lookup/openalex-find-*-handbuilt.json and openalex-search.json; packages/library/src/lookup/lookup.test.ts:492-512; packages/library/src/import/attach.test.ts:920, 939, 994, 1564.
- **What a person gets:** A file without a DOI, such as 'Bourdieu - 1984 - Distinction.pdf', is looked up with title and name together. In most cases nothing comes back, and the record keeps only what the file name says. In Find, OpenAlex answers with papers that cite the work, or with nothing; a work that only OpenAlex knows ends as 'Not found'. How often is [I]: no live service was asked.
- **Repair:** Imports: ask with the title alone and compare the author in the app. Find: when the whole line brings nothing that fits, ask once more with the title's words, or use raw_author_name.search for the name. No word changes.

## 8. A library whose link names it after the question mark loses its name: 17 per cent of the public list

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/find/where.ts:163-172 keeps only the site and the path of a pasted resolver link; line 207 refuses a query; the rule for hyphenated hosts (102-108, 149-154) is asked first.
- **What the real one does:** [R] Ex Libris, 'What is the URL to Provide Vendors for Alma ViewIt Window Link and Resolver Icon': https://<site>/discovery/openurl?institution=<code>&vid=<view>&. EBSCO: resolver.ebscohost.com/openurl?custid=…&groupid=…. [V] Zotero's public list (zotero.org/openurl_resolvers, 25 December 2026) has 518 addresses, 432 of them https. Of these 68 lose institution/vid or custid/groupid, and 7 more are read as a sign-in proxy that does not exist (https://primo.exlibrisgroup.com/login?url=…). 333 are kept whole and 24 proxies are read right; the 86 http ones are refused with a sentence.
- **What the stand-in does:** The institution always stands in the path: packages/library/src/find/where.test.ts:35 and 71-76. Line 184 expects a query to be refused.
- **What a person gets:** The pasted link is accepted. After that every way through the library opens an address that does not say which library it is; [I] an error or an empty page. Among them are Cambridge, UCL, King's College London, Exeter, Cardiff, Princeton, Rutgers, TU Berlin, Mannheim and Tsinghua.
- **Repair:** Keep the known names institution, vid, custid, groupid and authtype, each with a strict shape; allow them in isLibraryAccess; test the resolver form before the hyphen form. No word changes.

## 9. A library's resolver is told only the DOI or the ISBN, which many ignore

Harm: feature-broken. How it was found: read it in the documentation. Listed before: no

- **What the product asks:** packages/library/src/find/where.ts:272-275 sends ?url_ver=Z39.88-2004&rft_id=info:doi/<doi>&rft.isbn=<isbn> and nothing else.
- **What the real one does:** [R] Third Iron, support article 72000575789: 'Primo does not resolve by DOI or PMID' by default; it must be set up separately. Ex Libris, 'Alma Resolver Augmentation': only profiles that are switched on fill the gaps. Keenious help: 'By default, Alma does not recognise DOI'. Zotero's openurl.js (60-133) sends title, journal, volume, date, author and ISSN beside the DOI.
- **What the stand-in does:** packages/library/src/find/where.test.ts:238-248 checks only the text of the address.
- **What a person gets:** [I] The library's page says that it has nothing, although it has the work. The researcher believes it.
- **Repair:** Add rft_val_fmt, genre, title, journal, volume, issue, first page, year, author and ISSN when they are known (records made by Find lack some of them today, see above). No word changes. The library is then told the title as well as the DOI: the owner should know.

## 10. The Directory of Open Access Books never finds a book that has a subtitle

Harm: feature-broken. How it was found: ran it. Listed before: FR-480 (only as 'look at one real DOAB answer')

- **What the product asks:** packages/library/src/find/free-copy.ts:401-430 asks with the whole 'Title: Subtitle' and wants the same words in dc.title (rule at 182-216). The lookups join title and subtitle: packages/library/src/lookup/crossref.ts:94, packages/library/src/lookup/openlibrary.ts:46.
- **What the real one does:** [R] JabRef's DOABFetcher.java and its tests with live answers: DOAB keeps the subtitle apart, in dc.title.alternative. DOAB's own page no longer names /rest/search, but public programs still use it (December 2026).
- **What the stand-in does:** packages/library/src/find/free-copy.test.ts:40-48 and 405-431: a book without a subtitle, and an answer made from memory (lines 1-6 say so).
- **What a person gets:** [V] With the title alone the copy is offered. With 'Title: Subtitle' nothing is offered, even when DOAB gives the very book. Most scholarly books have a subtitle, so the app says 'No open copy' for books that are free. The Internet Archive has the same rule: a book is missed when only one side has the subtitle [V].
- **Repair:** Ask with the part before the colon; compare with dc.title plus dc.title.alternative; for the Archive accept the title with or without the subtitle when the author fits. No word changes.

## 11. The Internet Archive now often sends downloads to hosts that the app refuses

Harm: feature-broken. How it was found: ran it. Listed before: FR-480 (in part: the redirect hosts were never checked)

- **What the product asks:** packages/library/src/find/free-copy.ts:94 and 131 allow archive.org and ia<number>.us.archive.org. packages/library/src/find/fetch-file.ts:382-385 refuses every other host, and line 107 makes that final.
- **What the real one does:** [R] Public reports of 3 October, 4 December and 23 December 2026: archive.org/download/… answers with a redirect to hosts such as dn<number>.ca.archive.org, in one report two times out of three (RelistenNet/relisten-audio issue 7; dommango/basis-for-a-database-site pull request 84; ds17f/deadly-monorepo pull request 99). These are sound files; that books go the same way is [I].
- **What the stand-in does:** packages/library/src/find/fetch-file.test.ts:177 and packages/library/src/find/free-copy.test.ts:227 know only ia….us.archive.org.
- **What a person gets:** [V] Sent to ia800409.us.archive.org, the file is stored. Sent to dn720303.ca.archive.org: 'The free copy's address led to a place the app does not download from.' The entry ends as 'No open copy' with a link and without 'Try again'. Which of the two happens is chance.
- **Repair:** Allow ^dn\d{3,8}\.ca\.archive\.org$ as well, or any host that ends in .archive.org. No word changes.

## 12. Library of Congress: people a book is about are stored as its authors

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/loc.ts:39-74 reads every <name> in the record, also those inside <subject> and <relatedItem>.
- **What the real one does:** [V] The Library's own published stylesheet (MARC21slim2MODS3-7.xsl, revision 1.141, lines 1774 and 1971) puts the people a book is about into <subject><name>, and those of a series or of a contained work into <relatedItem>.
- **What the stand-in does:** packages/library/tests/fixtures/lookup/loc-sru-mods.xml has neither; packages/library/src/lookup/lookup.test.ts:445-485.
- **What a person gets:** [V] 'Pierre Bourdieu: Key Concepts', edited by Grenfell, gets Grenfell as editor and Bourdieu as author. A biography gets the person it is about as an author. A book by an organisation gets no author. Publishers keep a comma at the end ('Acumen,'). It is met when Open Library does not know the ISBN and the project is not encrypted.
- **Repair:** Take only the <name> elements directly under <mods>, and drop the comma at the end. No word changes.

## 13. A DOI or an ISBN typed into Find and acquire always ends as 'Not found'

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/find/reference.ts:85 reads only words, a year and a quoted phrase. The line goes out as search words (packages/library/src/find/search.ts:74-76), and the answer is judged by the words of its title (line 866).
- **What the real one does:** [R] Both services give a work by its DOI at an address of its own (api.crossref.org/works/<doi>, api.openalex.org/works/doi:<doi>); at OpenAlex that is free even when the allowance is spent. OpenAlex's word search looks at titles, abstracts and full text, not at DOIs.
- **What the stand-in does:** none: no test types a DOI or an ISBN. The design and the screen ask for 'a title and author, or an author alone', so it was never promised.
- **What a person gets:** [V] Even when Crossref answers with exactly the right work, the app says 'Not found', because no word of the title was typed. The same for an ISBN and an arXiv number. A right reference with its DOI at the end always asks 'Choose'.
- **Repair:** When the line holds a DOI or an ISBN, ask for that work first, with the lookups that the imports already have. No word is needed; naming it in the hint under the box would change a word (for the owner).

## 14. The subtitle is written twice when the title already has it

Harm: wrong-result. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/crossref.ts:88-94 always adds the subtitle to the title.
- **What the real one does:** [R] Zotero ('Avoid duplicating the subtitle if it already exists in the title') and JabRef ('Sometimes the fetched entry returns the title also in the subtitle field') both had to handle this in Crossref's answers.
- **What the stand-in does:** packages/library/tests/fixtures/lookup/crossref-work.json has no subtitle; no fixture has a title that already holds its subtitle.
- **What a person gets:** [V] The title is stored as 'Class and Taste: A Study of Reading Groups in Madrid: A Study of Reading Groups in Madrid'. A PDF with its own right DOI no longer matches: author, year, journal and DOI are left out and the file waits in the review queue.
- **Repair:** Do not add a subtitle that the title already holds (compared without case and punctuation). No word changes.

## 15. Open Library: a book added by hand comes without an author

Harm: wrong-result. How it was found: read it in the real source. Listed before: no

- **What the product asks:** packages/library/src/lookup/openlibrary.ts:32-40 reads authors only from the edition.
- **What the real one does:** [R] Open Library's source (state f4ed280): the page for adding a book writes no authors on the edition (openlibrary/plugins/upstream/addbook.py, _make_edition, 535-555). They stand on the work (upstream/models.py:155-160).
- **What the stand-in does:** packages/library/tests/fixtures/lookup/openlibrary-edition.json has two authors on the edition; packages/library/src/lookup/lookup.test.ts:410-429.
- **What a person gets:** The record comes with a title and no author. The Library of Congress is not asked, because Open Library did answer.
- **Repair:** When the edition names no author, read works[0].key + '.json' and the authors named there (one more request). No word changes.

## 16. Elicit: 'your plan has no access' is shown as 'did not accept the key', and a spent allowance as 'could not be reached'

Harm: wrong-sentence. How it was found: ran it. Listed before: FR-501 and FR-516 (as unverified)

- **What the product asks:** packages/library/src/find/elicit.ts:186-196: 401 and 403 both mean 'key refused', 400 the plan's cap, everything else 'failed'. 'Test': packages/library/src/find/settings.ts:418. Words: packages/shared/src/api/search-settings.ts:130-139.
- **What the real one does:** [R] docs.elicit.com/llms.txt (version 2.0.0): 401 is a wrong key. 403 is 'API access is not available on your current plan. Upgrade to Pro or above to use the API.' 402 is `insufficient_quota`, with the time when it comes back. Elicit asks programs to go by the status and error.code.
- **What the stand-in does:** packages/library/src/find/elicit.test.ts:168 and 328 and packages/library/src/find/runner.test.ts:3566 know only 401, 400, 429 and 5xx. Neither 402 nor 403 is there.
- **What a person gets:** [V] Someone with a small plan reads 'Elicit did not accept the key' and makes key after key. Someone whose month is used up gets no note at all; 'Test' says 'Could not be reached'.
- **Repair:** 403: show the sentence that is already there, 'Needs your Elicit API key (Pro plan or higher)'. 402: an answer of its own, which is a new word on a screen.

## 17. OpenAlex's free allowance no longer comes back at midnight UTC

Harm: wrong-sentence. How it was found: read it in the documentation. Listed before: FR-470 (in part)

- **What the product asks:** packages/library/src/find/search.ts:131-137 never waits past the next midnight UTC; packages/library/src/find/runner.ts:1757-1759; sentence packages/shared/src/api/find.ts:125.
- **What the real one does:** [R] help.openalex.org/api/authentication, 'When your daily budget refills': since 16 December 2026 each account or network has a fixed time of its own. Published code: openalex-api-proxy, src/dailyReset.ts.
- **What the stand-in does:** packages/library/tests/fixtures/find/openalex-budget-429.json says 'It resets at midnight UTC.'; packages/library/src/find/search.test.ts:618-634.
- **What a person gets:** '… until tomorrow' is wrong: it may come back in an hour or only tomorrow evening. At midnight UTC the waiting entries are asked again, are refused, and wait again.
- **Repair:** Go by the header x-ratelimit-reset alone when it is there. The sentence should say when it comes back: a word on a screen changes.

## 18. An author's list of works fails when many of the works have a hundred authors

Harm: feature-broken. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/find/people.ts:73 asks for 100 full records a page, without `select=`. packages/library/src/lookup/http.ts:100 and 1076 stop at 5 MB.
- **What the real one does:** [R] OpenAlex's lists show up to 100 authors for each work, and `select=` is documented (help.openalex.org/api/selecting-fields). [V] With the size of a real recorded record: 100 works of two authors make 2.2 MB; when 40 of the 100 have a hundred authors it is 5.8 MB.
- **What the stand-in does:** Small answers: packages/library/src/find/people.test.ts:229 and 312.
- **What a person gets:** [V] The app says 'OpenAlex could not be reached.' and tries again for nothing. [I] Rare in social science, usual in global health or genetics.
- **Repair:** Add `select=` with the fields that are read. That also makes every such answer several times smaller. No word changes.

## 19. OpenAlex's newer kinds of work become 'other'

Harm: small. How it was found: read it in the documentation. Listed before: no

- **What the product asks:** packages/library/src/lookup/openalex.ts:19-30 knows ten kinds.
- **What the real one does:** [R] help.openalex.org/data/work-types: conference-paper (19 million works), book-review (4.6 million), data-paper, software-paper, reference-entry and others.
- **What the stand-in does:** The fixtures' answers use the old kinds. The two book reviews in packages/library/tests/fixtures/lookup/openalex-find-stark-works-handbuilt.json are shown, but no test asks what kind they get.
- **What a person gets:** A book review or a conference paper that comes from OpenAlex (an author's list, a title search) is filed as 'other'.
- **Repair:** Map them: conference-paper, book-review and data-paper to article, reference-entry to chapter. No word changes.

## 20. Europe PMC's PDF address fails for days at a time, and one 404 is final

Harm: small. How it was found: ran it. Listed before: FR-480 (in part)

- **What the product asks:** packages/library/src/find/free-copy.ts:366-380 builds https://europepmc.org/articles/<pmcid>?pdf=render; packages/library/src/find/fetch-file.ts:105-126 takes every 4xx as final.
- **What the real one does:** [R] Europe PMC's developer forum: this address was broken from 11 March to 9 April 2026, when the old program behind it was switched off, and gave 404 again in July 2026.
- **What the stand-in does:** It always works: packages/library/src/find/fetch-file.test.ts:155.
- **What a person gets:** [V] 'The service did not send the file.' The entry ends as 'No open copy' with a link and without 'Try again', though the copy is there again some days later.
- **Repair:** For this address, which the app builds itself, take a 404 as passing. The sentence for that exists ('A free copy was found, but it could not be downloaded just now…'). No new word.

## 21. PubMed Central gives a program a web page in place of the PDF, and its rules forbid such downloads

Harm: small. How it was found: read it in the real source. Listed before: FR-480 (in part)

- **What the product asks:** packages/library/src/find/free-copy.ts:88-89 has pmc.ncbi.nlm.nih.gov and www.ncbi.nlm.nih.gov on the download list.
- **What the real one does:** [R] Zotero's browserRequest.js (main branch, 2026) lists pmc.ncbi.nlm.nih.gov as 'Proof-of-work challenge' that needs a real browser. pmc.ncbi.nlm.nih.gov/tools/developers names the only services that may be used for automated retrieval; /about/copyright: 'Do not use any other automated processes for downloading articles'.
- **What the stand-in does:** packages/library/tests/fixtures/lookup/answers.json: Europe PMC's address leads to www.ncbi.nlm.nih.gov, which gives a plain PDF. Today it leads to europepmc.org/api/getPdf, which is allowed and stored [V].
- **What a person gets:** [V] With such a page: 'The service sent something that is not a PDF or EPUB.' The next copy is tried. Rarely met, because OpenAlex seldom gives a PDF address there.
- **Repair:** Take the two hosts off the download list and show them as links. No word changes.

## 22. Crossref allows only one search a second without an e-mail address

Harm: small. How it was found: read it in the documentation. Listed before: FR-470 (Crossref's limits unverified)

- **What the product asks:** packages/library/src/lookup/http.ts:69 and 82: 5 a second, one at a time, for every kind of question. The search is packages/library/src/find/search.ts:74.
- **What the real one does:** [R] crossref.org, 'Access and authentication', and its blog of 5 November 2025, in force since 1 December 2025: without an address 5 a second for one DOI but 1 a second for searches, one at a time; with an address 10 and 3, three at a time. Over it comes 429; a manual block gives 403.
- **What the stand-in does:** Never refuses for speed.
- **What a person gets:** [I] In a long list some searches are refused and tried again after 1, 5 or 15 minutes; mostly it is only slower.
- **Repair:** One a second for works?query… (three with an e-mail address). No word changes.

## 23. The Library of Congress now has a secure address on the ordinary port

Harm: small. How it was found: read it in the documentation. Listed before: FR-608

- **What the product asks:** packages/library/src/lookup/loc.ts:12 uses http://lx2.loc.gov:210/LCDB; packages/library/src/lookup/index.ts:60-63 therefore leaves out encrypted projects; docs/adr/0011-metadata-sources.md:83-85.
- **What the real one does:** [R] www.loc.gov/standards/z3950/lcserver.html (30 April 2026) names https://lx2.loc.gov/sru/lcdb? beside http://lx2.loc.gov:210/lcdb?.
- **What the stand-in does:** Answers at the old address, always.
- **What a person gets:** [I] Closed networks such as offices and universities often block port 210, so the lookup gives nothing there. Encrypted projects do without it for no reason any more.
- **Repair:** Use the https address; then encrypted projects can use it too. No word changes.

## 24. Unpaywall refuses some e-mail addresses, and 'Test' calls that 'Could not be reached'

Harm: wrong-sentence. How it was found: read it in the real source. Listed before: FR-480 (in part)

- **What the product asks:** packages/library/src/find/settings.ts:445-455 knows an answer, a refused key and 'unreachable' only.
- **What the real one does:** [R] Unpaywall's published code (oadoi, views.py:195-268) and help.openalex.org/access/unpaywall: 422 for a missing address or a placeholder such as you@example.com.
- **What the stand-in does:** No 422 in any test: packages/library/src/find/settings.test.ts:276-309.
- **What a person gets:** Someone who types a placeholder to see whether it works reads 'Could not be reached' and looks for a fault in the network.
- **Repair:** An answer of its own for 422 (a new word on a screen), or leave it.

## 25. Crossref glues the place to the publisher: 'Oxford University PressNew York'

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/lookup/crossref.ts:98 takes the publisher as it is.
- **What the real one does:** [R] It stands in a real recorded answer of the repository: packages/library/tests/fixtures/lookup/crossref-find-vaisey-motivation.json (10.1093/acprof:oso/9780195320916.003.012).
- **What the stand-in does:** The same file; no test looks at the publisher.
- **What a person gets:** [V] A chapter from Oxford University Press is cited '… Oxford University PressNew York.'
- **Repair:** When 'Oxford University Press' is directly followed by a capital letter, cut there and put the rest into the place. No word changes.

## 26. Two other sign-in forms of libraries are read wrongly

Harm: small. How it was found: ran it. Listed before: no (FR-589 is near)

- **What the product asks:** packages/library/src/find/where.ts:102-108 and 149-154 make https://<rest of the host>/login?url=… from any hyphenated host.
- **What the real one does:** [R] docs.openathens.net, 'About the managed proxy service': its start address is https://proxy.openathens.net/login?qurl=<target>. Innovative's proxies are written 0-www-jstor-org.library.example.edu. [I] The address the app makes does not exist there. [R] EZproxy opens doi.org only when the library has added it to its list (help.oclc.org).
- **What the stand-in does:** Only EZproxy hosts: packages/library/src/find/where.test.ts.
- **What a person gets:** [V] www-jstor-org.eu1.proxy.openathens.net gives https://eu1.proxy.openathens.net/login?url=…; 0-www-jstor-org.library.example.edu gives https://library.example.edu/login?url=…. [I] The researcher gets an error page after a link that was accepted.
- **Repair:** Leave out hosts that begin with '0-' and hosts under openathens.net from this rule, so that the sentence for an unknown link is shown. No word changes.

## 27. A reference written in a usual style always asks 'Choose', even with one right answer

Harm: small. How it was found: ran it. Listed before: no

- **What the product asks:** packages/library/src/find/search.ts:732-775 and 832-863: at most one typed word may be left unexplained. An initial counts as one; so do the journal's words and the page numbers, although the answer names the journal.
- **What the real one does:** [R] Every usual style writes initials, journal, volume and pages, as the app's own citations do.
- **What the stand-in does:** The tests' lines are chosen to be sure: e2e/find.spec.ts:52; docs/superpowers/plans/2026-11-13-find-and-acquire.md:450 says so.
- **What a person gets:** [V] 'Lamont and Molnár, The Study of Boundaries in the Social Sciences 2002' is sure. 'Lamont, M. and Molnár, V. The Study of … 2002' asks. So does every reference with its journal and pages. A pasted reading list means one 'Choose' for each line. The plan wanted strictness; it may not have meant this.
- **Repair:** Count as explained: an initial of a known given name, the words of the answer's journal, and its volume, issue and page numbers. No word changes, but it changes when the app decides by itself: a decision for the coordinator or the owner.

## Equal

- OpenAlex, the requests: the key as 'Authorization: Bearer' is accepted like api_key= (this answers that part of FR-501 and FR-516) [R]; per-page up to 100, page=2, works/doi:…, works/W…, authors?search=, filter=authorships.author.id:, sort=publication_date:desc are all documented [R]; one single work is free even when the allowance is spent [R]; 5 a second is below the limit [R].
- OpenAlex, the answers: a true daily refusal is recognised and its reset header is read [V]; 401 and 403 count as a refused key [R]; merged ids and DOIs are answered by the service itself [R]; the 1,500-character limit is above the app's 500 [R]; best_oa_location.pdf_url and locations[].pdf_url exist [R]; for people last_known_institutions, affiliations, topics and works_count exist, and x_concepts is old but still given [R].
- Crossref: the e-mail address in the User-Agent is accepted; one request at a time; `select` may hold every field that is asked; the DOI address, 404 for an unknown DOI, and the fields for authors, editors, translators and organisations are read right [R and V].
- Open Library: the ISBN address, its redirect on the same site, 404, the field names, the limits and the named User-Agent [R].
- Library of Congress: the address on port 210, bath.isbn, MODS and version 1.1 are still documented [R]; title, subtitle, the editor's role and dates are read right [V, with the Library's own stylesheet].
- Unpaywall: address, the email parameter, best_oa_location, oa_locations[], url_for_pdf, version, license, 404 [R]. It now runs on OpenAlex's data, so it adds little.
- DOAB: a JSON list with metadata as key and value, and bitstreams[] with retrieveLink [R].
- arXiv: the https address, au: and ti: with quotes, max_results, one request every 3 seconds on one connection, an error feed with one entry (it is ignored), and the PDF address with its version [R]. In 2026 it often refuses even polite programs for a while; the app then says that a service could not be reached.
- Europe PMC: the search address and the fields isOpenAccess, pmcid and resultType=core [R]; today's PDF redirect stays on europepmc.org and is stored [V].
- Semantic Scholar: address, fields=openAccessPdf; an empty or missing address gives nothing; it may be used without a key, from a pool shared by all, so 429 is possible [R].
- Internet Archive: title as one text, creator repeated and with dates ('Veblen, Thorstein, 1857-1929') is matched [V]; licenseurl, access-restricted-item and NOT_IN_COPYRIGHT are read right [V]; a copyright status in free words counts as not free, on purpose; the older ia….us.archive.org hosts work [V]; the User-Agent has a name and a version, as the Archive asks [R].
- Elicit: address, body {query, maxResults: 10}, Bearer key, papers[] with title, authors as names, year, doi and venue, 401 for a wrong key, 400 for the plan's cap [R]; after a 429 it is left alone for five minutes [V].
- OpenAthens: https://go.openathens.net/redirector/<domain>?url=<encoded address> is exactly the documented form (the code still says UNVERIFIED) [R].
- EZproxy: /login?url=, qurl= and hyphenated hosts, also under idm.oclc.org, are read right [V]; all 24 in Zotero's public list are right [V].
- 333 of the 432 https resolver addresses in Zotero's public list are kept whole, because the path or the host names the library; the http ones are refused with a sentence [V].
- WorldCat: https://search.worldcat.org/search?q= is the real search page (Zotero's code names it) [R]. The Open Library links are right [R].
- Downloads: a web page in place of a PDF, a redirect to a strange host, more than 100 MB and more than 3 redirects are refused safely, and the next copy is tried [V and read in the code]. A PDF that is sent with the wrong type is still stored [read in the tests].
- Find accepts one year of difference between the typed year and the answer's year, so an online year does not stop a match when it is one year off [V].

## Not compared

PubMed, DataCite, DOAJ, Google Books, CORE and WorldCat's own interface are not in the product (FR-609 is about WorldCat); I found no request to them. No live service was asked: today's behaviour is known from documentation, published code, public reports and real answers that others or this repository had recorded. '[V]' means: the app's own code ran here, without a network, against answers of the real form. Not settled: how often the Internet Archive sends BOOK files to its newer hosts (the reports are about sound); what Primo shows when the library's name is missing (inferred); how often OpenAlex's search with title and author really gives nothing; whether OpenAthens' redirector takes a doi.org address and whether its managed proxy takes url=; what library.oapen.org answers to a download, and the field oapen.identifier.downloadUrl; the order of two container titles for a chapter in a series (Crossref's page does not say; the app takes the first); name suffixes such as 'Jr.' (Crossref gives them, the app drops them); DOIs that lead to another DOI; Europe PMC's own documentation page (it refused this machine). Not read line by line: the tests people, fetch-file, elicit, settings and runner in packages/library/src/find/, and e2e/find-copies.spec.ts; I searched them for the refusals and hosts named above. FR-1006, FR-1007 and FR-840 were left out, as asked. My programs and the pages I read are in (session folder)/realtools/find-services/ (run one with: cd run-fc && unshare -n sh go.sh <name>.ts). For the citations I read the style bundle in packages/core/csl, because the repository has none. Nothing in any repository folder was changed. For the owner: hand test O8 ('Find and acquire with a few of your own references', docs/review/test-build-29.md) would show the missing pages, the 'eBooks' names and the dates at once, if the record and its citation are looked at as well as the PDF.
