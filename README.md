# Pulsewatch

**Can the checkout service answer a request, and can we trust the system telling us it can?**

Pulsewatch checks HTTP endpoints from inside Kubernetes. A live dashboard shows recent responses. Prometheus evaluates separate alerts for an unavailable target and a missing monitor. A disposable cluster drill breaks each component in turn and checks recovery through the Prometheus API.

[Interview guide (PDF)](output/pdf/pulsewatch.pdf) · [AWS deployment and cost guide](infra/README.md) · [CV summary](CV.md)

## Run the demo in a minute

Use Node.js 24. The service uses only Node built-ins and browser APIs. No package installation or cloud account is required.

```sh
node scripts/demo.mjs
```

Open [the dashboard](http://127.0.0.1:8080). Press Enter in the terminal to make checkout return HTTP 503. Within a few seconds a red bar appears and the failure count rises. Press Enter again to recover. Hover over a bar to read its time and duration. Inspect [raw metrics](http://127.0.0.1:8080/metrics) and compare the success gauge with the cumulative failure counter. Stop with Ctrl+C.

Run the full offline suite with Node.js 24 and **kubectl with Kustomize** on PATH. It starts temporary loopback HTTP servers and renders both overlays without contacting a cluster.

```sh
node --test test/*.test.mjs infra/*.test.mjs
```

## Architecture

```mermaid
flowchart LR
  Dev[Pull request] --> CI[GitHub Actions]
  CI --> Tests[Tests, CloudFormation lint, Docker and Trivy]
  Tests --> Drill[kind failure and recovery drill]
  Drill -->|main only| Registry[GHCR]
  Registry -->|review digest| Git[Git main / deploy/live]
  subgraph Cluster["Kubernetes · kind or Amazon EKS"]
    Flux[Flux controllers] -->|reconcile| Workloads[Deployments and configuration]
    subgraph App["pulsewatch namespace"]
      Prom[Prometheus] -->|scrape every 5s| Monitor[Pulsewatch]
      Monitor -->|GET /checkout| Checkout[Demo HTTP service]
      Prom --> Rules[TargetDown / MonitorUnavailable]
    end
    Workloads -.-> App
  end
  Git -->|pull| Flux
  Registry -->|image pull| Workloads
  Ops[Operator] -->|kubectl port-forward| Monitor
  Ops -->|kubectl port-forward| Prom
  CF[AWS CloudFormation] -.->|optional EKS substrate| Cluster
```

The local kind drill applies the development overlay directly. The live path uses Flux and a reviewed image digest. The optional [CloudFormation stack](infra/eks.json) creates the EKS control plane, VPC, private workers, zonal NAT, IAM roles, audit logs and network policy support. CI needs no AWS or cluster credentials.

| Component | Responsibility | Implementation |
| --- | --- | --- |
| Node.js monitor | Concurrent checks, bounded history, dashboard and JSON logs | [src](src/) |
| Docker | One image with separate probe and demo target processes | [Dockerfile](Dockerfile) |
| Kustomize | Shared workloads, generated ConfigMaps and image selection | [deploy](deploy/) |
| Prometheus | Time series, scrape health and alert evaluation | [Rules](deploy/base/alerts.yml) |
| Actions and Trivy | Test, scan, drill and publish the same image archive | [Workflow](.github/workflows/delivery.yml) |
| Flux | Pull desired state, detect drift, prune removed objects | [Sync and RBAC](gitops/sync.yaml) |

## Probe contract

The monitor reads trusted configuration at startup. Each cycle sends one GET per target in parallel. The interval starts after the last check finishes, preventing overlapping cycles. HTTP 2xx is success. Redirects are reported as failures without following them. Bodies are cancelled, so latency describes response headers and cancellation overhead. A service returning a broken body with HTTP 200 can pass this check.

| Variable | Default | Validation |
| --- | --- | --- |
| `TARGETS` | Required for the monitor | JSON map of 1–32 names to HTTP(S) URLs |
| `INTERVAL_MS` | 5000 | Integer from 250 to 300000 |
| `TIMEOUT_MS` | 2000 | At least 50 and below the interval |
| `HOST`, `PORT` | 0.0.0.0, 8080 | Demo binds to loopback |

Names start with a lowercase letter and contain up to 40 lowercase letters, digits, underscores or hyphens. Labels and logs use names only. URLs containing credentials or fragments are rejected. There is no public endpoint for supplying URLs. Treat changes to targets as privileged changes since the process can reach internal addresses. Keep secrets out of ConfigMaps.

For a real internal endpoint edit the `TARGETS` literal in [the base](deploy/base/kustomization.yaml) and update [network policy](deploy/base/network.yaml) for the exact destination and port. Update the drill if removing checkout. Kustomize changes the ConfigMap name on edits, triggering a rollout. The bundled policies assume CoreDNS pods labelled `k8s-app=kube-dns`. Adapt for NodeLocal DNS. Enforcement requires a compatible CNI.

| Route | Meaning |
| --- | --- |
| `/` and `/api/status` | Last 60 checks per target, process counters and freshness |
| `/healthz` | HTTP process can answer |
| `/readyz` | Every target has a completed sample newer than three intervals, including failed samples |
| `/metrics` | Prometheus text exposition, one bounded label per target |

## Exercise the cluster

Use Docker with Linux containers, kind, kubectl and Node.js 24. Use a fresh disposable cluster named **pulsewatch**. The drill is hardcoded to context `kind-pulsewatch` and changes replica counts. It never selects the current production context by default.

```sh
docker build --pull -t pulsewatch:dev .
kind create cluster --name pulsewatch --wait 120s
node scripts/drill.mjs
```

The script loads the image, applies the namespace and overlay, waits for rollouts, then starts a loopback Prometheus port forward. Expect the following states in sequence. Each fault must last through the 30-second alert hold. The test allows two minutes per transition and attempts to restore replicas on errors.

| Action | Expected observation |
| --- | --- |
| Start | Success gauge 1 and zero alerts |
| Scale checkout to zero | TargetDown firing while the monitor remains scrapeable |
| Restore checkout | Success returns to 1 and alerts clear |
| Scale monitor to zero | MonitorUnavailable firing |
| Restore monitor | Fresh success and zero alerts |

Inspect either UI in a dedicated terminal. Open [Prometheus](http://127.0.0.1:9090/alerts) or [Pulsewatch](http://127.0.0.1:8080).

```sh
kubectl --context kind-pulsewatch -n pulsewatch port-forward svc/prometheus 9090:9090
kubectl --context kind-pulsewatch -n pulsewatch port-forward svc/monitor 8080:8080
```

Stop port forwards with Ctrl+C. Remove only the disposable lab when finished.

```sh
kind delete cluster --name pulsewatch
```

## Investigate an incident

1. Check `up{job="pulsewatch"}`. Zero means Prometheus cannot scrape the monitor. Inspect pods, readiness and service endpoints before investigating checkout.
2. If up is 1, compare `pulsewatch_success` with `pulsewatch_duration_seconds`. Check JSON logs for `http`, `network` or `timeout`. A network failure can originate in service discovery, policy or the target.
3. Verify recovery through a new successful sample, a cleared alert and the service endpoints. A running pod alone cannot establish recovery.

```sh
kubectl -n pulsewatch get pods,svc,endpointslices
kubectl -n pulsewatch logs deployment/monitor --tail=30
kubectl -n pulsewatch describe deployment/checkout
```

Estimate per-target successful checks over 30 minutes in Prometheus. The counters tolerate process resets. Gaps in scraping remain unknown, so pair this with scrape health and sample freshness.

```promql
100 * (1 - sum by (target) (increase(pulsewatch_failures_total[30m]))
         / sum by (target) (increase(pulsewatch_checks_total[30m])))
```

## Release and deploy with Flux

1. Push a feature branch and open a PR. Require the `verify` job in branch protection. It runs Node tests, cfn-lint, Kustomize, Docker, Trivy, promtool and the kind drill. Trivy blocks high and critical findings with available fixes and scans the application image for secrets. Review unfixed advisories separately.
2. A successful main run hands the tested Docker archive to a separate package-write job. It pushes commit and main tags to GHCR. Make the first package public for anonymous pulls. Confirm that package visibility is appropriate before doing this. The example expects the public repository `AyoubGourstane04/pulsewatch-sre`. Forks must update the Git URL and image name.
3. **Pin before first sync.** Copy the full `sha256:…` part of the verified release from the Actions job summary. Run the following in Bash, review the rendered images, commit and merge through a PR. The initial main tag is for bootstrapping only. Each later promotion replaces the digest. A new build alone leaves pinned workloads unchanged.

```bash
git switch -c promote-checkout
read -rp 'Verified digest > ' digest
node scripts/promote.mjs "$digest"
kubectl kustomize deploy/live | grep 'image:'
git add deploy/live/kustomization.yaml
git commit -m "Promote verified Pulsewatch image"
git push -u origin HEAD
gh pr create --fill
```

4. Select a dedicated cluster. Use [the EKS guide](infra/README.md) for the optional paid environment. With cluster admin access, kubectl and the Flux CLI, install controllers once on a fresh cluster. Skip installation if Flux is already managed there. Verify the current context and the merged digest first.

```sh
kubectl config current-context
flux check --pre
flux install --components=source-controller,kustomize-controller
kubectl apply -f deploy/namespace.yaml
kubectl apply -f gitops/sync.yaml
flux reconcile kustomization pulsewatch --with-source
flux get kustomizations
kubectl -n pulsewatch get deployments
```

Flux reads the public main branch and applies only `deploy/live` using a namespace-scoped role. It checks Git every minute and reconciles drift every five minutes. Inspect the applied revision and readiness with `flux get kustomizations`. For rollback revert the failed promotion in Git to a **previous verified digest**, merge and reconcile. An imperative rollout undo can be overwritten by Flux. For teardown delete the sync objects with `kubectl delete -f gitops/sync.yaml` and then the dedicated namespace with `kubectl delete -f deploy/namespace.yaml`. Follow the separate AWS cleanup procedure to stop billing.

## Security and operational boundaries

- The namespace enforces restricted pod security. Containers run as non-root with read-only root filesystems, dropped capabilities, seccomp, resource budgets and no mounted API token. ClusterIP services have no public ingress. Use authenticated kubectl port forwarding. The dashboard has no built-in authentication.
- Network policies default to deny, allowing DNS, Prometheus to monitor, and monitor to checkout. A kind rehearsal validates behavior without proving that the cloud CNI enforces policies.
- One probe replica avoids double counting. One Prometheus instance uses an ephemeral volume with 24-hour and 256 MB retention settings. Pod replacement can erase history. Alerts are visible in Prometheus. No external pager is connected.
- A cluster-wide failure can silence both systems. For business-critical use, add an independent external probe, durable time-series storage, routed notifications and an agreed availability objective. The in-cluster demo measures one network perspective.
