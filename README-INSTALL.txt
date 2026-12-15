DRMovies - FileLions resolver integration
=========================================

Files included:

1. backend/services/resolver/extractors/filelions.extractor.js
   New FileLions/VidHide-family extractor. Recognizes FileLions embed route
   patterns, reads HLS references from the player page, checks the HLS master
   and child playlists, and refuses an HLS playlist made only of image assets.

2. backend/services/resolver/extractors/filelions.extractor.test.js
   Unit tests for host matching, URL validation, HLS extraction, ad-only
   playlist rejection and child-variant probing.

3. backend/services/resolver/resolver-dispatcher.service.js
   Registers the FileLions extractor and honors an explicitly requested
   resolverId.

4. backend/services/sources/playback-manager.service.js
   Authorizes resolverId "filelions" and passes the candidate resolverId to
   the dispatcher.

5. backend/plugins/providers/cuevanapro.plugin.js
   Routes FileLions/VidHide family embed URLs to resolverId "filelions".

Domain list notes:
- 55 hosts are from the public ResolveURL FileLions resolver's supported
  domain list.
- nikaplayerr.com, milocdn.com, acek-cdn.com, nikaplayer.com and
  earnvids.com are additional VidHide-associated candidates from a court
  domain list.
- filelions.top is a provisional candidate observed in a domain lookup;
  it is not part of the ResolveURL supported list.
- Inclusion in the allowlist does NOT guarantee a domain is active or
  operational. Hosts are still subject to URL validation and resolver checks.

Install:
From the DRMovies project root, back up the current files, then extract the
ZIP while preserving its backend/ paths.

Run syntax checks:
  cd backend
  node --check services/resolver/extractors/filelions.extractor.js
  node --check services/resolver/resolver-dispatcher.service.js
  node --check services/sources/playback-manager.service.js
  node --check plugins/providers/cuevanapro.plugin.js

Run focused tests:
  node --test services/resolver/extractors/filelions.extractor.test.js

The test file uses injected mock HTTP responses and does not contact the
actual hosting domains. A successful test run does not guarantee every
listed host is currently alive.
