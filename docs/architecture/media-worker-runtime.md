# Capture worker runtime

`apps/media-worker` owns the separate hidden capture deployment described by
ADR 0053. `bun run --cwd apps/media-worker start` is the supervisor. It reads
`readMediaWorkerConfig` (`MEDIA_WORKER_DATABASE_URL`, `PUBLIC_APP_URL`,
`MEDIA_WORKER_SECRET`, `OPENROUTER_API_KEY`, optional
`MEDIA_WORKER_MAX_SESSIONS` 1..64, default 8) and refuses to start when any is
missing. It then refuses a database login broader than `daisy_media_worker`
(a superuser; a login with CREATEROLE, CREATEDB, BYPASSRLS or REPLICATION; a
non-member; a member of any other role such as `pg_read_all_data`; or one
holding INSERT, UPDATE, DELETE or TRUNCATE on any table or view in any
non-system schema, UPDATE on a sequence, CREATE on the database or a schema,
or SELECT outside the six tables below).

That role (VIDEO-3.13) has SELECT on `rounds`, `round_participants`,
`round_segments`, `media_sessions`, `media_participants`,
`media_worker_leases` and `media_floor_governance` (LAUNCH-7), and no write
privilege. Leases, utterances,
observations and seals move only through the signed web path, under the
Round -> lease -> stream lock order. Locally `bun slot:up` provisions the
`daisy_media_worker_local` loopback login and writes the slot's
`MEDIA_WORKER_DATABASE_URL`; production provisions its own credential
(VIDEO-4.2). `bun doctor` reports `media-worker`: a warning naming the missing
fields when unconfigured, a pass for a role-scoped login, and a failure for a
broader login or an unreachable database. The worker creates no credentials and activates no production
service. STT preserves `openai/whisper-large-v3-turbo` explicitly at the
capture edge.

The supervisor discovers sessions needing capture as soon as a Round's media
session is created: that write sends the `media` wake on `daisy_work` (ADR
0154), which the worker LISTENs for on one dedicated connection of its own.
Discovery then passes every 200 ms while it launches capture processes or is
woken, and backs off to once a second when idle, which bounds how late a lost
wake leaves a session (ISSUE-1590). A session it discovers is one that is not ended,
not unsafe, no deletion requested, Round scheduled or active, and no live
lease. Discovery is advisory; the per-session process claims the lease
through the signed path, which rechecks everything under locks. Each session
gets one capture process with a fresh worker id, so a relaunch after a crash
or exit takes the expired lease over at a new epoch instead of reusing stale
authority. Web's claim records the span no worker held the session as a
capture lapse (`media_capture_lapses`), whose missed speech freezes as the
platform's loss (ADR 0973). A session that was just launched is never launched twice while its
lease is still pending. A failing session backs off exponentially from 1 s to
8 s after a process exits, without blocking other sessions, and a process that held for
30 s starts that pace again. This bounds the retry only, not detection or reconnection. SIGTERM stops discovery, sends SIGTERM
to every capture process, kills any that are still running after 20 s, and
exits once all have exited, closing its database connections, the LISTEN's included. The supervisor logs only `server.ready`,
`server.shutdown`, `media.discovery.failed` (`errorCode`),
`worker.wake.unavailable` (`operation`, `cause`) when its LISTEN cannot start,
`media.capture.failed` (`status`, `cause`, `errorCode`),
`media.capture.session_ended` (a capture process's summary) and the floor
guard's `media.floor.*` events.

The supervisor also runs the floor guard
([ADR 0943](../decisions/0943-web-outage-closes-every-microphone.md)), once a
second and apart from capture. It reads the database clock, web's floor
governance and every media session not yet ended in one statement, and
decides with a pure step (`src/floor-guard.ts`). While web governs, it asks
web's signed guard route (`/api/internal/media/:roundId/guard`) for each
room's credential: a token with `roomAdmin` for that room alone, for 10
minutes, at most 16 requests a pass. Once governance lapses, 5 s after web's
last renewal or on the last estimate while the database cannot be read, every
pass takes publishing away from every participant who may publish,
microphone and camera both, on every node at once, never naming a source
(`@daisy/media/room-guard`). A pass with no database read also asks web,
through one room's credential request, how long it still governs, and web's
answer extends the guard's estimate, so the worker losing the database alone
does not close a floor web still governs. Web, for its part, opens nothing
while its own renewals do not hold. When governance is back it tells web of each
room it closed, and web asks for that floor, so only the engine reopens a
microphone. Every microphone grant closes within 11 s of web's last renewal
while LiveKit answers. The guard holds no LiveKit secret and writes nothing to
the database.

A capture process reports a failure only through its exit status
(`src/capture-exit.ts`, ISSUE-571). Each status from 8 to 127 is one
enumerated stage (`configuration`, `lease`, `history`, `token`, `connect`,
`renewal`, `refresh`, `batch`, `seal`, `transcription`, `shutdown`, or
`session` for a failure no stage tagged) paired with one protocol error
code. `token` is reported only for a definite refusal or a third uncertain
attempt, each under a renewed lease (`src/capture-token.ts`). The first failure is the one reported: a call it cancels, or a
shutdown step that then throws, never replaces it. `connect` covers joining
LiveKit and the room dropping later; a drop counts only once the server
confirms the Round still needs capture, since a capture the server closed for
good ends the session as finished. A refused identity update on a
connection LiveKit already closed is the same drop. Status 4 is an uncaught exception or unhandled rejection, and 128 + n
is a signal. The worker decodes the status into `cause` and `errorCode`.
Nothing else crosses the process boundary: no raw error, PCM or text.

The supervisor isolates each capture process's native SDK stdout/stderr and passes only those three
configuration fields to its child. It returns a process exit status, never raw
vendor diagnostics, audio or text. A stop sends SIGTERM and awaits exit; a
20-second deadline kills an unresponsive child. Competitive status and bot
attendance never depend on this worker's success. Room cleanup and leave timing
still require actual service proof.

The assigned-session application claims a real lease, reads scoped history,
calibrates using the actual signed web path and joins with the actual hidden
subscribe-only broker credential. The same process monotonic clock brackets the
HTTP calibration and pre-SDK-queue native frame copies. It renews its lease at
five seconds on an independent heartbeat, including while history, native work
or graceful draining is pending. The heartbeat never adopts a different epoch.
It refreshes history/calibration at 250 ms and cancels on lost authority or
transport failure. No network/acoustic origin bound is claimed.

There are two different memory boundaries. Private ingress-validation staging
requires a known actual Round, segment, mapped seat and full calibrated bracket
inside cached historical authority before retaining any copied frame. Known
conversation, unknown identity and outside-window frames drop immediately.
Staging preserves original brackets and segment identity and caps all tracks at
4096 frames (1.25 MiB PCM), dropping the oldest. It never expires a frame by
age: a frame waits for the next batch however long that batch's history read
takes, because a frame dropped mid-speech leaves a hole the server's coverage
check refuses (ISSUE-577). A stream seals only once staging holds none of its
frames, as well as after the settle window. Fresh signed history
and a post-lock PG horizon must validate each remaining frame before WAV, STT or
competitive clip queue. A segment change reads that exact historical segment;
no PCM waits for a new grant or receives a different segment label. The history
reader has a 500 ms deadline per complete acquisition and a 16,384-interval
resource ceiling. Its own acquisition timeout restarts at page one within the
same live process, discarding all partial pages while retaining bounded staged
PCM. No frame is validated from an incomplete or mixed snapshot. Caller aborts
and definite server refusals still stop capture. The independent heartbeat
keeps authority alive during retries; resource-ceiling exhaustion refuses
rather than truncating authority (ISSUE-663).

The competitive FIFO is capped at ten clips, 20 MiB and 120,000 ms, dropping
oldest on overflow. Clips use the shared sixty-second/silence-bound WAV encoder.
Each segment/seat stream carries its uncut frames from batch to batch, so a clip
ends at a pause or the bound, not each 250 ms batch. A carry whose frames stopped
500 ms ago is ended as a pause. When a stream is due to seal,
its carry is flushed as its last clip first, and the stream seals once that clip
has left the pipeline (VIDEO-4.1-r7). One clip's transcription failure stays
scoped to that clip and its stream (VIDEO-4.1-r8). A failure that may clear (a
timeout, a rate limit, a server failure, an unreachable vendor) is retried after
500 ms, 1 s and 2 s. A definite refusal fails the stream: its later clips are
dropped unsent. Either way the clip's frames are dropped, so the stream seals
honestly partial (DEC-208), and the session and every other seat keep going.
Before provider dispatch, the worker rereads the full historical bracket and PG
horizon; the actual AI adapter receives a cancellation signal. A returned result
is appended through signed same-pool ingress. A retry retains the exact result
and clip identity; no generated phrase or estimated text is an utterance.
Cancellation cannot append a later queued provider response. The stream tracker
stores bounded counts, not unbounded text/clip-key histories; its ceiling is
16,384 actual segment/seat streams. A common ten-second cleanup budget attempts
seals. On a graceful stop (the process's own SIGTERM: a deploy or restart) every
open carry is first flushed as a final clip and the consumer drains the queue,
leaving two seconds of the budget for the seals; a capture-closed refusal, a lost
lease or a failure drops the carries instead. A clip still untranscribed when the
drain ends is dropped, so its stream seals honestly partial (VIDEO-4.1-r12). Open grants, cutoff/freeze and lost leases remain honestly unsealed.

The worker emits no guaranteed coverage observations from possible clock windows.
Missing observations and dropped frames therefore preserve the genuine partial
classification under the unchanged seal predicate; the worker does not set a
fake completeness flag. Genuine complete storage proof remains separate under
DEC190. Current source/unit/transport/native foundations do not establish real
STT, full signed worker pipeline, browser, finalization/judging, soak or cleanup
acceptance until their actual composed service proofs run.

Privacy: native PCM, WAV, transcribed text and bearer credentials remain memory
only. Transcribed text persists solely through the declared private utterance
storage purpose, existing human PRIV-H basis gate and 180-day/owning-Round erasure
policy. Scope identifiers do not leave this process through diagnostics. Queue,
cadence and test proof counts have category `none`; no personal content is logged.

The explicit `bun --env-file=.env run proof:media-worker` CLI creates and drops an
isolated, fully migrated run database and fails when the configured provider
capability is absent. It uses a real custom Room with two legal forty-second
speeches, the shared engine's actual clock, two connected publishing peers, actual
Aura PCM, hidden native capture, Whisper transcription and signed durable ingress.
The worker runs as the supervisor under the worker login and discovers the
session itself. It passes only when the supervisor drains cleanly (exit 0,
logging exactly `server.ready` then `server.shutdown`) and the finalized
transcript is frozen, `complete`, has at least one captured utterance and every
coverage stream is complete. The host publishes speech then silence, and the
other debater publishes honest silence through its full speaking grant. Chunk
counts vary per run and are not part of the
predicate. Expected streams come from `createStreamTracker` (unit-tested in
`capture-streams.test.ts`): every committed nonempty in-segment speaking
interval is expected; recorded silence can be complete, while an unobserved
seat stays partial. No nominal/possible window becomes coverage. A seal below the stored chunk
count is refused, so a takeover worker that knows only its own epoch's chunks
leaves that stream open for finalization rather than under-reporting it. This
scoped result does not claim human browser recording, bot generation admission,
judging, soak or all race acceptance. Both publishing peers stay
connected until the actual Round end so normal empty-room departure does not
prematurely end the fixture's capture process.
