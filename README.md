# AI Advanced Gen — Agency CRM

> **DISPLAY ONLY — NOT AVAILABLE TO COPY.** This repository is published
> so the work can be seen, not used. All code, design, and content are
> the property of AI Advanced Gen. Copying, reuse, or redistribution of
> any part of it — commercial or not — is prohibited without written
> permission. See [LICENSE](LICENSE).

This is the CRM we built to run our agency, **AI Advanced Gen**. It's
where we keep every client, every deal, the work we've done and still
have to do, our meetings and contracts, and the AI agents we run for
clients. Leads from [our website](https://aiadvancedgen.com) land here
automatically, and AI agents draft the first replies for a person to
check before anything goes out.

It replaced our first internal console. We rebuilt it from scratch as a
proper multi-account app with real sign-in, a pipeline, reports and an
agent system.

> Every screenshot below comes from the built-in demo mode: made-up
> agencies, made-up clients, all labelled "sample" or "made up".

![The map: every client on a live 3D globe](docs/crm-home.png)

**Stack:** TypeScript · Node.js · Express 5 · PostgreSQL (row-level
security) · React 19 · Vite · React Router · Three.js (globe) ·
MapLibre GL (city maps) · Zod · Nodemailer · an LLM API for the agents

## What it does

- **Map.** The home screen is a 3D globe with a glowing point for every
  client, coloured by where they are in the pipeline. Zoom into a city
  to see a street map. The totals across the top show open deal value,
  who's waiting for a reply, overdue tasks and what we won this month.
- **Pipeline.** A drag-and-drop board from New to Won or Lost. Cards
  flag anyone who's been waiting for a reply or hasn't heard from us in
  a while.
- **Clients.** A searchable list with filters (waiting for a reply,
  mine, unassigned), duplicate finder and spreadsheet import.
- **Client page.** Everything about one client in one place: details,
  deals, work done and planned, meetings, contracts, the agents we run
  for them, links to their Figma, Drive and GitHub with live previews,
  a picture of their website, and a full history of every call, text,
  email and note.
- **AI agents.** Four agents work through new leads: one reads the
  inquiry, one drafts a reply, one handles follow-ups and one keeps the
  manager in the loop. **Nothing reaches a client without a person
  approving it.** The agents page draws them as a live map, with a
  monthly spending cap and a "stop all agents" button.
- **Reports.** Inquiries by source, how fast we reply, the pipeline
  right now and our win rate, each compared with the period before.
- **Daily email.** At the end of the day the owners get a short summary
  of what happened.
- **AI assistant connection.** Each of us can connect our own AI
  assistant with a personal key, so we can say "log this work for that
  client" from wherever we're working. It can only do what that person
  can do, and everything it does is recorded under their name.

| Pipeline | Clients |
| --- | --- |
| ![Pipeline board](docs/crm-board.png) | ![Client list](docs/crm-contacts.png) |

| Client page | AI agents |
| --- | --- |
| ![One client's page](docs/crm-client.png) | ![The agent map](docs/crm-agents.png) |

![Reports](docs/crm-reports.png)

## How it all connects

```mermaid
flowchart LR
    subgraph In["Where things come from"]
        W[Website contact form]
        U[Team in the browser]
        AI[Our AI assistants]
    end

    W -->|key-protected intake| API
    U -->|signed-in session| API
    AI -->|personal key| API

    API[Express API<br/>checks who you are<br/>and what you can do] --> DB[(PostgreSQL<br/>each account walled off<br/>by row-level security)]

    API --> Q[Agent queue]
    Q -->|drafts| LLM[AI model]
    Q -->|waits for| OK{A person<br/>approves?}
    OK -->|yes| Send[Reply goes out]
    OK -->|no| Drop[Rejected, with a note]

    API --> Tools[Figma · Drive · GitHub<br/>read-only previews]
    API --> Cam[Website picture service]
    DB --> Daily[End-of-day email<br/>to the owners]
    DB --> Web[React app<br/>map · pipeline · reports]
```

How a new lead moves through it:

1. Someone fills in the form on our website. The site sends the lead to
   the CRM's intake with its own key.
2. The CRM matches the person by email (so a repeat inquiry joins their
   existing history), creates the client and a deal, and puts a job in
   the agent queue.
3. The lead agent reads what they asked for; the reply agent drafts an
   answer.
4. The draft waits on the agents page. One of us approves it (or edits
   or rejects it), and only then is it sent.
5. If they go quiet, the follow-up agent drafts a nudge, which also
   needs approval.

## The code

| Path | What it does |
| --- | --- |
| `server/app.ts` | Builds the Express app: security headers, routes, the React app |
| `server/routes/` | One file per area of the API (clients, deals, tasks, work, reports, settings…) |
| `server/domain/` | The business rules: creating leads, logging activity, consent, data export |
| `server/platform/` | Accounts, team members, invites, two-step sign-in, AI assistant keys |
| `server/agents/` | The agent queue, the four agents' jobs, approvals |
| `server/mcp/tools.ts` | What a connected AI assistant is allowed to do (find a client, log work, add a note or task…) |
| `server/connectors/` | Read-only previews from Figma, Google Drive and GitHub |
| `server/review/` | The end-of-day email |
| `server/migrations/` | The database schema, one numbered file per change |
| `server/db.ts` | Database access: every query runs inside one account's walls |
| `web/src/` | The React app: pages, the globe, the agent map, settings |
| `scripts/dev.ts`, `seed.ts` | Local demo mode with made-up data |

A few things we're proud of:

- **The agent queue is the database.** Jobs live in a table and are
  claimed with a lease, so nothing is lost if the server restarts
  mid-job, and the AI is never called while a database transaction is
  open.
- **Accounts are walled off in the database itself**, not just in the
  code. Even a bug in a route can't read another account's data.
- **Demo mode costs nothing.** The sample agents give practice answers
  without calling the AI, so the whole app can be explored for free.

## Security

- **Sign-in:** passwords are checked against a list of common ones,
  stored hashed, and failed attempts are limited. Optional two-step
  sign-in with any authenticator app, plus one-time recovery codes.
- **Sessions:** signed-in actions only work from the CRM's own pages,
  and "sign out everywhere" ends every session at once.
- **Roles:** owner, manager and rep each see and do only what they
  should.
- **Database:** row-level security keeps every account's data separate,
  and the app connects with accounts that can't get around it.
- **Keys:** keys for outside tools are tested before they're saved,
  stored encrypted, and never sent back to the browser.
- **AI:** agents only draft. A person approves anything that leaves the
  building, and there's a monthly spending cap and an off switch.
- **Headers:** a strict Content-Security-Policy, HSTS, no framing,
  `nosniff` and a same-origin referrer policy.
- **Privacy:** consent is tracked per client (CASL), owners can
  download their data, and a person can be erased for good. Every
  change is in an activity log.

## Running it locally (for reviewers)

```bash
npm install
npm run dev
```

This starts a local database with made-up sample agencies and opens the
app. Sign in with `owner@sample-agency.test` / `sample-password`. No
real data and no AI calls are involved.

Our agency website is here: [ai-advanced-gen-website](https://github.com/HassanAhm3d/ai-advanced-gen-website).

## License

Copyright © 2026 AI Advanced Gen. **All rights reserved.** Source is
viewable for portfolio review only — see [LICENSE](LICENSE). No use,
copying, or redistribution without written permission.
