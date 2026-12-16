PROVIDER ?= cloudflare

.PHONY: start-local start-all

start-local:
	./scripts/start-local.sh

start-all:
	PROVIDER=$(PROVIDER) bash ./scripts/start-all.sh
