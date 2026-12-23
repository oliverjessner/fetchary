# 4.0.0

- updated deps
- last update of the year

# 3.2.1

- Keep reused guarded Chromium processes alive when an individual capture completes or is cancelled. Give the browser pool its own launch lifetime so later contexts do not fail with a closed connection; retain cancellation and cleanup for dedicated native browsers and pending launches.
- Return a bounded HTTP 400 for parser-rejected CONNECT requests instead of resetting the client connection, without reflecting request data or opening an outbound tunnel.

- Coordinate LinkedIn request concurrency, spacing, budgets, Retry-After, jittered retries and recovery probes across HTTP/browser paths and jobs. Retain CLI cooldowns across processes/restarts, expose policy configuration and safe outcomes, share compatible captures, reuse fallback documents and read matching Voyager feed responses. Add deterministic, process and Chromium regressions; live access remains blocked by observed HTTP 999.

- Add opt-in native Chromium HTTPS networking with `browserTransport: 'native'` and `--browser-transport native`, retaining destination validation through a local CONNECT proxy. Explicit native browser captures do not require an initial Node HTTP request.
- Read matching TikTok user-post JSON responses during browser capture, in memory, alongside existing HTML sources. Preserve author matching, selector scopes, unknown fields and discovery order; no scrolling or pagination is added.
- Try other validated DNS addresses when a native CONNECT connection fails, keeping destination validation and a shared connection timeout.
- Configure tab targets through AutoAttach without sending renderer Runtime commands to them; resume the attached page target separately.
- Fix browser-level AutoAttach filters that allowed both tab and page targets and caused Chromium to abort before navigation. Attach pages through their tab targets instead.
- Add safe failure details to CLI `--verbose` output, including recognized browser/network reasons and protocol operations. Preserve default JSON error fields, exit codes and authenticated error redaction.
- Prevent unhandled protocol rejections when a native capture aborts: cancel the owning capture without sending a redundant target-close command afterward, and consume pending operation failures during cancellation. Report only an allowlisted rejected target type in diagnostics.

# 3.2.0

- Add YouTube videos and Shorts to `extractPosts()`, including proven channel ownership, titles/descriptions, declared previews and available absolute publication timestamps. Read bare channel URLs through their Videos tab using the existing capture path; preserve discovery order and unknown dates.

# 3.1.1

- Preserve LinkedIn's HTTP 999 in safely reconstructed authenticated errors, including bounded nested causes, without exposing credentials or modifying saved sessions.
- Read actual Instagram preview images and X timeline captions/photos from captured markup. Keep unavailable timestamps unknown and prevent preview images from inflating attachment counts during duplicate enrichment.
- Abort Meta's optional `/ajax/bz` analytics uploads before unreadable multipart bodies can fail browser capture; preserve other resource errors. Add sanitized real-capture regressions and document remaining TikTok delivery and Instagram profile/consent limits.

# 3.1.0

- Add `extractPosts()` and `extract posts` for Threads post links, available text, dates and media, with shared capture options and URL-list output.
- Extend post extraction to X, Instagram, TikTok videos/photos and LinkedIn, with platform-specific embedded-data parsers and proven author/post matching.

# 3.0.3

- Fix missing GitHub repository stars in the new repository layout by reading matching embedded sidebar data.

# 3.0.2

- Delete expired response cookies with placeholders such as `delete me` after applying `Max-Age` precedence over `Expires`. Preserve strict active-value validation, original value size and control-character checks, cookie identity and attribute validation, and HTTPS downgrade protection. Add synthetic redirect, browser handoff and cookie-validation regressions without modifying saved sessions.

# 3.0.1

- Apply response cookies before HTTP redirects and later resource requests within an authenticated operation. Respect replacement, deletion, expiration and cookie scope, including multiple `Set-Cookie` headers with `Expires` dates. Preserve browser-managed cookies and isolate updates in memory without modifying saved sessions or cookie exports; add regression tests.
- Redact authenticated request URLs and raw transport error details from cookie-authenticated failures while retaining known error classes, HTTP status, phases and safe failure reasons.
- Support npm 12's package-name-keyed `npm pack --json` output in the publisher while retaining compatibility with older array output; reject ambiguous or mismatched package metadata before publication.

# 3.0.0

- Add 13 immutable request profiles
- Add an in-memory library Job & Event API with explicit start, bounded concurrent extraction, live results/progress, cooperative pause/resume, cancellation and bounded terminal-job retention.
- Add typed job/event contracts and library integration documentation. Existing extraction methods and the CLI keep their existing behavior.

# 2.2.2

- Allow Homebrew to resolve Fetchary's three exactly pinned phone/browser dependencies immediately after publication, while retaining its npm release-age filter for other packages.
- Use the exact SHA256-verified npm download URL in the Homebrew formula so a cached 404 on the bare tarball URL cannot bypass the publication check.
- Replace libphonenumber-js with `@oliverj/parse-phone-number` for shared CLI/library phone extraction, using strict worldwide numbering-plan validation while retaining national-country options, extensions, detailed contact evidence and typed country codes.
- Verify consent completion before the browser snapshot even when the final click reaches the post-load deadline, avoiding false failure reports without another interaction.
- Install the matching full Chrome for Testing build inside Fetchary's package and use it for both CLI/library browser capture and interactive login. Pin Puppeteer Core and the browser installer to keep the expected browser version stable without a second home-cache download. Add `fetchary browser install` for explicit setup or repair, honor browser cache/executable, mirror and download-skip environment settings, and prepare the browser explicitly in the generated Homebrew formula when npm install scripts are disabled.
- Preserve block boundaries while reading contact labels and exclude email addresses from department detection, so a `Press@...` address can inherit an explicit press heading without being mistaken for a label itself.
- Add public-page Telegram channel/post metrics and channel avatars, Hacker News post metrics and profile karma, and GitHub repository stars/forks. Extend social links with Telegram, Hacker News, repository/release types, Twitch clips and Vimeo player URLs; attribute Telegram videos to their public posts. No remote API adapters are used.
- Discover background images in bounded stylesheet/import traversals, recognize Safari mask icons, and return all accessible favicon variants with library `all: true` or CLI `--all`. Include sitemap modification dates, frequency and priority.
- Extend metadata with authors, publisher, raw social cards, selected-field evidence, alternatives and scientific citation fields. Add a bounded local JSON-LD entity table and optional detailed, labelled contacts and email deobfuscation.
- Add typed shipping details, explicit variant attributes, requested country/language context and browser-computed price visibility. Preserve raw structured price evidence and existing conflict handling.
- Detect Umami, PostHog, GoatCounter, Cloudflare Web Analytics, Simple Analytics, Adobe Experience Platform Tags, Reddit Pixel and X Pixel from passive page evidence.
- Add analysis timing/traffic/fallback diagnostics, domain-specific client defaults, optional browser resource blocking, read-only client cache statistics, and explicit multi-session or exact-domain logout.
- Update CLI/library references and TypeScript declarations; add regression fixtures and tests for the expanded extraction and client contracts.

# 2.2.0

- Add `client.configure(options)` to isolated library clients for updating capture defaults, including `maxResponseBytes`, with validation and per-call overrides. Document response limits and the independent limits of custom fetch transports.

# 2.1.1

- Preserve separate `Set-Cookie` headers in browser captures so multi-cookie consent decisions can complete and redirect to the page content.
- Add automatic browser consent handling with default rejection, explicit acceptance
- Detect strong HTTP consent walls in auto mode before treating banner text as page content.
- `--consent`, typed library options, reference documentation and realistic Chromium fixture coverage.
- Raise Puppeteer to `^25.16.0`

# 2.1.0

- Add `extractPrice()`, `extract(..., { type: 'price' })`, isolated-client methods and a price section in `analyse()`. Collect JSON-LD, product DOM, Microdata and price metadata in the shared guarded capture pipeline. Preserve decimal amounts, original values, product/offer conditions and exact raw/rendered evidence; expose consistent, conflict, single_source, ambiguous and unavailable states without choosing a winner on disagreement.
- Add default JSON and candidate/evidence list output for `extract price`, optional product/price CSS selectors, typed public schemas and capture-aware regression coverage. Keep current/list/unit/range/subscription/installment roles separate and avoid cross-currency or uncertain-product comparisons. No tracking storage, scheduling, dependency or cache-default changes.

# 2.0.7

- Add Reddit post insights for reported net `score` and comment totals from matching `shreddit-post` attributes or embedded `t3` post JSON. Extend the normalized metrics and TypeScript `Metric` union with signed `score`, separate from `likes`. Preserve zero, compact precision and hidden/missing scores; ignore recommendations and comment scores. Enable ordinary auto rendering for JavaScript-only post pages and exclude recognized JavaScript challenge pages from the capture cache.

- Extract public Instagram post/reel likes and comments from matching page-description metadata when media JSON is absent. Recognize owner-prefixed post URLs, preserve shortcode case, zero counts and approximation, and ignore caption numbers or mismatched page identities. Keep usable partial HTTP insights when optional auto rendering fails, while preserving explicit browser errors, cancellation and access-denial behavior.
- Extract YouTube channel video totals as social-insights `posts`, including `--posts` output. Support modern embedded channel metadata, rendered English/German video labels such as `14.361 Videos`, and legacy header counts. Preserve zero, approximation and unavailable reasons; ignore unrelated recommendations, descriptions and hidden rendered counters. Read modern embedded subscriber totals alongside video totals so complete HTTP data needs no browser fallback.
- Default to `insecure: true` for OSINT extraction despite self-signed, expired, untrusted, incomplete-chain or hostname-mismatched TLS certificates. Support explicit `--insecure` and `--secure` CLI flags and typed library `insecure: false` for verification. Apply the policy to HTTP/browser/auto capture, redirects, image candidates, analysis and login, with separate verified/unverified caches and HTTPS pools. Cover default extraction, explicit verification, native HTTPS, Chromium, CLI and session extraction.
- Preserve original Chromium POST bytes through the guarded transport instead of decoding binary/compressed bodies as UTF-8. Fix HTTP 400 responses for YouTube's gzip-compressed comment API requests, with byte-level and real Chromium/native HTTP regression coverage.
- Extract YouTube comment totals from the rendered header for the matching watch video, including German headings and reported zero counts. Add optional generic vendor snapshot preparation; YouTube keeps its lazy comment heading in view during the existing post-load wait, without pagination or sort changes. Cover structured-count fallback, unrelated/hidden headers, scroll restoration, Chromium lazy loading and CLI output.

# 2.0.4

- Extract LinkedIn followers from current signed-in SDUI topcards, bound to matching profile heading/photo links instead of generated CSS classes. Support self-profile links and follower paragraphs while excluding connections, hidden cards and unrelated recommendations; add supplied-markup and Chromium/CLI regression coverage.

- Raise the default decoded response/resource and rendered HTML limit to 45 MiB (47185920 bytes), with a 180 MiB aggregate browser resource budget. Preserve explicit limits and bounded-resource errors; cover application bundles above the previous 20 MiB default.

# 2.0.3

- Report missing Chromium with an install command matched to the installed Puppeteer version for login and browser extraction. Distinguish login launch failures while keeping browser details redacted and previous sessions intact. Allow Puppeteer's browser-download script across compatible dependency updates.

- Limit test and coverage runs to two concurrent test files and allow 15 seconds for resource-limit, contact and one-shot Chromium integration captures, avoiding startup/navigation timeouts under load while retaining the resource-limit and error-phase assertions.

- Fix command-history recording in existing owner-controlled application directories with normal read/search permissions such as `755`. Keep history files private, reject parent directories writable by other users and symlinks, preserve existing permissions, and report specific validation failures.

# 2.0.2

- Add global `--filepath` output saving for every CLI command, with automatic text/HTML/JSON extensions, explicit file or directory targets, quiet-mode exports and protection against overwriting existing files.
- Extract links from XML URL sitemaps and sitemap indexes, including namespaces, entity decoding, scopes and source locations. Add dedicated CLI examples.
- Add `history` with the latest 100 CLI commands, timestamps, exit codes, JSON/list output, credential redaction, `--no-history` and an overridable private history file. Serialize atomic updates across processes; keep library extraction free of command-history writes.

- Add `extract videos <url>` with JSON and deduplicated `--list`/`--urls-only` output, typed `extractVideos()` and isolated-client methods. Discover media files/streams, video elements, linked and embedded platform videos, Open Graph/Twitter metadata and Schema.org VideoObject references, with scoped selectors and existing capture/cache behavior.

- Add `login <url>`, `sessions`, `logout <name>` and shared `--session`/`--session-dir` support. Sign in manually in a visible isolated browser without reading an existing Chrome profile or Keychain, then explicitly save scoped cookies in private, atomically replaced session files. Add typed login/session APIs, authenticated cache bypass, cancellation/timeouts and browser/HTTP/CLI regression coverage.

# 2.0.1

- Add `--cookies-from-browser chrome`, `--browser-profile`, and library `cookiesFromBrowser`/`browserProfile` options for Chrome on macOS. Read scoped cookies from the selected SQLite profile in read-only mode, decrypt supported cookies through the existing Keychain item, verify version 24 domain hashes, and reuse isolated browser contexts and authenticated cache bypass without saving credentials or updating the source session.

- Add `--cookies <file>` and library `cookieFile` support for read-only Netscape/JSON session exports across extractors and analysis. Apply scoped cookies to HTTP redirects and browser contexts, bypass authenticated capture caches, preserve browser session updates, and validate/redact exports without storing passwords or rewriting cookie files.

- Increase the default decoded response/resource and rendered HTML limit to 20 MiB (20971520 bytes), with an 80 MiB aggregate browser resource budget. Explicit `maxResponseBytes`/`--max-response-bytes` values continue to override the default.

- Report failed browser resource downloads as resource-phase browser errors. Include effective byte limits and the `--max-response-bytes` recovery option for oversized scripts, without copying signed resource URLs into the top-level message. Document bounded captures for large YouTube bundles.

- Add `fetchary analyse <url>` and typed `analyse()`/client methods combining ten extractors in one JSON report, with preserved per-section metadata, partial error reporting and deduplicated list output. Share one document capture and at most one passive browser rendering per analysis, including uncached/abortable calls.

- Add Tracker Intelligence with 13 modular provider detectors, typed library/dispatcher/client methods, JSON/list CLI output, scoped Matomo IDs, separate Plausible domains and redacted raw/rendered evidence. Reuse guarded capture/cache infrastructure with passive browser rendering that blocks all additional resources and tracking traffic.

- Add `extract metadata` and `extract structured-data`, typed library exports and isolated-client methods. Extract page metadata with HTML/meta/Schema.org precedence, parse JSON-LD and nested Microdata with itemref support and diagnostics, preserve declared dates and missing values, and provide list/JSON output with bounded parsing and guarded capture reuse.
- Add `extract links` and `extract documents`, typed `extractLinks()`/`extractDocuments()` and client methods. Preserve every link occurrence with anchor text, rel tokens, internal/external classification and original DOM location. Discover document extensions, MIME/download/query hints and embedded documents without fetching targets; provide unique URL lists and scoped extraction.
- Add social-insights `--follower` and `--posts` count selection. Single selections print a number or `null`; combined selections return only the named counts, with line-by-line values in list mode. Preserve zero counts, YouTube subscriber fallback, JSON precedence, quiet output, and existing unfiltered library/CLI results.
- Add `extract emails` and `extract telephone` with JSON and list output, plus typed `extractEmails()`/`extractTelephone()` library and client methods. Read contact links, page text, microdata and JSON-LD; deduplicate contacts, normalize phone numbers with libphonenumber-js, and support national numbers via `--default-country`/`defaultCountry`. Preserve scoped selectors, RAM-only captures, and guarded HTTP/browser behavior.
- Add `--list` for every CLI extraction type and compatibility alias, printing found URLs or selector values one per line. Keep `--urls-only` as an alias, preserve JSON precedence, and reject binary/list conflicts. Text/HTML lists resolve safe page links; selector lists include all matches. List output does not crawl or paginate profiles.
- Add optional favicon binary output: CLI `extract favicon <url> --binary` and `favicon <url> --binary` write original image bytes to stdout. Library `binary: true` returns a Buffer in `data` alongside image metadata, reusing the validated image response without another download.
- Keep URL/JSON output as the default; reject CLI binary/JSON conflicts and binary output for other extraction types. Add TypeScript inference, binary regression tests, and CLI/library examples.

# 2.0.0

- Breaking: Fetchary is now a stateless semantic extraction toolkit. Remove SQLite, saved sources, monitoring, archives, history, diffs, hashing, scheduling, stored vendor activation, the `Fetchary` class and `createFetchary()` API. Existing user directories are never accessed or deleted.
- Add `extract <type> <url>` for text, HTML, favicon, images, avatar, selector, social-links and social-insights, backed by the same public Node.js dispatcher and explicit functions. Keep standalone extraction aliases.
- Default to HTTP-first auto capture with one optional browser fallback. Add cancellation, bounded decoded responses, declared charset handling, redirect checks, DNS/address validation, private-network opt-in and guarded Chromium resource loading.
- Expand image URL discovery, first/all CSS selection and attribute output, and social link discovery/filtering across twelve platforms.
- Add fixture-backed YouTube, TikTok and Instagram profile/post metrics with identity checks, sources, approximation flags and explicit metric availability; preserve other existing profile follower parsers.
- Document the actual platform capabilities in `docs/SOCIAL_SUPPORT.md`, rewrite CLI/library guides, and align package metadata and declarations with 2.0.0.
- Reuse compatible webpage captures in a bounded, process-local memory cache for 45 seconds by default, with in-flight deduplication and per-call TTL overrides.
- Add isolated `createExtractor()` clients, cache clearing, capture cache metadata, and shared semantic extraction methods for text, HTML, selectors, images, social links, avatars, and follower insights.

# 1.3.0

- `extract <url>` prints current HTML or text without opening SQLite or creating an archive, with browser/HTTP modes and include/ignore selectors
- `favicon <url>` finds the highest-resolution accessible icon from page links, Apple touch icons, manifest icons, and `/favicon.ico`, checking image dimensions and scalable SVGs
- `profile-picture <url>` extracts public profile image URLs for GitHub, Instagram, Threads, X, TikTok, Twitch, LinkedIn, and YouTube through account-specific vendor hooks
- standalone `extract`, `extractFavicon`, and `extractProfilePicture` library exports with TypeScript results, JSON CLI output, and bounded in-memory image requests

get a favicon

```bash
fetchary favicon https://oliverjessner.at
```

get a profile picture

```bash
fetchary profile-picture https://www.instagram.com/instagram/
```

# 1.2.0

- `open --show-social-media` checks archived external links for Facebook, X, YouTube, Instagram, Vimeo, TikTok, Reddit, and LinkedIn, with per-platform presence, unique URLs, and JSON output
- `open --show-external` lists unique external HTTP(S) link URLs from archived pages, with URL resolution, version selection, rendered/raw capture support, and JSON output
- `history --content-change` filters console and JSON history to versions with content changes using the source's current comparison selectors
- include selectors use `querySelector` to select only the first match per selector across monitoring, diffs, and console views
- repeatable `--include-selector` support for `add`, `edit`, and `diff` to compare only selected page sections
- one-off include selections for console, JSON, and HTML diffs, including `--element-content` and `--element-raw`, without changing source settings
- `open --show-include-selector` prints the stored include selection as text or HTML, with archived version, raw-response, and JSON options
- `--clear-include-selectors` and library `includeSelectors` support, with persisted configuration and backwards-compatible SQLite migration

# 1.1.0

- include and ignore selectors apply to change detection, history classification, and content diffs; raw and rendered evidence stays complete
- automatic vendor discovery and persisted activation flags in SQLite
- vendor listing and activation controls in the CLI and library
- support for youtube, instagram, twitch, tiktok, linkedin
- LinkedIn follower fallback to the same capture's HTTP profile when Chromium reaches a login wall
- follower [id] to show a vendor count or list all available counts with a sum
- follower --tag to filter the list and its sum by source tag

# 1.0.0

- browser capture for HTML using Puppeteer and bundled Chrome for Testing
- separate raw response, rendered DOM, and comparison hashes
- per-source `browser`/`http` capture mode and configurable post-load wait
- rendered-aware diffs, exports, metadata, scheduler runs, and public API
- backwards-compatible SQLite and archive migration

# 0.4.1

- Improving schedule run std out

# 0.4.0

- two flags --element-raw and --element-content for dif
- status now shows the amount of storage fetchary takes
- clickable links in list und show
- open --html opens html

# 0.3.0

- per-source CSS ignore selectors for comparison and text diffs
- repeatable `--ignore-selector` support for `add` and `edit`
- `--clear-ignore-selectors` support for `edit`
- exact raw archives, evidence hashegs, and raw diffs remain unfiltered
- flag --example for examples
- fetchary list shows VERSION
- fetchary history shows STATUS
- overall a much better struct for the CLI interface a lot of fallbacks if commands or parameter are omited
- new naming for changed

# 0.1.1

- init version
