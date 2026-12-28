// Sends one tap to the server the way an ESP32 station does, to test without hardware.
//   npm run simulate -- TIME-IN 04A31B9C <station key>
import { randomUUID } from 'node:crypto';

const [station, uid, key] = process.argv.slice(2);
if (!station || !uid || !key) {
  console.log('Use: npm run simulate -- <TIME-IN or TIME-OUT> <card ID> <station key>');
  process.exit(1);
}
const server = process.env.SERVER_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const started = performance.now();
const res = await fetch(`${server}/api/station/scans`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-station-id': station, 'x-station-key': key },
  body: JSON.stringify({ requestId: randomUUID(), uid }),
});
console.log(await res.json());
console.log(`HTTP ${res.status} in ${Math.round(performance.now() - started)} ms`);
