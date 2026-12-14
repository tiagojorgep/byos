# BYOS — Bring Your Own Screen

BYOS was born from a real problem: we were going to speak at a community meetup at AWS re:Invent and found out there would be no screen for slides. Instead of giving up on visuals, we turned every audience member's phone into the presentation screen. The name plays on the well-known BYOD (*Bring Your Own Device*) and sums up the idea: each person brings their own screen, opens a link and follows the slides in real time. And the screen is not only for watching: the audience votes in polls, sends questions at any time and plays a quiz at the end, turning the talk into a conversation. Everything runs serverless on AWS, with security designed in from the start, so that no projector, or the lack of one, gets in the way of a good talk.

![BYOS demo: presenter panel and an audience phone, through slides, a live poll, a question with an AI-drafted answer, the quiz and the prize draw](docs/images/demo.gif)

## How it works

A presenter (master) drives an HTML deck and every viewer follows it live on their own device after opening a link (usually shared as a QR code). Slide changes and a laser pointer travel over AWS IoT Core (MQTT over WebSocket). Audience metrics (online now, peak, total connections) are recorded per session in DynamoDB.

This README covers the architecture, decisions, conventions, how to run and deploy, and the backlog. Keep it updated when something here changes.

---

## Screenshots

Captured from the published web app with a simulated session (fake sign-in, MQTT and Bedrock responses, four test phones). Names and answers are examples.

**Presenter**

| Slide with speaker notes | Live poll results |
|---|---|
| ![Presenter panel with the slide and speaker notes side by side](docs/images/presenter-notes.png) | ![Presenter panel with a live poll and its results](docs/images/presenter-poll.png) |
| **Questions with an AI-drafted answer (EN + PT)** | **Quiz results and prize draw** |
| ![Presenter panel with audience questions and suggested answers from Amazon Bedrock](docs/images/presenter-questions-ai.png) | ![Presenter panel with the final quiz standings and the prize draw winner](docs/images/presenter-prize-draw.png) |

**Audience phone**

| Slide | Poll | Ask a question |
|---|---|---|
| ![Slide on a phone](docs/images/phone-slide.png) | ![Poll card on a phone](docs/images/phone-poll.png) | ![Question form on a phone](docs/images/phone-question.png) |
| **Quiz question** | **Quiz reveal** | **Winner** |
| ![Quiz question with a countdown on a phone](docs/images/phone-quiz-question.png) | ![Quiz answer reveal with points on a phone](docs/images/phone-quiz-reveal.png) | ![Winner screen with the ticket on a phone](docs/images/phone-winner.png) |

**Projector view** (`/p/{session_id}?screen`)

| Quiz question | Winner |
|---|---|
| ![Quiz question in the projector view](docs/images/projector-quiz-question.png) | ![Final results and winner in the projector view](docs/images/projector-winner.png) |

## Status

MVP (v1) is complete and deployed to the `dev` stage only. No `prod` deployment exists yet.

| Feature | State |
|---|---|
| Presenter login (custom form, Cognito `USER_PASSWORD_AUTH`) | Done |
| Create session, viewer URL shown in the toolbar | Done |
| Fixed viewer link: optional presenter-chosen session code, so a printed QR code keeps working | Done |
| Viewers follow the presenter, late joiners get the current slide | Done |
| End session (viewers see "The presentation has ended") | Done |
| Presence metrics: online, peak, total connections | Done |
| Live stats in the presenter toolbar (polling, 10 s) | Done |
| Laser pointer (button or `L` key) | Done |
| Speaker notes in a panel beside the deck (`N` key) | Done |
| Live audience polls: viewers tap an option, results live in the presenter panel (`P` key) | Done |
| Live audience questions: `?` button for viewers (name, country, question), list in the presenter panel (`Q` key) | Done |
| AI answer suggestion for each question (Amazon Bedrock, grounded on the talk material), presenter only | Done |
| End-of-talk quiz (Kahoot style): 6 questions, speed scoring, leaderboard, prize draw, projector view (`K` key) | Done |
| Fullscreen (presenter `F` key and button, viewer tap prompt) | Done |
| Keyboard navigation (arrows, PageUp/PageDown for clickers, space, Home/End) | Done |
| QR code generation | Out of scope (generated with an external tool from the viewer URL) |

Verification at the time of writing: 82 Python tests (99% coverage), 97 JS unit tests, and a live smoke test against the deployed stack with 15/15 checks passing. The browser UI itself has no automated tests and was validated manually.

---

## Architecture

```
Presenter browser ---- Cognito User Pool login (custom form) ----> ID token
        |                                                            |
        |  POST /v1/sessions (JWT)          GET /v1/sessions/{sid}/stats (JWT, polling 10 s)
        v                                                            v
  API Gateway REST (shared, Cognito authorizer) --> Lambda create_session / get_session_stats --> DynamoDB
        |
        |  create_session attaches the IoT master policy to the presenter's Cognito identity
        |
Presenter + viewers get AWS credentials from the Cognito Identity Pool
  presenter: authenticated role (publish)      viewers: unauthenticated role (subscribe, plus poll votes and questions)
        |
        +---- MQTT over WSS, SigV4 presigned URL ----> AWS IoT Core
                    presentation/{sid}/state    retained, QoS 1   {"deck","slide","ts"} or "" (ended)
                    presentation/{sid}/pointer  QoS 0, not retained   {"x","y","on"}
                    presentation/{sid}/poll     retained, QoS 1   {"id","question","options","open"} or "" (no poll)
                    presentation/{sid}/vote     QoS 1, not retained   {"poll","option","voter"}  (viewer -> presenter)
                    presentation/{sid}/question QoS 1, not retained   {"id","asker","name","country","text"}  (viewer -> presenter)
                          +--> IoT Rule remote_presentation_{stage}_questions --> Lambda answer_suggester
                                 --> Amazon Bedrock Converse (talk material as cached context)
                    presentation/{sid}/suggestion QoS 1, not retained  {"question_id","status","answer",...}  (Lambda -> presenter)
                    presentation/{sid}/quiz     retained, QoS 1   quiz state (lobby, question, reveal, leaderboard, final) or ""
                    presentation/{sid}/answer   QoS 1, not retained   {"kind":"join"|"answer",...}  (player -> presenter)
                    $aws/events/presence/+/+  --> IoT Rule (connected|disconnected only)
                                                     --> Lambda presence_tracker --> DynamoDB

S3 (private) + CloudFront (OAC): master, viewer, shared JS, decks
CloudFront Function: /p/{sid} -> /viewer/index.html, directory index, /master -> /master/
```

Key ideas:

- Only the slide index travels over MQTT. Decks are static HTML on S3/CloudFront, loaded by master and viewers alike.
- The `state` topic is **retained**, so a viewer joining mid-presentation receives the current slide on subscribe. No database lookup is needed for that.
- Ending a session publishes an empty retained message, which clears the retained state and tells viewers the session ended.
- The presenter re-publishes the retained state on every (re)connection.

### AWS resources (stage `dev`, region `us-east-2`)

| Service (compose name) | Path | Contents |
|---|---|---|
| `dynamodb` | `src/resources/aws/dynamodb` | Table `remote-presentation-{stage}`, PK `pk`, SK `sk`, TTL `ttl`, PITR, on-demand |
| `cognito` | `src/resources/aws/cognito` | User pool (admin-created users only), public app client, identity pool, `viewer` and `master` IAM roles |
| `iot` | `src/resources/aws/iot` | IoT policy `remote-presentation-{stage}-master` |
| `s3` | `src/resources/aws/s3` | Private web bucket |
| `cloudfront` | `src/resources/aws/cloudfront` | Distribution with OAC, rewrite function, bucket policy |
| `apigateway` | `src/resources/aws/apigateway` | Shared REST API, `/v1` and `/v1/sessions` resources, OPTIONS preflight for `/v1/sessions`, Cognito authorizer, CORS on gateway 4xx/5xx |
| `layer-helpers` | `src/layers/helpers` | Lambda layer: models, services, utils, `jsonschema` |
| `create-session` | `src/functions/api/create_session` | `POST /v1/sessions` |
| `get-session-stats` | `src/functions/api/get_session_stats` | `GET /v1/sessions/{session_id}/stats` |
| `presence-tracker` | `src/functions/workers/presence_tracker` | IoT Rule on lifecycle events |

Services share values through SSM Parameter Store under `/remote-presentation/{stage}/`:

```
api-authorizer-id        api-base-url             api-rest-api-id
api-root-resource-id     api-sessions-resource-id distribution-domain
distribution-id          helpers-layer-arn        identity-pool-id
iot-master-policy-arn    iot-master-policy-name   table-arn
table-name               user-pool-arn            user-pool-client-id
user-pool-id             web-bucket-name
```

Endpoints after a deploy (the values come from SSM; `scripts/deploy_web.sh` prints the web URL):

- Presenter: `https://<distribution-domain>/master/`
- Viewer: `https://<distribution-domain>/p/{session_id}`
- API: `https://<rest-api-id>.execute-api.us-east-2.amazonaws.com/{stage}`

---

## Contracts

### IDs

- `session_id`: 10 chars `[a-z0-9]` (~51 bits). The id is the only secret protecting a session, see Security.
- Presenter MQTT client id: `master-{session_id}`.
- Viewer MQTT client id: `viewer-{session_id}-{8 random [a-z0-9]}`. The presence tracker parses this format, and IAM restricts `iot:Connect` by prefix. **Do not change one without the other.**
- Deck name: `[a-z0-9-]{1,64}`, file at `web/src/decks/{deck}.html`.

### MQTT messages (`web/src/shared/protocol.js`)

| Topic | QoS | Retain | Payload |
|---|---|---|---|
| `presentation/{sid}/state` | 1 | yes | `{"deck":"intro-v1","slide":3,"ts":1763851200000}`, or `""` = session ended |
| `presentation/{sid}/pointer` | 0 | no | `{"x":0.4213,"y":0.18,"on":true}` or `{"on":false}`. Coordinates are normalized 0..1 to the deck viewport |
| `presentation/{sid}/poll` | 1 | yes | `{"id":"k3x9qa","question":"What best describes your role?","options":["Developer","Architect"],"open":true}`, or `""` = no poll on screen. Published by the presenter |
| `presentation/{sid}/vote` | 1 | no | `{"poll":"k3x9qa","option":1,"voter":"a1b2c3d4e5f6"}`. Published by viewers, received only by the presenter |
| `presentation/{sid}/question` | 1 | no | `{"id":"q1w2e3r4","asker":"a1b2c3d4e5f6","name":"Ana","country":"Brazil","text":"How do you cache embeddings?"}`. Name up to 60 characters, country 56, question 500. Published by viewers, received only by the presenter |
| `presentation/{sid}/suggestion` | 1 | no | `{"question_id":"q1w2e3r4","status":"ok","answer":"...","key_points":["..."],"slides":[13,11],"grounded":"talk","speaker":"Matheus","caveat":"","language":"Spanish","question_en":"...","question_pt":"...","answer_pt":"...","key_points_pt":["..."]}`. `status` is `ok`, `limit` (session budget spent) or `unavailable`; `grounded` is `talk`, `partial` or `none`; `speaker` is `Luiz`, `Tiago`, `Matheus` or `Any`. Published by the answer suggester, received only by the presenter |
| `presentation/{sid}/quiz` | 1 | yes | `{"quiz":"k3x9qa","lang":"en","phase":"question","total":6,"players":42,"index":0,"question":"...","options":["a","b","c","d"],"durationMs":20000,"endsAt":1764700000000,"answered":17}`. `reveal` adds `correct`, `counts` and `results` (`{playerId: [score, rank, points on this question]}`); `leaderboard` and `final` carry `top` (5 best) and `results`; `final` carries `winner` (`{name, ticket, player}` or null). `""` = no quiz. The correct answer is never sent while a question is open. Published by the presenter |
| `presentation/{sid}/answer` | 1 | no | `{"kind":"join","quiz":"k3x9qa","player":"a1b2c3d4e5f6","name":"Ana"}` or `{"kind":"answer","quiz":"k3x9qa","player":"a1b2c3d4e5f6","question":0,"option":2}`. Published by players, received only by the presenter |

Laser rate limits (`web/src/shared/laser.js`): max one message per 100 ms while moving, keepalive every 1 s while still, viewer hides the dot after 2.5 s without messages.

### REST API

Responses follow the project standard: `{"data": {...}, "message": "..."}` or `{"error": {"code","details"}, "message"}`.

`POST /v1/sessions` (Cognito JWT in `Authorization`)

```json
// request (max 2 KB); session_id is optional
{"identity_id": "us-east-2:<uuid>", "deck": "intro-v1", "session_id": "bedrock44k"}
// 201
{"data": {"session_id": "dmpu5s0unn", "viewer_url": "https://.../p/dmpu5s0unn", "expires_at": 1797987437}, "message": "Session created."}
```

`identity_id` is the presenter's Cognito Identity Pool id. The function attaches the IoT master policy to it, then stores the session.

`session_id` (optional, same format as generated ids) is a **fixed link code** chosen by the presenter: the viewer URL is always `/p/{code}`, so a QR code can be printed in advance. The first use claims the code for that presenter (Cognito `sub`); later uses by the same presenter restart it (new deck, TTL and metrics); another presenter gets `409 Conflict`. One conditional `PutItem` (`attribute_not_exists(pk) OR owner_id = :owner`) does all of this, so the function still needs only `dynamodb:PutItem`.

`GET /v1/sessions/{session_id}/stats` (Cognito JWT)

```json
{"data": {"session_id": "...", "current_online": 2, "peak_online": 3, "total_connections": 10}, "message": "Request successful."}
```

Returns 404 when the session does not exist **or belongs to another user**, so existence is not leaked.

### DynamoDB items (single table)

| Entity | pk | sk | Attributes |
|---|---|---|---|
| Session | `SESSION#{sid}` | `META` | `deck`, `owner_id` (Cognito `sub`), `current_online`, `peak_online`, `total_connections`, `ttl` (30 days), audit fields |
| ClientPresence | `SESSION#{sid}` | `CLIENT#{client_id}` | `status` (connected/disconnected), `last_event_ts`, `ttl` (7 days), audit fields |

### Presence algorithm (`src/functions/workers/presence_tracker/main.py`)

IoT lifecycle events can be duplicated and out of order. The event with the **highest timestamp** is the truth for each client:

1. Read the client item (strongly consistent).
2. If `event_ts <= last_event_ts`, skip it (duplicate or stale).
3. Otherwise compute `online_delta = is_online - was_online`, and `connections_delta = 1` for every newer `connected`.
4. One transaction writes the client item (conditional on the `last_event_ts` read in step 1) and does `ADD` on the session counters (conditional on the session existing).
5. On a conflict, retry up to 3 times. If the session does not exist, ignore the event.
6. After a positive delta, raise `peak_online` with `ConditionExpression current_online > peak_online`.

Rule from a real bug: newer events must always advance `last_event_ts`, even when the status does not change. The earlier version skipped them, and an online count got stuck.

---

## Repository layout

```
serverless-compose.yml        single deploy entry point (dependsOn defines the order)
package.json                  Serverless v4 and mqtt as local devDependencies, npm scripts
requirements.txt              Python dev/test dependencies
pytest.ini, .coveragerc, conftest.py   test config and shared fixtures (moto, function loader)
scripts/
  build_layer.sh              builds src/layers/helpers/.build (ARM64 / py3.14 wheels)
  deploy_web.sh               generates web/src/shared/config.js, syncs to S3, invalidates CloudFront
  create_admin_user.py        creates or resets a presenter account (password via env or prompt)
  build_deck_bedrock_44k.py   generates the bedrock-44k decks (EN and PT) from one source
src/functions/api/create_session/       handler.py, main.py, serverless.yml, events/, tests/
src/functions/api/get_session_stats/    same structure
src/functions/workers/presence_tracker/ same structure
src/layers/helpers/python/
  models/      base.py (audit fields), enums.py, session.py, presence.py
  services/    database_service.py (DynamoDB low-level client), iot_service.py (AttachPolicy)
  utils/       logger.py (JSON logs, trace_id), tracer.py (botocore hooks), errors.py,
               response.py (API responses + CORS), validation.py (jsonschema, size limit)
src/layers/helpers/tests/
src/resources/aws/{dynamodb,cognito,iot,s3,cloudfront,apigateway}/serverless.yml
web/src/
  index.html                  redirects to /master/
  master/                     login, start session, present (toolbar, stats, laser, fullscreen, notes panel)
  viewer/                     follows state, renders laser, fullscreen prompt
  decks/intro-v1.html         sample deck and deck format reference
  decks/bedrock-44k-{en,pt}.html  re:Invent 2026 meetup deck, terminal style (generated)
  shared/
    cognito.js                user pool login/refresh, identity pool credentials (fetch, no SDK)
    sigv4.js                  SigV4 presigned WSS URL for IoT (WebCrypto)
    realtime.js               MQTT client wrapper with its own reconnect loop
    protocol.js               topics, client ids, message encode/decode and validation
    deck.js                   loads a deck in an iframe, shows one slide, draws the laser dot, reads notes
    notes.js                  speaker notes helpers (cleanup, placeholders, timer, text size)
    quiz.js                   end-of-talk quiz: question bank (QUIZ_BANK), scoring, standings, prize draw, payloads
    questions.js              audience questions and AI suggestions: payloads, validation, presenter list
    polls.js                  audience polls: payloads, validation, vote counting, ready-made templates
    laser.js                  pointer sender (throttle + keepalive) and viewer watchdog
    fullscreen.js             Fullscreen API wrapper (standard + webkit prefix)
    style.css
    config.example.js         shape of the generated config.js (config.js is git-ignored)
    vendor/mqtt.min.js        mqtt.js 5.16.1 browser bundle (MIT, license next to it)
web/tests/unit/               node:test unit tests (decks.test.js checks every deck against the deck format)
web/tests/integration/live.smoke.mjs   live test against a deployed stage
```

### Deck format

A deck is one self-contained HTML file in `web/src/decks/`. Each slide is a `<section class="slide">`, and the slide index is its position (0-based). Speaker notes go in an optional `<aside class="notes">` as the slide's direct child: the app always hides it in the deck view and shows it only in the presenter's notes panel. The app injects the CSS that hides inactive slides and draws the laser dot, so decks need no script. To add a deck: copy `intro-v1.html`, edit it, run `scripts/deploy_web.sh`, and type its name in the "Start a presentation" form.

`web/tests/unit/decks.test.js` checks every deck in `web/src/decks/`: valid file name, at least one slide, and no scripts or external requests.

### Speaker notes

- The `Notes` button or the `N` key opens a panel beside the deck in the presenter page (below it on screens narrower than 900 px). It shows the current slide's notes, the first line of the next slide's notes, the slide number and a timer that counts from the first time the session was presented (it survives reloads). `A-` and `A+` change the text size, remembered per browser.
- The panel is part of the presenter page, outside the deck iframe: fullscreen (`F`) shows only the deck, without the notes.
- On a projector, do not mirror the presenter page, or the audience sees the notes. Use the projector as an extended display and open the viewer link there in fullscreen, while the presenter page with the notes stays on the laptop.
- Notes never travel over MQTT. **Known limit:** they are part of the deck HTML, which is public on CloudFront like every deck, so anyone who opens the deck file directly can read them. Keep anything confidential out of the notes.
- `[brackets]` in the notes are highlighted, the same placeholder convention as the decks.

### Audience polls

- The `Polls` button or the `P` key opens the Polls tab of the presenter panel (`N` goes back to the notes). Pick a ready-made poll in "Start from" (audience profile in English and Portuguese, GenAI maturity, Bedrock quota, prompt injection) or write a question with 2 to 8 options, one per line, then `Launch poll`. Polls can be created at any moment during the talk.
- Every viewer gets a card over the bottom of the slides and taps an option. They can change their vote while voting is open and minimize the card. A poll launched later pops up again.
- The live card in the panel shows votes and percentages per option, updated as votes arrive, with a vote count badge on the tab. `Close voting` freezes the result (the audience sees "Voting closed"), `Reopen voting` reopens it, `Hide from audience` removes the card from every screen. Earlier polls stay in "Previous polls" and `Show` puts one back on screen.
- No backend: the poll on screen is a retained message, votes are MQTT messages counted in the presenter's browser, one vote per device (a random voter id kept in the viewer's `localStorage`). Polls and votes are kept in the presenter tab's `sessionStorage`, so they survive reloads but not closing the tab. Votes sent while the presenter page is closed or reconnecting are lost.
- Ending the session clears the poll for every viewer.

### Audience questions

- While the presentation is on screen (not before the presenter starts, not after the session ends), viewers tap the round `?` button at the bottom right of their screen, fill in name, country (with suggestions) and the question, and send. Name and country are remembered on the device for the next question. One question every 15 s per device. The button steps aside while a poll card is open; minimizing the poll brings it back.
- Questions go only to the presenter, never to other viewers. They arrive in the Questions tab of the presenter panel (`Questions` button or `Q` key), oldest pending first, with name, country and time. A yellow counter on the `Questions` button and on the tab shows new questions until the tab is opened.
- `Answered` greys a question out and moves it to the end (`Mark as pending` undoes it); `Remove` deletes it. The question text uses the notes text size (`A-`/`A+` on the Notes tab).
- Questions are kept in the presenter tab's `sessionStorage` (they survive reloads, not closing the tab). Questions sent while the presenter page is closed are lost.

### End-of-talk quiz (`web/src/shared/quiz.js`, `web/src/master/quiz-panel.js`, `web/src/viewer/quiz-view.js`)

- Kahoot style: 6 multiple-choice questions about the talk, 4 options each (colors and shapes), 20 s per question. A right answer is worth 1000 points when instant and 500 at the last second; a wrong one is worth 0. Only the first answer counts.
- The presenter runs it from the Quiz tab (`Quiz` button or `K` key): `Open the quiz` puts a join screen on every phone (name, prefilled from the question form), then `Start question 1`. A question closes on its own when time is up or everyone answered; then the answer with the vote count per option, the leaderboard, the next question. After question 6: final standings and the prize draw.
- Prize draw: the presenter chooses who can win (everyone who played, at least 1, 3 or 5 right answers, all right, or the top 10; the count of eligible players is shown) and draws with `crypto.getRandomValues`. The winner's name and ticket appear on every screen, and the winner's own phone shows "You won! Show this screen to the speakers" with the same ticket (the ticket is shown on each player's phone when joining). `Draw again` excludes players who already won, for when the winner is not in the room.
- Projector view: open the viewer link with `?screen` (for example `https://.../p/bedrock44k?screen`), shown with a copy button in the Quiz tab. Same screens in big type with no buttons, plus the number of answers while a question is open.
- Questions live in `QUIZ_BANK` in `web/src/shared/quiz.js`, per deck and language: `bedrock-44k-en` uses the English set and `bedrock-44k-pt` the Portuguese one, with the same answers. Other decks show "No quiz for this deck". Change the questions there and deploy the web.
- No backend: the presenter tab is the game server. It times every answer with its own clock (with 1.5 s of grace for answers in flight), keeps players and scores in `sessionStorage` (they survive reloads, not closing the tab) and publishes the retained state, at most once a second while people join or answer. Viewers cannot publish the quiz state, so nobody can fake a question or a winner (checked by the live smoke test).
- `End quiz` clears it from every screen; ending the session does too.

### AI answer suggestions (`src/functions/workers/answer_suggester`)

- Every question also goes, through an IoT rule, to a Lambda that asks Amazon Bedrock (Claude Haiku 4.5, `us.` cross-region inference profile, `MODEL_ID` to change it) for a suggested answer. In about 3 to 5 s the presenter sees it under the question: the answer to say out loud, up to 3 key points, which speaker should take it, the slides it comes from, and whether it is grounded on the talk (`From the talk`, `Partly from the talk`, `Not in the talk material`). Answered questions hide their suggestion.
- Knowledge base: the talk itself. `scripts/build_knowledge.py [deck]` extracts every slide and its speaker notes from `web/src/decks/{deck}-en.html` into `knowledge/{deck}.md`; the speakers add confirmed facts and prepared answers to `knowledge/{deck}.facts.md`. Both files (about 6k tokens) are sent as cached system context, so no vector database is needed. `bedrock-44k-en` and `bedrock-44k-pt` share the same knowledge. Decks without knowledge still get general guidance, marked `Not in the talk material`.
- To update it: edit the deck or the facts file, run `python3 scripts/build_knowledge.py`, deploy the function.
- The model is told that `[bracketed]` values are unconfirmed placeholders: it never states them as facts and names them in a yellow caveat, which doubles as a list of what to fill in before the talk.
- Only the question text reaches the model (the rule selects `id`, `text` and the session id; never name or country). The question is passed as tagged data, the answer is forced through a tool schema, and the output is validated and clipped in the Lambda and again in the browser. Prompt injection attempts get a neutral "let's move on" line and a caveat explaining why. This was checked against the live model.
- Cost and abuse: at most `MAX_SUGGESTIONS_PER_SESSION` (200) model calls per session, counted atomically on the session item (restarting a fixed code resets it); no retries, events older than 120 s are dropped. About USD 0.01 per suggestion with caching.
- Languages: questions can arrive in any language. The suggestion always comes in English (the language of the talk) and in Brazilian Portuguese, together with the question translated to both and the name of its language. In the presenter panel, a question in another language shows its language and an `EN` line with the English translation; the `Português` button on the Questions tab (remembered per browser) adds the Portuguese question and answer under the English ones. Translations arrive with the suggestion, a few seconds after the question.

### Terminal-style deck: `bedrock-44k`

The AWS re:Invent 2026 meetup deck ("44,000 photos per hour on Amazon Bedrock") is styled as a terminal: each slide is a shell window where a command is typed and its output appears. It exists in English (`bedrock-44k-en`) and Portuguese (`bedrock-44k-pt`) with the same 24 slides.

- Both files are generated by `scripts/build_deck_bedrock_44k.py` from one source, so the languages never drift. Edit the text in the script and re-run it; do not edit the generated HTML by hand.
- Text in `[brackets]` is a placeholder for real project data and is highlighted in yellow until it is replaced.
- The typing effect is pure CSS and replays each time a slide is shown. Narrow and portrait screens (viewers on phones) get the text without the effect, and `prefers-reduced-motion` turns all motion off.
- Every slide has speaker notes (the talk script) in its own language; `decks.test.js` checks that none is missing.

```bash
python3 scripts/build_deck_bedrock_44k.py   # regenerate both decks
npm run test:web                            # deck checks run with the other unit tests
scripts/deploy_web.sh dev                   # publish, then start a session with deck bedrock-44k-en
```

---

## Tooling and conventions

- Python **3.14** (local `/opt/homebrew/bin/python3.14`, Lambda runtime `python3.14`, `arm64`). Tiago asked for 3.14 instead of the 3.13 from the general standard.
- 2-space indentation in Python and JS. Type hints everywhere. Formatters must not be suggested or applied.
- Code, comments, commits and identifiers in English. Conversation with Tiago in Brazilian Portuguese.
- Handler function is always `run` in `handler.py`, and logic lives in `main.py`.
- Each function has its own `serverless.yml`. Shared infrastructure lives in `src/resources/aws/*`. `serverless-compose.yml` is the only deploy entry point.
- Serverless Framework **v4.46.0** is a local devDependency, run with `npx serverless`. Nothing is installed globally. The CLI needs `serverless login` (already done on this machine).
- Commits: personal project, no Jira, so no ticket prefix. Format `type: description` (`feat`, `fix`, `chore`, ...).
- Branches: `main` -> `develop` -> stacked feature branches (see Git state).
- No emojis in code, docs, commits or scripts. Scripts are Bash or Python only, with ANSI colors, prerequisite checks, idempotency, and logs in `logs/` (git-ignored).
- Frontend: plain HTML/JS ES modules, no bundler, no framework. The only third-party dependency is the vendored `mqtt.js`.

---

## Setup

```bash
# Python dev environment
python3.14 -m venv .venv
.venv/bin/pip install -r requirements.txt

# Node tooling (Serverless v4, mqtt)
npm install
npx serverless login    # once per machine
```

## Tests

```bash
.venv/bin/python -m pytest -q          # Python, enforces 90% coverage
npm run test:web                       # JS unit tests (node:test)

# Live smoke test (creates a real session; needs a deployed stage and generated config.js)
export AWS_PROFILE=<your-profile>
ADMIN_PASSWORD='<strong password>' .venv/bin/python scripts/create_admin_user.py smoke-test@example.com
SMOKE_EMAIL=smoke-test@example.com SMOKE_PASSWORD='<same password>' node web/tests/integration/live.smoke.mjs
# then delete the smoke user:
aws cognito-idp admin-delete-user --region us-east-2 --username smoke-test@example.com \
  --user-pool-id "$(aws ssm get-parameter --region us-east-2 --name /remote-presentation/dev/user-pool-id --query Parameter.Value --output text)"
```

The live test covers session creation, retained state for late joiners, sync, laser delivery and non-retention, polls (retained poll, votes reach the presenter, viewers cannot publish polls), questions (reach the presenter only), AI suggestions (IoT rule -> Lambda -> Bedrock -> presenter), quiz (retained state, joins and answers reach the presenter, viewers cannot fake the quiz state), IAM boundaries (no wildcard subscribe, viewers cannot publish state or pointer, anonymous cannot connect as master), the stats endpoint, CORS on 401, and ending a session.

## Deploy

```bash
export AWS_PROFILE=<your-profile>
aws sts get-caller-identity             # confirm the target AWS account before deploying

scripts/build_layer.sh                  # required before every deploy that touches the layer
npx serverless deploy --stage dev       # whole compose, in dependency order
scripts/deploy_web.sh dev               # web assets + config.js + CloudFront invalidation

# presenter account
.venv/bin/python scripts/create_admin_user.py someone@example.com --stage dev
```

A single service can be deployed from its folder with `npx serverless deploy --stage dev`.



---

## Security model

- **Viewers** are anonymous (identity pool unauthenticated role). The IAM policy allows `iot:Connect` on `client/viewer-*`, plus `iot:Subscribe` and `iot:Receive` on `presentation/*/state` and `presentation/*/pointer` and `presentation/*/poll`, and `iot:Publish` (never retain) on `presentation/*/vote` and `presentation/*/question`, the only topics a viewer can write to. It denies `iot:Subscribe` on any topic filter containing `+` or `#`. This was verified live.
- **Presenter**: authenticated role allows `iot:Connect` on `client/master-*`, `Publish`/`RetainPublish` on the session topics (state, pointer, poll), and `Subscribe`/`Receive` on `presentation/*/vote`, `presentation/*/question` and `presentation/*/suggestion`. Viewers cannot subscribe to suggestions. For the quiz, viewers can subscribe to `presentation/*/quiz` and publish to `presentation/*/answer`; the presenter publishes (retained) the quiz state and receives the answers. For authenticated Cognito identities IoT also requires an **IoT policy attached to the identity**, which `create_session` does on every session creation (idempotent).
- **Known limit:** Cognito unauthenticated identities share one role, so a viewer is not bound to one session. The random `session_id` acts as the secret. Real per-session isolation would need an IoT custom authorizer (v2 candidate).
- **IAM exception:** `create_session` has `iot:AttachPolicy` on `Resource: '*'`. IAM evaluates the raw Cognito identity id (not an ARN) as the resource and rejects any other pattern. Mitigations: a single action, the policy name comes from configuration, and `identity_id` is regex-validated. This is documented in its `serverless.yml`.
- Input validation with jsonschema and payload size limits in every API function. Lambdas never return internal error details.
- The web `config.js` contains only public identifiers (pool ids, endpoints).

---

## Decisions and rationale

| Decision | Why | Rejected alternative |
|---|---|---|
| IoT Core MQTT for realtime | Managed fan-out, retained messages give late joiners the state for free | API Gateway WebSocket + DynamoDB connection tracking |
| Cognito identity pool for viewers | No backend code to authorize anonymous viewers | IoT custom authorizer (more code, kept for v2) |
| Custom login form + `USER_PASSWORD_AUTH` | Full control of the UI, about 30 lines, no library | Hosted UI / Managed Login (look and feel, extra setup) |
| Own SigV4 signer + vendored mqtt.js | Keeps plain JS without a bundler | aws-iot-device-sdk-v2 (heavy, needs a bundler) |
| Own reconnect loop (`reconnectPeriod: 0`) | Presigned URLs expire, and mqtt.js cannot re-sign asynchronously | mqtt.js built-in reconnect |
| One HTML file per deck, index = DOM position | Simplest possible authoring, no manifest | One file per slide, JSON/Markdown generator (v2) |
| Fixed link code of the same 10-char format, claimed per presenter | QR codes printed ahead of time; no change to IAM, IoT topics, presence parsing or the viewer route | Separate alias table resolved by a public endpoint |
| Stats by polling every 10 s | Simple, isolated, cheap (~360 req/h) | MQTT push from presence_tracker (more IAM, more coupling) |
| Shared API Gateway service | Documented Serverless pattern; shared resources live in `resources/` | One REST API per function service |
| OPTIONS for `/v1/sessions` in the apigateway stack | The owner stack defines the preflight, so two functions on the same resource do not conflict | `cors:` in each function |
| Laser at QoS 0, throttled to 10 Hz | Cost is per delivered message; losing a frame is harmless | QoS 1, unthrottled |
| Fullscreen by feature detection | No user-agent sniffing; turns on wherever the browser supports it | Browser detection |

---

## Gotchas found during development

- **Serverless `restApiResources` keys must not start with `/`.** With `/v1/sessions:` and a method placed directly on that resource, packaging fails with `Can not find API Gateway resource from path v1/sessions`. Use `v1/sessions:`.
- **mqtt.js `end()` never calls back on an already closed client**, and a QoS 1 publish callback never fires when the broker drops the connection (for example, on an unauthorized publish). `realtime.js` handles both: a forced end when not connected, and a 5 s publish timeout.
- **IoT closes the connection** on unauthorized publish or subscribe instead of returning an error. This is expected, and the reconnect loop takes over.
- **Lifecycle events include `connect_failed`.** The IoT Rule filters on `eventType = 'connected' OR eventType = 'disconnected'` to avoid useless invocations.
- **iPhone has no element Fullscreen API in any browser** (all iOS browsers use WebKit). iPad works with the `webkit` prefix. The UI hides fullscreen controls where unsupported.
- **The moto IoT mock** does not accept Cognito identities as `attach_policy` targets, so tests use `botocore.stub.Stubber` or a monkeypatch for that call.
- **Recreating the API Gateway changes its URL.** `deploy_web.sh` reads `api-base-url` from SSM, so re-run it after infrastructure changes.
- **The CloudFront cache** is invalidated on every web deploy. Browsers may still need a hard reload (`Cmd+Shift+R`).

---

## Known limitations (accepted for v1)

- `total_connections` counts reconnections, not unique people. `peak_online` is the reliable audience metric.
- A fixed link code is public by design (it is in the QR code): anyone with it can watch while a session runs on it. Use random links for private talks. Restarting a fixed code resets its metrics; viewers already connected at that moment are only counted again after they reconnect, so `current_online` can read low (or below zero) until they leave.
- If the presenter closes the tab, the session is lost from the browser (it survives reloads through `sessionStorage`). The retained state stays until the presenter starts a new session or the topic is cleared.
- Laser coordinates are normalized to each screen's viewport. Because decks are responsive, the dot may not land on the same content when aspect ratios differ (for example, a portrait phone and a landscape projector).
- The session TTL (30 days) removes DynamoDB items, but nothing clears retained MQTT messages of sessions that were never ended.
- Poll votes are a show of hands, not a ballot: voter ids are generated by each device, so someone who clears storage or forges ids can vote more than once, and any viewer can send votes to any session whose code they know. The presenter only counts well-formed votes for the poll on screen while it is open.
- Audience questions are anonymous: name and country are whatever the viewer types, and anyone with the session code can send questions. The presenter page shows them as plain text only, caps the list at 300 and drops malformed or oversized messages; the 15 s limit is enforced on the viewer only.
- The answer suggester has no reserved concurrency because the dev account limit is 10 concurrent Lambda executions (all of them must stay unreserved). A flood of questions could briefly compete with the API and presence functions; ask AWS for a higher concurrency limit before production and then set `reservedConcurrency`.
- Quiz players are identified by a random id per device, like poll voters: someone could play from several devices or browsers to get more chances in the draw. Use the "at least N right answers" rule and the ticket check to keep it fair enough for a meetup. Up to 1000 players per quiz.
- AI suggestions are drafts for the speaker, never shown to the audience. They can be wrong: read before repeating.
- `us-east-2` IoT message pricing was assumed equal to `us-east-1` ($1.00 per million) and not confirmed.

## Backlog (v2)

- Fixed 16:9 slide stage scaled to fit, so the laser points at the same content on every screen.
- History of past sessions and their metrics for the presenter.
- Deck creator/generator (Markdown or JSON to HTML) and deck upload.
- IoT custom authorizer for per-session viewer isolation.
- QR code rendered in the presenter UI.
- Speaker notes on a phone or tablet (a notes page that follows the session over MQTT), and notes kept out of the public deck file.
- Reconciliation of `current_online` (for example, from IoT presence) if drift shows up in practice.
- Reactions and drawing annotations.
- `prod` stage deployment.
