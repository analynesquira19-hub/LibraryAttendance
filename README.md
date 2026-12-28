# Library attendance

RFID time-in and time-out for the EVSU-Ormoc library: two ESP32 stations, a Node.js server, a Supabase database, and a website for library staff.

```
ESP32 + RC522  --HTTPS-->  Node.js server  -->  Supabase (PostgreSQL, staff sign-in)
Staff browser  --HTTPS-->  Node.js server
```

## Run it on your computer

You need [Node.js 22 or newer](https://nodejs.org).

1. Open a terminal in this folder and run `npm install`.
2. Copy `.env.example` to `.env`.
3. In Supabase, open **Project Settings > API Keys**, copy the **secret** key, and paste it after `SUPABASE_SECRET_KEY=` in `.env`. Never share this key or upload `.env`.
4. Run `npm run create-admin` and answer the questions. This makes the first administrator.
5. Run `npm run build`, then `npm start`, and open http://localhost:3000.

In Supabase, also open **Authentication > Sign In / Providers** and turn off **Allow new users to sign up**. Someone who signs up would still have no access, but the manuscript says public sign-up is off.

## Use it

- **Dashboard:** students inside, updated every 2 seconds, with alerts at 80% and 100% of capacity.
- **Students:** add students, then register, replace or deactivate cards. Registration lasts 60 seconds.
- **Visits:** search, export, correct a visit, or add one from the paper record.
- **Reports:** visits per day, hour and month, average stay, busiest hour, frequent visitors.
- **Settings:** capacity, station keys, staff accounts and the change history.

Use made-up students until the university approves real records.

### Sample data

`supabase/samples` has two scripts to paste into the Supabase SQL Editor. `add-sample-data.sql` adds 40 made-up students (numbers start with `SAMPLE-`) with two months of visits. `remove-sample-data.sql` removes them again. Remove them before the formal tests, or they will change the counts and reports.

## Connect the ESP32 stations

See [docs/station-api.md](docs/station-api.md). An ESP32 cannot reach `localhost`. During testing, use the computer's address on the same Wi-Fi, such as `http://192.168.1.20:3000`. For the formal tests, put the server on an HTTPS host.

## Put it online

Any host that runs Node.js works. Build with `npm ci && npm run build`, start with `npm start`, and set the three `SUPABASE_` values from `.env` on the host.

- Choose a host in or near Ireland, where this Supabase project is. Each tap needs several database round trips.
- Avoid plans that sleep when idle. The first tap after a sleep would take longer than the 3-second target.

## Change the code

| Folder | What is in it |
|---|---|
| `supabase/migrations` | Tables, rules and database functions |
| `src/server` | Station and staff API |
| `src/web` | Staff website |
| `tests` | Automated checks that follow Table 3 of the manuscript |

The tests need Docker and use a separate local database:

```
npx supabase start
npm test
```

Automated tests use simulated taps. They do not replace the formal trials with real cards and stations.
