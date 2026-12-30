# AeroSense AI

A wearable health monitor with on-device machine learning. An ESP32 board reads ECG, pulse, chest sound and movement. This app reads the board's live feed over a local hotspot, scores risk with reasons, and works without internet.

## Features

- Live ECG, pulse and chest sound traces
- Personal AI that learns the wearer's normal and flags unusual changes
- Risk score that shows how many points each sign added
- Fall alert with an optional alarm
- Recorded sessions with reports, CSV export and optional email

## Run

Needs [Node.js](https://nodejs.org) 22.13 or newer. There are no packages to install.

```
node server.mjs --demo
```

Open http://localhost:4611. This uses a simulated board and is marked as simulated on screen.

With the real board, connect the computer to the same hotspot as the board, run `node server.mjs`, and open http://localhost:4610. On Windows you can open `Start AeroSense.cmd` instead.

Run the tests with `node --test`.

## The machine learning model

`lib/ai.mjs` is an unsupervised anomaly detector: a multivariate Gaussian model of heart rate, breathing rate and chest sound level.

1. It trains on 15 readings from the wearer at rest and checks itself on the next 5.
2. It measures how far each new reading is from normal with the Mahalanobis distance.
3. Three readings in a row outside the expected 99% range are flagged, with the sign that caused it.

The same file recovers a heart rate from the raw pulse waveform using autocorrelation.

## Code map

| File | Job |
|---|---|
| `server.mjs` | Web server, live stream and session control |
| `lib/ai.mjs` | Personal AI and pulse recovery |
| `lib/signal.mjs` | Mains hum rejection, heart rate fusion and risk rules |
| `lib/board.mjs` | Finds the board and reads its feed |
| `lib/store.mjs` | Recorded sessions in a local SQLite file |
| `lib/mail.mjs` | Optional email reports |
| `lib/demo.mjs` | Simulated board |
| `public/` | Dashboard |
| `test/` | Automated tests |

For email reports, create `data/email.json` containing `{"to":"you@gmail.com"}`, then turn email on from the Device page.

## Limits

- The ESP32 firmware is not in this repository.
- The lung sound label (normal, wheeze, crackle) comes from that firmware, not from the model here.
- The board's feed does not include SpO2.
- Neither the risk score nor the model has been clinically tested. This is a student prototype, not a medical device.
