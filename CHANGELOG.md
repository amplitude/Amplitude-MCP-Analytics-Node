# Changelog

Entries through 0.5.2 were backfilled from the GitHub releases. Later entries are generated from Conventional Commits.

## [0.11.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.10.0...v0.11.0) (2026-12-04)


### Features

* **playground:** add sanitized capture harness for client attribution ([#70](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/70)) ([b85dc24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/b85dc247ac7ce43ef7b5dc3018fdfca6908cac9d))

## [0.10.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.9.0...v0.10.0) (2026-11-24)


### Features

* normalize MCP client attribution and report negotiated protocol ([#72](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/72)) ([4f3b3e3](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/4f3b3e3f059070b52ca148790b88bd889e81d18b))

## [0.9.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.8.0...v0.9.0) (2026-11-20)


### Features

* support MCP TypeScript SDK v2 servers ([#64](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/64)) ([8e25c3c](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/8e25c3cac04df735b79b4741a418f8a2b02d2e7e))


### Bug Fixes

* read MCP request context from v1 and v2 servers ([#63](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/63)) ([72330b7](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/72330b7d26c55377519b649d06ef94e74e72e393))

## [0.8.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.7.0...v0.8.0) (2026-11-12)


### Features

* emit error fingerprints and normalized error messages on default events ([#67](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/67)) ([21da0e9](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/21da0e9dd25185ef4aea589cb31fb12841cb8afc))

## [0.7.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.6.0...v0.7.0) (2026-10-27)


### Features

* add resolveIdentity to instrumentServer ([#37](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/37)) ([a5cf734](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/a5cf7345c4896216d99273a4af78f549eae9dc90))

## [0.6.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.5.2...v0.6.0) (2026-10-14)


### Features

* opt-in submit_feedback tool ([#55](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/55)) ([4898c97](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/4898c974a437b598f9a3cbe1ad0f148df702c064))
* Read Codex nested turn ids ([#43](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/43)) ([c0a8a25](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/c0a8a251ae0874ca5c930135bd10feadd51fb140))
* redact PII from free-form event content by default ([#58](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/58)) ([f2f0f24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/f2f0f243ef1ec8e43bbc6b70b23599e77226993f))
* register submit_feedback on the playground ([#56](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/56)) ([bf94b9c](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/bf94b9ce8d49e90e6fee22b3baaee2060f78c85e))

## [0.5.2](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.2...v0.5.2) (2026-10-05)

### Features

* Add tiered tool parameter capture ([#36](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/36))
* Capture client episode correlation metadata ([#39](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/39))
* Add a local MCP playground with an ingestion sink ([#40](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/40))

### Documentation

* Add a porting guide for MCP analytics to other languages ([#38](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/38))

### Miscellaneous

* Publish to npm with trusted publishing ([#42](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/42))

## [0.4.2](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.1...v0.4.2) (2026-09-11)

### Bug Fixes

* Derive device ids under a private namespace, not NameSpace_OID ([#31](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/31))
* Fix client name resolution on stateless Streamable HTTP ([#32](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/32))

## [0.4.1](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.0...v0.4.1) (2026-08-07)

### Features

* Support SDK 1.21+ tool call rejection reporting ([#29](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/29))
* Add a `rate_limited` error type for HTTP 429 failures ([#28](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/28))

## [0.4.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.3.0...v0.4.0) (2026-07-24)

### Features

* Add the [MCP] Tool Call Rejected event for pre-dispatch failures ([#24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/24))

### Breaking changes

* Remove error type and source as inputs. Callers classify errors with an error code ([#25](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/25))

## [0.3.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.2.1...v0.3.0) (2026-07-14)

### Features

* Add `setRationale()`, [MCP] Error HTTP Status, and [MCP] Response HTTP Status ([#20](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/20))
* Scope analytics to one `McpServer`, and add `emitAnonymousEvent` ([#21](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/21))

### Documentation

* Add an event reference ([#22](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/22))

## [0.2.1](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.1.0...v0.2.1) (2026-06-30)

### Miscellaneous

* Publish from a merged release pull request ([#18](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/18))

0.2.0 was published to npm and has no git tag, so it is not a separate heading here.

## [0.1.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/releases/tag/v0.1.0) (2026-06-25)

### Features

* Initial release.
