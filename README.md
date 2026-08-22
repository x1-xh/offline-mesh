# offline mesh

chat with people nearby using only bluetooth. no wifi, no cell signal, no servers. zero bars, zero problems.

your message hops from phone to phone until it reaches the right person. it's hop-timized. Phone A -> Phone B -> Phone C, even if A and C are too far apart to connect.

built with React Native + Expo. made by [x1-xh](https://github.com/x1-xh).

## features

the whole tooth and nothing but the tooth:

- send to one person or to everyone
- SOS button that sends your location
- pick any username
- works fully offline, even in airplane mode (it's plane and simple)
- see nearby phones and the path each message took
- Android and iOS

## how it works

each message has a hop limit (5 by default), so it can't hop forever. when a phone gets a message:

1. if it's for this phone, show it.
2. if not, lower the hop limit by 1 and pass it to nearby phones (not back to the sender).
3. if the hop limit hits 0, or the phone has seen the message before, drop it. no re-runs.

## download

every push to `main` builds an APK and an IPA on the [releases page](https://github.com/x1-xh/offline-mesh/releases).

the IPA is **unsigned**, so you'll need to sideload it (AltStore, Sideloadly, etc).

## build it yourself

you need Node.js 20+ or [Bun](https://bun.sh), plus:

- **Android:** Android Studio, JDK 17, a real Android phone
- **iOS:** a Mac with Xcode 16+ and CocoaPods

bluetooth doesn't work in simulators, so use real phones. keep it real, keep it in range.

```bash
git clone https://github.com/x1-xh/offline-mesh.git
cd offline-mesh
bun install

bun run build:apk          # Android APK
bun run build:ipa          # unsigned iOS IPA

npx expo run:android       # run on Android (dev)
npx expo run:ios --device  # run on iPhone (dev)
```

## test it with 3 phones

1. open the app on Phone A, B, and C.
2. keep A and C far apart, with B in the middle.
3. on Phone A, send a message to Phone C.
4. Phone C should get it, with the path `A -> B -> C`. now that's a relay-tionship.

## license

MIT. go ahead, don't mesh it up.
