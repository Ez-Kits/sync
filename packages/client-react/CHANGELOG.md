# Changelog

## [0.4.3](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.4.2...sync-client-react-v0.4.3) (2027-01-01)


### Features

* use one client the same way in every framework ([#60](https://github.com/Ez-Kits/sync/issues/60)) ([6a67fca](https://github.com/Ez-Kits/sync/commit/6a67fca7e8d44142f6caca1c9e1aa73af95af0e8))


### Bug Fixes

* hide a closed client when its scope comes back quickly ([#62](https://github.com/Ez-Kits/sync/issues/62)) ([c90f69f](https://github.com/Ez-Kits/sync/commit/c90f69f9abc8dcb79aa9f510f6a26a6d9690e8e4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.5.3
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.5

## [0.4.2](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.4.1...sync-client-react-v0.4.2) (2027-01-01)


### Features

* add vue, svelte and solid support ([#57](https://github.com/Ez-Kits/sync/issues/57)) ([30a122c](https://github.com/Ez-Kits/sync/commit/30a122c2b1777dca80169cbfcee72e9c698a5ec1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.5.2
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.4

## [0.4.1](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.4.0...sync-client-react-v0.4.1) (2026-12-27)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.5.1
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.3

## [0.4.0](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.3.1...sync-client-react-v0.4.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* rewrite the sync engine in rust for the browser and native apps ([#41](https://github.com/Ez-Kits/sync/issues/41))

### Features

* rewrite the sync engine in rust for the browser and native apps ([#41](https://github.com/Ez-Kits/sync/issues/41)) ([6167e4f](https://github.com/Ez-Kits/sync/commit/6167e4fac2a3776d2141ad18c8e8dfbf02451b45))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.5.0
  * devDependencies
    * @ez-kits/sync-client-storage-sqljs bumped to 0.1.2

## [0.3.1](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.3.0...sync-client-react-v0.3.1) (2026-11-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.4.1

## [0.3.0](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.2.0...sync-client-react-v0.3.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* remove dirty records and clean up the repo ([#23](https://github.com/Ez-Kits/sync/issues/23))

### Refactors

* remove dirty records and clean up the repo ([#23](https://github.com/Ez-Kits/sync/issues/23)) ([885be93](https://github.com/Ez-Kits/sync/commit/885be937b3d1f94b155bf9f288fcc2c4e87a8fa6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.4.0

## [0.2.0](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.1.4...sync-client-react-v0.2.0) (2026-11-08)


### ⚠ BREAKING CHANGES

* **client-core:** report live query failures and skip unchanged results ([#20](https://github.com/Ez-Kits/sync/issues/20))
* add per-record revisions to detect sync conflicts exactly ([#21](https://github.com/Ez-Kits/sync/issues/21))

### Features

* add per-record revisions to detect sync conflicts exactly ([#21](https://github.com/Ez-Kits/sync/issues/21)) ([4e60167](https://github.com/Ez-Kits/sync/commit/4e60167a5badd2ded5f5dde9d75e4357b0fc1887))
* **client-core:** report live query failures and skip unchanged results ([#20](https://github.com/Ez-Kits/sync/issues/20)) ([309f7a2](https://github.com/Ez-Kits/sync/commit/309f7a2adef78711c2a763aa454e6cef9f6b92ec))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.3.0

## [0.1.4](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.1.3...sync-client-react-v0.1.4) (2026-11-07)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.2.1

## [0.1.3](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.1.2...sync-client-react-v0.1.3) (2026-11-03)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.2.0

## [0.1.2](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.1.1...sync-client-react-v0.1.2) (2026-11-02)


### Features

* pull readiness, progress and first-row previews ([#6](https://github.com/Ez-Kits/sync/issues/6)) ([26889af](https://github.com/Ez-Kits/sync/commit/26889afc3d317b45bdd07c5f28aa6e0b427d8eee))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.1.2

## [0.1.1](https://github.com/Ez-Kits/sync/compare/sync-client-react-v0.1.0...sync-client-react-v0.1.1) (2026-11-01)


### Features

* expose pending (unpushed) writes ([#4](https://github.com/Ez-Kits/sync/issues/4)) ([81acf64](https://github.com/Ez-Kits/sync/commit/81acf64854bc8989a6e5461bd936f3934cf52828))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.1.1

## 0.1.0 (2026-10-31)


### Features

* add scoped sync client react provider and per-account examples ([278dded](https://github.com/Ez-Kits/sync/commit/278dded56e6a4bc8288db4f48975aeb38526285d))
* **db-storage:** run the database in a leader worker behind a DBStorage contract ([fc54085](https://github.com/Ez-Kits/sync/commit/fc5408553009093e32beca8468c9a755da6c04ed))
* infer checkpoint types from sync adapters, add adapter checkpoint serializers and align option names across packages ([a5cc61b](https://github.com/Ez-Kits/sync/commit/a5cc61bec03414afccfe4085ea379b82e3ae2797))
* initialize project with base implementation of core sync client and db adapter with sync firestore ([e5977fd](https://github.com/Ez-Kits/sync/commit/e5977fdc0400644d69e3ff68bae1ded886a6f805))
* keep checkpoint storage internal and expose only checkpoint serialization ([241c041](https://github.com/Ez-Kits/sync/commit/241c0418c7c92d0ffb408cf9847b14650e540fdd))
* **storage-coordination:** implement coordinated storage with mutex and protocol handling ([9741894](https://github.com/Ez-Kits/sync/commit/9741894665f4a93e1215f1db9d053a22bd82a189))
* **sync:** enforce crash-safe atomic local mutations ([cb9a3d6](https://github.com/Ez-Kits/sync/commit/cb9a3d659cc2d5aae5a3003907f7fb8b56a5d9ff))
* **sync:** introduce SyncAdapter API and update DB adapters for production readiness ([539c413](https://github.com/Ez-Kits/sync/commit/539c413b1234fb88b76931170cbd0476764d4630))


### Bug Fixes

* accept stored collections and policies, infer custom adapters, stabilize useLiveQuery, drop pendingEvents and keep delete id types ([5642849](https://github.com/Ez-Kits/sync/commit/564284913099561aaac52e9b0112481e4bbc3f8d))
* store checkpoints and skipped remote events in the database ([b322bb8](https://github.com/Ez-Kits/sync/commit/b322bb84861131ae57b8a88ca1e423341691afac))
* **sync:** recognise a retried mutation by a durable record of its event id ([0eac801](https://github.com/Ez-Kits/sync/commit/0eac80192f569415f470bb851d6ef4c694b6f3a3))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @ez-kits/sync-client-core bumped to 0.1.0
