# Changelog

## [0.5.3](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.5.2...sync-client-firebase-v0.5.3) (2027-01-01)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.5
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.5.3

## [0.5.2](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.5.1...sync-client-firebase-v0.5.2) (2027-01-01)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.4
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.5.2

## [0.5.1](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.5.0...sync-client-firebase-v0.5.1) (2026-12-27)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.3
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.5.1

## [0.5.0](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.4.1...sync-client-firebase-v0.5.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* rewrite the sync engine in rust for the browser and native apps ([#41](https://github.com/Ez-Kits/sync/issues/41))

### Features

* rewrite the sync engine in rust for the browser and native apps ([#41](https://github.com/Ez-Kits/sync/issues/41)) ([6167e4f](https://github.com/Ez-Kits/sync/commit/6167e4fac2a3776d2141ad18c8e8dfbf02451b45))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.2
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.5.0

## [0.4.1](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.4.0...sync-client-firebase-v0.4.1) (2026-11-23)


### Features

* **sync-durable-object:** add a cloudflare durable object sync backend ([#26](https://github.com/Ez-Kits/sync/issues/26)) ([dec089e](https://github.com/Ez-Kits/sync/commit/dec089e0fdefc699d27b89905e78a922f386f2de))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.4.1

## [0.4.0](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.3.0...sync-client-firebase-v0.4.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* remove dirty records and clean up the repo ([#23](https://github.com/Ez-Kits/sync/issues/23))

### Refactors

* remove dirty records and clean up the repo ([#23](https://github.com/Ez-Kits/sync/issues/23)) ([885be93](https://github.com/Ez-Kits/sync/commit/885be937b3d1f94b155bf9f288fcc2c4e87a8fa6))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.4.0

## [0.3.0](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.2.1...sync-client-firebase-v0.3.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* add per-record revisions to detect sync conflicts exactly ([#21](https://github.com/Ez-Kits/sync/issues/21))

### Features

* add per-record revisions to detect sync conflicts exactly ([#21](https://github.com/Ez-Kits/sync/issues/21)) ([4e60167](https://github.com/Ez-Kits/sync/commit/4e60167a5badd2ded5f5dde9d75e4357b0fc1887))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.3.0

## [0.2.1](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.2.0...sync-client-firebase-v0.2.1) (2026-11-07)


### Bug Fixes

* **client-firebase:** commit realtime database pull events in batches ([#15](https://github.com/Ez-Kits/sync/issues/15)) ([e78f176](https://github.com/Ez-Kits/sync/commit/e78f1765efd0925804879338b06ecd138beb39af))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.2.1

## [0.2.0](https://github.com/Ez-Kits/sync/compare/sync-client-firebase-v0.1.0...sync-client-firebase-v0.2.0) (2026-11-03)


### ⚠ BREAKING CHANGES

* **client-core:** support composite primary keys and require the key on update ([#12](https://github.com/Ez-Kits/sync/issues/12))

### Features

* **client-core:** support composite primary keys and require the key on update ([#12](https://github.com/Ez-Kits/sync/issues/12)) ([fb7e60e](https://github.com/Ez-Kits/sync/commit/fb7e60edd42ff96ea40c08df17800fd1c3f6f70d))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.2.0

## 0.1.0 (2026-11-02)


### Features

* pull readiness, progress and first-row previews ([#6](https://github.com/Ez-Kits/sync/issues/6)) ([26889af](https://github.com/Ez-Kits/sync/commit/26889afc3d317b45bdd07c5f28aa6e0b427d8eee))


### Dependencies

* The following workspace dependencies were updated
  * peerDependencies
    * @ez-kits/sync-client-core bumped to 0.1.2
