# Station API: how an ESP32 talks to the server

This is everything the ESP32 code needs. Both stations run the same code with a different ID and key.

## Before you start

1. In the website, open **Settings > Scanning stations** and press **Create key** for each station. Each key is shown once.
2. Put the station ID (`TIME-IN` or `TIME-OUT`) and its key in the ESP32 code. Do not put any Supabase key in the ESP32.
3. Send these headers with every request:

```
X-Station-Id: TIME-IN
X-Station-Key: <the key from Settings>
Content-Type: application/json
```

## Send a tap

`POST /api/station/scans`

```json
{ "requestId": "3f9c1a20b7e44d1c", "uid": "04A31B9C" }
```

- `uid` is the card ID in hex. `04 A3 1B 9C`, `04:A3:1B:9C` and `04a31b9c` are all accepted. Include leading zeros.
- `requestId` is a new random value for every tap: 8 to 64 letters, digits, `-` or `_`.

Reply:

```json
{
  "ok": true,
  "result": "TIME_IN",
  "requestId": "3f9c1a20b7e44d1c",
  "recordedAt": "2026-12-28T10:03:12.51+00:00",
  "lcd": ["Time-in saved", "06:03 PM"],
  "replayed": false
}
```

Show `lcd[0]` and `lcd[1]` on the two LCD lines. Each is at most 16 characters. Use the green LED and short beep when `ok` is true, and the red LED and long beep when it is false.

| `result` | `ok` | Meaning |
|---|---|---|
| `TIME_IN`, `TIME_OUT` | true | Saved in the database |
| `REGISTRATION_CAPTURED` | true | Card read for registration. No visit was opened |
| `TOO_SOON` | false | Same card tapped again within the cooldown (5 seconds by default) |
| `ALREADY_INSIDE` | false | Time-in tap, but the student is already inside |
| `NOT_INSIDE` | false | Time-out tap without a time-in |
| `UNKNOWN_CARD`, `CARD_INACTIVE` | false | Card not registered, or replaced or deactivated |
| `REGISTRATION_CARD_IN_USE`, `REGISTRATION_BUSY` | false | Registration is running and this card cannot be used |

Problems use the same shape, with `ok: false` and `lcd` text:

| HTTP status | `result` | What to do |
|---|---|---|
| 400 | `BAD_REQUEST` | The card ID or requestId is malformed. Fix the code |
| 401, 403 | `STATION_REFUSED` | Wrong ID or key, or the station is turned off in Settings |
| 503 | `SERVER_PROBLEM` | Retry with the **same** `requestId` |

## When no reply arrives

The tap may or may not have been saved. Send the same request again **with the same `requestId`**. The server returns the first result with `"replayed": true` and never saves it twice. Never show "saved" until a reply with `ok: true` arrives. After three failed tries, show `No connection` and `Not confirmed`.

To check without sending the tap again, use `GET /api/station/scans/<requestId>`. It returns the saved result, or 404 if nothing was recorded.

## Optional: idle screen and registration mode

`GET /api/station/status` every 3 to 5 seconds.

```json
{ "mode": "normal", "serverTime": "...", "lcd": ["TIME-IN", "Tap your card"] }
```

During a registration, the Time-In station gets `"mode": "registration"`, `secondsLeft`, and text asking for the new card. Taps are sent the same way in both modes, so this only changes the idle screen. It also keeps **Last contact** in Settings up to date.

## Try it without hardware

```
npm run simulate -- TIME-IN 04A31B9C <station key>
```
