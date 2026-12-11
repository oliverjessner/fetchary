# LinkedIn request control and verification — 2026-12-11

## Finding

The saved-session HTTP check reached **HTTP 999** after one redirect. This is
confirmed access denial, not evidence of an HTTP 429 rate limit or a confirmed
daily quota. No successful live extraction was obtained. The cause of LinkedIn's
decision remains unknown: the response does not establish an expired login,
missing permission, a particular network rule or a client-fingerprint rule.

The goal's external-block completion condition applies: the block is evidenced,
handled without repeated attempts, and independently implementable changes and
offline extraction tests are complete. Native/guarded live LinkedIn access and
live post extraction remain unconfirmed. No more live requests were made after
the denial.

## Existing implementation and avoidable load

Starting checkout: `main`, HEAD `331e6e5bf05b97719c6994e2970dc8e436cfcd44`.
The worktree already contained native-browser transport, safe CLI diagnostics,
cookie-error changes, TikTok response extraction and related tests/docs. Those
changes were retained; native Chromium transport itself predates this work.

| Code path | Observed behavior before this change | Effect |
| --- | --- | --- |
| `src/capture/index.js`, `CaptureManager._capture` | Guarded browser capture first called `captureHttp`; guarded main navigation fetched the document again. Auto fallback also revisited the captured document. The existing native option already skipped the HTTP preflight. | Duplicate document traffic; a failing HTTP preflight prevented ordinary guarded rendering. |
| `src/capture/http.js`, `readResource` | Each redirect performed another request; non-2xx errors preserved status but discarded response evidence before any shared rate policy. | Neither Retry-After nor affected operations shared a cooldown. |
| `src/capture/browser.js` | Guarded requests used Node `readResource`; native requests used Chromium. | A limit only around one extraction entry point would miss real subrequests and the other transport. |
| `src/jobs/executor.js` and `job.js` | Concurrency belonged to each job independently. An awaited extraction held its dispatch slot. | Independent jobs could exceed a platform limit; sleeping inside an extraction could delay unrelated work. |
| `src/capture/cache.js` and capture keys | AbortSignals, cookie jars and native captures bypassed in-flight reuse; default profile rotation changed cache identity. | Authenticated jobs and otherwise identical calls could repeat requests. |
| `src/extract/posts/linkedin.js` | Typed feed records and matching included entities were supported in embedded JSON. | Dynamic profile-owned Voyager responses were not being supplied to that adapter. |

No persistent job queue, background crawler, worker-process pool or official
LinkedIn API client exists in this checkout. Jobs and captures are in memory.
Independent CLI processes do exist; profile rotation already uses atomic JSON
and a crash-recoverable filesystem lock. The new optional/shared timing store
reuses that mechanism rather than introducing a database or persistent jobs.
The local history contained older command metadata, not current response logs
establishing repeated HTTP 429s. Recurring 429s reported by callers therefore
remain a hypothesis; they are covered by controlled tests.

## Live evidence

Only the existing saved session was used. Its metadata reported 25 cookies,
17 unexpired cookies, an origin of `https://www.linkedin.com`, and an October 18
save timestamp. Unexpired cookie records do not prove an accepted login. Cookie
contents, response bodies and signed query values were not retained in this
audit or printed.

| Check (UTC) | Requests | Observation | Result |
| --- | ---: | --- | --- |
| 11:32:07, one-hop baseline | 1 | HTTP 302, `server: cloudflare`, no Retry-After, zero body bytes; redirect retained the same profile path. | Inconclusive alone. |
| 11:46:06, controlled integration | 2 | Redirect followed by HTTP 999, using the saved session and verified TLS. Policy restricted this live check to one attempt, four requests and 15 seconds. | `data.status: blocked`, `linkedin.state: access_denied`, `nextAction: check_access`, followers null. |

The controlled operation made **zero retries**, waited **435 ms** in the shared
lane, and completed in **1403 ms** overall (1397 ms in operation diagnostics).
It opened a 60-second cooldown and left zero active or queued requests. The
total live footprint was three HTTP requests across the two checks. Subsequent
browser, process, cache and retry verification used simulations/local fixtures.

An accepted live session/network path must be demonstrated before another short
profile/post verification. A useful next external check is whether the same
account can open that profile in an ordinary browser on this network. The
present evidence does not justify replacing cookies or promising that native
transport will resolve the denial.

## Implemented behavior

- `src/capture/linkedin-response.js` recognizes rate limiting, login, permission
  evidence, checkpoint/challenge, access denial, temporary server errors and
  unknown/error documents. HTTP 200 login/challenge content is not successful
  extraction. A bare 403 is kept as access denial rather than guessed permission
  loss. HTTP 999 remains a separate denial from 429.
- `src/capture/linkedin.js` coordinates admissions and in-flight requests across
  clients/jobs, HTTP redirects, guarded resources and native requests. Profiles,
  aliases and transport changes do not clear a cooldown. Attempts and request
  counts are different budgets; browser fallback consumes the same attempt
  budget as retries. Equal-jitter exponential backoff never shortens a valid
  Retry-After. Analysis sections spend one attempt for their shared browser
  transition. A cooldown admits one recovery probe.
- `src/capture/linkedin-state.js` shares leases, request windows and cooldowns
  between CLI processes and opted-in library processes/threads. It uses atomic
  writes and the existing short filesystem lock. Crashed leases expire at their
  operation deadline. Corrupt state fails closed. Different directories/hosts
  do not share coordination; participants must agree on request limits.
- `src/jobs/executor.js` permits a waiting LinkedIn extraction to release its
  dispatch slot and resume later. Other platforms can complete even in a job
  with concurrency one. `taskWaiting` and task snapshots expose the reason and
  earliest known retry time, or null when it is unknown. Lifecycle and result
  contracts remain intact.
- The capture cache shares compatible in-flight work with independent
  cancellation. Private LinkedIn clients key eligible captures by effective
  cookies/headers, profile and relevant capture options. Explicit credentials
  never populate the shared completed cache. Cache hits retain their age;
  joiners expose `deduplicated`. Login, challenge, error and server-forbidden
  cache responses are not retained as successful data. `cacheTtlMs: 0` remains
  an explicit opt-out. Native captures are only shared while in flight.
- Built-in guarded browser capture avoids a duplicate preflight. Auto fallback
  replays the captured document and still permits guarded dynamic resources.
  Custom guarded launchers retain their HTTP evidence preflight, preserving the
  existing public follower fallback at a rendered login wall. One profile and
  cookie jar remain together throughout an operation. Known optional Insight
  scripts and collect pixels are omitted before admission so a LinkedIn pause
  cannot delay an unrelated page through those advertising resources.
- Matching Voyager feed responses reach the existing structured post adapter.
  Actor ownership, sponsored/reshared/draft filtering, timestamps, media and
  unknown fields retain their existing contract. No scrolling, pagination or
  extra API discovery requests were added. Successful posts describe loaded
  content, not exhaustive account history.
- Library configuration/status APIs, `--linkedin-policy`, TypeScript types and
  CLI/Job diagnostics expose safe outcomes, counts and waits. HTTP status alone
  is never the success metric. A missing metric/empty collection is explicitly
  an unverified extraction, rather than a guessed zero or a proven empty account.

## Defaults and rationale

| Setting | Default | Reason |
| --- | ---: | --- |
| Shared concurrency | 1 | Conservative baseline across jobs and transports. |
| Admission spacing | 1000 ms | Prevent immediate request bursts, including after a cooldown. |
| Rolling budget | 30 / 60000 ms | Bound sustained website/CDN traffic independently of job counts. |
| Attempts | 3 | Initial attempt plus at most two retries/fallback steps. |
| Requests per operation | 100 | Bound redirects, resources and repeated attempts together. |
| Total elapsed budget | 120000 ms | Bound both processing and waiting; long Retry-After returns without an early request. |
| Backoff | 5000–60000 ms ceiling, 50–100% equal jitter | Spread retries without a zero-delay default. Server delays can exceed the cap. |
| Circuit | 2 restrictions, 60000 ms pause | Stop repeated restrictions and recover through one probe. |
| Default LinkedIn profile | `fetchary-native`, rotation off | Preserve session/configuration consistency and useful cache identity. Explicit caller choices remain supported. |
| Persistence | CLI on; library opt-in `stateDir` | Cover independent commands without mandatory library filesystem state. |

These are engineering defaults, not measured safe LinkedIn quotas. Heavy
browser pages can reach the elapsed/window/resource budgets; those limits are
configurable and return a controlled outcome. An accepted live path is still
needed to tune them against representative authenticated pages.

## Verification

The new tests exercise the production capture and extraction paths, not just
the classifier. Rate scenarios use a controlled clock and simulated responses.
Chromium uses mocked guarded resources or a local HTTPS origin through the real
native CONNECT transport; none of those tests contacts LinkedIn.

| Required behavior | Evidence |
| --- | --- |
| Shared concurrency, spacing, rolling quotas | `linkedin-control.test.js`; real independent child processes in `linkedin-process.test.js`. |
| Parallel identical resources and fresh cache reuse | Concurrent aliases, real follower data, private cookie/header/profile isolation and cancellation tests. |
| Retry-After seconds/date, invalid headers, bounded retries | Controlled-time tests, including a server delay beyond both the local cap and remaining job duration. |
| Shared HTTP/browser cooldown and attempt budget | Real guarded fallback with an HTTP retry plus browser 429; real native 429 suppresses subsequent HTTP requests; analysis sections consume one shared fallback attempt. |
| HTTP 200 login/challenge and distinct failures | Document/redirect/permission/999 classifier cases, failed-page cache checks and safe error reconstruction. |
| No retry wave | Multiple queued jobs plus a held recovery probe; only one request is admitted during half-open recovery. |
| Actual structured content | Followers, profile-owned Voyager post ID/author/text/date/media fixtures, and existing LinkedIn SDUI/JSON-LD regressions. |
| Other platforms and job lifecycle | Existing semantic, job, post-platform and full-repository regressions; real Chromium renders an unrelated page during a LinkedIn pause without sending Insight telemetry. |
| Restart behavior | A new process reads persisted Retry-After and makes zero affected requests; corrupt state also makes zero requests. |

The focused command is:

```bash
node --require ./test-support/setup.cjs --test --test-concurrency=1 test/linkedin-control.test.js test/linkedin-browser-control.test.js test/linkedin-process.test.js test/cli-linkedin-policy.test.js test/semantic.test.js test/jobs-runtime.test.js test/posts-linkedin.test.js
```

It passed **77/77** after the CLI test-policy state was isolated per test worker.
This includes independent subscriber deadlines and shared-analysis fallback
accounting. The final **`npm test` run contained 1033 tests: 964 passed, 69
failed**, with no cancelled or skipped tests. All 26 new tests passed. The set
of failing test names matched the untouched baseline exactly.

Strict TypeScript declaration and consumer checks passed using the already
available cached compiler/Node types, without installing dependencies. JavaScript
syntax checks and `git diff --check` passed. Package manifests/version and README
were unchanged. Changes remain local and uncommitted; existing work was retained.

The untouched baseline had **1007 tests: 938 passed, 69 failed**.
Its failures were Chromium connections closing in existing profile,
consent, vendor and browser-job tests, plus a native-proxy malformed-CONNECT
fixture reporting socket reset. This task does not claim those baseline checks
were green.

### Publish-check follow-up

The subsequent 3.2.1 publish check exposed the same browser-context failure.
Its cause was the guarded pool passing a capture's AbortSignal to Puppeteer's
process launcher: normal capture cleanup killed the reused Chromium process.
The pool now owns its launch lifetime, while individual captures still cancel
their own pages/contexts. Dedicated native processes retain per-capture cleanup.
A second fix returns bounded HTTP 400 responses for parser-rejected CONNECT
requests without reflecting credentials or opening outbound connections.

Verification after these fixes: **94/94 focused browser tests**, **15/15 proxy
tests**, and **1037/1037 tests in `npm test`**, with zero failures, cancellations
or skips. The earlier 69 failures are resolved in this later run. Four new tests
cover pooled-process lifetime, independent cancellation, late-launch cleanup and
the malformed-request response. Syntax and whitespace checks passed. No live
LinkedIn recheck or publication was performed as part of this follow-up.

## Improvement and limits of comparison

Controlled fixtures prove two compatible parallel requests can share one
transport load, and a fresh cache hit adds zero loads. The dynamic profile-feed
fixture now uses one document plus one JSON request. The old guarded code path
also performed an HTTP preflight/document revisit; that baseline request count
is a code-path comparison, not a measured live throughput result. Both paths now
deliver the expected structured fields in fixtures, rather than merely hiding
errors by doing less work.

Live successful extractions remain zero. Requests per successful extraction and
a before/after live blocking-rate comparison are therefore undefined. No claim
of improved live success rate, production installation or release is made.
Persistence stores timing state only; it is not a distributed cache or job
recovery mechanism. File-coordinated status counters are local process metrics.

## Official API option

The existing integration uses website HTML/browser responses, not an official
API. LinkedIn OIDC supplies the consenting member's lite identity/profile
picture and optional email; it does not supply arbitrary profiles, follower
counts or post histories. See [LinkedIn OIDC](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2).

For posts, `r_organization_social` is restricted to organizations where the
member holds an allowed page role; `r_member_social` requires explicit approval.
An approved app, member token and the applicable read permissions would be
needed before implementing that alternative. See [Posts API permissions](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api).

Official API quotas depend on app, member and endpoint, with endpoint limits
visible in Developer Portal Analytics and daily reset at midnight UTC. No such
quota or reset is assumed for these website responses. See [API rate limits](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits).
