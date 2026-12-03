# Standalone tools and suite packages

The suite owns the shell, SDK, package verification/installation, Marketplace and host lifecycle. A tool's own repository owns its interface, behavior, workers and native resources. One tool release builds a standalone installer and a signed suite package from the same implementation. Catalog metadata points to immutable release assets; adding a conforming tool does not change suite runtime code.

A fresh suite has zero tools installed. Marketplace refresh fetches only metadata. Install is explicit; model downloads and OS grants remain separate choices. Update checks/downloads cover installed IDs only, with activation at an explicit safe restart.

Only reviewed first-party publisher-signed packages are supported. Trusted backend adapters may access main-process Electron; signatures and worker isolation are not a hostile-plugin sandbox. Tool renderers have isolated sessions, no Node integration and narrow checked IPC.

Executable packages, tool-private profiles and shared model artifacts are separate stores. Standalone profiles stay untouched; imports are explicit. Never activate old code against an incompatible migrated schema.

Build in order: signed native package proof; Companion vertical slice; Voice vertical slice; update/recovery and migration qualification; independent non-AI SDK template and release matrix. Tests must demonstrate interrupted/tampered installs preserve the active version, only installed tools update, and user work survives actual restart.


### Release production

A native tool build includes its `matiq-tool.json`. After standalone signing and testing, `matiq-tool pack-app` extracts that packaged application's `app.asar` and unpacked files, checks the bundled manifest against the release manifest, and includes explicit extra resources. The output targets only the architecture actually built. It creates a signed archive plus a signed `.mqt.release.json` descriptor without overwriting an existing pair. Native suite acceptance must pass before publishing either artifact.

The marketplace registry contains only tool IDs and repository references. A protected main-branch workflow verifies each repository's signed native descriptors, requires package assets in that exact versioned release, and publishes a signed expiring catalog to a dedicated metadata branch. Marketplace refresh does not fetch implementations. New registered tools appear after their first qualified stable release; installed tools follow compatible later releases.

Tool hosts share a per-user ownership record per tool ID. They cannot concurrently own native hooks or local writers for the same tool. A live owner blocks another host. A process created after its ownership record cannot be that record's owner; recycled PIDs are recovered under the same exclusive mutex as dead owners. Unverifiable process identity and corrupt ownership require visible operator recovery. The standalone Voice and Companion launch paths must adopt this same runtime helper before their suite releases qualify.

### Compact suite chrome

The suite owns one 48px top bar and places the isolated tool view below it at full width. Settings adds a 60px tab strip and reuses the existing tool settings screen. The launcher temporarily hides the native tool view so its popover is reachable; closing restores the same live view. Navigation commands select existing trusted tool buttons, never caller-supplied JavaScript. Project state and capture lifecycle remain with the tool. Shared hosted CSS and navigation helpers ship in the shell package. Prototype changes were explicitly approved for implementation; future designs still require review.
