# Shipping a fork sync-service release outside Actions

Use this while GitHub Actions is off on this fork. It produces the same image the release workflow
(`.github/workflows/ef-sync-service-release.yml`) would, then rolls it out by digest.

Inputs, all from the environment, never on a command line:

| Variable | What it is |
| --- | --- |
| `GHCR_TOKEN_SECRET` | Name of the secret-store entry that holds a registry token with package write on `electric-sync-service` |
| `GHCR_TOKEN_PROJECT` | Project of the secret store that holds it |
| `GCP_ACCOUNT` | Account the secret store is read with |
| `FLY_API_TOKEN` | Deploy token scoped to the one app that runs the image |

## Steps

1. **Release.** Merge the change into `ef/sync-service`, then tag the merge commit `sync-service-v<x.y.z>-ef.<n>`.
2. **Build host.** Linux with Docker and about 20 GB free: a Hetzner box or a volatile server, never a laptop.
   Check out the tagged commit (detached). The script runs from that checkout.
3. **Check.** `.github/ef/build-sync-image.sh --check <x.y.z>-ef.<n>` prints what is missing and whether the tag is already in the registry. It changes nothing.
4. **Build, smoke, push.** `.github/ef/build-sync-image.sh <x.y.z>-ef.<n>` (`--no-push` stops after the smoke).
   The smoke starts Postgres with logical replication, round-trips a shape and expects 401 on four auth-bypass paths.
   The push is skipped when the tag already exists. The last line printed is the pushed digest: copy it.
5. **Record the rollback before deploying.** Read the digest currently running (`fly image show -a <app>`) and write the exact command
   `fly deploy -a <app> --image ghcr.io/espaciofuturoio/electric-sync-service@<old digest>` on the tracking issue.
6. **Deploy by digest.** Use the app's own `fly.toml` and `fly deploy -a <app> -c <fly.toml> --image ghcr.io/espaciofuturoio/electric-sync-service@<new digest>`.
7. **Verify (read only).**
   - `fly status -a <app>`: machine `started`, checks passing.
   - `GET /v1/health` answers 200.
   - A shape request without the secret answers 401; with the secret, a shape read at `offset=-1` answers 200.
   - `fly logs -a <app> --no-tail` shows replication started and the shapes restored.
   If any check fails, run the rollback command from step 5 at once.
8. **Consumers.** Update every pin of the image to the new digest (Fly config, compose files, inventories) in their own repos' PRs.

## Notes

- Never overwrite a pushed tag: bump `<n>`.
- A lock file change needs a clean `mix deps.get && mix deps.compile` with the branch's own Elixir/OTP before tagging.
