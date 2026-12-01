# NEXORA — Employee Transition Intelligence Platform

Manages onboarding, internal moves and offboarding by readiness, dependencies and risk rather than checklist completion.

Architecture, data model, roadmap and design system: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

Requires Node.js 22+ and Docker.

```bash
# 1. Database (PostgreSQL on port 5434)
docker compose up -d

# 2. Backend (http://127.0.0.1:4000)
cd backend
cp .env.example .env          # then set DATA_ENCRYPTION_KEY (the file says how to generate one)
npm install
npm run db:deploy      # apply migrations
npm run db:seed        # load demo data
npm run dev

# 3. Frontend (http://localhost:3000) — in a second terminal
cd frontend
cp .env.example .env.local   # set NEXT_PUBLIC_DEMO_PASSWORD to show demo accounts on the sign-in page
npm install
npm run dev
```

Open http://localhost:3000.

### Optional: AI assistant

NEXORA works fully without AI. To switch it on, set these in `backend/.env` and restart the API:

```
AI_PROVIDER=gemini
AI_API_KEY=<key from https://aistudio.google.com/apikey>
# AI_MODEL=gemini-flash-latest
```

On Google's free tier, submitted content may be used to improve Google's products. Use demo data only, or enable billing on the key.

## Demo data

The seed creates a fictional company, Halcyon Dynamics: 25 employees, 7 departments, 11 transition cases (one blocked, two at risk, one ready), responsibilities, knowledge items and notifications. Dates are relative to the day you seed. Demo records are flagged and labelled in the UI.

All demo accounts use the password in `SEED_PASSWORD` (default `Nexora@2026`):

| Role | Email |
|---|---|
| People Operations | `ananya.krishnan@halcyon.example` |
| Administrator | `meera.nair@halcyon.example` |
| Manager | `vikram.desai@halcyon.example`, `aditi.rao@halcyon.example` |
| IT | `karthik.iyer@halcyon.example` |
| Payroll | `gaurav.sinha@halcyon.example` |
| Security | `nisha.verma@halcyon.example` |
| New joiner | `diya.banerjee@halcyon.example` |
| Departing employee | `dev.malhotra@halcyon.example` |

Reset demo data at any time:

```bash
cd backend
npm run db:seed    # rebuilds only the demo organisation
npm run db:reset   # drops the database, re-applies migrations, then seeds
```

## Checks

```bash
cd backend  && npm run typecheck && npm test
# End-to-end acceptance scenarios. Each needs the API running with freshly seeded data.
# Run them about a minute apart (login is rate-limited) and re-seed in between.
cd backend  && npm run test:e2e:onboarding
cd backend  && npm run db:seed && npm run test:e2e:offboarding
cd backend  && npm run db:seed && npm run test:e2e:details
cd backend  && npm run db:seed && npm run test:e2e:knowledge
cd backend  && npm run db:seed && npm run test:e2e:leave
cd backend  && npm run db:seed && npm run test:e2e:timesheets
cd backend  && npm run db:seed && npm run test:e2e:payroll      # also checks encryption directly in the database (needs docker)
cd backend  && npm run db:seed && npm run test:e2e:settlement   # needs docker
cd backend  && npm run db:seed && npm run test:e2e:workplace    # expenses, helpdesk, performance; needs docker
cd backend  && npm run db:seed && npm run test:e2e:paystructure # CTC, state rules, mid-month changes, arrears, salary tasks; needs docker
cd backend  && npm run db:seed && npm run test:e2e:tax          # regimes, declarations, proofs, effect on a run; needs docker
cd backend  && npm run db:seed && npm run test:e2e:policyfile   # documents attached to policies
cd backend  && npm run db:seed && npm run test:e2e:outputs      # bank and statutory files, payslip PDF, tax statement, Form 16; needs docker
cd backend  && npm run db:seed && npm run test:e2e:people       # resignations, role suggestions, module switches; needs docker
cd backend  && npm run db:seed && npm run test:e2e:settings     # account security, settings, policies, retention; needs docker, takes ~2 min
# AI pipeline, against a second API copy that uses the mock provider:
#   PORT=4100 AI_PROVIDER=mock npx tsx --env-file=.env src/server.ts
cd backend  && npm run db:seed && npm run test:e2e:ai
cd frontend && npx tsc --noEmit && npm run lint && npm run build
```
