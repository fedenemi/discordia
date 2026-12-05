> English translation of [`retrospective.md`](retrospective.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Final project retrospective

## What went well

**Clear service boundaries.** For most of us, splitting the system into four services
before writing any code was the best call we made. Each service owns its own data and
rules, so we all had a map of the system and could work in parallel without getting lost.
For example, Users owns blocks between users, and Communications asks Users before
letting a direct message through, so there's only ever one answer to who blocked whom
([ADR 0001](adr/0001-consolidate-service-boundaries-en.md),
[ADR 0014](adr/0014-synchronous-internal-calls-en.md)).

**Owning stories end to end.** In Checkpoint 1 we split into backend and frontend. From
Checkpoint 2 on, each of us took whole stories and built them in every service and client
they touched. We stopped having to agree on endpoints and WebSocket events up front, and by
Checkpoint 3 we were usually done a week before the deadline.

**Linear, pull requests and traceability.** Every story was an issue, often with one
sub-issue per repo, and every pull request pointed to its issue. Linear's dependencies
showed us what had to go first. Issues moved to In Review when merged into `dev` and to
Done when released, so anyone could see where things stood.

**Our prof's early guidance.** The first weekly meetings with our prof cleared up what the
assignment actually asked for and steered decisions early on, the kind whose cost you only
see much later.

**Shared client logic, separate screens.** Web and Android share sessions, validation and
API calls in one package, but each keeps its own navigation, keyboard handling and other
platform details ([ADR 0002](adr/0002-separate-mobile-and-web-clients-en.md)).

**Integration tests with the real thing.** Unit tests helped, but tests against real
databases, RabbitMQ and running services caught what unit tests couldn't: concurrent
requests, migrations, and what happens when a service restarts.

**Docs and rules for coding agents, written before the code.** More on this in
[use of AI agents](#use-of-ai-agents).

## What went wrong

### Deployment and environment configuration

- **What happened.** Our first deploy needed fixes in six repos, we needed an extension for
  Checkpoint 1, and we broke production more than once because someone forgot to apply a
  new environment variable or migration. Notifications went down right before our
  Checkpoint 2 presentation; we got it back five minutes before presenting.
- **Why.** We built and tested mostly on Docker Compose on our own machines and moved to
  Render late. At first we had no shared list of the variables and migrations each service
  needed, and some of us added variables without telling the rest. Render's free plan
  doesn't help: services fall asleep after 15 minutes and take anywhere from 20 seconds to
  three minutes to wake up, there's no pre-deploy step to run migrations, and the
  databases live with other providers.
- **What we did.** We started posting migrations and new variables on our Discord server,
  which we kept for important announcements, instead of burying them in the everyday chat.
  The deploy steps, the migration order and every variable are now written down
  ([deployment guide](deployment-en.md), [ADR 0011](adr/0011-cloud-deployment-en.md)), and
  Render only deploys once CI passes. Cold starts are still there; that's the free plan.

### Splitting work into backend and frontend

- **What happened.** In Checkpoint 1 most of the frontend fell on two of us. They had to
  wait for the backend endpoints and WebSocket events before they could build anything,
  and then rush to make the deadline.
- **What we did.** From Checkpoint 2 on, we split work by story instead (see
  [what went well](#what-went-well)).

### Dependencies between people and repositories

- **What happened.** Even with Linear's dependencies, we often couldn't order stories so
  that nobody ended up waiting on someone else, and a blocking story could take days.
  Anything that touched several repos was the hardest to integrate. Mocks let us keep
  going, but swapping them for the real thing was extra work.
- **The numbers.** 125 of our 788 merged pull requests (16%) were `integrate/*` branches
  that only existed to fix conflicts with `dev`; 57 of them were in the clients repo.

### Thinking in distributed components

- **What happened.** Lots of features only work when several services agree. Reporting a
  message, for example, needs Servers to check the reporter's permissions and
  Communications to confirm the message is really in that channel. Keeping permissions
  consistent across the backend and both clients was tough: in a voice channel, someone
  without permission to speak should still be able to join and listen, and that had to
  hold in Servers, in the realtime connection, and in both Web and Android. Concurrency and
  synchronization were the hardest technical problems we ran into.
- **What we did.** We wrote the cross-service rules down as contracts and ADRs
  ([ADR 0013](adr/0013-cross-service-consistency-en.md),
  [ADR 0014](adr/0014-synchronous-internal-calls-en.md)) and tested them end to end in
  Compose.

### The user interface came last

- **What happened.** We put most of our energy into the backend and its tests and treated
  the frontend as an afterthought. But the interface is the first thing users, and whoever
  grades us, actually see, and near the end we had to redesign the whole client UI.

### The voice demo failed in the final presentation

- **What happened.** In the final presentation, voice calls didn't work on the Web client
  in the deployed environment, even though they had worked for months and still worked
  locally. On Android they started working during that same call.
- **Why.** We don't know for sure. There are two differences between our local and deployed
  setups that could explain it. The deployed clients had no TURN relay, just a public STUN
  server, so connections could fail on locked-down networks
  ([communications ADR 0001](../../discordia-communications/docs/adr/0001-peer-to-peer-webrtc-en.md)).
  And every voice signal, each ICE candidate included, asked Servers for permission; on
  the free plan those calls could time out, and a failed check counted as a revocation
  that kicked people out of the call.
- **What we did.** On 2026-12-05 we added a TURN relay to the deployed Web and Android
  clients. We also changed Communications so that signals reuse a permission for 30
  seconds, and a Servers outage is treated as "unavailable" instead of a revocation, so it
  no longer kicks or mutes anyone
  ([voice protocol](../../discordia-communications/docs/voice-protocol.md)).
- **Lesson.** Rehearse the whole demo, on two devices, in the same environment and network
  we'll present from, with time left to fix whatever breaks.

### CI unavailable at the end of the project

- **What happened.** From 2026-11-20 to 2026-12-03, our GitHub Actions jobs wouldn't start
  because of a billing problem on the organization. For releases in that stretch we ran
  the CI commands on a laptop and deployed by hand.
- **Related gaps.** Our `dev` branches have no required checks, so a pull request could get
  merged before CI finished, and three times a change reached `main` without going
  through a `release/*` branch, because of last-minute fixes.

### Load capacity

- **What happened.** In our load test the system held about 10 messages per second. It
  started missing its latency targets at 20 per second and lost 42% of messages at 30.
- **Why.** Every message triggers about three uncached permission checks to Servers, which
  runs as a single process. We measured this on a laptop, not in production
  ([load-testing report](load-testing-en.md)).

## Lessons learned

1. **Deploy a full flow from the first checkpoint.** We should have used the deployed Web
   client and an APK on a real phone early on. The problems that only show up when
   everything runs together, on the real platform, would have shown up weeks sooner.
2. **Configuration is code too.** Every new variable or migration gets announced and
   documented in the same change that needs it.
3. **Split by story, not by layer.** With coding agents any of us can work across the
   whole stack; splitting by specialty just left people waiting and then rushing.
4. **The interface is part of the product.** Nobody cares how secure and well tested your
   services are if they don't want to use the app.
5. **Rehearse demos where you'll give them.** If it only works on your machine, it doesn't
   work yet.
6. **Green tests don't mean it's integrated, deployed or well designed.** Generated code
   and passing tests still need someone to review them, try them end to end, and deploy
   them.
7. **Attitude beats process.** If everyone isn't committed, no amount of organization will
   get a project past its obstacles.

## Use of AI agents

Coding agents, Claude and Codex, were part of our everyday work. Given how big the project
was and how little time we had, we honestly think we couldn't have built it, or learned
every technology involved, without them.

Before writing code, we wrote docs and rules for the agents: what each module does, which
external services it needs, the test coverage we expect, and that every decision gets an
ADR ([agent workflow](agent-workflow.md),
[engineering standards](engineering-standards.md)). Not all of us were used to working with
agents, so having that shared setup made a difference.

What helped:

- Speed: building features, writing tests, preparing pull requests, and following a flow
  across repos.
- Learning: the agents explained code we didn't know, which helped each of us really own
  our part, and left more time for the decisions that matter, like trade-offs and
  architecture.
- Know-how we didn't have: tricky container setups, distributed patterns, edge cases and
  best practices.

What didn't:

- Going fast sometimes meant spending less time understanding what was built, questioning
  design decisions, or keeping the pieces consistent with each other.
- Proposals, code and docs often came out longer than needed, and we had to trim them.
- Agents worked best on small tasks with clear acceptance criteria, with one of us
  reviewing before closing the task.

We didn't all agree on the tools: some of us got better speed, code and visual results
from Claude, others mostly used Codex.

## What we would do differently

- Deploy and test a full flow on the real platform from the first checkpoint (see
  [lessons learned](#lessons-learned)).
- Split work by story from day one.
- Give the interface as much love as the backend from the start.
- Agree on one place and one routine for environment variables and migrations before the
  first deploy.
- Rethink hosting. Some of us would leave Render: its free plan gave us frequent outages,
  cold starts and a steep learning curve. Heroku came up as an alternative.
- Some of us would look at a language built for concurrency, like Go or Rust, if the
  platform ever had to handle real scale. Why we picked what we did is in
  [ADR 0016](adr/0016-backend-languages-and-frameworks-en.md).
