#!/usr/bin/env bash
# One-off build of the sync-service image outside GitHub Actions (used while Actions is off on this fork).
# Same Dockerfile, build contexts, build args, labels and smoke as .github/workflows/ef-sync-service-release.yml.
#
#   build-sync-image.sh --check  [TAG]   what is missing / what already exists; changes nothing
#   build-sync-image.sh [--no-push] TAG  build, smoke, then push (idempotent: a tag already in the registry is never overwritten)
#
# TAG is the release tag without prefix, e.g. 1.8.1-ef.8; run from a checkout of the commit tagged sync-service-v<TAG>.
# Registry credentials: GCP Secret Manager over stdin, never on a command line. Required environment: GHCR_TOKEN_SECRET (secret name, a token
# with package write on espaciofuturoio/electric-sync-service), GHCR_TOKEN_PROJECT (the secret store's project) and GCP_ACCOUNT.
# Run it on hel1 or a volatile host (hz-volatile.sh), not on the Mac.
set -euo pipefail

IMAGE=ghcr.io/espaciofuturoio/electric-sync-service
MODE=build; PUSH=1
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --check) MODE=check ;;
    --no-push) PUSH=0 ;;
    *) echo "unknown flag $1" >&2; exit 2 ;;
  esac
  shift
done
TAG="${1:-}"
[[ "$TAG" =~ ^[0-9]+\.[0-9]+\.[0-9]+-ef\.[0-9]+$ ]] || { echo "usage: $0 [--check|--no-push] <x.y.z-ef.n>" >&2; exit 2; }
ROOT="$(git rev-parse --show-toplevel)"; SHA="$(git -C "$ROOT" rev-parse HEAD)"
missing=0
need() { command -v "$1" >/dev/null || { echo "missing: $1"; missing=1; }; }
need docker; need git; need curl
docker buildx version >/dev/null 2>&1 || { echo "missing: docker buildx"; missing=1; }
[[ -f "$ROOT/packages/sync-service/Dockerfile" ]] || { echo "missing: packages/sync-service/Dockerfile (run inside the fork)"; missing=1; }
[[ "$(uname -s)" == Linux ]] || { echo "not Linux: build on hel1 or a volatile host, not on the Mac"; missing=1; }
if [[ -n "${GHCR_TOKEN_SECRET:-}" && -n "${GHCR_TOKEN_PROJECT:-}" && -n "${GCP_ACCOUNT:-}" ]]; then
  command -v gcloud >/dev/null || { echo "missing: gcloud"; missing=1; }
else
  echo "missing: environment GHCR_TOKEN_SECRET, GHCR_TOKEN_PROJECT and GCP_ACCOUNT must all be set"; missing=1
fi
tag_exists() { docker buildx imagetools inspect "$IMAGE:$TAG" >/dev/null 2>&1; }
if tag_exists; then echo "registry: $IMAGE:$TAG already exists (never overwritten)"; else echo "registry: $IMAGE:$TAG not published"; fi
echo "commit: $SHA"
[[ "$MODE" == check ]] && { exit $missing; }
[[ $missing == 0 ]] || exit 1
if tag_exists; then echo "nothing to do"; exit 0; fi

docker buildx build --platform linux/amd64 \
  --build-context electric-telemetry="$ROOT/packages/electric-telemetry" \
  --build-arg ELECTRIC_VERSION="$TAG" \
  --label org.opencontainers.image.source=https://github.com/espaciofuturoio/electric \
  --label org.opencontainers.image.revision="$SHA" \
  -f "$ROOT/packages/sync-service/Dockerfile" -t "$IMAGE:$TAG" --load "$ROOT/packages/sync-service"

# Smoke: same checks as the workflow (shape round-trip, secret bypass paths answer 401).
N=ef-smoke-$$; cleanup() { docker rm -fv "$N-pg" "$N-open" "$N-locked" >/dev/null 2>&1 || true; docker network rm "$N" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$N" >/dev/null
docker run -d --name "$N-pg" --network "$N" -e POSTGRES_PASSWORD=pw postgres:17 -c wal_level=logical >/dev/null
for _ in $(seq 1 30); do docker exec "$N-pg" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
docker exec "$N-pg" psql -U postgres -c "CREATE TABLE items (id int PRIMARY KEY, name text); INSERT INTO items VALUES (1, 'ef-smoke');" >/dev/null
DB="postgresql://postgres:pw@$N-pg:5432/postgres?sslmode=disable"
docker run -d --name "$N-open" --network "$N" -p 127.0.0.1::3000 -e DATABASE_URL="$DB" -e ELECTRIC_INSECURE=true -e ELECTRIC_REPLICATION_STREAM_ID=open "$IMAGE:$TAG" >/dev/null
docker run -d --name "$N-locked" --network "$N" -p 127.0.0.1::3000 -e DATABASE_URL="$DB" -e ELECTRIC_SECRET=smoke-secret -e ELECTRIC_REPLICATION_STREAM_ID=locked "$IMAGE:$TAG" >/dev/null
port() { docker port "$1" 3000/tcp | head -1 | sed 's/.*://'; }
OP=$(port "$N-open"); LP=$(port "$N-locked")
for p in $OP $LP; do for _ in $(seq 1 60); do curl -fs "localhost:$p/v1/health" | grep -q active && break; sleep 2; done; done
curl -fs "localhost:$OP/v1/shape?table=items&offset=-1" | grep -q ef-smoke || { echo "smoke FAILED: shape round-trip"; exit 1; }
for path in /v1/shape /v1/shape/ /v1//shape /v1/shape//; do
  code=$(curl --path-as-is -s -o /dev/null -w '%{http_code}' "localhost:$LP$path?table=items&offset=-1")
  [[ "$code" == 401 ]] || { echo "smoke FAILED: secret bypass on $path ($code)"; exit 1; }
done
[[ "$(curl -s -o /dev/null -w '%{http_code}' "localhost:$LP/v1/shape?table=items&offset=-1&secret=smoke-secret")" == 200 ]] || { echo "smoke FAILED: with secret"; exit 1; }
echo "smoke passed"
[[ $PUSH == 1 ]] || { echo "--no-push: not pushed"; exit 0; }

DC="$(mktemp -d)"; trap 'cleanup; rm -rf "$DC"' EXIT
tok() { gcloud secrets versions access latest --secret="$GHCR_TOKEN_SECRET" --project="$GHCR_TOKEN_PROJECT" --account="$GCP_ACCOUNT"; }
user="$(tok | { read -r t; curl -s -H "Authorization: Bearer $t" https://api.github.com/user | sed -n 's/.*"login": *"\([^"]*\)".*/\1/p' | head -1; })"
tok | DOCKER_CONFIG="$DC" docker login ghcr.io -u "$user" --password-stdin >/dev/null
DOCKER_CONFIG="$DC" docker push "$IMAGE:$TAG"
echo "digest: $(DOCKER_CONFIG="$DC" docker buildx imagetools inspect "$IMAGE:$TAG" --format '{{.Manifest.Digest}}')"
