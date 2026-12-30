.PHONY: setup web start test verify
setup:
	npm --prefix apps/web ci
	npm --prefix apps/desktop ci --ignore-scripts
	npm --prefix apps/chrome-extension ci --ignore-scripts

web:
	npm --prefix apps/web run build

start: web
	cd services/local && go run .

test:
	node scripts/check-ui.mjs
	python3 -B scripts/third_party.py --check
	python3 -B scripts/check_honcho_source.py
	cd services/local && go vet ./... && go test ./...
	npm --prefix apps/web test
	npm --prefix apps/desktop test
	npm --prefix apps/chrome-extension run check
	python3 -m unittest scripts/test_preflight.py scripts/test_launcher.py scripts/test_open.py scripts/test_third_party.py scripts/test_review_history.py scripts/test_provider_notices.py scripts/test_source_candidate.py scripts/test_check_honcho_source.py scripts/test_mac_components.py scripts/test_check_mac.py scripts/test_terminal.py scripts/test_run_news.py scripts/test_run_plan.py scripts/test_fetch.py scripts/test_memory_service.py scripts/test_contributor_check.py

verify: test web
	python3 scripts/smoke.py

# Type-check, lint and test the Mac app source and compile its Swift helper.
.PHONY: check-mac
check-mac:
	python3 -B scripts/check_mac.py

.PHONY: replay live open stop
replay:
	docker compose build
	docker compose -f compose.live.yaml down
	docker compose up -d --no-build

# Without the agents' computer the app still works, with commands and files off.
# One from an older build never runs beside a newer app.
live: export AZARIS_HOST_SYSTEM := $(shell uname -s)
live:
	@sh scripts/open.sh check
	docker compose -f compose.live.yaml build live
	@run="live computer"; docker compose -f compose.live.yaml build computer || { run=live; \
	  echo "The agents' computer could not be built. Commands and files are off until 'make live' builds it."; }; \
	  docker compose down && { [ "$$run" != live ] || docker compose -f compose.live.yaml rm -s -f computer; } \
	  && docker compose -f compose.live.yaml up -d --no-build $$run
	@sh scripts/open.sh live
	@echo "You can use Azaris now. Setting up its long-term memory takes another minute or two the first time."
	@{ docker compose -f compose.live.yaml build memory && docker compose -f compose.live.yaml up -d --no-build memory; } \
	  || echo "Long-term memory could not be set up. Azaris works without it, and 'make live' tries again."

# Open what is running in your browser, also when the desktop app started it.
# To choose: make open workspace=live, app or local.
open:
	@sh scripts/open.sh $(workspace)

stop:
	docker compose down
	docker compose -f compose.live.yaml down

.PHONY: verify-live preflight
verify-live:
	docker compose -f compose.live.yaml build
	docker run --rm --network none --read-only --tmpfs /tmp:mode=1777,size=128m,exec --cap-drop ALL --security-opt=no-new-privileges:true --mount type=bind,src="$(CURDIR)/integrations",dst=/tests,readonly --entrypoint sh azaris-community-live:local -ec 'cd /tests; for suite in test_*.py; do python -B "$$suite"; done; /opt/azaris/bin/buzz messages get --help > /dev/null'
	python3 scripts/managed_smoke.py
	python3 scripts/boundary_smoke.py

preflight:
	python3 scripts/preflight.py

.PHONY: local stop-local local-mac verify-local
local:
	sh scripts/local-memory.sh

stop-local:
	sh scripts/local-memory.sh stop

local-mac:
	sh scripts/local-memory.sh mac

verify-local:
	python3 scripts/local_memory_smoke.py

.PHONY: desktop-assets desktop desktop-package verify-desktop
desktop-assets: web
	npm --prefix apps/desktop ci
	npm --prefix apps/desktop run prepare-app

# Run the app from this checkout. Installs dependencies only when a lockfile changed.
apps/web/node_modules/.package-lock.json: apps/web/package-lock.json
	npm --prefix apps/web ci
apps/desktop/node_modules/.package-lock.json: apps/desktop/package-lock.json
	npm --prefix apps/desktop ci --ignore-scripts

desktop: apps/web/node_modules/.package-lock.json apps/desktop/node_modules/.package-lock.json web
	npm --prefix apps/desktop run prepare-app
	env -u ELECTRON_RUN_AS_NODE npm --prefix apps/desktop start

verify-desktop: desktop-assets
	npm --prefix apps/desktop test
	node apps/desktop/smoke.cjs

desktop-package: verify-desktop
	env -u ELECTRON_RUN_AS_NODE npm --prefix apps/desktop run package
