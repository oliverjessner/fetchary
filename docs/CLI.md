# Fetchary CLI

The CLI calls the same extraction implementation as the Node.js library.
It writes extracted results to stdout. `--filepath` also saves successful output;
the executable keeps the most recent 100 commands in a local history file.

## Installation and usage

```bash
fetchary --version
fetchary --help
fetchary browser install [--json]
fetchary extract <type> <url> [options]
fetchary analyse <url> [options]
fetchary profiles list [--json]
fetchary profiles show <id>
fetchary profiles create <id> [--file <profile.json|->]
fetchary profiles edit <id> --file <profile.json|->
fetchary profiles delete <id> [--json]
fetchary profiles import <profiles.json|-> [--json]
fetchary profiles export
fetchary profiles reset-rotation [--json]
fetchary login <url> [--session <name>] [options]
fetchary sessions [--json] [--session-dir <directory>]
fetchary logout <name> [--session-dir <directory>]
fetchary logout <name> [more-names...] [--session-dir <directory>]
fetchary logout --domain <hostname> [--session-dir <directory>]
fetchary history [--json|--list]
```

Running without arguments or with `--help` prints help and exits successfully.
`--version` prints the package version. Help can also follow a command.

## Browser setup

Fetchary's installation script downloads the full Chrome for Testing build
matched to its pinned Puppeteer Core dependency. Browser extraction, automatic
browser fallback and interactive login use this same browser. By default, it is
stored in `.fetchary-browsers` inside the installed Fetchary package. Browser
lookup does not depend on the current working directory or the user's
`~/.cache/puppeteer` directory. Extraction and login never download a browser.

If installation scripts were blocked, the download was skipped or the browser
was removed, install it explicitly and retry your command:

```bash
fetchary browser install
fetchary extract text https://golem.de --mode browser --consent reject --json
```

This command uses the installed Fetchary's matching browser version and leaves
an existing complete installation in place. It requires network access when the
browser needs downloading and write permission for its installation directory.
No browser window is opened. A failed browser installation exits with code 4.
The command prints a status message; `--json` returns `browser`, `buildId`,
`platform`, `executablePath` and `skipped: false` for an installed browser. With
an external executable configured, it returns `skipped: true` and
`reason: "PUPPETEER_EXECUTABLE_PATH"`. It also accepts `--quiet`, `--verbose`,
`--filepath`, `--no-history` and `--no-color`.

Concurrent installers cannot replace each other's browser files. If an installer
is terminated while publishing its completed download, its lock can remain.
Once no installer is running, remove only the `chrome/<platform>-<buildId>.lock`
directory identified by the error from the browser cache, then retry.

For a project-local library dependency, run the bundled command from that
project:

```bash
npx --no-install fetchary browser install
```

Homebrew's generated formula installs this browser in its post-install phase,
after installing the npm package and finishing binary relocation. This keeps
Homebrew from rewriting Chrome's prebuilt libraries. npm lifecycle scripts can
remain disabled. Other package managers that block scripts, and npm's
`--ignore-scripts`, need the
explicit command above.

| Environment variable | Behavior |
| --- | --- |
| `PUPPETEER_CACHE_DIR` | Override the package-local browser directory for installation and runtime. Use the same absolute path in both environments. |
| `PUPPETEER_EXECUTABLE_PATH` | Use an existing trusted Chrome executable instead of the bundled browser; both automatic and explicit installation skip the download. |
| `PUPPETEER_CHROME_DOWNLOAD_BASE_URL` | Use a Chrome download mirror for browser installation. |
| `PUPPETEER_SKIP_DOWNLOAD` | Skip Fetchary's automatic browser download during package installation. |
| `PUPPETEER_CHROME_SKIP_DOWNLOAD` / `PUPPETEER_SKIP_CHROME_DOWNLOAD` | Skip the automatic Chrome download during package installation. |

Skip variables are enabled by any value except an empty string, `0`, `false` or
`off` (case-insensitive). `fetchary browser install` explicitly requests an
installation and ignores these skip variables. Fetchary selects its bundled
Chrome independently of Puppeteer configuration files and browser/version
settings. The pinned dependency keeps the expected browser version stable
between Fetchary updates. A custom executable must be compatible with the
installed Puppeteer Core.

The npm tarball stays platform-neutral; the browser is downloaded for the
installation machine. For deployment, include the complete installed Fetchary
package, including `.fetchary-browsers`, and use the same operating system and
architecture. Linux hosts still need Chrome's system libraries; the installer
does not install operating-system packages.

## Request profiles

**Round-robin rotation is enabled by default, except for LinkedIn's stable
`fetchary-native` default.** Each independent extraction or
`analyse` operation reserves the next profile. A profile stays fixed throughout
HTTP capture, browser fallback, redirects, subresources and all eleven analysis
sections. Rotation never reacts to access restrictions, CAPTCHA, HTTP 401/403/429
or rate limits; it does not retry a blocked page with another profile.

```bash
fetchary extract text https://example.com
fetchary extract text https://example.com --profile-rotation round-robin
fetchary extract text https://example.com --profile-rotation random
fetchary extract text https://example.com --profile mobile-1
fetchary extract text https://example.com --profiles notebook-1,desktop-2,mobile-3
fetchary analyse https://example.com --profiles mobile-1,mobile-2,mobile-3 --profile-rotation random
```

| Option | Behavior |
| --- | --- |
| `--profile <id>` | Select one built-in or stored custom profile and implicitly disable rotation. |
| `--profiles <id,id,...>` | Set a non-empty ordered pool; defaults to all profiles in the table below. |
| `--profile-rotation round-robin` | Reserve sequentially and wrap after the last entry; default. |
| `--profile-rotation random` | Select independently using Node.js randomness. |
| `--profile-rotation off` | Use a fixed profile, the first explicit pool entry, or `fetchary-native` when neither is supplied. |
| `--profile-dir <directory>` | Override the custom-profile and persistent rotation directory. |

`--profile` conflicts with `--profiles` and with an explicitly active rotation
strategy. Unknown IDs, empty pools and unsupported strategies fail before any
network request. `--browser-profile` continues to select a Chrome cookie-import
directory and has no relationship to request profiles.

Restore the previous Fetchary behavior with:

```bash
fetchary extract text https://example.com --profile-rotation off
```

### Built-in profiles

The default pool uses exactly this order. Built-in profiles cannot be edited,
deleted or overwritten by imports.

| ID | Viewport | Scale | Mobile | Touch |
| --- | --- | --- | --- | --- |
| `notebook-1` | 1280 × 800 | 1 | false | false |
| `notebook-2` | 1440 × 900 | 2 | false | false |
| `notebook-3` | 1536 × 864 | 1.25 | false | false |
| `desktop-1` | 1920 × 1080 | 1 | false | false |
| `desktop-2` | 2560 × 1440 | 1 | false | false |
| `desktop-3` | 3840 × 2160 | 2 | false | false |
| `mobile-1` | 390 × 844 | 3 | true | true |
| `mobile-2` | 360 × 800 | 3 | true | true |
| `mobile-3` | 412 × 915 | 2.625 | true | true |
| `tablet-1` | 768 × 1024 | 2 | true | true |
| `tablet-2` | 820 × 1180 | 2 | true | true |
| `tablet-3` | 1024 × 1366 | 2 | true | true |
| `fetchary-native` | Previous defaults | Previous defaults | Previous defaults | Previous defaults |

Device profiles use `en-US,en;q=0.9`, locale `en-US`, timezone `UTC`, a light color
scheme and `no-preference` reduced motion;
`fetchary profiles show <id>` prints their complete configuration. Requests stay
identifiable as Fetchary. `fetchary-native` retains the earlier `fetchary/2.0`
User-Agent and leaves browser defaults unchanged.

### Custom profiles and local state

```bash
fetchary profiles list
fetchary profiles show notebook-1
fetchary profiles create my-profile
fetchary profiles edit my-profile --file profile.json
fetchary profiles create another-profile --file profile.json
fetchary profiles delete my-profile
fetchary profiles export > profiles.json
fetchary profiles import profiles.json
fetchary profiles reset-rotation
```

`list` prints ID, built-in/custom status and name; `--json` returns full profiles.
`show` always prints one JSON profile. `create` accepts an optional JSON object;
without a file it creates a minimal profile using native request settings.
`edit` merges the supplied JSON properties into an existing custom profile.
`--file -` reads JSON from stdin. If the file includes `id`, it must match the
command ID. For example, save this as `profile.json` without an ID to use it
with either create or edit:

```json
{
  "name": "Vienna desktop",
  "locale": "de-AT",
  "timezone": "Europe/Vienna",
  "headers": { "Accept-Language": "de-AT,de;q=0.9" },
  "viewport": { "width": 1920, "height": 1080 },
  "deviceScaleFactor": 1,
  "isMobile": false,
  "hasTouch": false,
  "colorScheme": "dark"
}
```

Profiles accept `id`, `name`, `description`, `category`, `userAgent`, `headers`,
`acceptLanguage`, `locale`, `timezone`, `viewport`, `deviceScaleFactor`,
`isMobile`, `hasTouch`, `colorScheme` and `reducedMotion`. See the
[library profile reference](LIBRARY.md#request-profiles) for types and validation.
Profiles cannot contain cookies, authentication headers, API keys or credentials;
continue to use Fetchary's existing cookie/session options.
IDs contain 1–64 lowercase letters, digits, underscores or hyphens and start
with a letter or digit. Names are limited to 120 characters, descriptions to
1000, pools and stored custom profiles to 256 entries, and headers to 64 entries
with values of at most 4096 characters. Duplicate pool IDs are rejected.

`export` always produces `{ "version": 1, "profiles": [...] }` containing custom
profiles only. `import` accepts that format or a JSON profile array, validates
the whole collection and rejects duplicate/existing IDs rather than overwriting
profiles. Its path can be `-` for stdin. Input files are limited to 1 MiB.
`create`, `edit`, `delete`, `import` and `reset-rotation` support `--json`.
All profile commands support `--profile-dir`, `--quiet`, `--verbose`,
`--filepath`, `--no-history` and `--no-color`.

Custom data and `rotation-state.json` live under `~/.fetchary/profiles/`.
`--profile-dir` takes precedence over `FETCHARY_PROFILES_DIR`, then this default.
Round-robin reservations use a local lock and atomic file replacement, so
independent CLI processes advance safely. Each ordered pool has separate bounded
state, retaining at most 128 recently used pools; missing or corrupt rotation
state starts a fresh cycle. No cookies or
credentials enter the state file. `reset-rotation` clears all CLI pool counters;
the next reservation starts at its pool's first entry. Rotation reservations are
consumed even if a later network capture fails.

Abandoned locks from an exited process are recovered automatically. If a process
exits during that recovery itself, Fetchary reports the recovery-guard path;
remove that guard only after confirming no profile command is running.

### Precedence, sessions and emulation limits

Explicit caller headers override profile headers case-insensitively. An explicit
`--user-agent` overrides the profile User-Agent. Header origin restrictions still
apply on redirects and auxiliary requests. Profile defaults never forward
credentials to another origin.

Saved sessions, cookie files, Chrome cookie imports and explicit authentication
credentials automatically use `fetchary-native` with rotation off. An explicit
fixed `--profile` is allowed. Explicit pools or active rotation strategies are
rejected for authenticated extraction, including a pool combined with `off`.
Request profiles are independent from saved login sessions and Chrome profiles.

HTTP mode applies only the User-Agent and supported HTTP headers; it cannot
emulate a physical viewport, touch input, scale, timezone or media preferences
and never starts Chromium. Browser mode applies supported Puppeteer settings
before navigation, in an isolated browser context. Emulation keeps the underlying
Chromium engine; the default guarded browser transport uses Node.js networking.
Selecting a profile does not turn Chromium into Safari/Firefox or reproduce
another browser's TLS/network fingerprint. Native browser networking is selected
separately with `--browser-transport native`.

JSON extraction results and analysis diagnostics contain the selected `profile`,
including configured viewport and `applied`/`ignored` property names. HTTP results
mark configured browser-only properties as ignored; no header values, cookies or
credentials are included. Profile metadata survives cache hits. Text/list output
retains its existing format. Cache reuse requires the same effective profile
configuration and headers, so consecutive default-rotation calls normally use
different cache entries.
For avatar JSON, the social account ID remains in `data.profile` and is also
available as `socialProfile`; top-level `profile` now holds request-profile
metadata. Plain avatar URL output is unchanged.

## Save command output

```bash
fetchary extract text https://example.com --filepath .
fetchary extract html https://example.com --filepath .
fetchary extract links https://example.com --json --filepath .
fetchary extract links https://example.com --list --filepath ./links.txt
fetchary analyse https://example.com --filepath ./reports/
fetchary history --json --filepath ./history.json
fetchary --filepath .
```

`--filepath <path>` works before or after any command, including compatibility
aliases, login/session commands, history, help and version. With no command it
saves help. The file contains the exact successful stdout bytes; prompts,
diagnostics and errors on stderr are excluded. Stdout remains available as usual;
`--quiet` suppresses stdout while still saving the file. A successful empty list
creates an empty file. Failed commands do not save output.

An existing directory, a path ending in a separator, or a new path without an
extension is an output directory; missing directories are created. Directory
exports get a unique filename containing the command/type, UTC timestamp and
random suffix. A path with an extension selects that exact filename. Existing
files and symlinks are never overwritten. New files use POSIX mode `600`.

| Selected output | Automatic extension |
| --- | --- |
| `--json` or a command/type whose default output is JSON | `.json` |
| HTML extraction or selector `--format html` | `.html` |
| Text, URL lists, selected values, session/history summaries, help/version | `.txt` |
| Favicon `--binary` | Original image extension, or `.bin` if unknown |

Flags choose the contents; an explicit filename does not convert data. `--json`
still overrides `--list`; help/version always remain plain text. Path validation uses exit 2; output-write failures use
exit 1. The command's action may already have completed when saving fails.
`--verbose` reports the saved path on stderr.

## Command history

```bash
fetchary history
fetchary history --json
fetchary history --list
fetchary extract text https://example.com --no-history
```

The executable records the latest 100 command attempts, including failures, in
`~/.fetchary/history.json`. Entries contain the UTC `timestamp`, redacted `args`
array and `exitCode`. Display is newest first. Plain output shows time, exit code
and command; `--list` prints command lines; JSON adds a shell-quoted `command`
field. Page content and extraction results are not stored in this history.

`history` does not record itself. Help, version and empty invocations are omitted.
`--no-history` skips any one call. Importing/using the Node.js extraction library
does not record commands. `FETCHARY_HISTORY_FILE` overrides the history-file path.
Its parent is created only when recording a command. A missing history returns
an empty successful result without creating files. `history` accepts `--json`,
`--list`, `--filepath`, `--quiet`, `--verbose`, `--no-color` and `--no-history`.

Atomic writes are serialized across processes. A stale lock from an exited
process is recoverable after 30 seconds. The history file is bounded to 2 MiB.
New history directories/files use
private modes `700`/`600`; the immediate parent directory and file must belong
to the current user on POSIX. Existing parent directories such as `755` are
supported without changing their permissions, provided group/other users cannot
write to them. The history file itself must remain private (`600`); symlink
directories/files are rejected. Malformed/unreadable history is
reported rather than overwritten. Recording failures print a warning on stderr
and preserve the command's exit code.

History excludes stdout, cookie contents and browser form input. URL credentials,
sensitive query values (tokens, passwords, signatures, authorization codes),
fragments and credential flags are redacted. Other arguments, including paths,
URLs and session names, remain visible; arguments over 4096 characters are
truncated. Use `--no-history` for other private argument values.

## Website analysis

```bash
fetchary analyse https://oliverjessner.at
fetchary analyse https://oliverjessner.at --json
fetchary analyse https://oliverjessner.at --list
fetchary analyse https://oliverjessner.at --mode browser --wait-after-load 500ms
fetchary analyse https://oliverjessner.at --default-country AT > analysis.json
```

`analyse` combines these extractors, in this order: `favicon`, `links`,
`social-links`, `emails`, `telephone`, `images`, `documents`, `structured-data`,
`metadata`, `tracker-intelligence`, `price`. It inspects one supplied page without crawling
its links, downloading linked documents or collecting social profile metrics.

The default output is a complete JSON report, identical to `--json`:

```js
{
    // Common capture metadata: requestedUrl, finalUrl, status, timestamps, cache, ...
    type: 'analyse',
    results: {
        favicon: { type: 'favicon', data: { /* image metadata */ }, /* capture metadata */ },
        links: { type: 'links', data: [/* link occurrences */], /* capture metadata */ },
        // The other nine named extraction results follow in the order above.
    },
    errors: {},
    summary: { succeeded: 11, failed: 0 },
}
```

Each successful section keeps the complete standalone result and its original
schema, including metadata and convenience aliases. A failed section is `null`
and `errors[section]` contains `{ error, message, status?, phase? }`.
`summary` counts successful and failed extractors, not individual findings.
Empty lists count as successful results. A missing favicon therefore gives ten
successful sections and one failure, with a valid report and exit code 0.
Failure of the primary capture, invalid input, or cancellation fails the command
using the regular error/exit-code contract. `--quiet` suppresses success output;
`--verbose` sends diagnostics to stderr.

The JSON report also includes `diagnostics`: total and per-section durations,
HTTP/browser time, request and decoded-byte counts, snapshot sizes, cache hits,
and browser-fallback reasons. Overlapping section timings are not additive.
These diagnostics describe work performed during this call, not website traffic
or browser performance scores.

`--list` and its alias `--urls-only` combine each successful section's normal
list output and remove exact duplicate lines in first-occurrence order. Values
can include URLs, contacts, metadata strings, compact structured-data JSON and
tracker identifiers and price candidate/evidence rows. Failed sections contribute no lines. `--json` overrides
both list flags; use the full report to inspect section errors.

Common capture/safety flags and `--default-country` apply. Individual extractor
filters (`--platform`, `--source`, selectors, `--binary`, social metric flags,
and other operation-specific flags) are rejected so all sections stay included.
Library cache TTL and AbortSignal options are documented in the
[analysis API](LIBRARY.md#website-analysis).

One analysis shares its primary HTTP capture and at most one browser rendering
across sections, including when cache reuse is disabled. Favicons and image
discovery can add the usual bounded manifest/icon/stylesheet requests.
`http` never renders; `auto` retains
each extractor's fallback rules, so sections may use different raw/rendered
snapshots. Each result's `captureMode` and timestamps identify its source; the
report's common metadata describes the latest successful capture. Explicit
`browser` uses the rendered snapshot for all sections and retains original HTML
for raw-aware extractors such as Tracker Intelligence.

Analysis rendering uses the existing passive tracker policy: inline JavaScript
can change the DOM, but external scripts, pixels, frames and other browser
requests are blocked. Sites requiring external bundles or fetched configuration
may therefore have incomplete results. Ordinary standalone extractors keep
their existing rendering behavior. Analysis does not persist its results.

## Extraction types

| Type              | Example                                                             | Default output     |
| ----------------- | ------------------------------------------------------------------- | ------------------ |
| `text`            | `fetchary extract text https://example.com`                         | Readable text      |
| `html`            | `fetchary extract html https://example.com`                         | HTML               |
| `favicon`         | `fetchary extract favicon https://example.com`                      | Selected image URL |
| `images`          | `fetchary extract images https://example.com`                       | JSON result        |
| `videos`          | `fetchary extract videos https://example.com`                       | JSON result        |
| `posts`           | `fetchary extract posts https://www.threads.com/@oliverjessner`       | JSON result        |
| `avatar`          | `fetchary extract avatar https://github.com/oliverjessner`          | Selected image URL |
| `selector`        | `fetchary extract selector https://example.com --selector h1`       | Selected text      |
| `social-links`    | `fetchary extract social-links https://example.com`                 | JSON result        |
| `social-insights` | `fetchary extract social-insights https://www.youtube.com/@YouTube` | JSON result        |
| `emails`          | `fetchary extract emails https://example.com/contact`              | JSON result        |
| `telephone`       | `fetchary extract telephone https://example.com/contact`           | JSON result        |
| `links`           | `fetchary extract links https://example.com`                       | JSON result        |
| `documents`       | `fetchary extract documents https://example.com`                   | JSON result        |
| `metadata`        | `fetchary extract metadata https://example.com`                    | JSON result        |
| `structured-data` | `fetchary extract structured-data https://example.com`             | JSON result        |
| `tracker-intelligence` | `fetchary extract tracker-intelligence https://example.com` | JSON result |
| `price` | `fetchary extract price https://example.com/product` | JSON with all prices, provenance and resolution status |

Text and HTML contain exactly the extracted string, with no extra newline or
status message. Image URLs end with a newline. Unfiltered JSON results are objects with
common metadata and a `data` field, followed by a newline. An empty URL-only list
produces no output. Standard output is never colorized.

### List output

`--list` works with every extraction type and the compatibility aliases. It prints
one URL or selected value per line, with a trailing newline, no headings, bullets,
or metadata. An empty list prints nothing. `--urls-only` is an alias for `--list`.

```bash
fetchary extract social-links https://www.tiktok.com/@oliverjessner --platform tiktok --list
fetchary extract images https://example.com --list
fetchary extract videos https://example.com --list
fetchary extract html https://example.com --list
fetchary extract selector https://example.com --selector a --attribute href --list
```

| Type | List contents |
| --- | --- |
| `text`, `html` | HTTP(S) hyperlinks from `a[href]` and `area[href]`; for non-HTML responses, whitespace-delimited HTTP(S) URLs |
| `images` | Discovered image URLs, respecting source filters and `--duplicates` |
| `favicon` | The selected image URL, or all ranked candidate URLs with `--all` |
| `avatar` | The selected image URL |
| `selector` | All matching values, as if `--all` were supplied; missing/empty values are omitted and embedded line breaks become spaces |
| `social-links` | Discovered social URLs, respecting `--platform`/`--youtube` |
| `social-insights` | The inspected profile/post URL; with `--follower`/`--posts`, the selected counts |
| `emails` | Found email addresses; `--details` still prints only normalized values |
| `telephone` | Found phone numbers in international form, retaining extensions; `--details` still prints only normalized values |
| `links`, `documents`, `videos` | Unique discovered URLs in first-occurrence order; JSON retains every occurrence |
| `posts` | Unique supported social post URLs in discovery order; JSON includes available post metadata |
| `metadata` | Present values in title, description, canonical, language, publishedAt, modifiedAt order; nulls omitted |
| `structured-data` | One compact JSON object per line, JSON-LD first and Microdata items second |
| `price` | One tab-separated candidate per line: amount, currency (or `-`), role, JSON evidence array |
| `tracker-intelligence` | Provider/identifier pairs; provider name alone when no identifiers exist; Matomo includes its scope |

Text/HTML link lists resolve relative URLs against the document base and final
page URL, remove duplicates in discovery order, and ignore non-HTTP schemes and
URLs containing credentials. Include/ignore selectors still apply. Selector
attribute values retain their original form, including relative URLs.

The flag formats results from the captured page; it does not scroll, paginate,
or crawl every post on a profile. Use `--mode browser` when links require
JavaScript rendering. `--json` takes precedence over either list flag and keeps
the original structured result. `--quiet` suppresses successful list output;
diagnostics/errors stay on stderr. `--binary` cannot be combined with either
list flag (exit 2).

### Text and HTML

```bash
fetchary extract text https://example.com --include-selector h1
fetchary extract html https://example.com --ignore-selector script
fetchary extract text https://example.com --mode http --json
```

Text removes scripts, styles, comments, and markup, decodes entities, normalizes
whitespace, and preserves block/paragraph separation. HTML keeps the captured
markup, except for explicitly requested selection or removal. Non-HTML resources
are returned as decoded text without DOM conversion. This is not a binary
file downloader.

`--include-selector` and `--ignore-selector` are repeatable. Includes select the
first match per selector in page order; overlapping subtrees appear once. Ignores
remove every matching element, including selected roots and ancestors. Missing
include matches return empty content. These options apply to `text`, `html`,
`emails`, `telephone`, `links`, `documents`, `videos`, and `posts`.

### Videos

```bash
fetchary extract videos https://example.com
fetchary extract videos https://example.com --list
fetchary extract videos https://example.com --include-selector main --ignore-selector footer
fetchary extract videos https://example.com --mode browser --wait-after-load 500ms --list
```

`videos` discovers video references from the captured page:

- `video[src]` and child `source[src]`, including extensionless media endpoints.
- Direct file links in `a`, `area`, `link`, `iframe`, `embed`, and `object`, plus
  video MIME types, download filenames and query format/filename hints.
- Individual video links and recognized players on YouTube (including privacy
  embeds), Vimeo, TikTok, Instagram Reels/TV, Facebook and Twitch.
- Open Graph `og:video`, `og:video:url`, `og:video:secure_url`, Twitter
  `twitter:player` and `twitter:player:stream` metadata.
- JSON-LD `VideoObject` values for `contentUrl`, `embedUrl` and `url`, including
  nested objects and arrays; matching properties inside VideoObject Microdata.
- Lazy `data-src`, `data-lazy-src` and `data-original` attributes on video,
  source and iframe elements when they identify videos by the same rules.

Recognized extensions are `mp4`, `m4v`, `webm`, `mov`, `avi`, `mkv`, `ogv`,
`mpeg`, `mpg`, `mpe`, `ts`, `mts`, `m2ts`, `3gp`, `3g2`, `flv`, `f4v`, `wmv`,
`m3u8` and `mpd`. HLS/DASH references may describe audio-only streams; media
contents are not inspected. Generic social posts and profile links do not prove
that a video exists and are excluded.

JSON returns each occurrence in `data` and its convenience alias `videos`.
Records contain `url`, `rawUrl`, the source tag (or `json-ld`), `originalAttribute`,
and nullable `extension`, `contentType` and `platform` hints. The top-level
`contentType` describes the captured page. `--list`/`--urls-only` prints unique
URLs in discovery order. `--json` takes precedence; empty discoveries succeed
with empty arrays or no list output. `--binary` is unavailable.

Video references inside a matching public Telegram channel widget additionally
have `platform: 'telegram'` and `postUrl`, linking the media back to its original
channel post. This attribution does not fetch the media or private conversations.

Relative URLs use the document base and final page URL. Only HTTP(S) URLs without
credentials are returned; posters, audio/image elements, template/noscript
content and executable scripts are excluded. Include/ignore selectors use the
same scope rules as links and documents. JSON-LD is parsed without execution;
malformed or excessively nested blocks are skipped. Non-HTML responses produce
empty arrays.

The extractor does not request discovered targets, inspect media bytes, crawl,
scroll or paginate. Ordinary browser capture can load page resources. `auto`
renders once when a scripted page has no discovered videos; use `http` to avoid
rendering, or `browser` to inspect JavaScript content even when HTTP found videos.

### Posts

```bash
fetchary extract posts https://www.threads.com/@oliverjessner
fetchary extract posts https://www.threads.com/@oliverjessner --list
fetchary extract posts https://www.threads.com/@oliverjessner --mode browser --wait-after-load 500ms
fetchary extract posts https://x.com/oliverjessner --list
fetchary extract posts https://www.instagram.com/oliverjessner/
fetchary extract posts https://www.tiktok.com/@oliverjessner
fetchary extract posts https://www.tiktok.com/@oliverjessner --mode browser --browser-transport native --json
fetchary extract posts https://www.youtube.com/@oliverjessner --list
fetchary extract posts https://www.linkedin.com/in/oliverjessner/recent-activity/all --mode browser
fetchary extract posts https://example.com --include-selector main --ignore-selector footer --list
```

`posts` discovers Threads, X, Instagram, TikTok, LinkedIn and YouTube posts from matching
links, recognized embedded feed/detail data and post JSON-LD in the captured page.
Generic pages can supply references to any of these platforms too.

| Platform | Canonical URL and post identity |
| --- | --- |
| Threads | `https://www.threads.com/@username/post/SHORTCODE`; threads.net aliases merge, shortcode case is preserved |
| X | `https://x.com/username/status/ID`; twitter.com aliases merge. `/i/status/ID` and `/i/web/status/ID` keep an unknown author until post data confirms it |
| Instagram | `https://www.instagram.com/p/SHORTCODE/`, `/reel/SHORTCODE/` or `/tv/SHORTCODE/`; shortcode case is preserved |
| TikTok | `https://www.tiktok.com/@username/video/ID` or `/photo/ID` |
| LinkedIn | `https://www.linkedin.com/feed/update/urn:li:activity:ID/` or `urn:li:ugcPost:ID/`; `/posts/...-activity-ID-...` aliases merge |
| YouTube | `https://www.youtube.com/watch?v=ID`; watch, Shorts, live, embed and `youtu.be` aliases merge by case-sensitive video ID |

Profile URLs return posts with a matching proven author; a direct post URL
selects its identity, including across redirects. Instagram and LinkedIn links
often omit the author. On a profile request, these need matching embedded owner
data or an explicit actor link in the post container. Unknown authors stay `null`
on generic or direct-post requests; they are not guessed from a post slug.

Bare YouTube channel URLs are read through the channel's `/videos` tab while
retaining the original requested URL. Explicit `/videos`, `/shorts` and `/streams`
tabs are preserved. Recognized channel state must prove the owner; unrelated
featured videos, playlists, recommendations and watch-next items are not upload
lists. YouTube authors are proven lowercase handles or case-preserved
`channel/UC...` keys. Channel video titles become `text`; direct video descriptions
use the title as a fallback. Declared thumbnail URLs are image previews.

Default output and `--json` contain `data` and the convenience alias `posts`.
Each record has `url`, `rawUrl`, `platform`, `id`, `author`, `text`, `publishedAt`,
`media`, and `source`. The author is a lowercase username without `@`, or a
LinkedIn key such as `in/name` or `company/name`; missing text or a
reliable date stays `null`. Dates are normalized to ISO timestamps. Media entries
contain `type` (`image` or `video`) and `url`; unavailable media is an empty array.
`source` is `link`, `embedded-json` or `json-ld`.

References to the same platform and post identity are merged in discovery order,
filling missing metadata and combining media. `--list` and `--urls-only` print
one canonical post URL per line. `--json` takes precedence over list flags;
`--quiet` suppresses successful output. Empty discoveries succeed with empty
arrays or no list output. `--filepath` saves JSON by default or text in list mode.
The existing `social-insights --posts` flag still selects the post count.

Include/ignore selectors scope source links and script blocks using the same
rules as `videos`. Embedded data outside an included subtree cannot supply posts
or enrich its records. Known recommendation, quoted-post and reply branches are
excluded when identified by the supported payload or container. Unrelated authors
and mismatched post identities are ignored. DOM-only links cannot establish every
reply, repost or recommendation relationship.
Non-HTML responses and recognized login/challenge pages produce empty arrays.
HTTP and browser transport failures retain their usual errors and exit codes.
Authenticated failures preserve safe status information, including LinkedIn's
nonstandard HTTP `999`; importing a session does not guarantee platform access.
Instagram previews exposed as `display_uri` can supply an image when no attachment
URL is available, without adding a poster beside existing video/carousel media.
Meta's optional same-platform `POST /ajax/bz` analytics are aborted during browser
capture; unrelated resource failures still reject the extraction.
Malformed JSON is skipped. Embedded traversal is limited to 10,000 objects/items
and 64 nesting levels per platform and snapshot, with up to 64 media references per post.

Recognized embedded sources include Threads thread items, X timeline
instructions and direct tweet results, Instagram named user timelines/direct
media, TikTok universal detail/user-post data and legacy SIGI user-post IDs, and
typed LinkedIn Voyager feed updates. YouTube selected channel upload tabs and matching player responses are also
recognized. JSON is parsed without execution; known
hydration assignments at the start of a script are also accepted. Unrelated
media-shaped objects, liked lists and arbitrary normalized entities are not feeds.

Browser captures can also read a matching TikTok profile's
`/api/post/item_list/` JSON responses. Responses remain in memory and must declare
success; each item still needs the requested author's identity. Response bodies,
request headers and query strings are not added to the result. These network
sources are ignored when include/ignore selectors are supplied, because a JSON
response cannot prove membership in the selected DOM subtree. Native networking
can be selected with the example above; it does not guarantee TikTok will expose
posts or accept the capture.

To try this from a source checkout before installing a release, run:

```bash
node cli/index.js extract posts 'https://www.tiktok.com/@oliverjessner' --mode browser --browser-transport native --json --verbose
```

The extractor reads the supplied snapshot without fetching each post or media
target. It does not scroll, paginate, sort, or select the latest post. `auto`
renders once when a scripted page has no discovered posts; `browser` explicitly
reads the rendered page, even if HTTP already supplied links. A returned list
does not guarantee that the profile's entire history or newest post was loaded.

### Tracker intelligence

```bash
fetchary extract tracker-intelligence https://example.com
fetchary extract tracker-intelligence https://example.com --json
fetchary extract tracker-intelligence https://example.com --list
fetchary extract tracker-intelligence https://example.com --mode browser --wait-after-load 500ms
```

Default output and `--json` both include the complete extraction result:
`data: { trackers, externalHosts, summary: { providers, uniqueIdentifiers } }`.
An empty page succeeds with empty arrays and zero counts. Shared capture flags
apply; there are no provider-specific flags or include/ignore selectors.

Additional public-page signatures cover Umami, PostHog, GoatCounter, Cloudflare
Web Analytics, Simple Analytics, Adobe Experience Platform Tags, Reddit Pixel
and X/Twitter Pixel. They inspect the same captured HTML and inline
configuration; adding a provider does not authorize external API calls or
execution of its tracking script.

`--list` prints one `provider:value` line per identifier. A provider without an
identifier prints its name alone, including Plausible, whose tracked domains
are configuration rather than account identifiers. For example:

```text
google-tag-manager:GTM-ABC1234
matomo:https%3A%2F%2Fstats.example.com%2Fmatomo.php:1
meta-pixel:123456789012345
plausible
```

Matomo uses `matomo:<encodeURIComponent(server endpoint)>:<site ID>`; a missing
server prints `matomo:unscoped:<site ID>`, which must not be used for cross-site
correlation. Provider names, identifier arrays, evidence and hosts have stable,
lexicographic ordering. `--json` takes precedence over `--list`; `--quiet`
suppresses successful output. No findings print nothing in list mode.

`auto` and `http` inspect only the HTTP document for this extractor. Explicit
`browser` mode reuses that document in the existing guarded Chromium capture,
allows inline JavaScript to update the DOM, and blocks all further resources,
external JavaScript, frames, connections and navigation. It merges raw HTML and
rendered DOM findings. This deliberately limits sites whose tags require an
external bundle, consent action or fetched configuration. There is no tracker
API request, script download for analysis, scrolling or crawling.

A `confirmed_configuration` is a recognized initialization, valid identifier in
a provider endpoint, explicit tracker configuration attribute, or Plausible
script with `data-domain`. A `provider_reference` is a known resource or
initialization without a usable identifier. Neither classification establishes
execution, successful transmission, ownership, or control. Plain prose, code
comments, quoted code examples, JSON-LD and ordinary hyperlinks do not install
a tracker. Static signatures cannot establish whether code is reachable or
whether a referenced script is genuine.

See [provider support, schemas and comparison example](LIBRARY.md#tracker-intelligence)
for the exact identifier types and limitations.

### Metadata and structured data

```bash
fetchary extract metadata https://example.com --json
fetchary extract structured-data https://example.com
fetchary extract structured-data https://example.com --list
```

Both types inspect the entire captured document and accept the shared capture
options. `metadata` retains `title`, `description`, `canonical`, `language`,
`publishedAt`, and `modifiedAt` as strings or `null`. It also includes authors,
publisher, raw Open Graph/Twitter fields, scientific metadata, chosen-field
sources and alternative values. Title and description
prefer HTML/meta tags, then Open Graph/Twitter values, then eligible Schema.org
page/article objects. Canonical comes from a valid HTTP(S) `rel=canonical` link
and resolves against the document base/final page URL. Language prefers HTML
`lang`/`xml:lang`, then Content-Language/OG locale metadata and Schema.org values;
locale underscores become hyphens. Date meta tags and matching Schema.org dates
retain their declared strings, including date-only values and timezone offsets.
Generic event times and unrelated article/author dates are not substituted.

Scientific fields contain declared DOI, author, journal and PDF-link values
from page metatags; they are not enriched through external services. `sources`
and `alternatives` retain evidence for title, description and publication/update
dates. `--list` continues to print only the original six scalar fields above.

`structured-data` returns `data: { jsonLd, microdata, errors, resolved }`. JSON-LD blocks
are parsed as JSON; root arrays become individual objects and `@graph`,
`@context`, vocabulary names, and values remain intact. A standalone response
with MIME type `application/ld+json` is also supported. Remote contexts are not
requested and JSON-LD is not expanded into RDF. Schema.org data is retained in
both JSON-LD and Microdata; RDFa is outside these two parsers.

`resolved` adds a local entity table and root IDs for JSON-LD `@id`/`@graph`
references. References remain serializable ID handles, including cycles. Raw
JSON-LD is preserved, remote contexts are not fetched, and `--list` retains its
existing JSON-LD/Microdata output rather than printing the additional table.

Microdata uses `itemscope`, `itemtype`, `itemid`, `itemprop`, and `itemref`.
Top-level items contain `types`, `id`, and a `properties` object whose values are
arrays of strings, nested items, or `null` for a cyclic/deep reference. Repeated
properties retain DOM order. URL-valued HTML properties resolve against the
document base; `meta`, `time`, `data`, and `meter` use their typed attributes.
Ordinary property text and numeric-looking values remain strings.

Malformed JSON-LD and Microdata issues are returned in `errors` with `source`,
zero-based `index`, and `message`, while other valid records remain available.
JSON-LD depth is limited to 128 levels. Microdata allows 64 nested levels and
10000 expanded property values, with a text budget based on `maxResponseBytes`;
an over-budget root is omitted with a diagnostic. The resolved entity view has
its own depth/value bounds, documented in the library reference. Empty results
succeed: the six scalar metadata fields are null, added collections are empty,
and structured data has empty arrays/an empty entity table. Non-HTML content produces
empty results except for standalone JSON-LD.

Both default to the full extraction JSON. `--list`/`--urls-only` emit the values
listed above; diagnostics remain available in full JSON. `--json` takes precedence
over list mode. Auto capture renders only when all metadata fields or both data
collections are empty and the HTML contains executable scripts; valid data-only
JSON-LD scripts do not trigger rendering. Use `--mode browser` to inspect metadata
or structured data changed by JavaScript even when initial values already exist.
See [library schemas and precedence](LIBRARY.md#metadata-and-structured-data-records).

### Links and documents

```bash
fetchary extract links https://example.com --json
fetchary extract links https://example.com --include-selector main
fetchary extract documents https://example.com --list
fetchary extract documents https://example.com --ignore-selector footer --json
```

`links` discovers HTTP(S) URLs in `a[href]`, `area[href]`, and `link[href]`,
including canonical, alternate, and resource links. Relative URLs resolve against
the document base and final captured page URL. Empty hrefs and fragment links
are retained; queries/fragments are preserved. Other schemes and URLs containing
credentials are skipped. `internal` means the target has the same origin as the
final page (scheme, hostname, and port); subdomains or different ports are external.

Every occurrence contains `url`, `rawUrl`, `text`, `rel`, `internal`, `source`,
and `location: { pageUrl, selector, attribute }`. The CSS selector identifies
the element in the captured DOM, including when include/ignore selectors filter
results. `text` normalizes whitespace and decodes entities; empty link text can
use an accessible label, area/image alt text, or title. `rel` is an array of
distinct lowercase tokens. Repeated URLs retain separate texts and locations in
JSON. `--list`/`--urls-only` print each URL once, in discovery order. Templates and
other inert script/style/noscript content are ignored.

#### Links from XML sitemaps

```bash
fetchary extract links https://oliverjessner.at/sitemap.xml --list
fetchary extract links https://oliverjessner.at/sitemap.xml --json
fetchary extract links https://oliverjessner.at/sitemap.xml --list --filepath .
```

`links` reads XML Sitemap `urlset/url/loc` and index `sitemapindex/sitemap/loc`
entries from the [Sitemaps protocol](https://www.sitemaps.org/protocol.html).
Default/prefixed Sitemap namespaces and unnamespaced files are supported.
The XML root is recognized even when servers label the response as HTML or
another content type. XML entities and CDATA are decoded; relative values resolve
against the final sitemap URL. Only credential-free HTTP(S) URLs are returned.
Image/video-extension locations and namespace/schema declarations are excluded.

Each occurrence has `source: 'loc'`, empty `text`/`rel`, and
`location.attribute: 'textContent'`. `rawUrl` preserves decoded element text;
the location selector identifies that `<loc>` in the XML DOM. JSON retains all
occurrences, while `--list` deduplicates in document order. Include/ignore
selectors apply to the XML DOM with the same first-match/subtree rules as HTML.
Sitemaps with DTD/entity declarations are skipped. This does not perform schema
validation or recursively fetch sitemap-index targets/listed pages. Existing
response limits apply.

Sitemap JSON also includes sibling `lastmod`, `changefreq`, and `priority`
fields. Missing values are `null`; priority must be a decimal from 0 to 1.
The date and frequency remain declared strings. These fields do not change
the URL-only `--list` output or trigger extra requests.

#### Document links

`documents` uses the same metadata and also inspects `iframe[src]`, `embed[src]`,
and `object[data]`. It recognizes file extensions, `type` MIME hints, download
filenames, and common query parameters (`file`, `filename`, `name`, `path`,
`attachment`, `document`, `download`, `format`, `ext`, `extension`, `type`).
Detection priority is MIME hint, download filename, URL path, then query hint.
Explicit downloads of an unknown format are retained with nullable format fields;
obvious image, media, executable, script, and stylesheet downloads are excluded.

Recognized extensions: `pdf`, `csv`, `tsv`, `doc`, `docx`, `docm`, `dot`, `dotx`,
`dotm`, `xls`, `xlsx`, `xlsm`, `xlsb`, `xlt`, `xltx`, `xltm`, `ppt`, `pptx`,
`pptm`, `pot`, `potx`, `potm`, `pps`, `ppsx`, `ppsm`, `odt`, `ods`, `odp`, `odg`,
`odf`, `ott`, `ots`, `otp`, `rtf`, `txt`, `md`, `markdown`, `rst`, `tex`, `epub`,
`mobi`, `azw`, `azw3`, `ics`, `vcf`, `json`, `xml`, `yaml`, `yml`, `ndjson`,
`jsonl`, `log`, `zip`, `7z`, `rar`, `tar`, `gz`, `tgz`, `bz2`, and `xz`.

Document records add `filename`, `extension`, `contentType`, and `detectedBy`.
These describe advertised or inferred format hints; linked targets are not
requested, so their existence and actual response MIME type are not verified.
The top-level `contentType` still describes the captured webpage. Discovery
does not follow linked pages or download files. Empty results succeed with
`data: []` (or no list output). HTTP/browser capture, cache and safety limits
apply as usual. See [record schemas](LIBRARY.md#link-and-document-records).

### Emails and telephone

```bash
fetchary extract emails https://example.com/contact --list
fetchary extract telephone https://example.com/contact --default-country AT --list
fetchary extract emails https://example.com --include-selector main --json
fetchary extract emails https://example.com/contact --details --deobfuscate
fetchary extract telephone https://example.com/contact --details --list
```

Both types return a JSON result with `data: string[]` by default. `emails` also
has `emails`; `telephone` has `numbers`. `--list` and its alias `--urls-only`
print the addresses/numbers directly, one per line. No contacts is a successful
empty array (or no output with `--list`). Includes and ignores filter the page
before contact extraction.

Emails are read from `mailto:` recipients (including `cc`/`bcc`), page text,
microdata `email`, and JSON-LD `email` fields. Percent-encoded link recipients and
HTML entities are decoded; query subjects/bodies are ignored. Common ASCII
addresses, including plus tags and punycode domains, are supported. Domains are
lowercased; duplicates are compared case-insensitively, preserving the first
local-part spelling. `--deobfuscate` additionally recognizes clearly written
forms such as `name [at] example [dot] com`; it applies only to emails. Without
this flag, such forms are not reconstructed. Quoted/Unicode local parts remain
unsupported. Script/style/comment/template text is ignored, apart from explicit
JSON-LD contact fields. Non-HTML responses are scanned as decoded text.

Telephone extraction reads `tel:` links, page text, microdata `telephone`, and
JSON-LD `telephone` fields. Numbers must pass strict numbering-plan validation
through [@oliverj/parse-phone-number](https://github.com/oliverjessner/parse-phone-number)
and are normalized to international `+` form; extensions use `;ext=42`.
Unresolved or ambiguous numbers are omitted. These checks establish
numbering-plan validity, not ownership or reachability. Duplicates are removed after
normalization. Emergency/short numbers are omitted. `--default-country <code>`
accepts a supported uppercase two-letter country code such as `AT`, `DE`, or `US`
and applies only to `telephone`. Without it, national numbers are not inferred.
Leading `00` on a complete contact value is treated as an international prefix;
in surrounding prose, international dialing prefixes follow the selected country's
rules. Country is never inferred from the website hostname or page language.

`--details` is available for emails and telephone numbers. JSON then contains
records with `value`, `raw`, `label`, `department`, and `location`; telephone
records also have `kind` (`fax`, `mobile`, `landline`, or `null`) when an explicit
nearby label supplies it. Unknown context remains null rather than being guessed.
These records replace the ordinary strings in `data` and the convenience alias.
`--list` still prints only each normalized `value`. Department/type labels are
page evidence, not verification of a contact's owner or function.

Contact links are inspected without following contact pages. HTTP-first capture,
browser fallback for missing scripted contacts, cancellation, caching, and
request limits apply as usual.

### Favicon and avatar

```bash
fetchary extract favicon https://example.com --json
fetchary extract favicon https://example.com --binary > favicon.bin
fetchary extract favicon https://example.com --all
fetchary extract favicon https://example.com --all --json
fetchary extract favicon https://example.com --all --list --filepath ./icons.txt
fetchary extract avatar https://github.com/oliverjessner --mode http
```

Favicons print the selected URL by default. `--binary` writes the selected image's
original bytes to stdout, with no newline, JSON wrapper, or base64 encoding.
It also works with `fetchary favicon <url>`. The format is preserved (including
SVG and ICO); there is no conversion to PNG. Use `--json` separately to inspect
`image.contentType` and choose a suitable file extension. The top-level
`contentType` describes the webpage. Binary output cannot be combined with
`--json`, `--list`, `--urls-only`, or `--all`, or used with another extraction type (exit 2).
`--quiet` suppresses
successful binary output; diagnostics and errors still use stderr.

`--all` returns every accessible candidate that passes the existing checks,
in ranking order. Plain output and `--list` print one URL per line. With `--json`,
`data` and `images` contain the complete candidate metadata; `image` retains the
highest-ranked candidate. The same candidate/request limits still apply, so
"all" does not mean unbounded crawling. Directory exports use `.txt` for the
plain URL output and `.json` with `--json`.

Favicon candidates include icon and Apple touch links, Safari `mask-icon` links,
Web App Manifest icons, and `/favicon.ico`. Mask icons rank after ordinary
candidates. Relative URLs use the document base; manifest icons use the
manifest's final URL. Broken or inaccessible candidates are skipped. SVG is
preferred as scalable; other candidates are ordered by measured pixel area.
PNG, JPEG, GIF, WebP, ICO, and SVG headers are inspected. ICO uses its largest
embedded image. Other image MIME types may retain unverified declared dimensions.
This checks headers, not full image decoding or visual quality.

At most eight manifests (1 MiB each) and 64 unique image candidates (16 MiB each,
four concurrent requests) are checked, also subject to `--max-response-bytes`.
These requests do not write files and are not independently cached.
Binary output reuses the bytes downloaded for validation without requesting the
selected image again. A shell redirection such as `> favicon.bin` saves the output.

Avatar extraction uses account-specific adapters for GitHub, Instagram, Threads,
X, TikTok, Twitch, LinkedIn, YouTube, and public Telegram channels. It rejects unrelated accounts, post
previews, and banners. A verified square metadata image is a fallback on adapters
which support it. Public HTTP avatar data can be used when the same platform's
browser capture reaches a recognizable login wall; a different profile or
external redirect cannot supply that fallback. See [Social support](SOCIAL_SUPPORT.md).
An unsupported avatar platform is an argument error; a supported profile without
an accessible avatar is a not-found error.

### Images

```bash
fetchary extract images https://example.com --urls-only
fetchary extract images https://example.com --exclude-metadata
fetchary extract images https://example.com --source lazy --source srcset
fetchary extract images https://example.com --source stylesheet --list
fetchary extract images https://example.com --no-stylesheets
```

Discover URLs from image `src`, `srcset`, picture sources, `data-src`,
`data-original`, `data-lazy-src`, `data-lazy`, `data-url`, `data-srcset`, Open Graph
and Twitter image metadata, image-file hyperlinks, and inline background URLs.
Linked stylesheets and inline `<style>` background declarations are also inspected
by default; arbitrary computed styles are not. Relative and
protocol-relative URLs resolve against the document's valid first base URL.
Only HTTP(S) URLs without embedded credentials are returned.

URLs are unique by default, retaining deterministic page/source order.
`--duplicates` keeps repeated image references. `--exclude-metadata` omits metadata
images. Repeat `--source` to include only `img`, `srcset`, `lazy`, `metadata`,
`link`, `background`, or `stylesheet`. `stylesheet` results include the stylesheet
URL where a background reference was found. This extractor never downloads binary images. Dimensions
from HTML attributes are hints, with `resolutionVerified: false`.

Stylesheet inspection is best-effort and uses the guarded transport: at most
eight stylesheet requests, 512 KiB per response, 4 MiB total decoded bytes, and
imports at most two levels below a linked stylesheet. CSS-relative image URLs
use that stylesheet's final URL. `--max-response-bytes` can impose a smaller
limit. `--no-stylesheets` disables this additional inspection; selecting sources
without `stylesheet` also skips it. Background images themselves are not fetched.

### Selector

```bash
fetchary extract selector https://example.com --selector h1 --format text
fetchary extract selector https://example.com --selector p --format html --all
fetchary extract selector https://example.com --selector a --attribute href --all
```

`--selector` is required and validated by linkedom. By default only the first
matching element is returned, as text. `--all` selects all matches in document
order. `--format html` returns outer HTML. `--attribute` instead returns the raw
attribute value, without resolving relative URLs; absent attributes are `null`
in JSON and omitted from plain output. `--format` applies only to selector output.
No matches succeeds with `data: { matched: false, values: [] }` in JSON and empty
plain output. Invalid CSS is an argument error. Multiple plain values are joined
with a newline, without an extra trailing newline. `--list` selects all matches
and prints one non-empty value per line, followed by a trailing newline.

### Social links

```bash
fetchary extract social-links https://example.com --youtube
fetchary extract social-links https://example.com --platform youtube --list
```

Discover supported social URLs in hyperlinks, `rel="me"` links, JSON-LD `sameAs`,
`og:url`, `og:see_also`, and `twitter:url`. Exact domain/subdomain rules avoid
lookalikes such as `fake-youtube.com`. Account and post identities, URL query
parameters, and fragments are preserved. Deduplication uses the resolved absolute
URL; equivalent platform aliases may remain separate URLs.

`--platform` accepts `youtube`, `tiktok`, `instagram`, `facebook`, `x`, `threads`,
`linkedin`, `twitch`, `reddit`, `github`, `vimeo`, `bluesky`, `telegram`, and
`hackernews`. `twitter` aliases
`x`. `--youtube` is exactly `--platform youtube`; conflicting filters are rejected.
Each link includes `platform`, `url`, `kind`, and discovery `source`. Kinds are
`profile`, `channel`, `post`, `video`, `repository`, `release`, or `unknown`; recognition makes no request
to that social URL and does not prove the account/post exists.

### Social insights

```bash
fetchary extract social-insights 'https://www.youtube.com/watch?v=VIDEO_ID'
fetchary extract social-insights https://www.tiktok.com/@example
fetchary extract social-insights https://www.instagram.com/example/
fetchary extract social-insights https://www.instagram.com/reel/DeCHfZaMmPc/ --mode http
fetchary extract social-insights https://www.reddit.com/r/ANBERNIC/comments/1xbdac6/i_did_the_impossible/
fetchary extract social-insights https://github.com/oliverjessner --follower
fetchary extract social-insights https://www.linkedin.com/in/oliverjessner --follower --mode browser --session linkedin
fetchary extract social-insights https://www.tiktok.com/@example --posts
fetchary extract social-insights https://www.youtube.com/channel/UCrM7B7SL_g1edFOnmj-SDKg --posts
```

`--follower` selects only the follower count, using subscribers for YouTube.
`--posts` selects only the profile's post count (YouTube channel videos, TikTok
videos, or Instagram posts, where supported). Each flag is a boolean and applies
only to `social-insights`; using it with another type is an argument error (exit 2).

With one flag, stdout contains just the number or literal `null`, followed by
a newline. `--json` keeps this scalar result. Missing, unsupported, or blocked
metrics stay `null`; a measured zero stays `0`. The full command without either
flag retains availability reasons, provenance, and metadata.

Both flags can be combined. The default/JSON output is then an object such as
`{ "followers": 12345, "posts": 42 }` containing only the two selected fields.
With `--list` or `--urls-only`, the counts appear on separate lines in the fixed
order followers, posts, including `null` for a missing value. `--json` takes
precedence over list output while retaining the selected fields. `--quiet` and
stderr diagnostics work as usual. Selection changes output formatting; capture,
extraction, caching, and platform support follow the same rules.

Return public metrics scoped to the requested profile/channel/post/video.
YouTube channel video totals appear in `data.metrics.posts`, including localized
headers such as `14.361 Videos` (14361). Modern embedded channel metadata and
legacy header counts are supported, with rendered channel metadata as a fallback.
An absent video total remains `null` with reason `not_exposed`.
YouTube, TikTok, and Instagram have additional structured metric parsers; existing
adapters retain profile follower extraction. Every missing metric remains `null`
with an availability reason. Abbreviated counts carry approximation metadata.
Unsupported platforms produce an explicit `unsupported` result, not invented
metrics. HTML login/CAPTCHA walls and HTTP 401/403/429 return explicit availability.
Other transport failures use a nonzero exit code. An inspectable unavailable or
blocked insight result is a successful command (exit 0).

Instagram post/reel descriptions can supply public likes and comments even when
media JSON is absent. The page's canonical/Open Graph URLs must match the
case-sensitive shortcode, including URLs with the owner's username before
`/reel/` or `/p/`. Caption numbers are ignored. Views remain `null` when they are
not exposed, so a result with likes/comments alone has status `partial`.
`--mode http` reads these metadata counts without launching Chromium. In auto
mode, a failed optional browser capture preserves an existing partial HTTP
insight result. Explicit browser failures, cancellation and access denials keep
their normal error/availability behavior.

Public Telegram channels expose `subscribers`, and matching public channel
posts expose `views`. Ordinary post URLs are read through their public `/s/`
website preview while retaining `requestedUrl`. Hacker News submissions expose
`score` and `comments`; matching case-sensitive profiles expose `karma`.
GitHub repository pages expose `stars` and `forks` separately from profile
followers. These adapters read captured webpage HTML and leave missing values
null; no remote metrics API is called.

Reddit posts expose `data.metrics.score` and `comments` from the matching post's
page attributes or embedded post JSON. `score` is the reported net vote score,
can be negative, and is separate from `likes`. Individual upvotes/downvotes,
views and account metrics are not inferred. Hidden or missing scores stay
`null`. Auto mode can load a JavaScript-only HTTP page in Chromium; HTTP-only
mode may leave those counters unavailable. Reddit profiles and communities have
no metric parser.

LinkedIn follower extraction includes signed-in profile headers with the current
SDUI layout. Counts are tied to the matching profile header; connections and
recommendation counts do not become followers. A saved session provides access
but does not add support for other LinkedIn metrics.

On YouTube watch pages, browser capture brings the comment heading into view
during `--wait-after-load` so YouTube can load its reported total. The count
comes from the matching video's comment header, including `14 Kommentare`,
rather than the number of loaded comments. A short wait, disabled comments or a
missing header can still leave `comments: null`; no comment pagination is run.

See [Social support](SOCIAL_SUPPORT.md) for implemented patterns and fixtures and
[Library schemas](LIBRARY.md#result-schemas) for the exact result format.

## Shared options

| Option                         | Behavior                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `--json`                       | JSON result, retaining any insight field selection; takes precedence over `--list`/`--urls-only` |
| `--filepath <path>`             | Save successful stdout to a new file or directory; format follows the output flags/type |
| `--no-history`                 | Skip command-history recording for this invocation |
| `--list`                       | URLs/selected values, one per line, for every extraction type |
| `--urls-only`                  | Alias for `--list` |
| `--mode auto\|http\|browser`   | Default `auto`: HTTP first, optional browser fallback                          |
| `--browser-transport guarded\|native` | Default `guarded`: forward browser resources through Node; `native` uses Chromium HTTPS networking through a validating local CONNECT proxy |
| `--consent reject\|accept\|off` | Default `reject`: reject optional cookies; explicitly accept all, or disable generic consent interaction |
| `--timeout <ms>`               | Positive milliseconds per request/phase; default 30000                         |
| `--user-agent <text>`          | HTTP and browser user agent; default `fetchary/2.0`                            |
| `--wait-after-load <duration>` | Browser post-load wait; default `5s`; accepts `500ms`, `5s`, or `0ms`          |
| `--max-response-bytes <bytes>` | Decoded response/resource/rendered HTML limit; default 47185920 (45 MiB)                               |
| `--block-resource-type <type>` | Block a browser subresource type; repeat for multiple types |
| `--cookies <file>`            | Read a Netscape/JSON cookie export; cookie-file captures bypass page caches |
| `--session <name>`           | Read a locally saved Fetchary login session; authenticated captures bypass page caches |
| `--session-dir <directory>`  | Override `~/.fetchary/sessions`; requires `--session` during extraction |
| `--cookies-from-browser chrome` | Read matching cookies directly from Chrome on macOS; bypass page caches |
| `--browser-profile <name\|path>` | Chrome profile directory name or absolute directory path; default `Default` |
| `--allow-private-network`      | Explicitly allow trusted local/internal targets                                |
| `--insecure`                   | Skip TLS certificate and hostname verification; this is the default |
| `--secure`                     | Require TLS certificate and hostname verification for this extraction, analysis or login |
| `--quiet`                      | Suppress successful output, keeping errors on stderr                           |
| `--verbose`                    | Print operation/mode diagnostics and safe failure details on stderr             |
| `--no-color`                   | Accepted for compatibility; output already has no ANSI colors                  |
| `--help`, `--version`          | Print help/version without extracting                                          |

Value options support both `--option value` and `--option=value`. Use `--` to
end option parsing. Unknown options and operation-specific options used with the
wrong type are rejected. There is no data-directory or monitoring configuration.

`--browser-transport native` affects the browser phase only; HTTP-only extraction
keeps its existing transport. With `--mode browser`, native capture navigates
directly without a mandatory Node HTTP preflight. With `--mode auto`, the existing
HTTP-first fallback rules still apply. Native browser requests require HTTPS,
including resources and redirects, and use Chromium's own TLS/HTTP stack through
a temporary loopback CONNECT proxy. The proxy validates DNS destinations and
connects to the checked IP address; it does not decrypt the browser's TLS traffic.
The injected library `fetch` transport is not used for those browser requests.
Contexts, cookies and the proxy are isolated for each native capture and closed
afterward. No installed browser profile is opened or changed. Passive tracker
analysis keeps its existing guarded document-only policy. Native captures bypass
the page cache, including parsed API responses.
Native captures deny downloads, WebSocket connections and EventSource streams. Workers, service
workers, popups and child frames that create another browser target are not
supported; creating one aborts the capture rather than leaving its network
traffic outside the page's resource accounting.

`--block-resource-type` accepts `image`, `font`, `media`, `stylesheet`, `script`,
`xhr`, `fetch`, `eventsource`, `websocket`, `manifest`, and `other`. For example,
`--mode browser --block-resource-type font --block-resource-type media` avoids
those additional requests. The main page navigation is retained. This flag does
not affect HTTP-only capture or disable explicitly requested favicon/media
metadata extraction; blocked resources may reduce rendered extraction results.

## Cookie consent

```bash
fetchary extract text https://golem.de --consent reject
fetchary extract html https://golem.de --consent reject
fetchary extract text https://golem.de --consent off
fetchary extract text https://golem.de --mode browser --consent reject --json
fetchary extract text https://example.com --consent accept --json
```

`--consent` is a shared extraction/analysis option. `reject` is the default. In
browser captures, Fetchary tries visible reject/necessary-only controls and may
open settings to disable optional purposes before saving. It uses real browser
clicks, waits for the dialog to disappear, and never substitutes acceptance when
rejection is unavailable. `accept` permits accepting all only when you select it
explicitly. `off` disables generic consent interaction. Existing non-consent
vendor overlay handlers continue to run.

Recognition covers known Sourcepoint, OneTrust, Cookiebot, Usercentrics, Didomi
and consentmanager patterns, plus German and English consent dialogs. Browser
inspection includes frames (through Puppeteer's Frame API), open shadow roots
and banners appearing during the post-load wait. Attempts are bounded by the
capture timeout/wait and at most three interaction steps per dialog. Detection
and interaction are verified against local Chromium fixtures; individual sites
and provider configurations can differ.

In `auto`, strong consent-wall evidence triggers the existing browser fallback
even when the banner contains a long text. `http` stays HTTP-only, and `off` does
not trigger consent-specific rendering. A browser capture handles consent before
taking the rendered snapshot. No additional browser is started for this feature.

Use `--json` to inspect the shared `consent` metadata:

```json
{
  "consent": {
    "detected": true,
    "provider": "sourcepoint",
    "action": "reject",
    "status": "handled"
  }
}
```

`action` records the requested policy. `provider` is a detected provider name,
`generic`, or `null`. `status` is `not_detected`, `handled`, `failed`,
`unsupported`, or `blocked`; unresolved results may include `reason`.
Only `handled` confirms a completed decision, disappeared dialog and verified
readable page content.
`not_detected` with `off` means no generic browser inspection was requested. HTTP-only
captures can report a detected wall as `unsupported`, since they cannot click.
HTTP/off output may still contain banner text; inspect the metadata before
treating it as editorial content. A detected unresolved wall emits a warning on
stderr and exits with code `1`, including deliberate HTTP/off inspection. The
captured stdout remains available; `--json` uses a structured warning containing
the consent metadata. `--quiet` still suppresses stdout. As with other failed
commands, `--filepath` does not save this output. Unresolved consent captures are not cached.
Separate consent policies never reuse each other's capture cache entries.

Tracker intelligence and website analysis keep their existing passive capture
policy: no consent controls are clicked, and additional browser requests remain
blocked. Inspect a page with a standalone text/HTML extraction when you need
active consent handling.

Fetchary does not bypass a subscription, paywall, login or CAPTCHA. A site that
requires consent or a paid subscription, including some Golem pages, may keep
its content blocked after rejection. That state is not a successful consent
decision; selecting `reject` never falls back to accepting tracking.

Live checks on **2026-10-31** of the [Golem homepage](https://www.golem.de/) and
[a Golem article](https://www.golem.de/news/stromnetzschwankung-periodische-leistungsspitze-im-netz-hat-dezentrale-ursache-2610-214694.html)
both redirected to `/sonstiges/zustimmung/auswahl.html`. The initial Sourcepoint
dialog offered “Zustimmen und weiter”; its Privacy Center footer offered
“Schließen” and “Zustimmen”. These checks exposed no safe rejection path that
released the editorial content. Fetchary reports unresolved consent instead
of claiming successful article extraction.

Explicit `--consent accept` was also verified against both pages: Golem stored
its consent cookies, returned to the requested page and exposed the editorial
content with `consent.status: "handled"` and exit code `0`.

## Signed-in sessions

Session imports work with any extraction type, the standalone aliases and
`analyse`. They do not ask for or save your website password.

### Interactive browser login

```bash
fetchary login https://www.linkedin.com --session linkedin
fetchary extract social-insights https://www.linkedin.com/in/oliverjessner --follower --mode browser --session linkedin
fetchary extract videos https://www.linkedin.com/in/oliverjessner --session linkedin --list
fetchary sessions
fetchary sessions --json
fetchary logout linkedin
```

`login` opens a visible, temporary Chromium browser and a fresh isolated context.
Sign in on the website, including any MFA or consent steps, then return to the
terminal and press Enter. Passwords are entered on the website, not through
Fetchary. This does not read your existing Chrome profile or macOS Keychain and
does not need permission to access Chrome cookies. The login window uses normal
browser networking for interactive forms and SSO; extraction keeps its existing
guarded HTTP/browser transport. No vendor overlays are automatically dismissed
in the login window.

If the required browser is missing, install it and retry:

```bash
fetchary browser install
fetchary login https://www.linkedin.com --session linkedin
```

See [browser setup](#browser-setup) for installation-script settings and
deployment. Browser setup failures keep any previous session.

The default session name is the target hostname, for example
`www.linkedin.com`. `--session` chooses a different name: 1–64 lowercase letters,
digits, dots, underscores or hyphens, starting with a letter or digit. Session
selection during extraction is explicit; there is no automatic login or session
lookup. Use the same hostname where possible. A saved session is restricted to
the login hostname and its descendants, with normal cookie domain/path/secure
rules still applied. Parent-domain and sibling-host extractions require a
matching login. Unrelated SSO-provider cookies and partitioned cookies are not
saved.

Sessions are JSON files under `~/.fetchary/sessions`, containing website cookies,
origin and save time. Cookies grant account access: these files are not encrypted.
On POSIX systems the directory must be private (`700`) and files must be private
(`600`) and owned by the current user; session files and the session directory
cannot be symlinks.
New directories/files use those permissions. `--session-dir` overrides the
directory for login, extraction, listing and logout. A successful login atomically
replaces the named session. Cancelled/failed logins preserve the old session.
Extraction rereads the file and never updates it; log in again to refresh expired
or revoked credentials.

An interactive terminal is required. Ctrl+C, terminal EOF, closing the login page,
or closing the browser cancels without saving. The overall login timeout is five
minutes; `--timeout <ms>` overrides it. Initial navigation and browser launch are
each limited to at most 30 seconds. Only HTTP(S) URLs without embedded credentials
are accepted; private initial targets require `--allow-private-network`.
`login` accepts `--session`, `--session-dir`, `--timeout`,
`--allow-private-network`, `--insecure`, `--secure`, `--json`, `--quiet`, `--verbose` and `--no-color`.
Prompts stay on stderr, including with `--json`/`--quiet`; stdout contains only the
result or is suppressed by `--quiet`.

Saving confirms that cookies were captured, not that every extractor can access
the account. Sites requiring localStorage/IndexedDB tokens or rejecting automated
browsers may remain unavailable. Those stores and saved passwords are not
exported. An empty/expired cookie set fails without replacing a previous session.
`--session` conflicts with `--cookies`, `--cookies-from-browser` and a library
Cookie header. It works with every extraction type and `analyse`. Outside
LinkedIn it bypasses both completed and in-flight capture caches. LinkedIn can
share compatible in-flight work; the CLI never retains authenticated completed
captures across commands.

`sessions` prints session names, origins and active cookie counts; `--json` adds
save timestamps and total counts. Cookie values are never printed. It accepts
`--session-dir`, `--json`, `--quiet` and `--no-color`. An absent directory gives
an empty successful result without creating it. Invalid session files produce a
validation error. `logout <name>` deletes only that local session file, not the
website account or other browser sessions; a missing name is a successful no-op.
It supports the same output/directory flags as `sessions`. JSON is
`{ session, removed }`; login JSON is `{ session, origin, savedAt, cookieCount }`.
Validation/file errors use exit 2, browser/timeout failures exit 4, and interrupted
logins exit 3.

To remove several explicitly selected local sessions, use
`fetchary logout research work`. To select saved sessions by their exact origin
hostname, use `fetchary logout --domain example.com`; this does not match
`sub.example.com`. Domain selection cannot be combined with session names, and
requires a hostname rather than a URL or wildcard. These forms use the same
private session directory and output flags.

Bulk JSON is `{ removed, failed, sessions: [{ session, removed, error? }] }`.
Unknown names remain successful no-ops. Plain output summarizes removed,
missing and failed sessions; individual failure details go to stderr. Processing
continues after a per-file failure and exits 1 when `failed` is nonzero. As with
other failed commands, partial-failure output is not saved by `--filepath`.

### Chrome on macOS

Read the relevant cookies directly from your signed-in Chrome profile:

```bash
fetchary extract social-insights https://www.linkedin.com/in/oliverjessner --follower --mode browser --cookies-from-browser chrome
```

The default profile is `~/Library/Application Support/Google/Chrome/Default`.
Select another profile with its directory name (not its Chrome display name),
or pass an absolute profile directory path:

```bash
fetchary analyse https://example.com --cookies-from-browser chrome --browser-profile "Profile 1"
fetchary extract text https://example.com --cookies-from-browser chrome --browser-profile "/absolute/path/to/Chrome/Default"
```

Fetchary opens the existing `Network/Cookies` or `Cookies` SQLite database in
read-only mode. It loads only unexpired, unpartitioned cookies that can match the
initial hostname or its descendants. Unrelated sessions are not decrypted.
The selected profile is reread on every operation; `analyse` reads it once.
No cookie export, persistent copy, saved password, key or refreshed session is
written. Browser capture still uses a new isolated context rather than launching
Chrome with your personal profile.

Encrypted cookies require the `Chrome Safe Storage` key from your macOS
Keychain. macOS may ask you to allow access. Fetchary only reads the existing
item; it does not create a key, change its permissions, or store the key.
Keychain lookup observes cancellation and a timeout of at most 30 seconds.
Denied access and database/decryption errors fail with validation exit code 2
without printing cookie values or Keychain output. If Chrome locks its database,
close Chrome and retry.

If macOS denies file access (`EPERM`/`EACCES`), check **System Settings → Privacy &
Security** for the terminal or app running Fetchary, or use a cookie export.
File access and Keychain access are separate permissions. See
[Apple's file-access guidance](https://support.apple.com/en-gb/guide/security/secddd1d86a6/web).

This option currently supports **Google Chrome on macOS**, database versions
15–24 and `v10` encryption, including version 24's domain hash verification.
Partitioned cookies are skipped. Database size is limited to 256 MiB, matching
cookies to 3000 entries and 1 MiB. Other browsers, Windows/Linux, newer unsupported
schemas and other encryption formats require an exported `--cookies` file.
The format follows Chromium's [Keychain provider](https://chromium.googlesource.com/chromium/src/+/main/components/os_crypt/async/browser/keychain_key_provider.mm)
and [cookie store](https://chromium.googlesource.com/chromium/src/+/main/net/extras/sqlite/sqlite_persistent_cookie_store.cc).

`--cookies-from-browser` conflicts with `--cookies` and an explicit Cookie request
header. `--browser-profile` requires `--cookies-from-browser`. Both session
sources use the hostname restrictions, isolated browser contexts and cache bypass
described below. Importing a session does not guarantee website access.

### Exported cookie files

`--cookies <file>` reads a local Netscape or JSON export:

1. Sign in normally in your browser.
2. Export only the desired site's cookies as a Netscape cookie file or a JSON
   cookie array, and save the file locally outside your repository.
3. Use the hostname where that session is signed in. For LinkedIn, use
   `www.linkedin.com`:

```bash
fetchary extract social-insights https://www.linkedin.com/in/oliverjessner --follower --mode browser --cookies ~/linkedin-cookies.txt
```

The file path is the argument; cookie values never belong in the command line.
Keep the export private: session cookies grant access to the signed-in account.
Fetchary reads it without changing its contents, creating a session directory,
copying it into application storage or writing refreshed cookies back. It does
not automatically inspect your browser profile or saved passwords.

Accepted exports are Netscape's seven tab-separated fields (including
`#HttpOnly_` records and zero-expiry session cookies), a browser JSON cookie
array, or a JSON object with a `cookies` array such as Playwright storage state.
JSON supports `name`, `value`, `domain`, `path`, `secure`, `httpOnly`, `hostOnly`,
`sameSite`, `session`, and `expires`/`expirationDate` in Unix seconds.
Chromium's `-1` means a session cookie. Unsupported partitioned cookies and
malformed entries are rejected. Files are limited to 1 MiB and 3000 entries.
Cookie data is never evaluated as code.

Domain, host-only, path, Secure and expiration constraints control delivery.
Credentials are additionally restricted to the initially requested hostname and
its subdomains: cookies are not sent to parent/sibling hosts or unrelated
redirect destinations, even if the export contains overly broad domains.
For example, a request to `www.linkedin.com` does not send imported credentials
to `at.linkedin.com` or a third-party image host. A request to `linkedin.com`
can use matching domain cookies on its `www` subdomain, but a host-only cookie
for `www.linkedin.com` cannot authenticate the initial bare-host request.
Use the exact signed-in hostname to avoid an unauthenticated first request.

For `--cookies`, `--session` and `--cookies-from-browser`, HTTP captures apply
response `Set-Cookie` updates before following a redirect. Updates also apply to
later resource requests within the same operation. Replacement and deletion use
the cookie's name, domain and path; host-only, domain, path, Secure and expiration
rules continue to control delivery. `Max-Age` overrides `Expires`, and multiple
cookie headers are handled separately, including dates containing commas.
Deleted cookies are not restored from the imported snapshot.

Updates stay in memory for that operation. Independent invocations load fresh
snapshots; session files, cookie exports and Chrome profiles are not updated
automatically. Browser mode imports relevant cookies, including HttpOnly cookies,
into a fresh isolated (incognito) Chromium context before navigation. Chromium
then controls its request cookies, preserving response updates and
JavaScript-readable cookies during that run.
Custom browser launchers must implement `browser.createBrowserContext()` with
`setCookie()`, `newPage()` and `close()`.

Outside LinkedIn, cookie-file captures bypass both global and private-client page caches and
in-flight sharing across independent operations. LinkedIn private library clients
can reuse captures with matching cookie contents and request options; CLI
commands retain no authenticated completed-page cache. `analyse` still shares its
capture within that one report. File contents are reread on every operation,
so replacing an export or letting it expire cannot reuse an old authenticated
snapshot. Combining a cookie file with an explicit Cookie request header is
rejected. A missing, malformed, expired-only or unrelated export fails with
validation exit code 2 without printing cookie values.

Cookie-authenticated failure messages redact request URLs and raw transport
details. Safe reasons such as redirect limits, response limits and timeouts
remain available; library errors also retain known HTTP status and phase metadata.

A session import does not guarantee access: expired/revoked sessions, additional
security checks and CAPTCHA pages can still return `blocked` or `login_required`.
A redirect or cookie update alone establishes neither successful authentication
nor `login_required`.
Fetchary does not solve CAPTCHA, perform an automatic login, change its user
agent to impersonate a browser, or expose account credentials in extraction
metadata. Without `--follower`, the full social-insights result retains the
availability reason. See [LinkedIn's sign-in security guidance](https://www.linkedin.com/help/linkedin/answer/a1339220/security-verification-when-signing-in?lang=en).

## Product prices

```bash
fetchary extract price https://example.com/product
fetchary extract price https://example.com/product --json
fetchary extract price https://example.com/product --list
fetchary extract price https://example.com/product --mode browser
fetchary extract price https://example.com/product --product-selector '#product-detail' --price-selector '.current-price'
fetchary extract price https://example.com/product --filepath ./price.json
fetchary extract price https://example.com/product --country AT --language de-AT
```

Default output and `--json` contain the complete library extraction result:
standard capture metadata and `data: { status, selected, product, candidates,
issues, context }`. Every candidate and evidence location survives serialization. A price
conflict succeeds with exit code **0**, `status: "conflict"` inside `data`, and
`selected: null`. The top-level `status` remains the HTTP status code.
Empty or ambiguous results also succeed. No source automatically wins.

| `data.status` | Meaning |
| --- | --- |
| `consistent` | Comparable current prices agree across source categories |
| `conflict` | Comparable current prices disagree; no selection |
| `single_source` | One normalized current value from one source category |
| `ambiguous` | Identity, currency, formatting or conditions prevent safe resolution |
| `unavailable` | No usable current price; a range or list price alone is insufficient |

`--list` (also `--urls-only`) writes one row per normalized candidate in discovery
order, including list/unit/range candidates. Each row has four tab-separated
columns: decimal amount, ISO currency or `-`, role, and a compact JSON evidence
array. Embedded tabs/newlines in evidence are JSON-escaped. Example (the final
column below is abbreviated for readability):

```text
99.90	EUR	current	[{"source":"json-ld","document":"raw","locator":"$.offers.price",...}]
89.90	EUR	current	[{"source":"visible-dom","document":"raw","locator":"main:nth-child(2) > span:nth-child(2)",...}]
```

`--json` overrides `--list`. `--filepath` saves the selected output format; default
directory exports use `.json`, lists use `.txt`. `--quiet`, `--verbose`,
`--no-history`, sessions and ordinary capture flags work as for other types.
`--product-selector` scopes DOM candidates and `--price-selector` selects price
elements within that scope; both are optional CSS selectors for `price` only.
Invalid, empty or unsupported flags/selectors use exit 2. A valid selector with
no matches is not a validation error. Structured evidence is still examined.
Selectors do not authorize comparing unrelated products.

`--country <code>` and `--language <tag>` apply only to `price`. They record the
requested market context in `data.context`; country is normalized to uppercase
and language to a canonical language tag. Language supplies `Accept-Language`
when no explicit header already exists. These settings do not change IP
geolocation, select a shop's country control, convert currencies, or guarantee
that a website returns an offer for that market.

Price JSON also preserves declared shipping costs, delivery regions and delivery
times, plus explicit size/color/material/model/configuration variant attributes.
Unknown values remain unavailable; shipping is not silently added to the item
price. The full shapes and association rules are in the library reference.

`http` parses server HTML only. `browser` keeps raw and rendered evidence.
`auto` renders once only when no current price was found and executable scripts
plus product/price or application-shell hints suggest dynamic pricing. It keeps
HTTP when usable prices or conflicts already exist; use `browser` when you need
to check dynamic content even on an otherwise complete page. Non-HTML responses
return an empty unavailable result. Ordinary browser capture may load resources;
price extraction itself fetches no offers, contexts or linked product pages.

In browser mode, computed visibility also excludes price elements hidden by
external stylesheets in the captured DOM; HTTP-only visibility remains limited
to evidence in the server response.

See the [library price reference](LIBRARY.md#product-prices) for the complete
schema, matching and conflicting fixtures, normalization rules, visibility
qualifications and external tracking guidance.

## LinkedIn request control

LinkedIn and its `licdn.com` resources share request limits across HTTP,
redirects, guarded browser resources and native browser captures. Defaults are
one in-flight request, a 1000 ms admission interval and 30 requests per rolling
minute. An extraction gets at most 3 combined attempts (including retries and
automatic fallback), 100 requests and 120 seconds including waits. These are
conservative Fetchary defaults, not published LinkedIn website quotas.

`Retry-After` seconds or HTTP dates are respected even beyond the local 60-second
backoff cap. Otherwise retries use exponential backoff starting at 5 seconds,
with 50–100% equal jitter. Two consecutive restrictions pause the lane for at
least 60 seconds; denial/challenge also imposes that pause. Recovery admits a
single probe. Login, permission, challenge and HTTP 999 failures do not trigger
automatic retries or another transport/profile.
Known optional LinkedIn Insight scripts and collect pixels are omitted before
admission, including on unrelated pages, so they cannot propagate a LinkedIn
pause to that page's advertising resources.

Independent CLI commands coordinate through `~/.fetchary/limits/linkedin-web.json`,
using the existing crash-recoverable file lock and atomic writes. It stores only
timing, quota and lease state, without access credentials or page contents.
Known cooldowns survive restarts. `FETCHARY_LINKEDIN_STATE_DIR` changes this
directory; use the same path for all participating commands. Changing request
profiles, `--profile-dir`, session names or URL variants does not clear it.
Stale leases expire at their operation deadline. Corrupt state fails closed.

`--linkedin-policy <file>` accepts a JSON object of at most 16 KiB with numeric
options from the [library policy table](LIBRARY.md#linkedin-request-control).
For example, save this as `linkedin-policy.json`:

```json
{ "concurrency": 1, "minIntervalMs": 1500, "maxElapsedMs": 180000 }
```

```bash
fetchary extract social-insights https://www.linkedin.com/in/oliverjessner --session linkedin --linkedin-policy linkedin-policy.json --json
```

All processes sharing the state directory must use the same concurrency,
interval and rolling-window settings. A mismatch fails while previous leases or
window entries are active. Policy files cannot change `stateDir`; configure the
environment consistently. Policy changes preserve cooldowns. No API daily-reset
rule is applied to website requests.

LinkedIn uses the stable `fetchary-native` profile by default; explicit profile
or rotation options still apply, pinned for the whole extraction. Explicit
guarded browser mode goes directly to browser capture with the built-in launcher;
custom guarded launchers retain their HTTP evidence preflight. Auto fallback replays its
captured HTTP document instead of fetching the document again. Matching
profile-owned Voyager feed JSON can supply structured posts alongside DOM and
embedded JSON; no scrolling or pagination is added.

JSON results retain existing fields and add `linkedin.state`, `nextAction`,
`retryAt` (epoch milliseconds when known), `final` and request/retry/wait
diagnostics. States distinguish extracted/partial/missing data, rate limiting,
login, permissions, challenge, denial, network/server failures and exhausted
budgets. HTTP 200 login/challenge content is not successful data. Insights retain
their existing `blocked`/`login_required`/unavailable result contract. An empty
post list does not prove there are no posts. `cache` still identifies a completed
hit and its age; `deduplicated: true` identifies an in-flight joiner. Plain output
keeps its existing format; `--verbose` errors include safe LinkedIn details.

The [implementation audit](audits/linkedin-control-2026-12-11.md) records the
observed HTTP 999 block and live-verification limits.

## Capture, network access, and cache

`http` uses only the server response. With the default guarded transport,
`browser` performs HTTP capture and renders HTML through Chromium, except for
LinkedIn's direct guarded browser capture; non-HTML
responses skip rendering. Explicit native browser capture navigates directly
with Chromium. `auto` starts with HTTP
and falls back for strong consent-wall evidence, JavaScript shells, missing selectors/lists on scripted pages,
missing favicon/avatar candidates, or incomplete insights on scripted pages.
It does not launch Chromium for usable static content or to bypass access walls.
A fallback reuses the original HTTP capture and launches at most one browser.
The browser waits for `load`, then the post-load wait, rather than network idle.

Private, loopback, link-local, reserved/internal targets and embedded URL
credentials are rejected by default. DNS answers, redirect targets, browser
navigation, and browser resources are checked. Native HTTP connections use
validated DNS addresses. By default, browser requests are fulfilled by the guarded
transport and direct browser networking is disabled through a deny proxy. The
opt-in native transport permits HTTPS tunnels only through its validating local
CONNECT proxy, using the checked IP address for the outgoing connection. Local opt-in is for
trusted inputs and also applies to resources and redirects. No proxy rotation,
authentication, CAPTCHA solving, or headless user-agent disguise is performed.
Guarded browser POST bodies retain their original bytes, including gzip-compressed
API requests. In native mode Chromium sends the request body itself.

Timeouts, cancellation (library `signal`), response limits, and redirect limits
also apply to auxiliary requests. Up to ten redirects are followed; cross-origin
redirects strip Authorization, Cookie, Proxy-Authorization and caller-supplied
headers (except the user agent). Caller headers are scoped to the original origin
for auxiliary/browser requests as well. The
rendered DOM has the same byte limit; total fetched browser resources are limited
to four times that limit. Native captures also monitor CDP response-data accounting
and declared Content-Length, aborting when a resource or total budget is exceeded.
CDP reports decoded bytes after delivery; the browser can receive additional bytes
before the event is handled. Native limits therefore do not guarantee a strict
cutoff before excess data reaches Chromium.
Invalid or incomplete captures are not retained.

The per-response limit also applies to browser scripts and other resources, not
only to the final HTML. Large application bundles can exceed the default 45 MiB
before a usable DOM is captured. Such failures report `browser resource request
failed`, `maxResponseBytes`, the effective byte limit, and the option to change it.
For pages that exceed the default, choose a larger explicit bound:

```bash
fetchary extract social-insights https://youtube.com/@oliverjessner --follower --mode browser --max-response-bytes 67108864
```

This sets 64 MiB per response and for the rendered DOM, with an aggregate browser
resource budget of 256 MiB. The default is 45 MiB per response/DOM and 180 MiB
for the aggregate browser resource budget.
The default JSON error format and browser exit code 4 are unchanged. Subresource URLs
and query strings are retained in the library cause chain, rather than copied
into the top-level CLI error message.

Compatible page captures share a process-local, RAM-only cache, with a default
45-second TTL, 100 entries, and approximately 50 MiB of retained payload memory.
Expiration is lazy; LRU eviction bounds memory, with no background refresh or
cleanup timer. Simultaneous compatible calls share in-flight work. HTTP and
browser cache entries remain separate. Separate CLI executions start empty.
Native browser captures bypass this cache entirely.
`cache: { hit, ageMs, ttlMs }` appears in JSON; plain output has no cache diagnostics.
`capturedAt` preserves the snapshot time, while `extractedAt` is the result time.
The [library](LIBRARY.md#capture-cache) exposes TTL overrides, disabling, clients,
and clearing. There are no CLI cache flags or disk cache.

## TLS certificates

Fetchary accepts broken TLS certificates by default for OSINT collection:

```bash
fetchary extract favicon https://www.faktor3.de
fetchary extract text https://example.com --mode browser
fetchary analyse https://example.com
fetchary login https://example.com --session research
fetchary extract text https://example.com --session research
fetchary extract text https://example.com --secure
```

The default accepts self-signed, expired, untrusted, incomplete-chain and
hostname-mismatched certificates. It works with every extraction type and the
compatibility aliases, in HTTP, browser and auto modes. The policy applies to
the webpage, redirects, manifests, favicon/avatar downloads and rendered browser
resources. No CA-file setup or extra flag is required. `--insecure` explicitly
selects this default; `--secure` enables certificate and hostname verification.
Both flags take no value and cannot be combined.

TLS flags apply to the current command. Login does not store the verification
policy in its saved session; use `--secure` again for verified extraction.
Verified and unverified captures and HTTPS connection pools are separate. TLS handshakes,
HTTP status handling, URL/DNS restrictions, request limits and cancellation still
apply. For local/internal targets, also pass `--allow-private-network`.

## Compatibility and exit codes

These standalone aliases remain:

```bash
fetchary extract https://example.com --text
fetchary favicon https://example.com
fetchary profile-picture https://github.com/oliverjessner
```

Their default capture strategy is now `auto`. The old monitoring, stored-source,
scheduler, archive, and vendor-activation commands are removed. Existing user
directories are neither read nor deleted.

| Code | Meaning                                                                            |
| ---- | ---------------------------------------------------------------------------------- |
| 0    | Successful extraction or analysis report without unresolved consent, including empty matches, section failures and explicit insight unavailability |
| 1    | Detected unresolved consent wall (captured stdout plus warning), or unexpected error |
| 2    | Invalid input, unsupported options, unsafe URL, or unsupported avatar platform     |
| 3    | HTTP, DNS, timeout, or cancellation failure                                        |
| 4    | Browser launch/navigation/snapshot failure                                         |
| 5    | No accessible favicon or avatar                                                    |

Errors go to stderr. With `--json`, their shape is
`{ "error": "Fetchary…Error", "message": "…" }`.
Adding `--verbose` includes recognized failure details when available:
`phase`, `status`, `code`, `reason`, `operation`, and `targetType`. With `--json`, these are
optional fields on the same error object. Plain verbose output appends a
`Details: { ... }` line after the normal error message. For example, a failed
native browser connection can report `reason: "net::ERR_TUNNEL_CONNECTION_FAILED"`;
a protocol failure can report `operation: "Browser.setDownloadBehavior"`. If a
native capture rejects an additional browser target, `targetType` identifies its
recognized type, such as `worker` or `iframe`, without exposing its ID or URL.
Details use bounded cause inspection and allowlisted values. They do not print
raw causes, stack traces, headers, cookies, tokens, response bodies or additional
request URLs. Authenticated errors retain the existing redaction boundary.
Verbose output does not change the command's exit code. Without `--verbose`,
the two-field JSON shape remains unchanged.

There is no change-detection exit code. Historical application data requires no
migration for extraction.
