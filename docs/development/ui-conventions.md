# UI conventions

Rules every screen in `apps/web` follows. They sit beside the component
guidance in `apps/web/src/ui`; this page holds only the rules that have
caused defects when broken. The brand (which mark on which surface, stage
ink, brand graphics and contrast pairs) has its own guide:
[brand usage](brand.md).

## A live Round's page survives a temporary read failure

The Round keeps running on the server, so its room must not wait on anyone
pressing Try again. When a read answers temporarily (`temporary-read.ts`: a
refused read's 503 with `Retry-After`, or a rate limit), or a refusal makes the
page's identity temporarily unavailable, a Round's room and its own page render
an honest status page that asks again after 2 to 4 s, so pages refused together
do not return together. It asks in place with a `router.refresh`, waiting
longer each time up to 10 s, which keeps focus and the shell around it, and a
member moving on cancels it. It shows no Round state, because none was read, and each retry applies the
access and redirect rules again. It answers 200 and `no-store`: a Next page cannot choose a 5xx.
Reads beside the room (ratings, transcript, attendance) degrade in place,
because a refresh would cost the room for less than its controls. Any other
failure, a genuinely unavailable identity included, stays on the error boundary:
it is not known to pass and must not say so (ISSUE-927).

## Messages fills the height between the rails

`/messages` has no page scroll. `.area-main:has(.messages-frame)` makes `main` a
column of `100dvh` (less the phone's tab bar), so the room bar and notices take
their own height and each pane scrolls alone (`theme/messages.css`). Below compact
one pane shows: a route with something to read marks it `data-open-pane`, so CSS
chooses before any script runs. Every route renders through `ConversationPane`,
and none adds its own `main`. The list refreshes through the inbox API, never
`router.refresh()` (ADR 0115).

## A popover's visibility belongs to the primitive

Every popover goes through `PopoverDialog` or `PopoverMenu`
(`apps/web/src/ui/components/popover/`), and the primitive owns its display
([ADR 0153](../decisions/0153-popover-visibility-belongs-to-the-primitive.md)).
Closed, it is hidden; open, it lays out as its `layout` prop asks (`stack` or
`row`). The caller's `className` styles the surface (size, gap, border,
placement) and never sets display or flex direction: an author class beats
the browser's rule that hides a closed popover, so one bare `flex` once laid
every closed Fill seat menu out on a new Room (SEAT-14a). A literal display
class fails the type check, a computed one is dropped at render, and `check-styling` fails
on a raw `popover=` outside the primitives or a display class passed to one.
Tests of a popover assert what the reader sees: the popover, found with
`includeHidden`, is hidden until its opener is pressed and visible after, not
a `:popover-open` count.

## Room device initialization keeps adjacent controls still

The seated debater’s initial camera placeholder reserves `aspect-room-preview`,
just like the initialized preview. Its Turn on camera and mic action stays in
place, disabled until local device resources exist; a standing Ready also keeps
Not ready. Hydration must not move the Settings link during a click. The canonical
custom Room journey holds browser scripts across reload and compares that link’s
geometry before and after device initialization, then opens Settings through its
ordinary link and verifies the dialog.

## Browser lifetimes and native controls

Browser effects, timers and requests enter through `apps/web/src/ui/edge/`,
and nowhere else under any name (`daisy-client/browser-edge`; `bun
scripts/count-effects.ts` resolves every call and must report 0). Each edge
hook does one named job and takes that job's inputs, never an effect callback
or a dependency list: `useDriver` and `useResource` hold a subscribed or
disposable resource, `useAnswer` and `useDeliver` hand a rendered value on,
the DOM event, media-query and observer hooks own one listener, the focus
hooks move focus, `useTick` and `useDelay` own waits, and
`useNavigation` follows a destination. Handlers are read at their latest, so a
caller keeps no "latest" ref. A driver or HTTP client receives
`browserTransport` and `browserScheduler` as injected ports; outside the edge a
port is passed, never called. Driver state and feature decisions stay with
their feature.

A component that holds a state machine is a view over a driver
([ADR 0919](../decisions/0919-client-drivers-and-role-queries.md)): a
`<name>-driver.ts` module with no React import and no DOM global, its ports
(transport or typed read, realtime connection, timers, clocks, navigation,
a media adapter) passed in, exposing `readSnapshot`, `subscribe`, `dispose`
and the commands its view sends. The view calls `useDriver(seed, start)`;
`start` receives the seed the page rendered. The view keeps only view
state (a DOM ref for focus or a video element) and hands the driver what
the browser says (events, renders, route reads) through the edge hooks.
Examples: `features/messaging/inbox-driver.ts`, `ui/people/people-driver.ts`,
`ui/documents/drive-driver.ts`, `ui/broadcast/stage-driver.ts`.

Markup uses `Dialog`, `Announcement` and `Button` from `ui/components`.
`Dialog` is the native dialog and owns its lifetime: the owner passes `open`
and `onClose`, the dialog shows and closes itself, reports every close the
member makes and returns focus to its opener (`modal={false}` shows it in
place, so a page answered before hydration already shows it;
`requestDialog(titleId)` opens one another part of the page owns).
`DialogRegion` is the labelled shell of an overlay a popover or sheet owns.
`Announcement` takes what it says, `kind="progress"` or `kind="problem"`, and
decides its own role. A submit button keeps its form, name and value. Every
button names a variant in `button-class.ts`, which owns its whole look, and
one of the sizes that variant comes in (a table, `regular` by default); a site
adds layout only, never a property its variant or size sets. A component that
draws a button for its caller takes a `ButtonLook` (variant and size), and a
link drawn as a button takes the same classes through `buttonClass`.

## Mutating forms

The signed-in shell uses the authenticated member to mount its providers.
Optional shell reads supply their initial data. A failed read during a refresh
keeps the page mounted so its forms retain edits and pending submissions.

Daisy needs JavaScript: nobody can compete without it, so nothing is built or
tested for JavaScript being off ([ADR 0114](../decisions/0114-daisy-requires-javascript.md)).
The rule that remains is that a click before hydration never leaks what was typed.

- The form posts to a Next server action (`<form action={serverAction}>`,
  usually through `useActionState`) or to a route that answers a form POST.
  An `onSubmit` handler that calls `preventDefault()` and does the work in
  `fetch` is not enough on its own. Before hydration the browser submits
  the bare `<form>` as a native GET to the current page. That drops the
  submission and puts the field values in the URL.
- Form data never lands in a URL: not in the action's redirect, a query
  string or a notice. A refusal comes back as action state, which renders
  the typed value again and the notice with it. Success moves on with a
  redirect to a page that needs nothing from the form.
- An action with no typed input (only arguments bound with `.bind`) has
  no value to render again, so it may report a refusal by redirecting
  with a fixed `?notice=<key>`. The key is a constant the feature exports.
  It carries no form value, and the page compares it with that constant and
  renders a fixed sentence, never text from the URL. Messaging's
  `read-unavailable` (`markReadUnavailableNotice`, `markReadAction`) works
  this way.
- The server re-validates everything the browser sends back, including
  arguments bound with `.bind`: they round-trip through the page and are
  untrusted. The action runs the same gates as the equivalent API route:
  it calls that route's handler in process with the request's own headers
  (`inProcessFetch` in `apps/web/src/server/in-process-fetch.ts`). The
  username claim, the sign-in link request and the email change all work
  this way.
- An action that moves on ends with `moveOn` (`apps/web/src/features/forms/form-action.ts`),
  never a bare `redirect()`. A form posted before hydration gets a 303;
  a hydrated page gets the destination back as action state and navigates
  itself. A `redirect()` in an action the page's script calls makes Next
  fetch the target from the public origin with the browser's cookies, and
  print a raw error when that fails (ISSUE-80).
- Every action body is capped at 16 KiB (`serverActions.bodySizeLimit` in
  `apps/web/next.config.ts`, ISSUE-79). Next reads and decodes the body
  before the action's own gates run, so a form that needs more (a file
  upload) needs its own route and a recorded decision, not a higher cap.
  The full create-room editor uses a streaming 128 KiB POST route, with
  five-minute member-scoped native preview answers (ADR 0092).
- A form's answer is exactly one variant of a union discriminated on `kind`
  (`idle`, `refused`, `done`, `moved`, `unacknowledged`, plus the form's own
  accepted variants); the convention, the shared variants and their
  constructors are in `apps/web/src/features/forms/form-state.ts`. Readers
  switch on `kind`; nothing probes an optional field. A post whose answer was
  lost (dropped call, server fault, unreadable reply) is `unacknowledged`,
  not refused: it may have been recorded, so the form says so and keeps the
  original fields for a retry that posts them unchanged. Ballots, Round
  commands and Room commands all work this way.
- A form's action state comes from `useFormAction`
  (`apps/web/src/ui/form-action/form-action.ts`), not a bare
  `useActionState`. With JavaScript on, the action is a fetch the page makes.
  If that fetch fails in transport (a dropped connection), the form answers
  its own unavailable state with the typed value kept, never the root error
  screen (ISSUE-94). The server render keeps the server action itself,
  because React renders the no-JavaScript POST only from a server action.
- A form that disables its controls while the answer is pending hands focus
  back with `useFocusAfterAnswer` from the same module. A disabled control
  drops focus to `<body>`, so each new answer owes focus until the state it
  settles into has rendered; the caller says when that is (`settled`), and
  focus then goes to the element that state names: the form's field, or the
  next step's heading when the answer leads to a new step (ISSUE-107). A
  target named before the answer settles may be about to unmount, as the
  inbox heading is when a resend is refused. The browser suite asserts
  `document.activeElement` after each answer, resends included
  (`e2e/answer-focus.e2e.ts`).
  A form whose neighbours stay usable while its answer is pending (one row's
  button among several, as in the Invite people dialog) passes
  `onlyWhenLost`: focus moves only if it is on nothing usable, and a form
  that live sync removes before its answer arrives pays the same debt as it
  leaves.
- JavaScript may add a local check before posting (`onSubmit` calling
  `preventDefault()` for a value that cannot be valid), pending states and
  focus handling. React runs the action only when `onSubmit` did not
  prevent the default.
- A choice that only navigates, such as "Not now", is a link (`<a href>`),
  not a button with an `onClick`, so it works before hydration too.

### Conversation completion ownership

A hydrated DM send's durable result and its right to navigate are separate: the
conversation owns both, and a newer same-tab choice in it supersedes the send's
destination. See [messaging](../domains/messaging.md#send-completion-ownership).

## Copy says what the interface cannot

Owner decision, 2026-10-04. The interface explains itself; copy fills only
the gaps it cannot.

- Keep text that is data, a heading or label, an error that says what to do,
  or the consequence of an action the person is about to take (a bye given
  away, an export that cannot be recalled).
- Do not explain what a control does, why the system works the way it does,
  or what will appear here later. Empty states are a short title and one
  action, not a paragraph.
- Say a policy once, on the page that owns it (Ranked rules, the privacy
  pages, how ratings work), and link to it; never repeat a reassurance such
  as "never changes your rating" across screens.
- A control with no backend is a sample action (the shell banner answers
  it); it carries no explanation of its own. Never show build status
  ("needs the organizer service", "not built yet", "no backend"), "Sample
  data" badges, spec placeholders (`[N]`, `[speech time]`) or
  owner-decision notes to people.
- No ledes that restate the page title, and no slogan pairs ("Practice
  arguments. Sharpen your mind.") outside the landing hero and the auth
  brand panel.
- Exception, owner decision 2026-10-05, widened 2026-11-18: the five
  onboarding intro steps (`/onboarding/daisy`, `/onboarding/styles`,
  `/onboarding/debate`, `/onboarding/practice`, `/onboarding/host`) may
  explain how Daisy works: its three ways in (ranked Freestyle, practising a
  league's format, running a league or tournament), Freestyle's draw and
  strikes, and how a round runs. They are the one place that teaches the
  product, shown once after sign-up and reopened from Help; every other
  onboarding step follows the rule. `/about` states Daisy's vision and links
  each common question to its Help answer rather than repeating it.
- Guides own explanation, owner decision 2026-11-23
  ([ADR 0912](../decisions/0912-public-guides-and-learning.md)). How Daisy works, task by
  task, is written once in the public guides (`/guides`, entered from `/help`)
  and its craft in `/learn`. A screen that needs more than its labels links to
  the guide that owns the explanation (Judge links the judging guides, the
  ballot links Understanding a Daisy ballot) rather than explaining in place.
  Guide copy is the reading surface this section's rules are written for, so
  it may explain; the onboarding steps stay the introduction.
- The audience pages (`/ncfca`, `/parents`, `/coach`, `/leagues`, `/tab`,
  [ADR 0935](../decisions/0935-audience-pages.md)) are reading surfaces too:
  each makes Daisy's case to one reader, so it explains in place.

## Home notes

Home's eight destinations are curled notes (owner, 2026-11-03). Hovering or
keyboard-focusing one peels it and plays its icon's motion once, in CSS alone,
so it needs no script. With reduced motion neither plays. The Seasons note is
the one exception to "no live facts on tiles": on hover and focus only, it
reveals the running season's number and time, which appear instantly with
reduced motion. The rail and tab bar keep the static icons.

On a phone (below 641px) they are not notes but one vertical menu (owner,
2026-11-04): full-width rounded rows, each its icon and title centred, with no
curl, peel, tilt, tagline or season reveal. Play keeps its accent colour and the
other seven share one. CSS alone decides it, so the first HTML is right.

Home ends with one About strip (owner, 2026-11-18) for visitors and members:
a line on what Daisy is and links to About Daisy, Help, Terms and Privacy. A
visitor's hero also links Learn about Daisy under the join. More, in the rail
and in the phone's sheet, lists About Daisy beside Help, so a phone reaches it
too.

A member's hero is their next step (LAUNCH-14), chosen by one pure function
(`features/home/next-step.ts`) from the features that own each input: the
Room they hold (Return to room), a Room a host has invited them to (the host,
the seat and Go to the room), a Round they finished in the last week (its
result and See the result), their first Round when they have finished none
(Welcome to Daisy and Find your first round, naming the member whose
invitation admitted them), otherwise Welcome back and the
Lobby. A waiting challenge is not repeated there: the challenge cards on every
page own it. Under the hero, one line states the free trial (what is left to
try, or that it is used, with See Premium) or that the member has Premium; a
Youth account, one with no adult age record, or a failed read gets none. Home
shows no placeholder panel: Live now appears only while something is live.

A phone has no About strip or Live now. A member sees the menu, and the hero
stays above it whenever their next step is more than the Lobby, because it
carries that step's way on; the trial line follows the hero, so a plain Lobby
step shows neither on a phone. A visitor sees only the join form, plainly on the
page.

## App shell

Owner decision, 2026-10-12 (the Round room redesign canvas, Proposal page;
RRD-1), amended 2026-10-29 by [ADR 0091](../decisions/0091-extended-nav-rail-default.md).
Every shell page is one navigation rail beside the page. The rail defaults
to extended at desktop widths: each destination's name shows as text beside
its icon. Top to bottom: the logo (home) with the "Daisy Debate" wordmark
beside it; the destinations (Home, Play, Tournaments, Leaderboard,
Watch, Judge, Train, Prep); a divider; then a member's Notifications,
Messages and Friends (with the online count), with
Minimize as the group's last row (Expand when mini). The foot is More
(owner, 2026-11-24), a native disclosure that opens to the right on a tap
without script. It holds the pages that are not destinations: Settings (for
anyone who is not a member, Analytics preferences in its place, since they
have no settings), Help & support, About Daisy, then a member's Sign out and
one small Terms · Privacy line. Contact support lives on Help, and the
analytics choice for members lives in Settings. A visitor's Sign in or Finish
sign-up sits above More. Mini shows the same order as icons only, with every
name kept as screen-reader text.

A member's own card heads the people rail (owner, 2026-11-24): one row with
their avatar, their name (linking to their profile) and @username with one
headline rating, the rating of their own ladder this season, or none when
there is none. The avatar opens their status choices as a native
disclosure. The shell reads the ratings once per request and does not wait
for them: the card streams the rating in. The mini people rail shows the
avatar alone above everyone, and the phone's More sheet opens with the same
card.

The full accessible name is unchanged in both modes: counts stay in it
("Friends, 5 online"), hover flyouts (Watch: Watch live, Recordings)
reveal on hover and keyboard focus, badges are unchanged, and Friends is its
own page, `/friends`. Minimize is a form posting a server action; it is named Minimize when extended and Expand when
mini.

Both shell sidebars follow the selected theme: light cream/white surfaces in
light mode and normal green surfaces in dark mode (owner, 2026-11-04,
overruling DEC-359). The navigation rail and people sidebar use `--surface`;
the people sidebar uses `--text`, and neither forces a dark color scheme.
Prep marks itself `data-workspace` to fill the viewport and scroll its own
panes. Its navigation rail follows the same saved choice as other shell pages.

The choice to minimize to the icon-only rail — names as screen-reader text
with a tooltip, the 56px column — persists in a cookie the server reads per
request (`daisy.rail=mini`; absent is extended), so the first HTML carries
the right width. Below 1101px the viewport cannot hold words: the rail is
icon-only whatever the choice says and the toggle is hidden, decided by CSS
alone (`max-rail:sr-only` keeps every accessible name). On a phone (below
641px) a tab bar fixed along the bottom replaces the rail: Home, Play, Prep,
a member's Inbox (a visitor's way in), and More, a native disclosure whose
sheet lists every other destination. Both navigations are in the markup and
CSS shows one, so the shell is right before any script runs.

The rail sticks to the viewport at every height, so its foot (the account)
never scrolls with the page, and its column always
runs the page's full height. It never becomes a scroll box of its own,
because that would clip the nav flyouts.

While a member holds a Room, a slim bar opens every shell page's
column with the Room's title, its phase and "Return to room". Home and the
Lobby pin the Room themselves and the Room's own page needs no way back, so
the bar is left off those.

The live round renders outside the shell, with its own round bar.

## Lobby and Play

Owner decision, 2026-10-26 (the Lobby redesign canvas). The Lobby (`/lobby`)
is where people find, join, host and return to debates, and Play in the
navigation goes there. It is one flat list: the member's own Room pinned
first, then status tabs (All, Open, Starting, Live), then search with Ranked
or casual behind Filters as one GET form, then one compact row per
Room grouped Open, Starting and Live now. A row carries the Room's name, host
and facts on the left and its status and one action on the right.

- The word is "room", never "table". Starting one is "New room"; "Open a
  room" names it in Play.
- One verb per state: Join (an assembling Room), Spectate (ready, not
  started), Watch (a live Round), Return to room (the viewer holds a seat).
  Check in and Register are reserved for tournament and league seats.
- A row shows what the listing carries: format, seats taken of the seat
  count, how long an open Room has waited, and a live Round's stage. The
  host's rating stays out while the beta is unranked. A field the listing
  does not carry yet (tournament and league grouping, an event-scoped room
  label) is left out, never faked; its tab or column appears when the data
  does.
- The status tabs and the mode select are the listing query itself
  (`RoomListQuery`): the server narrows the whole listing before paging and
  the Lobby only groups the page it gets back. An absent value, `all` or
  `any` narrows nothing; an unknown or repeated value is refused.
- Play in the Lobby header is a link to `/play`. Once hydrated it opens the
  same choices (Open a room, Ranked match, Practice with a bot, Tournaments
  and leagues, then Just browse the Lobby) in a modal
  dialog over the Lobby;
  without script `/play` lists them as a page.
- A member's Home leads with the Lobby, or with Return to room while they
  hold a Room. Visitors keep the waitlist hero. On a phone, see Home notes.

## Pre-round Room

The gathering view uses the saved topic, authoritative team/judge lineup and
resolved ordered schedule. Settings are an acknowledged summary with explicit
native Edit disclosures; a refused save opens its disclosure and retains the
submitted draft and version.

The page is two columns once there is room (ADR 0145). The left column is the
roster, then the Room chat, which takes the column's spare height and scrolls
inside it. The right column is the viewer's own tile (a seated debater's camera
preview with one full-width button under it), then Room controls (Who can join,
Broadcast, Record), then the settings preview. A viewer with no seat has no
tile, with no banner explaining why. Until devices are turned on the tile is
only the preview and Turn on camera and mic; then the camera and microphone
pickers sit under the preview, each an icon and a select, with a reason and its
remedy only when a device fails. There is no per-device Check button and no
status text. The video never expands a row.

The roster is one row per declared seat, debaters then judges, like a game
lobby. A debater row is a Ready mark, the debater with their rating inline (a
plain integer, provisional `1500*` in italic), then boxes: Side always, Team
and Position only when a team seats more than one. `?` is random, decided at
Start round; a box the viewer may change is a button that cycles to its next
value (team 1 → 2 → ?, side ? → Aff → Neg, position 1st → … → ?). A member
changes their own row and the host anyone's. An open seat offers Take seat,
Invite and, to the host, a Seat picker (and AI judge on a judge seat); a seat
held for an invitation names the invitee, with Release for the host. The
viewer's own row ends in Leave; the host removes anyone else with Remove
before seating someone else. The roster
ends with what Start waits on, right-aligned.

Ready belongs to the viewer, so the one button under their own tile is Turn on
camera and mic, then I'm ready, then Not ready. The host's Start round sits
there too, once they are ready (at once for a host with no seat), disabled
until Start can go: that button, not a status line, is what says the Room can
start. The roster's Ready column only shows each seat's mark, a check or a
dashed dot, never a box that looks clickable. Nothing a seat agrees to is
written on the page: when there is something (an unsigned ranked waiver, a
casual capture notice, the post-round call), I'm ready opens a confirmation
with it, and confirming readies. The header's status line counts filled seats
until Start and never says the Room is ready to start.

Who can join, Broadcast and Record post on change, as a select and two switches
for the host and plain values for everyone else; the broadcast delay shows as
words under Broadcast. Everything else is in Edit settings: a near-full-screen
dialog opened from the preview (and the Resolution card's Edit), the Room's name
and resolution beside the round's format and settings, and the broadcast delay.
No line of copy explains a box or a column.

Room chat is the Room's own conversation for everyone who may read the Room,
seat or no seat (ADR 0126). A message shows its author's username and, where
the viewer may name that seat, the seat and the host mark; a visitor gets no
label. A judge reads the chat and does not post in it, so no message can name
an anonymous judge: a judge's thread has no composer and says "Judges read this
chat but don’t post in it." The read-only state follows the live Room view: a
viewer who leaves the judge seat gets the composer back, and one who takes it
loses it, without a reload. An author the viewer is given no name for, such as
one who posted and then took the judge seat, is shown as "A member". It ends when the Round starts or the Room closes.

Duration forms use integer minutes and decimal seconds (0–59.999). The form
boundary converts their strings to exact integer milliseconds and checks the
combined duration against the room's pinned format bounds. Speech order, seat
identity and structural schedule authority remain with the pinned definition.

A refused seat command (a Seat picker, a box) shows its refusal and the roster
follows the canonical Room view.

Invite people is a host tool, so it takes no page space: it is a button in the
header's button row that opens a modal dialog, and it shows only to the host
while the Room is open. Close room and Invite people share one dialog shell
(`RoomDialog`). The button carries the number of pending invitations. The
dialog holds the invite form and the pending invitations with Withdraw, and
stays open after each answer, so the notice is read in place and the next name
can follow. A refused invite keeps the name and the seat kind chosen. An answer
hands focus back to the username field only when focus is lost, never away from
a control the host has moved to. Esc and Done close it, and its forms start
again each time it closes, so an old notice is not what the host finds on the
next open. An invited member's "You're invited" notice with Decline is a prompt
they must see, so it stays inline on the page; Decline hands focus to the Room
title (`e2e/room-invite-dialog.e2e.ts`).

## Round room

A debater's live round (`/rounds/[id]/room`, ADR 0054, ADR 0097) has no app
shell: a full-width section with the round bar, the video and the
three-column controls, then the workspace on one line below it. Files is on
the left, the open documents are in the centre, and a sidebar on the right
switches between Transcript, Channels and AI chat, the same in every Round.
Below 901px one panel shows at a time behind bottom tabs. Leave is alone in the round bar's far corner; every step of
its confirm is a link, so it works without script. Mics follow the server:
the room shows `Mic live` or `Mic closed` and never a Mute control. A
human judge appears only as `Judge present`; the judge's name never
reaches the debaters' browsers. Tile height follows the phase. Controls with no
backend are shown disabled, never faked.

The room speaks the Round as it moves through one voice (LAUNCH-12.2):
`RoundAnnouncer`, a visually hidden polite region rendered empty with the
room, says each change of stage and who has the floor, an interjection
asked, taken or over, prep a side called, and this seat's microphone,
once, from the pure `spokenFloor` description of the seat's snapshot.
What ended (a point, a waiting offer) is said before the new stage or the
window's words, and the clock's own kind decides what a clock between
speeches says, never its label. It
never speaks on arrival and never moves focus: a debater is often typing or
pressing a control mid-speech (the judge's room keeps its own rule, below).
Nothing else in the room is a live region for the floor: the floor notices
only show, the command outcome ("Done.") is a new child of one persistent
region, and the clock's marks (a minute left, 30 seconds, time) name their
clock from a region the controls keep mounted while the clock comes and
goes. Once script runs, the phase actions render only where the member sees
them, the bar or the phone's row, so no id repeats (ISSUE-979). The page's
`h1` (the resolution) stands outside the round bar's `summary`, which some
readers flatten into its button.

The opening strike panel is a non-shrinking sibling before the media section
inside the scrolling room frame. Its drawn resolutions and growing confirmation
must keep their full content height: shrinking to a viewport minimum lets the
following section paint over the submit controls (ISSUE-1428). Native pointer
interaction must reach both strike buttons at short desktop heights; forcing a
click is not a substitute for a reachable control.

After the last speech the room is in its judging window (30 minutes,
ADR 0053): the clock counts the window down, the controls offer Report a
problem instead of Tech issue, a Ballots section lists each ballot with its
status (the deciding ballot `Writing`, any AI ballot beside a human judge
`Ready` or `Writing`), Room lists the judge as `Judge · Writing
ballot`, and the sidebar's Transcript tab shows the completed transcript. The judge's
ballot completes the round (DEC-80), so round sync hands the
debaters to the receipt at `/rounds/[id]`, which shows the result and keeps
a human judge's seat unnamed.

With a post-round call ([ADR 0127](../decisions/0127-post-round-call.md)) the
debater's room stays on screen after the result instead: the clock reads
`Call ends` with `Round over · Not recorded`, See the result takes the place
of the phase action, a `Judge` tile joins the two debaters, and the media bar
offers mute. Leaving forfeits nothing. The room moves to the receipt when the
call's time is up.

## Judge's room

An assigned human judge's live round (`/rounds/[id]/room`, `ui/judging-room`)
follows every step as well as the debaters do, from the same position reader:
`observedRoundOf` (`features/round-runtime/observed-round.ts`) is the Round as
anyone without a debater's seat sees it, and the spectator view reads it too.
A Now panel names the stage (the strike, the prep before the round, each
speech and cross-examination by code and full name, in-round prep, the end of
the speeches), runs its clock with the same `RoundClock` every seat uses, says
who has the floor and what comes next, and shows each side's prep left. Steps
that run on their own say so, because the judge has no control that starts
them. The speech order lists every speech with its length and Done, Now or
Next. Each new stage is announced once, politely, and takes focus to the Now
heading only when nothing else holds focus. Once the speeches end, the
judging window counts down to the persisted deadline and Open your ballot is
the primary action. The room renders no `main` of its own: the bare layout
owns the landmark.

The ballot page says how the ballot works before the form (one winner and no
draws, 1 to 5 in every category, a low-point win confirmed, a reason both
debaters read, private feedback, the limits and the 30-minute window with its
time left). Each rubric category has a visible disclosure of what a 1, 3 and
5 look like. What the judge has entered is kept in this tab's sessionStorage
until the ballot is recorded, so a reload never loses it; a refusal's posted
values win over it.

With a post-round call the judge's room also stays: a Now panel says
`The round is over`, that the debaters can see and hear the judge, and that
nothing is recorded, beside the `Call ends` clock; the judge has their own
tile and may mute.

## Document manager

One manager opens at `/prep` and inside a Round (ADR 0111, ADR 0113): `ui/documents`
draws the tree, search, tabs and editor, fills the frame a page gives it and draws
none of its own. At `/prep` the frame is the whole middle section. Files holds compact
rows, Recent and My drive. `+` opens a palette in the middle of the screen to choose
Document or Folder, search opens the same palette, and another `+` ends the tabs. A
row's actions are one flat menu. A document has no page layout and no ring while
someone types. Rows and tools take a dense target under a fine pointer and the 44px
target under a finger. Below 901px one panel shows at a time, and a row opens the
document itself (DEC-141).

## Spectator view

The audience's view of a Round (`/watch/[roundId]`) stays inside the app
shell. The speaker is large with the other debater inset, using the round
room's video tile, and the phase and clock sit in a strip under the stage;
once the debate ends both debaters show side by side. The header carries
Live, the spectator delay and the audience count, with Report and Leave.
The live column has two tabs, Transcript and Chat, chosen by `?pane=` so
they work without script, over the chat composer; reactions sit at the top
of Chat. The report dialog opens from `?report=`. Spectators never see a
debater's flow document.

## Daisy Tab

Tournament tabulation uses stored data behind the `daisy-tab` release flag.
The design canvas specifies the layout and copy for Tab screens, including
those awaiting wiring. With the flag closed every Tab address answers with the bare
missing page it always has, because the gate is in the layouts of the `(tab)`,
`(tab-live)` and `(host)` route groups, and `/tournaments` keeps its
information page.

- **Two sides.** The host area is everything under `/host`, with its own shell
  (`ui/tab/host-shell`): the timeline rail beside one page. The rail is the
  tournament in order, by time slot; with one event the slots are its rounds.
  The participant side is the same paths without the prefix, in the product
  shell. Wired host pages authorize access against stored grants.
- **One module per aggregate.** `features/tab/<aggregate>.ts` owns that
  aggregate's pure read projection. Sample `read…` adapters and their facts are
  test support (`features/tab/test-support/sample/`), which production source
  cannot import (`bun lint`). A screen takes the read as a prop and nothing
  else, so the source changes without a screen changing.
- **A setting is one shape.** Tournament setup, a league's template, the
  create-room form of a standing lobby and an event Room's "set by" lines all
  render `ResolvedSetting`: value, the scope it comes from, and a lock where a
  scope above enforces it. No screen builds a second one.
- **A template pins the whole ballot.** An event that follows a league's
  template has its ballot definition pinned, so ballot settings there are every
  part locked, with only text screening (which is not in the definition) to
  choose; setup's locked Ballot row carries a View link to that page. Format
  and Recording are locked the same way.
- **The event picker leads to screens.** `EventSwitch.others` are `TabAction`s:
  an event with a screen is a link; an unavailable event is explicitly disabled.
- **Controls.** A read carries each control as a `TabAction`: `kind: 'link'`
  carries a non-null address; `kind: 'unavailable'` has none and renders
  disabled. An action is drawn as a button (`ActionButton`, `size="small"` for
  row actions, list expanders and header actions; `BackButton`, with a leading
  arrow, for a back link), never as a bold underlined link: a text link stays
  only inside a sentence (`SentenceLink`), and rail and tab-bar navigation
  stay navigation.
- **The judge's ballot is drawn from a ballot definition alone**
  (`ui/tab/ballot/configured-ballot.tsx`): scale and step, ranks, a criteria
  grid, the allowed outcomes and the written fields. Ballot settings redraw
  the same component as a preview on every choice.
- **Not built here:** a role editor, setting a policy's force key by key (a
  host picks a pairing preset; the forces are shown), comparing draw versions,
  and host screens at phone width. Tab screens have no visual baselines.
