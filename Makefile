REGISTRY ?= ghcr.io
IMAGE ?= $(REGISTRY)/chrisparish/musicmash
VERSION ?= $(patsubst v%,%,$(shell git describe --tags --always --dirty 2>/dev/null || echo dev))
PLATFORM ?= linux/amd64

BUILD = docker buildx build \
	--platform $(PLATFORM) \
	--build-arg APP_VERSION=$(VERSION) \
	--tag $(IMAGE):$(VERSION) \
	--tag $(IMAGE):latest

.PHONY: build push

# Build into the local Docker engine.
build:
	$(BUILD) --load .

# Build and push both tags to $(REGISTRY); run `docker login $(REGISTRY)` first.
push:
	$(BUILD) --push .
