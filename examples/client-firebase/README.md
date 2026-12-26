# Example: Firebase Realtime Database

Sync between devices through the Firebase Realtime Database, run locally by the Firebase emulator. A `demo-` project needs no Firebase account.

Package: [`@ez-kits/sync-client-firebase`](../../packages/client-firebase)

## What it shows

- Each todo is the node `todos/<id>`. The listener asks only for todos changed since the last one seen (`orderByChild("updatedAt")` + `startAt`), and the checkpoint remembers where it stopped.
- Deletes leave a tombstone with a newer `updatedAt`, so devices that were offline learn about them.
- `database.rules.json` allows everything and indexes `updatedAt`. Write real rules before you deploy.
- For Firestore, see the two `todo-react-*-firestore` examples.

## Run it

From the repository root, install once (this also builds the packages):

```bash
vp install
```

Then, in this folder:

```bash
vp run dev
```

`vp run dev` starts the emulator (it needs Java) and the dev server together. Open device a and device b side by side.

## Files

- `src/firebase.ts`: the app and the emulator
- `src/sync.ts`: the Realtime Database adapter
- `firebase.json and database.rules.json`: the emulator and the rules
