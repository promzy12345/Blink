// Stops an Android build that would ship an app which can't reach any server.
// The app is bundled into the APK, so it has to be told where the Blink server lives when it is built.
const url = (process.env.VITE_API_URL ?? '').trim();
if (!url) {
  console.error(
    '\nVITE_API_URL is not set.\n' +
      'The Android app needs the address of your deployed Blink server, e.g.\n' +
      '  VITE_API_URL=https://your-blink.onrender.com npm run android:sync\n',
  );
  process.exit(1);
}
let parsed;
try {
  parsed = new URL(url);
} catch {
  console.error(`\nVITE_API_URL is not a valid address: ${url}\n`);
  process.exit(1);
}
const local = ['localhost', '127.0.0.1', '10.0.2.2'].includes(parsed.hostname);
if (parsed.protocol !== 'https:' && !local) {
  console.error('\nVITE_API_URL must start with https:// (the Android app refuses plain-text traffic).\n');
  process.exit(1);
}
console.log(`Android app will talk to ${parsed.origin}`);
