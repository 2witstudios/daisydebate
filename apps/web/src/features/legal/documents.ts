import { FLOOR_OUTAGE_BOUND_MS } from '@daisy/protocol/floor-guard';
import { premiumOfferPrice, premiumPriceNote } from '../billing/premium-price';
import {
  casualAiJudgeCostText,
  freeTrialText,
} from '../pricing/free-trial-text';
import { PRIVACY_CONTACT } from './contact';
import { counsel, owner, type LegalDocument } from './legal-document';
import { PRIVACY_VERSION, TERMS_VERSION } from './versions';
import { awayMailNotice } from '../notifications/email/notice';
import {
  invitationKept,
  invitationNotice,
  youthInvitationNotice,
} from '../member-invitations/notice';

/** "11 seconds": the outage bound ADR 0943 holds web and the floor guard to. */
const outageBound = `${Math.ceil(FLOOR_OUTAGE_BOUND_MS / 1000)} seconds`;
const trial = freeTrialText();

const aiAutomated =
  'AI judging and Round analysis are automated and can be wrong.';
const outageCutOff = `If Daisy’s web service stops during a round, every microphone and camera in it is switched off within ${outageBound}, and the round resumes or ends by its own rules once the service is back.`;
const noParentAtSignUp =
  'Nobody asks a parent’s permission when a member aged 13 to 17 signs up.';
const youthNoLicence =
  'If you are under 18, Daisy takes no ownership of what you say or show, whichever waiver covers you, and nobody downloads, clips or streams on a round you debate in until a media release covers every debater under 18 in it.';
const premiumLine = `Premium costs ${premiumOfferPrice}, and Stripe charges it every month until you cancel.`;
const refundLine =
  'Cancelling stops the next renewal; it does not refund the month you already paid for.';

/** The terms of service as the product states them today. */
export const termsDocument: LegalDocument = {
  title: 'Terms of service',
  version: TERMS_VERSION,
  lede: 'The rules for using Daisy Debate: who may join, how we expect people to debate, what you pay for, and what each side can count on.',
  sections: [
    {
      id: 'who-can-join',
      heading: 'Who can join',
      paragraphs: [
        'You must be 13 or older to make an account, and you must give your true birth month and year.',
        'One person holds one account. You sign in with an email link or a passkey, and you keep the sign-in methods you use private.',
      ],
      review: [
        counsel(
          'You must be 13 or older to make an account, and you must give your true birth month and year.',
          'Is a self-declared birth month defensible for the 13+ floor and for keeping minors out of adult lobbies, and do any state laws (NY SAFE for Kids, TX SCOPE, FL HB 3, UT, and the age-appropriate design codes) require parental consent or age assurance for 13 to 15 (YLS-9)?',
        ),
      ],
    },
    {
      id: 'debating-here',
      heading: 'How we expect you to debate',
      paragraphs: [
        'Argue the resolution, not the person. You may use any help you like during a round, including notes, other people and AI. Harassment, threats, hate speech, doxxing, and cheating (a second account or arranged results) end a round and can end an account.',
        'Judges decide on what was said in the round. A judge may give a written reason, and both debaters can see it.',
      ],
    },
    {
      id: 'ai-judging',
      heading: 'AI judging and Round analysis',
      paragraphs: [
        `Some rounds are judged by AI. An AI ballot counts like a person’s, including for ratings in a ranked round. AI judging is free on ranked rounds; ${casualAiJudgeCostText()}.`,
        `Round analysis is an AI review of your own debating after a round. ${aiAutomated}`,
      ],
      review: [
        owner(
          'An AI ballot counts like a person’s, including for ratings in a ranked round.',
          'How a member asks for a person to review an AI result, and whether ratings can be corrected after that review.',
        ),
        counsel(
          aiAutomated,
          'Is AI judging that changes a rating automated decision-making (GDPR and UK GDPR Art. 22, state AI and profiling laws) that needs more disclosure, a right to human review, or an opt-out?',
        ),
      ],
    },
    {
      id: 'ratings-and-results',
      heading: 'Ratings and results',
      paragraphs: [
        'Ranked results change your rating. Casual, practice and unrated tournament rounds never do, and the room says which kind it is before you start.',
        'We may correct a result or a rating when a round was disrupted by a technical fault or by a rule breach. We record the correction and show it as an amended result.',
      ],
    },
    {
      id: 'your-content',
      heading: 'What you post',
      paragraphs: [
        'In a ranked round, Daisy owns what adult debaters say and show, under the ranked content waiver you sign once per season. Ranked rounds are always public, and they are broadcast and recorded. If every capture machine is busy, a round can run without a broadcast or recording; the debate and its result are not affected. A moment after a speech may be included in the broadcast and recording. Their video and transcript stay after you close your account. Anyone may stream and post them under the ranked content policy.',
        `${youthNoLicence} Members under 18 sign the Youth ranked content waiver; in an adult lobby, a linked parent or guardian signs that lobby’s waiver for them.`,
        'A judge’s camera and voice are never broadcast or recorded.',
        'In any other round, your content stays with you and the other participants. You give Daisy Debate permission to store it, show it to the people in the round and to the audience where the room allows, and keep a recording when the host opted in and the room says so.',
        'Your profile’s display name, bio and photo are public. Prep material and drives stay yours on every kind of round, and are private to you until you share them with a person or a team you choose.',
      ],
      review: [
        counsel(
          'In a ranked round, Daisy owns what adult debaters say and show, under the ranked content waiver you sign once per season.',
          'The legal form of that holding (assignment, exclusive licence or other), and whether it is enforceable as a condition of ranked play.',
        ),
        counsel(
          youthNoLicence,
          'Can a minor, or a parent for them, give a valid media release for reuse (NY Civ. Rights §§50-51, Cal. Civ. §3344), and can the minor disaffirm it? Does the Youth waiver itself need a parent’s assent (PYL-20)?',
        ),
        counsel(
          'You give Daisy Debate permission to store it, show it to the people in the round and to the audience where the room allows, and keep a recording when the host opted in and the room says so.',
          'The scope of this licence for non-ranked content, and any notice-and-takedown process it needs.',
        ),
      ],
    },
    {
      id: 'premium',
      heading: 'Premium and other paid plans',
      paragraphs: [
        `Playing other people is free. ${premiumLine}${premiumPriceNote ? ` ${premiumPriceNote}` : ''} It adds recording your casual rounds, Round analysis whenever you ask, AI judging on casual rounds and downloading Recordings you are allowed to watch.`,
        ...(trial
          ? [`Every account can try ${trial} free, once each, without Premium.`]
          : []),
        `You can cancel in Settings at any time. Premium stays on until the end of the month you paid for. ${refundLine} A Round analysis you already have stays readable while Daisy keeps it.`,
        'Clubs and tournament hosts buy their own plans where they are offered, at the price shown before you pay, and a league agrees its plan with us. Stripe takes every payment; Daisy never sees your card.',
      ],
      review: [
        owner(
          refundLine,
          'The refund policy: whether any refund is given (a failed Round, a mistaken charge, a cancellation in the first days), and how to ask for one.',
        ),
        counsel(
          premiumLine,
          'Automatic-renewal disclosure and cancellation requirements (California ARL, FTC Negative Option Rule, EU and UK consumer cancellation rights), and whether a minor can hold a paid subscription.',
        ),
      ],
    },
    {
      id: 'tournaments',
      heading: 'Tournaments',
      paragraphs: [
        'An organizer runs a tournament under these terms and the rules they publish on its page. Daisy assigns judges, and organizers cannot choose them.',
        'Honours and certificates are recognition only and never change a rating.',
      ],
    },
    {
      id: 'ending-an-account',
      heading: 'Leaving, and being removed',
      paragraphs: [
        'You can close your account at any time. Your username stays on the results you took part in, marked closed, so other people’s results remain accurate, and nobody else can take it. Ranked video and transcripts stay too, as the ladder’s record.',
        'We may suspend or remove an account that breaks these terms. We tell you why, and you can answer.',
      ],
      review: [
        owner(
          'nobody else can take it',
          'Whether the terms should reserve names and reclaim or change a username that impersonates or infringes; no mechanism exists yet, so the served terms promise none.',
        ),
      ],
    },
    {
      id: 'limits',
      heading: 'What we do not promise',
      paragraphs: [
        'Daisy Debate is provided as it is. We work to keep rounds running and fair, but we cannot promise the service will never be interrupted, and we are not liable for losses that follow an interruption.',
        outageCutOff,
      ],
      review: [
        counsel(
          'Daisy Debate is provided as it is.',
          'Limitation of liability, indemnity, consumer-law carve-outs, governing law, venue and dispute resolution; and the contracting entity, which the owner names.',
        ),
        counsel(
          'we cannot promise the service will never be interrupted',
          'Daisy runs as an invite-only early release: does it need a beta or early-access disclaimer, and notice wording for any data reset?',
        ),
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to these terms',
      paragraphs: [
        'When these terms change, the version number at the top of this page changes with them.',
      ],
      review: [
        counsel(
          'When these terms change, the version number at the top of this page changes with them.',
          'Is a changed version number enough notice of a material change, or must members accept the new terms before they continue (ISSUE-720 builds that re-acceptance)?',
        ),
      ],
    },
  ],
};

const lawfulBasis =
  'To keep the competitive record true after an account closes, to keep members safe, to protect accounts from misuse, to find and fix faults, and to count, in aggregate, how Daisy is used so we know what to improve, we rely on our legitimate interests. Those counts name nobody.';
const transfers =
  'These providers are based in the United States, so your data is processed there.';
const keptRecord =
  'Your username, results and the rounds you played stay on the public record, marked closed, so other people’s standings do not change.';
const ranked =
  'Ranked video and transcripts are kept for as long as Daisy runs ranked seasons.';
const releaseKept =
  'Daisy keeps a release while it is active and for three years after it is withdrawn, as evidence of the consent.';

/** The privacy policy as the product states it today. */
export const privacyDocument: LegalDocument = {
  title: 'Privacy policy',
  version: PRIVACY_VERSION,
  lede: 'What Daisy Debate keeps about you, why, who sees it, for how long, and how to see it, correct it or have it deleted.',
  sections: [
    {
      id: 'what-we-keep',
      heading: 'What we keep',
      paragraphs: [
        'Your account: your email address and username, your sign-in methods (email links and passkeys, never a password), the sessions and devices you are signed in on, with the network address each began from, the month and year you were born (never a full date of birth), the terms version you accepted, your settings and your answers to the optional onboarding questions.',
        'Your public profile, if you fill it in: a display name, a bio and a photo. A new photo is shown to others only once it has been checked.',
        'Your debate record: the rooms you hosted or joined, your seats, results, ballots and written reasons, your ratings and standings, your tournament entries, and recordings of rounds that were recorded. A round with live audio also keeps a transcript.',
        'What you send and share: direct messages, message requests and group conversations, room, floor and audience chat, reactions, friends, follows, blocks, challenges and invitations, and your prep library and anything you chose to share. Also the clubs, schools and leagues you belong to and any role you hold there, your watch history, your notifications, and any report you file or that names you.',
        'If you write to support: the topic, your message, the reply email you give and, when you are signed in, your account. If you buy a plan: which plan, its price, its billing periods and whether it renews. Stripe collects your card and billing details; we never see or keep them.',
        'If you are under 18: any media release a parent, guardian or club gives for you, and any link with a parent or guardian.',
        invitationNotice,
      ],
    },
    {
      id: 'messages',
      heading: 'Messages and chat',
      paragraphs: [
        'Any member 13 or older can send another a message request. It waits in their requests until they accept, decline or block it. You choose who can send you requests: everyone, friends only or no one. Declining and blocking are always open to you, whatever your age, and blocking stops a conversation.',
        'An adult cannot send a message request to a member under 18. The adult sends a friend request first, which carries no text, and may message the minor only once they accept it, or when the adult is staff at the minor’s club or school or the minor’s linked parent or guardian. A member under 18 may message an adult.',
        'A direct message is seen only by the people in it. A report about a member records its reason and where it happened, never a copy of a conversation. A message request tells the person you asked in their notifications, and by email when they are away; that email names the request and your username, never the message.',
        'Where group conversations are offered, they are invite-only. Accepting an invitation opens the group’s whole history, and its members see what you post there. A group never mixes adults and members under 18.',
        'Room chat is read by anyone who can open the room; in a Youth room only the people in it may post. Floor chat is for a round’s debaters and host; for a debater under 18, their linked parent or guardian and their club or school staff can also read it. Audience chat is public to a broadcast’s audience as soon as you post. Judges read room chat and never post in it.',
        'Your direct and group messages are kept until you delete them or close your account. When you close it, your messages go, and the people you wrote to keep their own. Room chat is deleted 180 days after the room started or closed, floor chat 180 days after its round ended, and audience chat and reactions 180 days after they were posted.',
      ],
      review: [
        counsel(
          'An adult cannot send a message request to a member under 18.',
          'Is the friend-request-first rule a sufficient safeguard for adult contact with 13 to 17 year olds, and does any state social-media law require more for 13 to 15 (ISSUE-1493, YLS-9)?',
        ),
        counsel(
          'Your direct and group messages are kept until you delete them or close your account.',
          'Is keeping messages for the life of the account proportionate, and how long may reported messages be kept as moderation evidence (an open decision)?',
        ),
      ],
    },
    {
      id: 'rounds',
      heading: 'Rounds, recordings and transcripts',
      paragraphs: [
        'Live audio and video run through Daisy’s own media servers. What a debater says in a speech is turned into a transcript. A judge’s camera and voice are never broadcast or recorded, and a post-round call is never transcribed or recorded.',
        'Ranked rounds are always public, broadcast with a short delay and recorded whenever a capture machine is free. A casual round is broadcast or recorded only when its host chose that, and you are told before you are Ready.',
        outageCutOff,
        'A subscriber can download a recording they can watch. A copy outside Daisy is beyond our reach, so neither erasure nor takedown can remove it. A round with a debater under 18 is not downloaded, and Stream this Round offers no feed of it, until a media release covers every debater under 18 in it.',
      ],
    },
    {
      id: 'ai',
      heading: 'AI judging and Round analysis',
      paragraphs: [
        'To turn speech into text, judge a round, write a Round analysis, or speak as an AI debater where that is offered, our AI providers receive short audio clips or the transcript, labelled by side and seat, never with your name, username or email. For transcription, audio is held in memory only until it is transcribed; recording a round is separate.',
        `An AI ballot decides a round like a person’s does, and in a ranked round it changes ratings. ${aiAutomated}`,
        'Transcripts of casual rounds, AI ballots still waiting for a result, the AI judge’s working notes and Round analyses are deleted 180 days after they are made. Ranked transcripts are kept with ranked video.',
      ],
      review: [
        counsel(
          'An AI ballot decides a round like a person’s does, and in a ranked round it changes ratings.',
          'Automated decision-making: is a disclosure enough, or is a right to human review or an opt-out required (GDPR and UK GDPR Art. 22)?',
        ),
        counsel(
          'our AI providers receive short audio clips or the transcript, labelled by side and seat, never with your name, username or email.',
          'Must the model providers OpenRouter routes to be named individually, and must their zero-retention terms be stated?',
        ),
      ],
    },
    {
      id: 'why',
      heading: 'Why we keep it',
      paragraphs: [
        'To run your account and the rounds you take part in, to keep ratings, standings and tournament results correct, to answer you, and to send the email you ask for. That is the service you signed up for, under our terms with you.',
        lawfulBasis,
        'Where we rely on your consent, such as the newsletter and optional analytics, you can say no and you can change your mind at any time. Not answering counts as no.',
        'We do not sell personal data, and we do not use it to target advertising.',
      ],
      review: [
        counsel(
          lawfulBasis,
          'Confirm each lawful basis per data class (the proposed bases are on the compliance record, COMP-4), including birth month (legal obligation, contract or legitimate interest, DEC-244).',
        ),
      ],
    },
    {
      id: 'who-sees-it',
      heading: 'Who sees it',
      paragraphs: [
        'Public to anyone: your username, your profile’s display name, bio and photo, your record and your public rounds, and whether you hold Premium now. Your ratings are public on the ladder unless you hide them. Your email, birth month, sessions and network addresses are never shown to other members.',
        'Other people in a round see what they need to take part: your username, your side, and what you say in it. The audience of a public or unlisted round sees and hears its debaters, on a delay, and reads its chat. Nobody needs an account to watch.',
        'If you are under 18, a parent or guardian linked to you, and staff of your club or school, can see the rounds you debate in whatever their visibility: live as the timing, transcript and floor chat without video, and the recording afterwards. They cannot read your messages.',
        `Service providers process data for us and may not use it for their own purposes: Fly.io hosts the service and holds its data, Tigris stores video, audience state and profile photos, Resend sends email, OpenRouter and our transcription provider turn speech into text and run AI judging, analysis and the Assistant, Brave Search runs the Assistant’s web searches, Stripe takes payments, Sentry receives error reports, PostHog runs optional analytics, and beehiiv runs the newsletter. ${transfers}`,
        'When you use the Assistant in Prep or in a Round, what you write to it, and the parts of your own documents, saved pages and the Round’s transcript that it reads to answer you, are sent to OpenRouter, which routes them only to model providers that retain nothing. The transcript is sent by side and seat, never by name. When it searches the web, only the search words go to Brave Search. A conversation is kept for 24 hours after your last message so you can continue it, and deleted at once when you start a new one. Pages it saves for you are kept in your drive like your other documents, until you delete them.',
      ],
      review: [
        counsel(
          transfers,
          'Name the transfer safeguard relied on for each provider (EU-US Data Privacy Framework or standard contractual clauses), and whether an EU or UK representative or a data protection officer is required.',
        ),
        owner(
          'Service providers process data for us and may not use it for their own purposes:',
          'The legal entity that is the controller, its address, and the region of each provider (PRIV-H).',
        ),
      ],
    },
    {
      id: 'payments',
      heading: 'Payments',
      paragraphs: [
        'Payments go through Stripe’s own checkout and billing pages. Stripe collects your card and billing details; Daisy never sees or stores them. We keep which plan you bought, its price, its billing periods, whether it renews, and the references we need to cancel or refund it. A tournament’s paid upgrade is kept with that tournament as its financial record.',
        'When you close your account, we ask Stripe to cancel any subscription and to delete your customer record, and we keep only what is needed to finish a charge or refund already under way. Stripe keeps its own financial records under its own terms.',
      ],
      review: [
        counsel(
          'Stripe keeps its own financial records under its own terms.',
          'How long Daisy must keep its own billing records (tax and accounting law), and whether that overrides erasure (BILL-H).',
        ),
      ],
    },
    {
      id: 'watching',
      heading: 'Watching, and cookies',
      paragraphs: [
        'You can watch with no account. Necessary viewer counting uses a random token in your browser, your network address is only used briefly to limit abuse, and opening an unlisted link sets one cookie for that round. Optional analytics is separate, as described below.',
        'Signed in, necessary cookies keep your session. Optional analytics stays off unless you say yes. Session replay stays disabled.',
        'Your browser also keeps, on this device only: your theme and navigation choices, your microphone and camera choices for a round and an unsaved ballot until the tab closes, and copies of unsaved prep edits for up to seven days.',
      ],
      review: [
        counsel(
          'Your browser also keeps, on this device only:',
          'Confirm this description of browser storage and its retention for a shared computer (DEC-290).',
        ),
      ],
    },
    {
      id: 'analytics',
      heading: 'Optional product analytics',
      paragraphs: [
        'When you opt in, we use PostHog in the United States to understand product use and playback quality: which product areas you visit, Room creation and rematches, analytics consent changes, and broadcast or recording player type, time to start, buffering time, time watched and video height.',
        'Events use a random browser identifier or your account ID, never your name, username, email, debate content, the identity of what you watched, or raw URLs and referrers. PostHog receives connection metadata when your browser connects; location enrichment is disabled. We do not automatically capture clicks, form contents or screen activity. Session replay stays disabled.',
        'This browser’s consent cookie lasts 180 days; account consent is stored until account erasure. Analytics identity cookies are set only after opt-in. Signing out resets analytics identity but keeps this browser’s consent choice. A newly signed-in account with no saved choice adopts this browser’s choice; an existing account choice takes priority.',
        'You can refuse or withdraw at /analytics or in Settings. Withdrawal stops future capture and clears browser analytics identity. Signed-in withdrawal or account closure queues deletion of linked PostHog data; vendor outages are retried and physical deletion is asynchronous. Earlier unlinked anonymous events expire under the selected one-year retention. PostHog deletes expired events later in batches and may retain them longer; we have no confirmed deadline for physical deletion.',
      ],
      review: [
        counsel(
          'A newly signed-in account with no saved choice adopts this browser’s choice; an existing account choice takes priority.',
          'Is adopting a shared browser’s consent choice for a newly signed-in account valid consent (PRIV-H)?',
        ),
      ],
    },
    {
      id: 'errors',
      heading: 'Error reports and request traces',
      paragraphs: [
        'When error tracking is on, unexpected failures, and about one in a hundred requests as a timing trace, go to Sentry in the United States. They carry your random account identifier at most: never your email, username, network address, what you typed or said, or the query part of any web address, so a sign-in link never reaches them.',
        'Our own operational logs record what happened, never your email, username, network address or what you said, and are kept no longer than 30 days.',
      ],
      review: [
        owner(
          'When error tracking is on, unexpected failures, and about one in a hundred requests as a timing trace, go to Sentry in the United States.',
          'How long Sentry keeps error events and traces on Daisy’s plan, and its region (PRIV-H).',
        ),
      ],
    },
    {
      id: 'how-long',
      heading: 'How long we keep it',
      paragraphs: [
        'Account data is kept while the account is open. Sign-in links and expired sessions are deleted within 24 hours. Prep material follows the visibility you chose, and you can delete it. A casual recording is kept until any participant removes it, and then the whole recording goes. A recording the host kept only for a tournament’s officials is shown to its judges, moderators and host for 14 days after the round ends, and then to no one. Transcripts of casual rounds are deleted after 180 days. Ranked video and transcripts are kept for as long as Daisy runs ranked seasons. Your watch history is kept for one year after your last visit, and audience chat and reactions for 180 days.',
        `An unfinished sign-up is deleted after 24 hours. When you decline a request, we count it for 30 days; if you decline the same person three times, they cannot send you another request for 30 days. A challenge goes once its two minutes are up. A notification is deleted 90 days after you read it, and a room or club seat invitation 30 days after it ends. ${invitationKept} Email delivery records, and the emails we queue for you, go after 30 days, except a one-way hash of an address that bounced or complained, which we keep so we never mail it again. A support message, and a request to talk about running a league, are deleted 365 days after they were sent. A request to a parent to sign a media release is deleted 30 days after it ends, unless it produced a release that is still active; an address that asked us to stop is remembered, as a one-way hash, until it asks again. A report is kept while it is open and for 365 days after it closes; a warning, suspension or ban stays with the account, and for 365 days after the account is closed.`,
        `When you close your account we delete your email, sign-in, private profile, messages, audience chat and reactions, follows, watch history and what you said in casual rounds, and any casual recording you took part in goes whole. ${keptRecord} Ranked video and transcripts, and your signed ranked content waiver, stay too, as the ladder’s record. One exception: a recording taken down under an open report is kept hidden until the report closes or 90 days pass, then deleted.`,
      ],
      review: [
        counsel(
          ranked,
          'This purpose (qualifying evidence), basis and indefinite period are proposed and not reviewed (COMP-4).',
        ),
        counsel(
          keptRecord,
          'Confirm the legitimate-interest basis for keeping the username and competitive record after erasure, and the objection procedure (ADR 0087, DEC-261).',
        ),
        counsel(
          'A report is kept while it is open and for 365 days after it closes; a warning, suspension or ban stays with the account, and for 365 days after the account is closed.',
          'These moderation periods are proposed (DEC-298) and not reviewed; is a year proportionate, and may reported content be kept as evidence beyond it?',
        ),
      ],
    },
    {
      id: 'your-rights',
      heading: 'Your choices and rights',
      paragraphs: [
        `From Settings you can export your data records and close your account. An export holds your data records, not video: downloading a recording is a paid feature, for those who can watch it. To correct something, object to how we use your data, or make any other request, write to ${PRIVACY_CONTACT}.`,
        'You can decline or withdraw optional analytics at /analytics or in Settings, and you can unsubscribe from the newsletter from any issue.',
        awayMailNotice,
      ],
      review: [
        counsel(
          'To correct something, object to how we use your data, or make any other request, write to',
          'The rights to state per jurisdiction (GDPR, UK GDPR, CCPA/CPRA and state privacy laws), the response period, and the right to complain to a data protection authority.',
        ),
      ],
    },
    {
      id: 'young-members',
      heading: 'Members aged 13 to 17',
      paragraphs: [
        `You must be 13 or older to have an account. If you say you are younger, we keep nothing you entered, and this browser keeps a cookie for 24 hours that records only that sign-up was refused. ${noParentAtSignUp} Daisy is not directed to children under 13.`,
        'Members under 18 play ranked in the Youth lobby, or in an adult lobby that a linked parent or guardian allows for them. A Youth round is public under the same rules as any other, but Daisy takes no licence to its content. Nobody downloads it, clips it or streams it on until a parent, guardian or club gives a media release for every debater under 18 in it, and any of them, or an adult linked to them, can take its recording down.',
        `A parent, guardian or club can give a media release, and withdraw it at any time. ${releaseKept}`,
        youthInvitationNotice,
        'Where parental controls are offered, a linked parent or guardian can see your Youth rounds and set limits on friends, message requests and ranked play. Daisy keeps a record of who agreed to the link, when and to which notice, even after the link ends. A parent’s invitation to create your account can be claimed for 14 days, and then its contact details are cleared.',
      ],
      review: [
        counsel(
          'this browser keeps a cookie for 24 hours that records only that sign-up was refused.',
          'Is that age-refusal record personal data on a shared device, and is 24 hours proportionate?',
        ),
        counsel(
          noParentAtSignUp,
          'Is Daisy a “social media platform” under any state law requiring parental consent for 13 to 15 (NY SAFE for Kids, TX SCOPE, FL HB 3, UT, OH, MS, TN, LA, GA), and what do COPPA, the UK Children’s Code and GDPR Art. 8 require for UK and EU members under 18 (YLS-9)?',
        ),
        counsel(
          releaseKept,
          'Is three years after withdrawal the right period for consent evidence, and is a parent’s name and attestation, without verification, a valid release (PYL-8, PYL-20)?',
        ),
        counsel(
          'A Youth round is public under the same rules as any other, but Daisy takes no licence to its content.',
          'Is showing a minor’s ranked round publicly, with a public Youth rating and profile, permitted without a parent’s consent (NY Child Data Protection Act, age-appropriate design codes)?',
        ),
      ],
    },
    {
      id: 'contact',
      heading: 'Contact',
      paragraphs: [
        `Questions about privacy, or any request about your data: ${PRIVACY_CONTACT}.`,
      ],
    },
  ],
};
