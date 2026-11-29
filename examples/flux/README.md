# Deploying with Flux

An example of running Nefertiti from a Flux-managed cluster. Flux watches the chart the `Build` workflow
publishes and installs or upgrades it by itself. Copy this folder into the repository your cluster's Flux reads,
adjust `release.yaml`, and commit.

| File | What it is |
|---|---|
| `namespace.yaml` | The `nefertiti` namespace |
| `source.yaml` | Where the chart is: `oci://ghcr.io/aboogie24/charts/nefertiti`, and which versions to follow |
| `release.yaml` | The install itself, with the settings for this deployment |
| `kustomization.yaml` | Lists the three files, so one path can be pointed at |
| `secrets.example.yaml` | The two Secrets it needs, with placeholders. Not applied by Flux; see step 1 |

Written for Flux 2.5 (`HelmRelease` v2, `OCIRepository` v1beta2). On Flux 2.6 or later, `OCIRepository` is also
served as `v1`; either works.

## 1. Secrets first, by hand

Keys and passwords are **not** in this folder and should never be committed. Create them in the cluster before
Flux installs anything. Flux does not manage or remove them.

```bash
kubectl create namespace nefertiti

# Lets the cluster pull the private images, and lets Flux pull the private chart.
# The token is a GitHub personal access token (classic) with only the read:packages scope.
kubectl -n nefertiti create secret docker-registry ghcr \
  --docker-server=ghcr.io --docker-username=aboogie24 --docker-password=YOUR_READ_PACKAGES_TOKEN

kubectl -n nefertiti create secret generic nefertiti \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  --from-literal=SETUP_TOKEN="$(openssl rand -hex 16)" \
  --from-literal=BACKUP_PASSPHRASE="A LONG PASSPHRASE YOU ALSO KEEP SOMEWHERE ELSE" \
  --from-literal=ANTHROPIC_API_KEY=YOUR_KEY \
  --from-literal=ELEVENLABS_API_KEY=YOUR_KEY \
  --from-literal=GOOGLE_CLIENT_ID=YOUR_ID \
  --from-literal=GOOGLE_CLIENT_SECRET=YOUR_SECRET
```

Only `POSTGRES_PASSWORD` is required.

**Or from a file.** [`secrets.example.yaml`](secrets.example.yaml) has both Secrets with a placeholder and a note
for every key. Copy it, fill it in, apply it, and remove the copy:

```bash
cp secrets.example.yaml secrets.yaml     # git-ignored here
$EDITOR secrets.yaml                     # replace every REPLACE_… value
kubectl apply -f secrets.yaml
rm secrets.yaml
```

Whichever way, do not commit real values, in this repository or in your Flux one. If you keep secrets in git
with SOPS or Sealed Secrets, encrypt the filled-in file and add that instead.

## 2. Add the folder to your Flux repository

Copy `examples/flux` to wherever your cluster's apps live, for example `apps/nefertiti/`, and commit. If your
repository has a `Kustomization` that already reads `apps/`, that is all. Otherwise point one at it:

```yaml
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: nefertiti
  namespace: flux-system
spec:
  interval: 10m
  path: ./apps/nefertiti
  prune: true
  sourceRef:
    kind: GitRepository
    name: flux-system
```

## 3. Watch it come up

```bash
flux get sources oci -n nefertiti
flux get helmreleases -n nefertiti
kubectl -n nefertiti get pods -w
```

Then point your proxy at the `nefertiti-web` Service and carry on from "After it is up" in
[the Helm guide](../../deploy/helm/README.md), which also covers moving your data over and restoring a backup.

## How updates reach the cluster

Every merge to `main` publishes the next version (see "Versions" in the main README) as a chart that installs
exactly the images built for it. `source.yaml` follows those (`semver: ">=0.1.0"`), so a few minutes after a merge
Flux upgrades the release. If the new version does not become healthy, the release is rolled back to the one
that was running.

- **Take fixes but hold back bigger changes:** set `semver: "~0.2.0"` to stay on 0.2.x.
- **Stay on one version:** set `tag: 0.2.3` in place of `semver`.
- **Stop updates for a while:** `flux suspend helmrelease nefertiti -n nefertiti`, then `flux resume …`.

An upgrade restarts the server, which takes it offline for the half minute it needs to start: it runs as a
single copy because the scheduler and connector sync live inside it.

## Removing it

Deleting this folder from the Flux repository uninstalls the release. The files volume and the backups volume
are kept on purpose; the database volume follows its storage class's reclaim policy. Take a backup first.
