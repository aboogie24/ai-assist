# Running Nefertiti on Kubernetes

The chart in `nefertiti/` runs three things: the API server, the web app, and a Postgres database. Your own proxy
terminates HTTPS in front of it and forwards to the web app. The server and database are never exposed.

```
internet ── your HTTPS proxy (justpurple.org) ── web ── server ── Postgres
                                                          └── files volume (uploads and the server's own keys)
```

## Before you start

- **Images and chart.** The `Build` workflow publishes `ghcr.io/aboogie24/ai-assist-server`, `ai-assist-web`, `ai-assist-travel` and
  `charts/nefertiti` on every merge to `main`. Check under your GitHub profile → Packages that all four exist
  and are **private**.
- **A pull token.** GitHub → Settings → Developer settings → Personal access tokens → a classic token with only
  the `read:packages` scope. The cluster uses it to pull the images.

## 1. Namespace and secrets

Keys go into Kubernetes Secrets you create yourself, so they are never written into a values file or this repo.
Run these on a machine with `kubectl` access, replacing the placeholders. The password is letters and digits only
because it is placed inside a connection address.

```bash
kubectl create namespace nefertiti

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

Only `POSTGRES_PASSWORD` is required. `BACKUP_PASSPHRASE` turns on the nightly backups (section 6); keep a copy
of it outside the cluster, because the backups cannot be opened without it. `SETUP_TOKEN` is the code needed to claim a server that has no owner yet;
set it whenever a fresh install is reachable by anyone but you. Read it back when you need it with
`kubectl -n nefertiti get secret nefertiti -o jsonpath='{.data.SETUP_TOKEN}' | base64 -d`.

If you are **moving your data over** from Docker Compose (section 5), use the same `POSTGRES_PASSWORD` you would
pick fresh; the restored database takes the new one. Skip `SETUP_TOKEN`: the restored database already has you.

## 2. Install

```bash
helm upgrade --install nefertiti deploy/helm/nefertiti -n nefertiti
kubectl -n nefertiti get pods -w
```

That installs from a checkout of this repo. The `Build` workflow also publishes the chart beside the images, so
a machine without the repo can install it straight from the registry (sign in first, because it is private):

```bash
helm registry login ghcr.io -u aboogie24        # password: the read:packages token
helm upgrade --install nefertiti oci://ghcr.io/aboogie24/charts/nefertiti -n nefertiti
```

Every merge to `main` is a release with its own version (see "Versions" in the main README). The chart and the
images carry the same number, and each chart installs exactly its own images. That command takes the
newest; add `--version 0.2.3` for a particular one.

To have the cluster follow new builds by itself, see the Flux example in [`examples/flux`](../../examples/flux).

`values.yaml` already has `host: justpurple.org` and the `truenas-iscsi` storage class. To change anything, pass
`--set key=value` or keep your own values file outside the repo.

## 3. Point your proxy at it

The chart makes a Service called `nefertiti-web` on port 80. If your proxy runs inside the cluster, forward to
`nefertiti-web.nefertiti.svc.cluster.local:80`. If it runs outside, expose the Service:

```bash
helm upgrade nefertiti deploy/helm/nefertiti -n nefertiti --set web.service.type=LoadBalancer   # or NodePort
```

Or let the cluster's ingress controller do it: `--set ingress.enabled=true --set ingress.className=nginx`, plus
`ingress.tls.*` if it should hold the certificate.

The proxy must:

- **Add the caller's address** in `X-Forwarded-For`. The sign-in limit counts attempts per address and believes
  only the last address in that header, the one your proxy added. If two proxies stand in front (a CDN, then
  yours), set `server.trustProxyHops=2`.
- **Not buffer responses.** Replies stream as they are written. In nginx: `proxy_buffering off;` and a read
  timeout of a few minutes.
- **Allow uploads up to 25 MB** (`client_max_body_size 25m;` in nginx).

## 4. After it is up

1. Open `https://justpurple.org`. On a fresh install, claim the server with the setup code.
2. **Google:** in Google Cloud → your OAuth client, add the redirect address
   `https://justpurple.org/api/connectors/google/callback`. Connections made on `localhost` keep working if you
   moved the data; new ones use this address.
3. **Phone:** in the mobile app, sign in with the address `https://justpurple.org`. In the phone's browser,
   open the site, add it to the Home Screen (needed on iPhone), then turn on notifications under
   Me → On her own.
4. **Browser notifications** are per address: turn them on again at the new address.

## 5. Moving your data from Docker Compose

Do this once, before anyone uses the new install. It copies the database and the files volume, which also holds
the keys that decrypt your Trello and Google tokens.

```bash
# On the Mac, in the repo: take a copy of the database and the files.
docker compose exec -T db pg_dump -U nefertiti -d nefertiti --no-owner --clean --if-exists > nefertiti.sql
docker compose exec -T server tar -C /data/files -cf - . > nefertiti-files.tar

# Stop the new server so nothing writes while you restore.
kubectl -n nefertiti scale deploy/nefertiti-server --replicas=0

# Restore the database.
kubectl -n nefertiti exec -i nefertiti-db-0 -- psql -U nefertiti -d nefertiti < nefertiti.sql

# Restore the files with a short-lived helper pod that mounts the same volume.
kubectl -n nefertiti run restore --image=busybox --restart=Never --overrides='
{"spec":{"securityContext":{"runAsUser":1000,"runAsGroup":1000,"fsGroup":1000},
 "containers":[{"name":"restore","image":"busybox","command":["sleep","600"],
   "securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}},
   "volumeMounts":[{"name":"files","mountPath":"/data/files"}]}],
 "volumes":[{"name":"files","persistentVolumeClaim":{"claimName":"nefertiti-files"}}]}}'
kubectl -n nefertiti wait --for=condition=Ready pod/restore
kubectl -n nefertiti exec -i restore -- tar -C /data/files -xf - < nefertiti-files.tar
kubectl -n nefertiti delete pod restore

# Start the server again, then delete the two copies: they hold everything.
kubectl -n nefertiti scale deploy/nefertiti-server --replicas=1
rm nefertiti.sql nefertiti-files.tar
```

Then stop the copy on the Mac (`docker compose down`), so two servers are not both syncing and sending briefs.

## 6. Backups and restoring

With `BACKUP_PASSPHRASE` in the Secret, the server takes a backup every night at 03:00 your time and keeps the
last 14 (`server.backup.at`, `server.backup.keep`). Each is one file, `nefertiti-YYYYMMDD-HHMMSS.tar.gpg`, holding
the whole database and the files volume, encrypted with AES-256 by `gpg`. Before a backup counts, the server
decrypts it, restores it into a scratch database and compares row counts with the live one; only then are older
backups removed. They are written to a separate volume, `nefertiti-backups`, on the `k8s` NFS class, so losing
the database volume does not lose them. Me → Backups lists them and has "Back up now". If one fails you get a
notification wherever you turned notifications on.

**What this does not cover:** the backups live on the same TrueNAS box as the live data. Copy the backup folder
somewhere else now and then, or point a replication task at it, if you want to survive losing that box.

**To restore**, pick a file and run:

```bash
kubectl -n nefertiti exec deploy/nefertiti-server -- ls /backups
kubectl -n nefertiti exec deploy/nefertiti-server -- \
  pnpm --silent --filter @ai-assist/server restore /backups/nefertiti-YYYYMMDD-HHMMSS.tar.gpg --yes
kubectl -n nefertiti rollout restart deploy/nefertiti-server
```

This replaces everything in the database and the files volume with the backup's contents. Anything newer than
that backup is lost. On a brand-new install with an empty database, the same three commands bring everything
back, provided the Secret has the same `BACKUP_PASSPHRASE` and the backup file is on the new backups volume.

A backup is an ordinary `gpg` file, so it can also be opened without this app:
`gpg --decrypt nefertiti-….tar.gpg | tar -x` gives `db.sql` (a plain `pg_dump`) and a `files` folder.

## Things to know

- **Internet-facing means password-only sign-in is exposed.** The limit is 8 attempts per address every five
  minutes. Until passkeys are built, consider restricting who can reach the site at your proxy (an allow-list,
  a VPN, or an identity-aware proxy), and use a long password.
- **One server pod, always.** The scheduler and the connector sync run inside it. The chart pins it to one
  replica and replaces rather than rolls it.
- **The files volume is kept on uninstall.** `helm uninstall` leaves `nefertiti-files` in place because it holds
  keys that cannot be recreated. The database volume follows your storage class's reclaim policy.
- **Updates.** Installed from a checkout, `image.tag: main` with `pullPolicy: Always` picks up the newest build
  whenever a pod restarts: `kubectl -n nefertiti rollout restart deploy/nefertiti-server deploy/nefertiti-web`.
  Installed from the registry, each chart version is pinned to its own images, so upgrading the chart is the
  update.
- **Network policies** are on by default (only the web app reaches the server; only the server reaches the
  database). They do nothing on a cluster whose network plugin does not enforce them, such as plain flannel.
- **The backups volume is kept on uninstall**, like the files volume.
- **Flight and hotel search is optional.** `travel.enabled: true` adds a second container to the server's pod
  running [viajante](https://github.com/felipebasurto/viajante) as an MCP server called `travel`. It needs no
  key and only searches. It has no sign-in of its own, so it listens on the pod's loopback address and nothing
  else in the cluster can reach it. The chart tells the server about it; you do not add it to `MCP_SERVERS`.
  Its tools start off under Me → Connections. It reads Google's pages, which can block or change at any time.
