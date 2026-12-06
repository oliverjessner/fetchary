# Fetchary 3.1.1 post extraction investigation

This work starts from CloutDock's 2026-12-06 latest-post audit and extraction
evidence, produced with its shipped Fetchary 3.1.0. CloutDock's normalizer did not
remove the missing metadata. CloutDock source and audit files were read only;
no application sessions, cookie stores or user databases were opened.

## Method

Anonymous public calls used Fetchary's existing capture and extraction path on
Node.js 26.14.0. Consumer comparisons used `mode: 'auto'`, `consent: 'reject'`,
`timeout: 30000`, `insecure: false`, `cacheTtlMs: 0`, and
`profileRotation: 'off'` for Instagram/Threads. X and TikTok kept default profile
rotation. Instagram's one-argument default was also tested separately.

Parser comparisons use the same captured HTML before and after the change.
Regression fixtures are reduced actual structures, with unrelated data removed.
Instagram's signed CDN preview URLs are replaced with neutral example URLs;
X media query parameters retain only format/name. Synthetic contract variations
are explicitly separate from the captured examples. No request headers, cookies,
signed query credentials, response diagnostics or executable hydration code are
saved in these fixtures.

## Findings and changes

### LinkedIn status 999

`sanitizeCookieError` allowed only integer HTTP statuses 100–599. The authenticated
error boundary consequently dropped LinkedIn's nonstandard 999. It now also
allows exactly 999, including within the existing maximum of eight cause nodes.
Safe error reconstruction and redaction remain in place. Synthetic saved-session
tests exercise 302 → 999 through public `extractPosts`, check safe diagnostics,
and verify unchanged file contents, mtime and permissions. No successful live
LinkedIn session access is claimed.

### Instagram: present metadata and a separate capture failure

The consumer-options browser capture returned twelve own posts, twelve captions,
no absolute publication timestamps and no previously recognized media. Its
`xig_user_by_username.polaris_ordered_timeline_connection.edges[].node` records
contain real image preview URLs in `display_uri`. Reading that field increases
posts with media from zero to twelve on the same snapshot. Post identities,
captions and discovery order are unchanged. Previews are fallback images, not
playable video URLs or evidence of the original attachment count.

Neither matching JSON nodes nor DOM time/date metadata contain absolute
publication timestamps. Image alt text contains calendar dates without a time
or timezone; these are not converted into invented midnight timestamps.
`publishedAt` therefore remains null.

The original default resource failure was reproduced as a non-navigation XHR
`POST https://www.instagram.com/ajax/bz`, multipart/form-data with no readable
postData. This optional analytics endpoint is now aborted before body reading or
HTTP forwarding, within the existing guarded interception. The predicate is
restricted to HTTPS native Instagram/Threads hosts in the same service family,
the exact path, POST and non-navigation XHR/fetch/ping resources. Other multipart
and resource failures still throw.

After that fix the one-argument default capture completed without a resource
error, but its `notebook-1` profile received an unavailable page and a cookie
dialog whose rejection failed. It returned zero posts. With the consumer's
`profileRotation: 'off'`, `fetchary-native` captured twelve posts/previews and
handled consent. This observed profile/access/consent difference is not a
remaining parser omission. No rotation or access retry policy was changed.

### TikTok: the capture receives no own-post data

The anonymous browser capture returned HTTP 200 and handled cookie rejection,
but supplied no post links or own-post payload. A repeat with an additional
two-second post-load wait still returned zero posts. The embedded
`webapp.user-detail.userInfo.itemList` was empty despite the public profile's
reported 864 videos. Both observed `/api/post/item_list/` responses were HTTP 200
with zero body bytes. The existing transport reached the endpoint, but there
were no post records for a parser to recover.

No explicit login or challenge failure was established. The reason for the
platform's empty delivery remains unknown; authentication is not claimed to fix
it. No endpoint, signature, second transport, inferred posts or fabricated dates
were added. The reduced fixture asserts that the profile count cannot create
post records. A successful empty snapshot remains an empty array, while known
capture failures still reject.

### X: present captions and a bound photo

The captured public timeline already contained five own post cards, including
an older pinned card, but the original result exposed only their links. The real
cards use `div[dir="auto"].letterforms-chirp` for captions, rather than the older
`data-testid="tweetText"` marker. The observed photo is decorative inert markup
with a separate visible `/status/ID/photo/N` overlay link. The DOM reader now
recognizes that same-post binding without relaxing visibility for general inert
content. Hidden/ARIA/CSS and caller include/ignore scopes still take precedence.

On the same reduced real snapshot, posts remain five, captions increase from
zero to five, and one post gains its actual photo URL as an image. No video URL
or playable video is inferred. Only date labels such as `Nov 10` and relative
times were present: absolute timestamps remain null. The pinned card stays in
discovery order, duplicates merge by identity, and foreign/quoted cards are
excluded in regression variations. No X GraphQL parser change was needed.
A fresh anonymous browser capture with the consumer options also returned five
posts, five captions, no absolute timestamps and one photo.

### Threads and API compatibility

A fresh anonymous consumer-options check still returned five own posts, four
with text and absolute timestamps. The `data` and `posts` properties refer to the
same array. Existing Threads/LinkedIn extraction, GitHub stars, followers,
authentication, cancellation and session behavior remain regression targets.

Public signatures, post fields, null semantics and media `{ type, url }` entries
are unchanged. Consumers need only update the Fetchary dependency/bundle; they
can additionally classify `error.status === 999` as an access failure. Results
remain partial discoveries without guaranteed chronology, freshness or coverage.

## Deterministic validation

These are local fixture checks, separate from the anonymous live observations
above. Real Chromium integration tests use local/injected responses.

- The combined posts, cookie-status, Meta telemetry and browser-request-body
  regression run passed 109 tests.
- `npm test` passed 881 tests with no failures or skipped tests.
- `npm run test:coverage` also passed 881 tests. Overall coverage was 91.16% of
  lines, 92.81% of branches and 91.92% of functions.
- `git diff --check` passed.

The focused checks include direct/nested 999, status allowlisting, cyclic and
bounded causes, throwing getters, complete secret redaction, timeout/cancellation,
and saved-session file immutability. Media regressions cover preview replacement
in both duplicate orders, actual video/photo/carousel attachments, unsafe URLs,
foreign/quoted cards, older pinned cards and unknown timestamps. The complete
suite retains Threads/LinkedIn posts, GitHub stars, followers and session checks.
